use super::{
    migrate_recurring_enhancements, migrate_tag_hierarchy, migrate_task_cancellation, now_rfc3339,
    shanghai_now, validate_date, AppError, AppResult, Connection, Database, Priority,
    RecurrenceFrequency, RecurringOccurrenceRecord, RecurringSubtaskTemplateDto, ScheduleMode,
    TagColor, Uuid, BASE_SCHEMA_SQL, OCCURRENCE_SCHEMA_SQL,
};
use crate::{with_database, AppState};
use rusqlite::{params_from_iter, types::Value, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap},
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

const EXTENSION: &str = "dayweave-backup";
const FORMAT: &str = "dayweave-workspace";
const VERSION: u32 = 1;
const MAX_BYTES: u64 = 64 * 1024 * 1024;

// Version 1 is independent of SQLite column order and excludes all device state.
// Parents come before children for inserts (the reverse order is used for deletes).
const TABLES: &[(&str, &str)] = &[
    ("tags", "id,name,color,sort_order,created_at,parent_id"),
    ("tasks", "id,title,note,mode,tag_id,priority,done,date,start_min,duration,date_start,date_end,deleted_at,created_at,updated_at,cancelled_at"),
    ("task_subtasks", "id,task_id,text,done,sort_order,completed_at,scheduled_date,scheduled_start_min,scheduled_duration,auto_completed_by_parent"),
    ("drafts", "id,title,note,mode,tag_id,priority,duration,start_min,date_start,date_end,updated_at"),
    ("note_groups", "id,name,sort_order,created_at,updated_at"),
    ("notes", "id,title,content,tag_id,pinned,linked_date,deleted_at,created_at,updated_at,group_id"),
    ("recurring_rules", "id,title,note,tag_id,priority,frequency,weekdays_json,month_day,mode,start_min,duration,starts_on,ends_on,active,archived,created_at,updated_at,interval_count,subtasks_json"),
    ("recurring_occurrences", "id,rule_id,occurrence_date,record_json"),
    ("pomodoro_sessions", "id,date,phase,task_id,subtask_id,task_title_snapshot,planned_minutes,actual_seconds,started_at,ended_at,completed"),
];

#[path = "sync/mod.rs"]
pub(crate) mod sync;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
enum Cell {
    Null,
    Integer(i64),
    Text(String),
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Backup {
    format: String,
    version: u32,
    exported_at: String,
    data: BTreeMap<String, Vec<Vec<Cell>>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Preview {
    token: Uuid,
    file_name: String,
    exported_at: String,
    tasks: i64,
    trash: i64,
    drafts: usize,
    recurring_rules: usize,
    notes: i64,
    note_groups: usize,
}

#[derive(Default)]
pub(crate) struct PendingBackup(Mutex<Option<(Uuid, Backup)>>);

fn invalid(message: impl Into<String>) -> AppError {
    AppError::Domain(message.into())
}

fn io_failure(error: io::Error) -> AppError {
    invalid(format!("备份文件读写失败：{error}"))
}

fn capture(connection: &Connection) -> AppResult<Backup> {
    let mut data = BTreeMap::new();
    for &(table, columns) in TABLES {
        // Preserve rowid order, including ties in subtask sort_order.
        let mut stmt = connection.prepare(&format!("SELECT {columns} FROM {table} ORDER BY rowid"))?;
        let count = stmt.column_count();
        let mut rows = stmt.query([])?;
        let mut records = Vec::new();
        while let Some(row) = rows.next()? {
            let mut record = Vec::with_capacity(count);
            for i in 0..count {
                record.push(match row.get::<_, Value>(i)? {
                    Value::Null => Cell::Null,
                    Value::Integer(value) => Cell::Integer(value),
                    Value::Text(value) => Cell::Text(value),
                    _ => return Err(invalid("当前数据包含无法备份的字段类型")),
                });
            }
            records.push(record);
        }
        data.insert(table.to_owned(), records);
    }
    Ok(Backup { format: FORMAT.into(), version: VERSION, exported_at: now_rfc3339(), data })
}

fn write_backup(path: &Path, backup: &Backup, overwrite: bool) -> AppResult<()> {
    let parent = path.parent().ok_or_else(|| invalid("无法定位备份目录"))?;
    let mut staged = tempfile::NamedTempFile::new_in(parent).map_err(io_failure)?;
    serde_json::to_writer(staged.as_file_mut(), backup)?;
    if staged.as_file().metadata().map_err(io_failure)?.len() > MAX_BYTES {
        return Err(invalid("备份文件超过 64 MB，未写入目标文件"));
    }
    staged.as_file().sync_all().map_err(io_failure)?;
    if overwrite { staged.persist(path) } else { staged.persist_noclobber(path) }
        .map_err(|e| io_failure(e.error))?;
    Ok(())
}

fn read_backup(path: &Path) -> AppResult<Backup> {
    let meta = fs::metadata(path).map_err(io_failure)?;
    if !meta.is_file() || meta.len() > MAX_BYTES {
        return Err(invalid("请选择不超过 64 MB 的今序备份文件"));
    }
    let mut bytes = Vec::new();
    File::open(path).map_err(io_failure)?.take(MAX_BYTES + 1).read_to_end(&mut bytes).map_err(io_failure)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(invalid("备份文件超过 64 MB"));
    }
    serde_json::from_slice(&bytes).map_err(|_| invalid("无法读取今序备份：文件损坏或格式不受支持"))
}

fn validate_field(column: &str, value: &Cell) -> AppResult<()> {
    match (column, value) {
        ("id" | "task_id" | "subtask_id" | "rule_id", Cell::Text(s)) if s.trim().is_empty() => {
            return Err(invalid("备份含有空的记录编号"));
        }
        ("date" | "date_start" | "date_end" | "starts_on" | "ends_on" | "occurrence_date" | "scheduled_date", Cell::Text(s)) => {
            validate_date(s, "备份中的日期")?;
        }
        ("linked_date", Cell::Text(s)) if !s.is_empty() => {
            validate_date(s, "备份中的便签日期")?;
        }
        ("started_at" | "ended_at", Cell::Text(s)) => {
            chrono::DateTime::parse_from_rfc3339(s).map_err(|_| invalid("备份含有无效的专注时间"))?;
        }
        ("cancelled_at", Cell::Text(s)) => {
            chrono::DateTime::parse_from_rfc3339(s).map_err(|_| invalid("备份含有无效的取消时间"))?;
        }
        ("mode", Cell::Text(s)) => { ScheduleMode::parse(s)?; }
        ("priority", Cell::Text(s)) => { Priority::parse(s)?; }
        ("color", Cell::Text(s)) => { TagColor::parse(s)?; }
        ("frequency", Cell::Text(s)) => { RecurrenceFrequency::parse(s)?; }
        ("weekdays_json", Cell::Text(s)) => {
            let days: Vec<u32> = serde_json::from_str(s)?;
            if days.iter().any(|day| !(1..=7).contains(day)) {
                return Err(invalid("备份含有无效的重复星期"));
            }
        }
        ("start_min", Cell::Integer(n)) if !(0..=1425).contains(n) => return Err(invalid("备份含有无效的开始时间")),
        ("duration", Cell::Integer(n)) if !(15..=1440).contains(n) => return Err(invalid("备份含有无效的任务时长")),
        ("month_day", Cell::Integer(n)) if !(1..=31).contains(n) => return Err(invalid("备份含有无效的每月重复日期")),
        ("interval_count", Cell::Integer(n)) if !(1..=99).contains(n) => return Err(invalid("备份含有无效的重复间隔")),
        ("subtasks_json", Cell::Text(s)) => {
            let subs: Vec<RecurringSubtaskTemplateDto> = serde_json::from_str(s)?;
            if subs.iter().any(|sub| sub.id.trim().is_empty() || sub.text.trim().is_empty()) {
                return Err(invalid("备份含有无效的重复子任务清单"));
            }
        }
        ("done" | "active" | "archived" | "pinned" | "auto_completed_by_parent", Cell::Integer(n)) if !(0..=1).contains(n) => return Err(invalid("备份含有无效的任务状态")),
        _ => {}
    }
    Ok(())
}

fn insert_rows(connection: &Connection, backup: &Backup, validate: bool) -> AppResult<()> {
    for &(table, columns) in TABLES {
        let rows = match backup.data.get(table) {
            Some(rows) => rows,
            // Earlier v1 backups predate focus history, notes, and note_groups. Restore has already cleared the table.
            None if matches!(table, "pomodoro_sessions" | "notes" | "note_groups") => continue,
            None => return Err(invalid("备份缺少必需的数据表")),
        };
        let names: Vec<_> = columns.split(',').collect();
        let placeholders = vec!["?"; names.len()].join(",");
        let mut stmt = connection.prepare(&format!("INSERT INTO {table} ({columns}) VALUES ({placeholders})"))?;
        let schema = if validate {
            let mut pragma = connection.prepare("SELECT name, type, \"notnull\" OR pk FROM pragma_table_info(?1)")?;
            let columns = pragma.query_map([table], |row| {
                Ok((row.get::<_, String>(0)?, (row.get::<_, String>(1)?, row.get::<_, bool>(2)?)))
            })?.collect::<rusqlite::Result<HashMap<_, _>>>()?;
            Some(columns)
        } else {
            None
        };
        if table == "tags" && rows.is_empty() {
            return Err(invalid("备份至少需要保留一个任务标签"));
        }
        for raw_row in rows {
            let mut normalized;
            let row = if table == "recurring_rules" && raw_row.len() == names.len() - 2 {
                // Earlier v1 backups predate custom interval_count and subtasks_json columns.
                normalized = Vec::with_capacity(names.len());
                for cell in raw_row {
                    normalized.push(match cell {
                        Cell::Null => Cell::Null,
                        Cell::Integer(n) => Cell::Integer(*n),
                        Cell::Text(s) => Cell::Text(s.clone()),
                    });
                }
                normalized.push(Cell::Integer(1));
                normalized.push(Cell::Text("[]".into()));
                &normalized
            } else if table == "tasks" && raw_row.len() == names.len() - 1 {
                // Earlier v1 backups predate task cancellation column.
                normalized = Vec::with_capacity(names.len());
                for cell in raw_row {
                    normalized.push(match cell {
                        Cell::Null => Cell::Null,
                        Cell::Integer(n) => Cell::Integer(*n),
                        Cell::Text(s) => Cell::Text(s.clone()),
                    });
                }
                normalized.push(Cell::Null);
                &normalized
            } else if table == "task_subtasks" && raw_row.len() == names.len() - 1 {
                // Earlier v1 backups predate auto_completed_by_parent column.
                normalized = Vec::with_capacity(names.len());
                for cell in raw_row {
                    normalized.push(match cell {
                        Cell::Null => Cell::Null,
                        Cell::Integer(n) => Cell::Integer(*n),
                        Cell::Text(s) => Cell::Text(s.clone()),
                    });
                }
                normalized.push(Cell::Integer(0));
                &normalized
            } else if table == "tags" && raw_row.len() == names.len() - 1 {
                // Earlier v1 backups predate parent_id column on tags.
                normalized = Vec::with_capacity(names.len());
                for cell in raw_row {
                    normalized.push(match cell {
                        Cell::Null => Cell::Null,
                        Cell::Integer(n) => Cell::Integer(*n),
                        Cell::Text(s) => Cell::Text(s.clone()),
                    });
                }
                normalized.push(Cell::Text(String::new()));
                &normalized
            } else if table == "notes" && raw_row.len() == names.len() - 1 {
                // Earlier v1 backups predate group_id column on notes.
                normalized = Vec::with_capacity(names.len());
                for cell in raw_row {
                    normalized.push(match cell {
                        Cell::Null => Cell::Null,
                        Cell::Integer(n) => Cell::Integer(*n),
                        Cell::Text(s) => Cell::Text(s.clone()),
                    });
                }
                normalized.push(Cell::Text(String::new()));
                &normalized
            } else {
                raw_row
            };
            if row.len() != names.len() {
                return Err(invalid(format!("备份中的 {table} 字段不完整")));
            }
            if let Some(schema) = &schema {
                for (name, cell) in names.iter().zip(row) {
                    let (kind, required) = &schema[*name];
                    let valid_type = match cell {
                        Cell::Null => !required,
                        Cell::Integer(_) => kind == "INTEGER",
                        Cell::Text(_) => kind == "TEXT",
                    };
                    if !valid_type {
                        return Err(invalid(format!("备份中的 {table}.{name} 字段类型无效")));
                    }
                    validate_field(name, cell)?;
                }
                if table == "recurring_occurrences" {
                    let [Cell::Text(id), Cell::Text(rule), Cell::Text(date), Cell::Text(json)] = row.as_slice() else {
                        return Err(invalid("备份中的重复历史字段无效"));
                    };
                    let record: RecurringOccurrenceRecord = serde_json::from_str(json)?;
                    let occurrence = record.resolve();
                    if (&occurrence.id, &occurrence.rule_id, &occurrence.occurrence_date) != (id, rule, date) {
                        return Err(invalid("备份中的重复历史与所属事项不一致"));
                    }
                    ScheduleMode::parse(&occurrence.mode)?;
                    Priority::parse(&occurrence.priority)?;
                }
            }
            stmt.execute(params_from_iter(row.iter().map(|cell| -> &dyn rusqlite::ToSql {
                match cell {
                    Cell::Null => &rusqlite::types::Null,
                    Cell::Integer(n) => n,
                    Cell::Text(s) => s,
                }
            })))?;
        }
    }
    Ok(())
}

fn validate_backup(backup: &Backup, file_name: String) -> AppResult<Preview> {
    if backup.format != FORMAT {
        return Err(invalid("所选文件不是今序数据备份"));
    }
    if backup.version != VERSION {
        return Err(invalid("此版本的今序不支持该备份格式，请使用兼容版本恢复"));
    }
    if chrono::DateTime::parse_from_rfc3339(&backup.exported_at).is_err() {
        return Err(invalid("备份时间无效"));
    }
    if backup.data.keys().any(|key| !TABLES.iter().any(|&(table, _)| table == key.as_str())) {
        return Err(invalid("备份含有未知的数据表"));
    }
    let mut conn = Connection::open_in_memory()?;
    conn.execute_batch(BASE_SCHEMA_SQL)?;
    conn.execute_batch(OCCURRENCE_SCHEMA_SQL)?;
    conn.execute_batch(super::database_subtasks::MIGRATION)?;
    super::database_subtasks::migrate_auto_completion(&conn)?;
    conn.execute_batch(super::database_pomodoro::MIGRATION)?;
    conn.execute_batch(super::database_notes::MIGRATION)?;
    super::database_notes::migrate_note_groups(&conn)?;
    migrate_recurring_enhancements(&conn)?;
    migrate_task_cancellation(&conn)?;
    migrate_tag_hierarchy(&conn)?;
    let tx = conn.transaction()?;
    insert_rows(&tx, backup, true)?;
    let invalid_hierarchy: bool = tx.query_row(
        "SELECT EXISTS(
            SELECT 1 FROM tags c
            WHERE c.parent_id != '' AND (
                c.parent_id = c.id
                OR NOT EXISTS(
                    SELECT 1 FROM tags p
                    WHERE p.id = c.parent_id AND p.parent_id = '' AND p.color = c.color
                )
            )
        )",
        [],
        |r| r.get(0),
    )?;
    if invalid_hierarchy {
        return Err(invalid("备份中的二级标签层级或颜色关联无效"));
    }
    let tasks = tx.query_row("SELECT count(*) FROM tasks WHERE deleted_at IS NULL", [], |r| r.get(0))?;
    let trash_tasks: i64 = tx.query_row("SELECT count(*) FROM tasks WHERE deleted_at IS NOT NULL", [], |r| r.get(0))?;
    let trash_notes: i64 = tx.query_row("SELECT count(*) FROM notes WHERE deleted_at IS NOT NULL", [], |r| r.get(0))?;
    let notes = tx.query_row("SELECT count(*) FROM notes WHERE deleted_at IS NULL", [], |r| r.get(0))?;
    let note_groups: usize = tx.query_row("SELECT count(*) FROM note_groups", [], |r| r.get::<_, i64>(0))? as usize;
    Ok(Preview {
        token: Uuid::new_v4(), file_name, exported_at: backup.exported_at.clone(), tasks, trash: trash_tasks + trash_notes,
        drafts: backup.data["drafts"].len(), recurring_rules: backup.data["recurring_rules"].len(),
        notes, note_groups,
    })
}

impl Database {
    fn export_backup(&mut self, path: &Path) -> AppResult<()> {
        let tx = self.connection.transaction()?;
        let backup = capture(&tx)?;
        tx.commit()?;
        write_backup(path, &backup, true)
    }

    fn restore_backup(&mut self, backup: &Backup, directory: &Path) -> AppResult<PathBuf> {
        let tx = self.connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let previous = capture(&tx)?;
        fs::create_dir_all(directory).map_err(io_failure)?;
        let stamp = shanghai_now().format("%Y%m%d-%H%M%S");
        let recovery = directory.join(format!("恢复前-{stamp}-{}.{EXTENSION}", Uuid::new_v4().simple()));
        // Do not start replacing records until the recovery file is durably written.
        write_backup(&recovery, &previous, false)?;
        for &(table, _) in TABLES.iter().rev() {
            tx.execute(&format!("DELETE FROM {table}"), [])?;
        }
        insert_rows(&tx, backup, false)?;
        tx.execute_batch("DELETE FROM task_reminder_snoozes; DELETE FROM task_reminder_sent;")?;
        sync::after_restore(&tx)?;
        tx.commit()?;
        Ok(recovery)
    }
}

fn backup_destination(mut path: PathBuf, macos: bool) -> Result<PathBuf, String> {
    if macos && path.extension().is_none() {
        path.set_extension(EXTENSION);
    }
    if !path.extension().and_then(|ext| ext.to_str()).is_some_and(|ext| ext.eq_ignore_ascii_case(EXTENSION)) {
        return Err(format!("请将备份文件的扩展名设为 .{EXTENSION}"));
    }
    Ok(path)
}

#[tauri::command]
pub(crate) async fn export_workspace_backup(window: WebviewWindow) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let app = window.app_handle();
        let stamp = shanghai_now().format("%Y%m%d-%H%M%S");
        let Some(path) = app.dialog().file().set_parent(&window).set_title("导出今序备份")
            .set_file_name(format!("今序备份-{stamp}.{EXTENSION}"))
            .add_filter("今序备份", &[EXTENSION]).blocking_save_file() else { return Ok(None); };
        let path = backup_destination(path.into_path().map_err(|e| e.to_string())?, cfg!(target_os = "macos"))?;
        with_database(&app.state::<AppState>(), |db| db.export_backup(&path))?;
        Ok(Some(path.to_string_lossy().into_owned()))
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn preview_workspace_backup(window: WebviewWindow) -> Result<Option<Preview>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let app = window.app_handle();
        let Some(path) = app.dialog().file().set_parent(&window).set_title("选择今序备份")
            .add_filter("今序备份", &[EXTENSION]).blocking_pick_file() else { return Ok(None); };
        let path = path.into_path().map_err(|e| e.to_string())?;
        let backup = read_backup(&path).map_err(|error| error.to_string())?;
        let file_name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let preview = validate_backup(&backup, file_name).map_err(|error| format!("备份校验失败：{error}"))?;
        let pending = app.state::<PendingBackup>();
        *pending.0.lock().map_err(|_| "无法暂存已校验的备份")? = Some((preview.token, backup));
        Ok(Some(preview))
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) fn cancel_workspace_restore(pending: State<'_, PendingBackup>, token: Uuid) -> Result<(), String> {
    let mut slot = pending.0.lock().map_err(|_| "无法清除待恢复备份")?;
    if slot.as_ref().is_some_and(|(id, _)| *id == token) { slot.take(); }
    Ok(())
}

#[tauri::command]
pub(crate) async fn restore_workspace_backup(app: AppHandle, token: Uuid) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let runtime = app.state::<sync::Runtime>();
        let _guard = sync::acquire(&runtime)?;
        let directory = app.path().app_data_dir().map_err(|e| e.to_string())?.join("backups");
        let pending = app.state::<PendingBackup>();
        let recovery = app.state::<crate::pomodoro::PomodoroRuntime>().while_idle_for_restore(|| {
            let backup = {
                let mut slot = pending.0.lock().map_err(|_| "无法读取已校验的备份")?;
                if !slot.as_ref().is_some_and(|(id, _)| *id == token) {
                    return Err("备份预览已失效，请重新选择文件".into());
                }
                slot.take().expect("matched preview token").1
            };
            with_database(&app.state::<AppState>(), |db| db.restore_backup(&backup, &directory))
        })?;
        let _ = app.emit("workspace-updated", "restored");
        drop(_guard);
        let _ = app.emit_to("main", "sync-updated", ());
        Ok(recovery.to_string_lossy().into_owned())
    }).await.map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn save_dialog_adds_only_missing_mac_extension() {
        assert_eq!(backup_destination("今序".into(), true).unwrap(), PathBuf::from("今序.dayweave-backup"));
        assert!(backup_destination("今序".into(), false).is_err());
        for macos in [true, false] {
            assert!(backup_destination("今序.json".into(), macos).is_err());
            assert!(backup_destination("今序.dayweave-backup".into(), macos).is_ok());
        }
    }

    pub(super) fn populate(db: &Database) {
        db.connection.execute_batch(r#"
            INSERT INTO tags(id,name,color,sort_order,created_at,parent_id)
            VALUES('work-sub','项目A','blue',10,'2026-08-01T08:00:00+08:00','work');
            INSERT INTO tasks(id,title,note,mode,tag_id,priority,done,date,date_start,date_end,created_at,updated_at)
            VALUES('active','任务 ☀','多行\n备注','flex','work-sub','P1',1,'2026-08-10','2026-08-10','2026-08-11',
                   '2026-08-01T10:00:00+08:00','2026-08-10T10:00:00+08:00');
            INSERT INTO tasks(id,title,mode,date,date_start,date_end,created_at,updated_at,deleted_at)
            VALUES('trashed','回收站','pool','2026-08-10','2026-08-10','2026-08-10',
                   '2026-08-10T08:00:00+08:00','2026-08-10T08:00:00+08:00','2026-08-10T08:00:00+08:00');
            INSERT INTO task_subtasks (id,task_id,text,done,sort_order,completed_at,scheduled_date,scheduled_start_min,scheduled_duration)
            VALUES('b','active','完成记录',1,0,'2026-08-10T10:00:00+08:00','2026-08-10',600,15),
                  ('a','active','第二项',0,0,NULL,NULL,NULL,NULL);
            INSERT INTO drafts (id,title,tag_id,date_start,date_end,updated_at)
            VALUES('draft','草稿','work','2026-08-10','2026-08-10','2026-08-10T08:00:00+08:00');
            INSERT INTO note_groups (id,name,sort_order,created_at,updated_at)
            VALUES('ng-1','工作笔记',0,'2026-08-10T08:00:00+08:00','2026-08-10T08:00:00+08:00');
            INSERT INTO notes (id,title,content,tag_id,group_id,pinned,linked_date,deleted_at,created_at,updated_at)
            VALUES('note-1','会议纪要','重点整理','work','ng-1',1,'2026-08-10',NULL,'2026-08-10T08:00:00+08:00','2026-08-10T09:00:00+08:00');
            INSERT INTO recurring_rules(id,title,frequency,interval_count,starts_on,start_min,archived,active,subtasks_json,created_at,updated_at)
            VALUES('rule','已归档','weekly',2,'2026-08-10',600,1,0,'[{"id":"rs-1","text":"检查发版清单"}]','2026-08-10T08:00:00+08:00','2026-08-10T08:00:00+08:00');
            INSERT INTO recurring_occurrences(id,rule_id,occurrence_date,record_json)
            VALUES('ro:rule:2026-08-10','rule','2026-08-10',
              '{"occurrence":{"id":"ro:rule:2026-08-10","ruleId":"rule","occurrenceDate":"2026-08-10","title":"原标题","note":"原备注","tagId":"work","priority":"P2","mode":"timeline","startMin":600,"duration":60,"done":true,"skipped":false,"subtasks":[{"id":"rs-1","text":"检查发版清单","done":true,"completedAt":"2026-08-10T10:15:00+08:00"}]},"override_start_min":630,"override_duration":30}');
        "#).unwrap();
        db.insert_pomodoro_session(&crate::database::PomodoroSession {
            date: "2026-08-10".into(),
            task_id: Some("deleted-task".into()),
            subtask_id: Some("deleted-subtask".into()),
            task_title_snapshot: Some("已删除的任务".into()),
            planned_minutes: 25,
            actual_seconds: 1500,
            started_at: "2026-08-10T10:00:00+08:00".into(),
            ended_at: "2026-08-10T10:25:00+08:00".into(),
        }).unwrap();
    }

    #[test]
    fn backup_round_trip_keeps_wal_facts_and_destination_settings() {
        let dir = tempfile::tempdir().unwrap();
        let mut source = Database::open(dir.path().join("source.sqlite3")).unwrap();
        source.connection.execute_batch("PRAGMA wal_autocheckpoint=0").unwrap();
        source.set_ui_setting("mcp.token", "never-export-this").unwrap();
        populate(&source);
        // Stable fixture values allow an exact comparison with the other OS's export.
        source.connection.execute_batch("UPDATE tags SET created_at='2026-08-01T08:00:00+08:00';
            UPDATE pomodoro_sessions SET id='00000000-0000-4000-8000-000000000001';").unwrap();
        assert!(fs::metadata(dir.path().join("source.sqlite3-wal")).unwrap().len() > 32);
        let file = dir.path().join("sample.dayweave-backup");
        source.export_backup(&file).unwrap();
        assert!(!fs::read_to_string(&file).unwrap().contains("never-export-this"));
        if let Some(output) = std::env::var_os("DAYWEAVE_BACKUP_EXPORT") {
            fs::copy(&file, output).unwrap();
        }
        let input = std::env::var_os("DAYWEAVE_BACKUP_IMPORT").map(PathBuf::from).unwrap_or(file);
        let payload = read_backup(&input).unwrap();
        assert_eq!(payload.data["pomodoro_sessions"].len(), 1);
        assert_eq!(payload.data["pomodoro_sessions"][0][5], Cell::Text("已删除的任务".into()));
        let preview = validate_backup(&payload, "sample".into()).unwrap();
        assert_eq!((preview.tasks, preview.trash, preview.drafts, preview.recurring_rules, preview.notes, preview.note_groups), (1, 1, 1, 1, 1, 1));
        assert_eq!(payload.data, capture(&source.connection).unwrap().data);

        let path = dir.path().join("target.sqlite3");
        let mut target = Database::open(&path).unwrap();
        target.set_ui_setting("mcp.token", "destination-only").unwrap();
        target.set_ui_setting("pomodoro.focus_minutes", "40").unwrap();
        target.connection.execute_batch("UPDATE tags SET name='本机标签' WHERE id='work';
            INSERT INTO task_reminder_sent VALUES ('stale', 'now');
            INSERT INTO task_reminder_snoozes (id,reminder_key,payload,fire_at) VALUES ('id','old','{}','now');").unwrap();
        let before = capture(&target.connection).unwrap();
        let holiday_before = serde_json::to_value(target.get_holiday_calendar()).unwrap();
        let recovery = target.restore_backup(&payload, &dir.path().join("recovery")).unwrap();
        let recovered = read_backup(&recovery).unwrap();
        validate_backup(&recovered, "recovery".into()).unwrap();
        assert_eq!(before.data, recovered.data);
        drop(target);
        let mut target = Database::open(&path).unwrap();
        assert_eq!(capture(&target.connection).unwrap().data, payload.data);
        assert_eq!(target.get_ui_setting("mcp.token").unwrap().as_deref(), Some("destination-only"));
        assert_eq!(target.get_ui_setting("pomodoro.focus_minutes").unwrap().as_deref(), Some("40"));
        let stats = target.list_pomodoro_daily_stats("2026-08-10", "2026-08-10").unwrap();
        assert_eq!((stats[0].completed_count, stats[0].focus_minutes), (1, 25));
        assert_eq!(serde_json::to_value(target.get_holiday_calendar()).unwrap(), holiday_before);
        for table in ["task_reminder_snoozes", "task_reminder_sent"] {
            assert_eq!(target.connection.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get::<_, i64>(0)).unwrap(), 0);
        }
        target.restore_backup(&recovered, &dir.path().join("recovery")).unwrap();
        assert_eq!(capture(&target.connection).unwrap().data, before.data);
    }

    #[test]
    fn legacy_v1_backup_replaces_focus_history_with_empty_and_preserves_recovery_copy() {
        let dir = tempfile::tempdir().unwrap();
        let mut target = Database::in_memory().unwrap();
        populate(&target);
        let before = capture(&target.connection).unwrap();
        let mut legacy = capture(&Database::in_memory().unwrap().connection).unwrap();
        legacy.data.remove("pomodoro_sessions");
        legacy.data.remove("notes");
        legacy.data.remove("note_groups");
        let path = dir.path().join("legacy.dayweave-backup");
        write_backup(&path, &legacy, false).unwrap();
        let legacy = read_backup(&path).unwrap();
        validate_backup(&legacy, "legacy".into()).unwrap();
        let recovery = target.restore_backup(&legacy, dir.path()).unwrap();
        assert_eq!(read_backup(&recovery).unwrap().data, before.data);
        let restored = capture(&target.connection).unwrap();
        assert!(restored.data["pomodoro_sessions"].is_empty());
        assert!(restored.data["tasks"].is_empty());

        // Legacy 5-column tags rows, 17-column recurring_rules rows, 9-column task_subtasks rows, and 9-column notes rows still restore cleanly.
        let mut legacy_rules = before;
        legacy_rules.data.remove("note_groups");
        for row in legacy_rules.data.get_mut("tags").unwrap().iter_mut() {
            row.truncate(5);
        }
        legacy_rules.data.get_mut("notes").unwrap()[0].truncate(9);
        legacy_rules.data.get_mut("recurring_rules").unwrap()[0].truncate(17);
        for row in legacy_rules.data.get_mut("task_subtasks").unwrap().iter_mut() {
            row.truncate(9);
        }
        validate_backup(&legacy_rules, "legacy-rules".into()).unwrap();
        target.restore_backup(&legacy_rules, dir.path()).unwrap();
        assert!(target.list_tags().unwrap().iter().all(|t| t.parent_id.is_empty()));
        assert_eq!(target.get_note("note-1").unwrap().group_id, "");
        let archived = target.list_archived_recurring_rules().unwrap();
        assert_eq!(archived.len(), 1);
        assert_eq!(archived[0].interval, 1);
        assert!(archived[0].subtasks.is_empty());
        let restored_task = target.get_task("active").unwrap();
        assert!(restored_task.subtasks.iter().all(|s| !s.auto_completed_by_parent));
    }

    #[test]
    fn backup_rejects_invalid_sessions_unknown_tables_and_missing_required_tables() {
        let db = Database::in_memory().unwrap();
        populate(&db);
        let mut payload = capture(&db.connection).unwrap();
        payload.data.get_mut("pomodoro_sessions").unwrap()[0][7] = Cell::Integer(-1);
        assert!(validate_backup(&payload, "invalid-duration".into()).is_err());
        payload.data.remove("pomodoro_sessions");
        payload.data.insert("unknown".into(), vec![]);
        assert!(validate_backup(&payload, "unknown-table".into()).is_err());
        payload.data.remove("unknown");
        payload.data.remove("drafts");
        assert!(validate_backup(&payload, "missing-table".into()).is_err());
    }

    #[test]
    fn backup_rejects_invalid_version_content_and_relationships() {
        let db = Database::in_memory().unwrap();
        populate(&db);
        let mut payload = capture(&db.connection).unwrap();
        payload.version += 1;
        assert!(validate_backup(&payload, "newer".into()).is_err());
        payload.version = VERSION;
        let tasks = payload.data.get_mut("tasks").unwrap();
        let saved = std::mem::replace(&mut tasks[0][8], Cell::Text("600".into()));
        assert!(validate_backup(&payload, "type".into()).is_err());
        payload.data.get_mut("tasks").unwrap()[0][8] = saved;
        // Invalid tag hierarchy (color mismatch / orphan parent / 3rd level) is rejected
        let mut bad_tag_color = payload.data["tags"].clone();
        let sub_idx = bad_tag_color.iter().position(|r| r[0] == Cell::Text("work-sub".into())).unwrap();
        bad_tag_color[sub_idx][2] = Cell::Text("rose".into());
        let saved_tags = std::mem::replace(payload.data.get_mut("tags").unwrap(), bad_tag_color);
        assert!(validate_backup(&payload, "bad-tag-color".into()).is_err());
        let mut bad_tag_parent = saved_tags.clone();
        bad_tag_parent[sub_idx][5] = Cell::Text("missing-parent".into());
        *payload.data.get_mut("tags").unwrap() = bad_tag_parent;
        assert!(validate_backup(&payload, "bad-tag-parent".into()).is_err());
        *payload.data.get_mut("tags").unwrap() = saved_tags;
        payload.data.get_mut("tasks").unwrap().remove(0);
        assert!(validate_backup(&payload, "orphan".into()).is_err());
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("truncated.dayweave-backup");
        fs::write(&file, b"{\"format\":").unwrap();
        assert!(read_backup(&file).is_err());
    }

    #[test]
    fn restore_leaves_current_facts_when_recovery_or_transaction_fails() {
        let dir = tempfile::tempdir().unwrap();
        let blocked = dir.path().join("not-a-directory");
        fs::write(&blocked, b"keep me").unwrap();
        let mut target = Database::in_memory().unwrap();
        populate(&target);
        let before = capture(&target.connection).unwrap();
        let source = Database::in_memory().unwrap();
        let mut payload = capture(&source.connection).unwrap();
        assert!(target.restore_backup(&payload, &blocked).is_err());
        assert_eq!(capture(&target.connection).unwrap().data, before.data);
        assert_eq!(fs::read(&blocked).unwrap(), b"keep me");

        // Inject a database failure after different rows have already replaced current rows.
        payload.data.insert("task_subtasks".into(), vec![vec![Cell::Null]]);
        let recovery = dir.path().join("recovery");
        assert!(target.restore_backup(&payload, &recovery).is_err());
        assert_eq!(capture(&target.connection).unwrap().data, before.data);
        let saved = fs::read_dir(recovery).unwrap().next().unwrap().unwrap().path();
        assert_eq!(read_backup(&saved).unwrap().data, before.data);
    }

    #[test]
    fn backup_round_trip_preserves_weekly_last_workday_rule() {
        let dir = tempfile::tempdir().unwrap();
        let mut source = Database::open(dir.path().join("source.sqlite3")).unwrap();
        source
            .create_recurring_rule(super::super::RecurringRuleInput {
                title: "提交双周报".into(),
                note: String::new(),
                tag_id: "work".into(),
                priority: String::new(),
                frequency: "weekly_last_workday".into(),
                interval: 2,
                weekdays: vec![],
                month_day: None,
                mode: "flex".into(),
                start_min: None,
                duration: 30,
                starts_on: "2026-06-08".into(),
                ends_on: None,
                active: true,
                subtasks: vec![],
            })
            .unwrap();
        let file = dir.path().join("weekly-last-workday.dayweave-backup");
        source.export_backup(&file).unwrap();
        let payload = read_backup(&file).unwrap();
        let preview = validate_backup(&payload, "weekly-last-workday".into()).unwrap();
        assert_eq!(preview.recurring_rules, 1);

        let mut target = Database::open(dir.path().join("target.sqlite3")).unwrap();
        target.restore_backup(&payload, &dir.path().join("recovery")).unwrap();
        let rules = target.list_recurring_rules().unwrap();
        assert_eq!(rules.len(), 1);
        assert_eq!(rules[0].frequency, "weekly_last_workday");
        assert_eq!(rules[0].interval, 2);
        assert!(rules[0].weekdays.is_empty());
    }
}
