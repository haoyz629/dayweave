use std::collections::HashMap;
use std::fs;
use std::path::Path;

use chrono::{Datelike, Duration, NaiveDate, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::domain::{
    clamp_duration, clamp_start_min, now_rfc3339, shanghai_now, shanghai_today_str, validate_date,
    validate_tag_name, validate_title, Priority, RecurrenceFrequency, ScheduleMode, TagColor,
};
use crate::error::{AppError, AppResult};
use crate::holiday_calendar::{
    self, CalendarState, Downloaded, Snapshot as HolidaySnapshot, UpdateJob,
};

#[path = "database_backup.rs"]
pub(crate) mod backup;

#[path = "database_pomodoro.rs"]
mod database_pomodoro;
pub use database_pomodoro::{PomodoroDailyStatDto, PomodoroScope, PomodoroSession, PomodoroTargetStat};

#[path = "database_reminder.rs"]
mod database_reminder;

#[path = "database_subtasks.rs"]
mod database_subtasks;

#[path = "database_notes.rs"]
mod database_notes;
pub use database_notes::{NoteDto, NoteGroupDto, NoteInput};

const BASE_SCHEMA_VERSION: i64 = 2;
const SCHEMA_VERSION: i64 = 11;
const TRASH_RETENTION_DAYS: i64 = 30;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TrashKind {
    Task,
    Note,
}

pub struct Database {
    connection: Connection,
    holiday_calendar: CalendarState,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TagDto {
    pub id: String,
    pub name: String,
    pub color: String,
    #[serde(default)]
    pub parent_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SubtaskDto {
    pub id: String,
    pub text: String,
    pub done: bool,
    pub completed_at: Option<String>,
    pub schedule: Option<SubtaskSchedule>,
    #[serde(default)]
    pub auto_completed_by_parent: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SubtaskSchedule {
    pub date: String,
    pub start_min: i64,
    pub duration: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TaskDto {
    pub id: String,
    pub title: String,
    pub note: String,
    pub mode: String,
    pub tag_id: String,
    pub priority: String,
    pub done: bool,
    pub date: String,
    pub start_min: i64,
    pub duration: i64,
    pub date_start: String,
    pub date_end: String,
    pub subtasks: Vec<SubtaskDto>,
    pub cancelled_at: Option<String>,
    pub deleted_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoRestartTaskInput {
    pub task_id: String,
    pub expected_updated_at: String,
    pub mode: String,
    pub date: String,
    pub date_start: String,
    pub date_end: String,
    pub cancelled_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskInput {
    pub title: String,
    #[serde(default)]
    pub note: String,
    pub mode: String,
    #[serde(default)]
    pub tag_id: String,
    #[serde(default)]
    pub priority: String,
    #[serde(default)]
    pub done: bool,
    pub date: String,
    pub start_min: i64,
    pub duration: i64,
    pub date_start: String,
    pub date_end: String,
    #[serde(default)]
    pub subtasks: Vec<SubtaskInput>,
    pub changed_subtask_done_ids: Option<Vec<String>>,
    #[serde(default)]
    pub clear_conflicting_subtask_schedules: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskScheduleChange {
    pub task_id: String,
    pub expected_updated_at: String,
    pub schedule: TaskScheduleState,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskScheduleState {
    pub mode: String,
    pub done: bool,
    pub date: String,
    pub start_min: i64,
    pub date_start: String,
    pub date_end: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtaskInput {
    #[serde(default)]
    pub id: Option<String>,
    pub text: String,
    #[serde(default)]
    pub done: bool,
    #[serde(default)]
    pub auto_completed_by_parent: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DraftDto {
    pub id: String,
    pub title: String,
    pub note: String,
    pub mode: String,
    pub tag_id: String,
    pub priority: String,
    pub duration: i64,
    pub start_min: i64,
    pub date_start: String,
    pub date_end: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftInput {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub note: String,
    #[serde(default = "default_mode")]
    pub mode: String,
    #[serde(default)]
    pub tag_id: String,
    #[serde(default)]
    pub priority: String,
    #[serde(default = "default_duration")]
    pub duration: i64,
    #[serde(default = "default_start_min")]
    pub start_min: i64,
    #[serde(default)]
    pub date_start: String,
    #[serde(default)]
    pub date_end: String,
}

fn default_mode() -> String {
    "pool".into()
}
fn default_duration() -> i64 {
    60
}
fn default_start_min() -> i64 {
    17 * 60
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecurringSubtaskTemplateDto {
    pub id: String,
    pub text: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecurringSubtaskInput {
    #[serde(default)]
    pub id: Option<String>,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecurringOccurrenceSubtaskDto {
    pub id: String,
    pub text: String,
    pub done: bool,
    #[serde(default)]
    pub completed_at: Option<String>,
    #[serde(default)]
    pub auto_completed_by_parent: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecurringRuleDto {
    pub id: String,
    pub title: String,
    pub note: String,
    pub tag_id: String,
    pub priority: String,
    pub frequency: String,
    #[serde(default = "default_interval")]
    pub interval: u32,
    pub weekdays: Vec<u32>,
    pub month_day: Option<u32>,
    pub mode: String,
    pub start_min: Option<i64>,
    pub duration: i64,
    pub starts_on: String,
    pub ends_on: Option<String>,
    pub active: bool,
    #[serde(default)]
    pub subtasks: Vec<RecurringSubtaskTemplateDto>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecurringRuleInput {
    pub title: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub tag_id: String,
    #[serde(default)]
    pub priority: String,
    pub frequency: String,
    #[serde(default = "default_interval")]
    pub interval: u32,
    #[serde(default)]
    pub weekdays: Vec<u32>,
    #[serde(default)]
    pub month_day: Option<u32>,
    #[serde(default = "default_recurring_mode")]
    pub mode: String,
    #[serde(default)]
    pub start_min: Option<i64>,
    #[serde(default = "default_duration")]
    pub duration: i64,
    pub starts_on: String,
    #[serde(default)]
    pub ends_on: Option<String>,
    #[serde(default = "default_true")]
    pub active: bool,
    #[serde(default)]
    pub subtasks: Vec<RecurringSubtaskInput>,
}

fn default_recurring_mode() -> String {
    "timeline".into()
}
fn default_interval() -> u32 {
    1
}
fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecurringOccurrenceDto {
    pub id: String,
    pub rule_id: String,
    pub occurrence_date: String,
    pub title: String,
    pub note: String,
    #[serde(default)]
    pub note_overridden: bool,
    pub tag_id: String,
    pub priority: String,
    pub mode: String,
    pub start_min: Option<i64>,
    pub duration: i64,
    pub done: bool,
    pub skipped: bool,
    #[serde(default)]
    pub subtasks: Vec<RecurringOccurrenceSubtaskDto>,
}

#[derive(Clone, Serialize, Deserialize)]
struct RecurringOccurrenceRecord {
    occurrence: RecurringOccurrenceDto,
    override_start_min: Option<i64>,
    override_duration: Option<i64>,
    #[serde(default)]
    override_note: Option<String>,
}

impl RecurringOccurrenceRecord {
    fn resolve(self) -> RecurringOccurrenceDto {
        self.resolve_with_rule(None)
    }

    fn resolve_with_rule(mut self, rule: Option<&RecurringRuleDto>) -> RecurringOccurrenceDto {
        self.occurrence.start_min = self.override_start_min.or(self.occurrence.start_min);
        self.occurrence.duration = self.override_duration.unwrap_or(self.occurrence.duration);
        if let Some(note) = self.override_note {
            self.occurrence.note = note;
            self.occurrence.note_overridden = true;
        } else {
            if !self.occurrence.done && !self.occurrence.skipped {
                if let Some(active_rule) = rule.filter(|r| r.active) {
                    self.occurrence.note = active_rule.note.clone();
                }
            }
            self.occurrence.note_overridden = false;
        }
        self.occurrence
    }
}

impl RecurringOccurrenceDto {
    fn from_rule(rule: &RecurringRuleDto, date: &str) -> Self {
        Self {
            id: format!("ro:{}:{date}", rule.id),
            rule_id: rule.id.clone(),
            occurrence_date: date.into(),
            title: rule.title.clone(),
            note: rule.note.clone(),
            note_overridden: false,
            tag_id: rule.tag_id.clone(),
            priority: rule.priority.clone(),
            mode: rule.mode.clone(),
            start_min: rule.start_min,
            duration: rule.duration,
            done: false,
            skipped: false,
            subtasks: rule
                .subtasks
                .iter()
                .map(|sub| RecurringOccurrenceSubtaskDto {
                    id: sub.id.clone(),
                    text: sub.text.clone(),
                    done: false,
                    completed_at: None,
                    auto_completed_by_parent: false,
                })
                .collect(),
        }
    }
}

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecurringOccurrenceStateInput {
    pub rule_id: String,
    pub occurrence_date: String,
    #[serde(default)]
    pub done: Option<bool>,
    #[serde(default)]
    pub skipped: Option<bool>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub override_start_min: Option<Option<i64>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub override_duration: Option<Option<i64>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub override_note: Option<Option<String>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RescheduleRecurringOccurrenceInput {
    pub rule_id: String,
    pub occurrence_date: String,
    pub start_min: i64,
    pub duration: i64,
    pub scope: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RescheduleRecurringResultDto {
    pub scope: String,
    pub recurring_rules: Vec<RecurringRuleDto>,
    pub occurrence: RecurringOccurrenceDto,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PostponeRecurringOccurrenceInput {
    pub rule_id: String,
    pub occurrence_date: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoPostponeRecurringOccurrenceInput {
    pub rule_id: String,
    pub occurrence_date: String,
    pub task_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PostponeRecurringResultDto {
    pub status: String,
    pub target_date: String,
    pub message: Option<String>,
    pub occurrence: Option<RecurringOccurrenceDto>,
    pub created_task: Option<TaskDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSnapshotDto {
    pub tags: Vec<TagDto>,
    pub tasks: Vec<TaskDto>,
    pub trash: Vec<TaskDto>,
    pub drafts: Vec<DraftDto>,
    pub note_groups: Vec<NoteGroupDto>,
    pub notes: Vec<NoteDto>,
    pub trashed_notes: Vec<NoteDto>,
    pub recurring_rules: Vec<RecurringRuleDto>,
    pub archived_recurring_rules: Vec<RecurringRuleDto>,
    pub settings: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TaskBlockNotificationDto {
    pub block_id: String,
    pub task_id: String,
    pub task_title: String,
    pub task_notes: Option<String>,
    pub task_priority: Option<String>,
    pub task_tags: Vec<String>,
    pub starts_at: String,
    pub ends_at: String,
    pub event_at: String,
    pub is_end: bool,
    pub schedule_revision: Option<String>,
    #[serde(default)]
    pub sync_notice: Option<String>,
}

const BASE_SCHEMA_SQL: &str = r#"
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS tags (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        color TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        parent_id TEXT NOT NULL DEFAULT ''
    );

    CREATE INDEX IF NOT EXISTS idx_tags_parent ON tags(parent_id, sort_order, created_at);

    CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        mode TEXT NOT NULL,
        tag_id TEXT NOT NULL DEFAULT '',
        priority TEXT NOT NULL DEFAULT '',
        done INTEGER NOT NULL DEFAULT 0,
        date TEXT NOT NULL,
        start_min INTEGER NOT NULL DEFAULT 1020,
        duration INTEGER NOT NULL DEFAULT 60,
        date_start TEXT NOT NULL,
        date_end TEXT NOT NULL,
        deleted_at TEXT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_tasks_mode_date ON tasks(mode, date) WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_tasks_deleted ON tasks(deleted_at) WHERE deleted_at IS NOT NULL;

    CREATE TABLE IF NOT EXISTS task_subtasks (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        text TEXT NOT NULL,
        done INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_subtasks_task ON task_subtasks(task_id, sort_order);

    CREATE TABLE IF NOT EXISTS drafts (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        mode TEXT NOT NULL DEFAULT 'pool',
        tag_id TEXT NOT NULL DEFAULT '',
        priority TEXT NOT NULL DEFAULT 'P2',
        duration INTEGER NOT NULL DEFAULT 60,
        start_min INTEGER NOT NULL DEFAULT 1020,
        date_start TEXT NOT NULL,
        date_end TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS recurring_rules (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        tag_id TEXT NOT NULL DEFAULT '',
        priority TEXT NOT NULL DEFAULT '',
        frequency TEXT NOT NULL,
        weekdays_json TEXT NOT NULL DEFAULT '[]',
        month_day INTEGER NULL,
        mode TEXT NOT NULL DEFAULT 'timeline',
        start_min INTEGER NULL,
        duration INTEGER NOT NULL DEFAULT 60,
        starts_on TEXT NOT NULL,
        ends_on TEXT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        archived INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ui_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
"#;

const OCCURRENCE_SCHEMA_SQL: &str = r#"
    CREATE TABLE IF NOT EXISTS recurring_occurrences (
        id TEXT PRIMARY KEY,
        rule_id TEXT NOT NULL REFERENCES recurring_rules(id) ON DELETE RESTRICT,
        occurrence_date TEXT NOT NULL,
        record_json TEXT NOT NULL,
        UNIQUE(rule_id, occurrence_date)
    );

    CREATE INDEX IF NOT EXISTS idx_recurring_occ_date ON recurring_occurrences(occurrence_date);
"#;

fn migrate_recurring_snapshots(tx: &rusqlite::Transaction<'_>) -> AppResult<()> {
    // Both layouts shipped as v2. Do not rewrite snapshots already stored by the newer layout.
    let has_archive: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('recurring_rules') WHERE name = 'archived')",
        [], |r| r.get(0),
    )?;
    if !has_archive {
        tx.execute_batch("ALTER TABLE recurring_rules ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;")?;
    }
    let has_snapshot: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('recurring_occurrences') WHERE name = 'record_json')",
        [], |r| r.get(0),
    )?;
    if !has_snapshot {
        tx.execute_batch(
            "ALTER TABLE recurring_occurrences RENAME TO recurring_occurrences_v2;
             DROP INDEX IF EXISTS idx_recurring_occ_date;",
        )?;
        tx.execute_batch(OCCURRENCE_SCHEMA_SQL)?;
        // v2 only stored the per-date flags and overrides; the rule supplies the remaining fields.
        // The LEFT JOIN and foreign key make orphaned history fail the migration rather than disappear.
        tx.execute_batch(r#"
            INSERT INTO recurring_occurrences (id, rule_id, occurrence_date, record_json)
            SELECT o.id, o.rule_id, o.occurrence_date, json_object(
                'occurrence', json_object(
                    'id', o.id, 'ruleId', o.rule_id, 'occurrenceDate', o.occurrence_date,
                    'title', r.title, 'note', r.note, 'tagId', r.tag_id, 'priority', r.priority,
                    'mode', r.mode, 'startMin', r.start_min, 'duration', r.duration,
                    'done', json(CASE WHEN o.done != 0 THEN 'true' ELSE 'false' END),
                    'skipped', json(CASE WHEN o.skipped != 0 THEN 'true' ELSE 'false' END)
                ),
                'override_start_min', o.override_start_min,
                'override_duration', o.override_duration
            )
            FROM recurring_occurrences_v2 o LEFT JOIN recurring_rules r ON r.id = o.rule_id;
            DROP TABLE recurring_occurrences_v2;
        "#)?;
    }
    Ok(())
}

fn migrate_task_cancellation(conn: &Connection) -> AppResult<()> {
    let has_cancelled: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('tasks') WHERE name = 'cancelled_at')",
        [],
        |r| r.get(0),
    )?;
    if !has_cancelled {
        conn.execute_batch("ALTER TABLE tasks ADD COLUMN cancelled_at TEXT NULL;")?;
    }
    Ok(())
}

pub(crate) fn migrate_tag_hierarchy(conn: &Connection) -> AppResult<()> {
    let has_parent: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('tags') WHERE name = 'parent_id')",
        [],
        |r| r.get(0),
    )?;
    if !has_parent {
        conn.execute_batch("ALTER TABLE tags ADD COLUMN parent_id TEXT NOT NULL DEFAULT '';")?;
    }
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_tags_parent ON tags(parent_id, sort_order, created_at);",
    )?;
    Ok(())
}

fn migrate_recurring_enhancements(conn: &Connection) -> AppResult<()> {
    let has_interval: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('recurring_rules') WHERE name = 'interval_count')",
        [],
        |r| r.get(0),
    )?;
    if !has_interval {
        conn.execute_batch(
            "ALTER TABLE recurring_rules ADD COLUMN interval_count INTEGER NOT NULL DEFAULT 1;",
        )?;
    }
    let has_subtasks: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('recurring_rules') WHERE name = 'subtasks_json')",
        [],
        |r| r.get(0),
    )?;
    if !has_subtasks {
        conn.execute_batch(
            "ALTER TABLE recurring_rules ADD COLUMN subtasks_json TEXT NOT NULL DEFAULT '[]';",
        )?;
    }
    Ok(())
}

fn backup_legacy_database_if_needed(path: &Path) -> AppResult<()> {
    if !path.exists() {
        return Ok(());
    }
    let needs_reset = {
        let conn = Connection::open(path)?;
        let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if version >= BASE_SCHEMA_VERSION {
            false
        } else {
            let table_count: i64 = conn.query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
                [],
                |r| r.get(0),
            )?;
            table_count > 0
        }
    };
    if !needs_reset {
        return Ok(());
    }
    let parent = path
        .parent()
        .ok_or_else(|| AppError::Domain("无法定位数据库父目录".into()))?;
    let mut backup = parent.join("dayweave.v1.bak.sqlite3");
    if backup.exists() {
        let stamp = shanghai_now().format("%Y%m%d%H%M%S");
        backup = parent.join(format!("dayweave.v1.bak.{stamp}.sqlite3"));
    }
    fs::rename(path, &backup).map_err(|e| AppError::Domain(format!("备份旧版数据库失败：{e}")))?;
    // Clean up stale WAL/SHM sidecars so fresh v2 starts cleanly
    for suffix in ["-wal", "-shm"] {
        let sidecar = Path::new(&format!("{}{}", path.to_string_lossy(), suffix)).to_path_buf();
        let _ = fs::remove_file(sidecar);
    }
    Ok(())
}

impl Database {
    pub fn open(path: impl AsRef<Path>) -> AppResult<Self> {
        let path = path.as_ref();
        backup_legacy_database_if_needed(path)?;
        let connection = Connection::open(path)?;
        connection.execute_batch("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;")?;
        Self::init(connection)
    }

    pub fn in_memory() -> AppResult<Self> {
        let connection = Connection::open_in_memory()?;
        connection.execute_batch("PRAGMA foreign_keys = ON;")?;
        Self::init(connection)
    }

    fn init(mut connection: Connection) -> AppResult<Self> {
        let tx = connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let version: i64 = tx.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if version > SCHEMA_VERSION {
            return Err(AppError::Schema("数据库由更新版本的 Dayweave 创建，请使用更新的程序".into()));
        }
        if version < BASE_SCHEMA_VERSION {
            tx.execute_batch(BASE_SCHEMA_SQL)?;
            tx.execute_batch(OCCURRENCE_SCHEMA_SQL)?;
            tx.execute_batch(holiday_calendar::MIGRATION)?;
            Self::seed_defaults(&tx)?;
        } else if version < 3 {
            migrate_recurring_snapshots(&tx)?;
        }
        if version < 4 {
            tx.execute_batch(database_subtasks::MIGRATION)?;
        }
        if version < 5 {
            tx.execute_batch(database_pomodoro::MIGRATION)?;
        }
        if version < 6 {
            migrate_recurring_enhancements(&tx)?;
        }
        if version < 7 {
            migrate_task_cancellation(&tx)?;
        }
        if version < 8 {
            tx.execute_batch(database_notes::MIGRATION)?;
        }
        if version < 9 {
            database_subtasks::migrate_auto_completion(&tx)?;
        }
        if version < 10 {
            database_notes::migrate_note_groups(&tx)?;
        }
        if version < 11 {
            migrate_tag_hierarchy(&tx)?;
        }
        tx.execute_batch(database_reminder::MIGRATION)?;
        backup::sync::init(&tx)?;
        if version < SCHEMA_VERSION {
            tx.pragma_update(None, "user_version", SCHEMA_VERSION)?;
        }
        let holiday_calendar = CalendarState::load(&tx)?;
        tx.commit()?;
        Ok(Self {
            connection,
            holiday_calendar,
        })
    }

    fn seed_defaults(connection: &Connection) -> AppResult<()> {
        let tag_count: i64 = connection.query_row("SELECT COUNT(*) FROM tags", [], |r| r.get(0))?;
        if tag_count == 0 {
            let now = now_rfc3339();
            let defaults = [
                ("work", "工作", "blue", 0),
                ("focus", "专注项目", "indigo", 1),
                ("study", "学习", "emerald", 2),
                ("life", "生活健康", "amber", 3),
                ("urgent", "重要跟进", "rose", 4),
            ];
            for (id, name, color, sort_order) in defaults {
                connection.execute(
                    "INSERT INTO tags (id, name, color, sort_order, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![id, name, color, sort_order, now],
                )?;
            }
        }
        let default_settings = [
            ("ui.theme_mode", "light"),
            ("ui.theme_style", "skylight"),
            ("ui.show_lunar", "true"),
            ("ui.snap_step", "15"),
            ("ui.default_duration", "0"),
            ("ui.enable_drag_create", "true"),
            ("ui.auto_draft", "true"),
            ("ui.reminder.enabled", "true"),
            ("ui.reminder.task_lead", "5"),
            ("ui.desktop.close_to_tray", "true"),
            ("mcp.enabled", "false"),
            ("mcp.port", "38471"),
        ];
        for (key, value) in default_settings {
            connection.execute(
                "INSERT OR IGNORE INTO ui_settings (key, value) VALUES (?1, ?2)",
                params![key, value],
            )?;
        }
        Ok(())
    }

    // ---- Holiday Calendar ----

    pub fn get_holiday_calendar(&self) -> HolidaySnapshot {
        self.holiday_calendar.snapshot.clone()
    }

    pub fn begin_holiday_update(
        &mut self,
        years: Vec<i32>,
        force: bool,
    ) -> AppResult<Option<UpdateJob>> {
        self.holiday_calendar
            .begin(&self.connection, years, force, Utc::now())
    }

    pub fn finish_holiday_update(&mut self, result: AppResult<Downloaded>) -> HolidaySnapshot {
        self.holiday_calendar
            .finish(&mut self.connection, result, Utc::now())
    }

    // ---- UI Settings ----

    pub fn get_ui_setting(&self, key: &str) -> AppResult<Option<String>> {
        self.connection
            .query_row("SELECT value FROM ui_settings WHERE key = ?1", [key], |r| {
                r.get(0)
            })
            .optional()
            .map_err(AppError::from)
    }

    pub fn set_ui_setting(&mut self, key: &str, value: &str) -> AppResult<()> {
        if key.trim().is_empty() {
            return Err(AppError::Schema("设置键不能为空".into()));
        }
        self.connection.execute(
            "INSERT INTO ui_settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    pub fn list_ui_settings(&self) -> AppResult<HashMap<String, String>> {
        let mut stmt = self
            .connection
            .prepare("SELECT key, value FROM ui_settings WHERE key NOT GLOB 'mcp.*'")?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<Result<HashMap<_, _>, _>>()?;
        Ok(rows)
    }

    // ---- Workspace Snapshot ----

    pub fn get_workspace_snapshot(&self) -> AppResult<WorkspaceSnapshotDto> {
        let mut subtasks = self.load_subtasks_map()?;
        Ok(WorkspaceSnapshotDto {
            tags: self.list_tags()?,
            tasks: self.list_tasks_with_subtasks(false, &mut subtasks)?,
            trash: self.list_tasks_with_subtasks(true, &mut subtasks)?,
            drafts: self.list_drafts()?,
            note_groups: self.list_note_groups()?,
            notes: self.list_notes(false)?,
            trashed_notes: self.list_notes(true)?,
            recurring_rules: self.list_recurring_rules()?,
            archived_recurring_rules: self.list_archived_recurring_rules()?,
            settings: self.list_ui_settings()?,
        })
    }

    // ---- Tags ----

    pub fn list_tags(&self) -> AppResult<Vec<TagDto>> {
        let mut stmt = self.connection.prepare(
            "SELECT id, name, color, parent_id FROM tags ORDER BY sort_order ASC, created_at ASC",
        )?;
        let rows = stmt
            .query_map([], |r| {
                Ok(TagDto {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    color: r.get(2)?,
                    parent_id: r.get(3)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn create_tag(
        &mut self,
        name: &str,
        color: &str,
        parent_id: Option<&str>,
    ) -> AppResult<TagDto> {
        Self::insert_tag(&self.connection, name, color, parent_id)
    }

    pub fn create_tag_pair(
        &mut self,
        parent_name: &str,
        name: &str,
        color: &str,
    ) -> AppResult<(TagDto, TagDto)> {
        let tx = self.connection.transaction()?;
        let parent = Self::insert_tag(&tx, parent_name, color, None)?;
        let child = Self::insert_tag(&tx, name, color, Some(&parent.id))?;
        tx.commit()?;
        Ok((parent, child))
    }

    fn insert_tag(
        connection: &Connection,
        name: &str,
        color: &str,
        parent_id: Option<&str>,
    ) -> AppResult<TagDto> {
        let clean_name = validate_tag_name(name)?;
        let exists: bool = connection
            .query_row(
                "SELECT 1 FROM tags WHERE LOWER(name) = LOWER(?1)",
                [&clean_name],
                |_| Ok(true),
            )
            .optional()?
            .unwrap_or(false);
        if exists {
            return Err(AppError::Domain(format!("标签「{clean_name}」已存在")));
        }

        let clean_parent = parent_id.map(str::trim).unwrap_or("");
        let resolved_color = if !clean_parent.is_empty() {
            let parent_row: Option<(String, String)> = connection
                .query_row(
                    "SELECT parent_id, color FROM tags WHERE id = ?1",
                    [clean_parent],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let Some((parent_parent_id, parent_color)) = parent_row else {
                return Err(AppError::NotFound("找不到指定的父标签".into()));
            };
            if !parent_parent_id.is_empty() {
                return Err(AppError::Domain("二级标签下不能再创建子标签".into()));
            }
            parent_color
        } else {
            TagColor::parse(color)?.as_str().to_string()
        };

        let next_order: i64 = connection.query_row(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM tags",
            [],
            |r| r.get(0),
        )?;
        let id = format!("tg-{}", Uuid::new_v4());
        connection.execute(
            "INSERT INTO tags (id, name, color, sort_order, created_at, parent_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, clean_name, resolved_color, next_order, now_rfc3339(), clean_parent],
        )?;
        Ok(TagDto {
            id,
            name: clean_name,
            color: resolved_color,
            parent_id: clean_parent.to_string(),
        })
    }

    pub fn update_tag(
        &mut self,
        tag_id: &str,
        name: &str,
        color: &str,
        parent_id: Option<&str>,
    ) -> AppResult<TagDto> {
        let clean_name = validate_tag_name(name)?;
        let existing_parent: Option<String> = self
            .connection
            .query_row("SELECT parent_id FROM tags WHERE id = ?1", [tag_id], |r| {
                r.get(0)
            })
            .optional()?;
        let Some(existing_parent_id) = existing_parent else {
            return Err(AppError::NotFound("找不到指定标签".into()));
        };
        let conflict: bool = self
            .connection
            .query_row(
                "SELECT 1 FROM tags WHERE LOWER(name) = LOWER(?1) AND id != ?2",
                params![clean_name, tag_id],
                |_| Ok(true),
            )
            .optional()?
            .unwrap_or(false);
        if conflict {
            return Err(AppError::Domain(format!("标签「{clean_name}」已存在")));
        }

        let final_parent_id = match parent_id {
            Some(raw) => raw.trim().to_string(),
            None => existing_parent_id,
        };

        if final_parent_id == tag_id {
            return Err(AppError::Domain("标签不能将自身设为父标签".into()));
        }

        let resolved_color = if !final_parent_id.is_empty() {
            let has_children: bool = self.connection.query_row(
                "SELECT EXISTS(SELECT 1 FROM tags WHERE parent_id = ?1)",
                [tag_id],
                |r| r.get(0),
            )?;
            if has_children {
                return Err(AppError::Domain(
                    "该标签下已有二级标签，无法转为二级标签".into(),
                ));
            }
            let parent_row: Option<(String, String)> = self
                .connection
                .query_row(
                    "SELECT parent_id, color FROM tags WHERE id = ?1",
                    [&final_parent_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let Some((parent_parent_id, parent_color)) = parent_row else {
                return Err(AppError::NotFound("找不到指定的父标签".into()));
            };
            if !parent_parent_id.is_empty() {
                return Err(AppError::Domain("不能将标签移动到二级标签下".into()));
            }
            parent_color
        } else {
            TagColor::parse(color)?.as_str().to_string()
        };

        let tx = self.connection.transaction()?;
        tx.execute(
            "UPDATE tags SET name = ?1, color = ?2, parent_id = ?3 WHERE id = ?4",
            params![clean_name, resolved_color, final_parent_id, tag_id],
        )?;
        if final_parent_id.is_empty() {
            tx.execute(
                "UPDATE tags SET color = ?1 WHERE parent_id = ?2",
                params![resolved_color, tag_id],
            )?;
        }
        tx.commit()?;
        Ok(TagDto {
            id: tag_id.to_string(),
            name: clean_name,
            color: resolved_color,
            parent_id: final_parent_id,
        })
    }

    pub fn delete_tag(&mut self, tag_id: &str) -> AppResult<()> {
        let tx = self.connection.transaction()?;
        let parent_id: Option<String> = tx
            .query_row("SELECT parent_id FROM tags WHERE id = ?1", [tag_id], |r| {
                r.get(0)
            })
            .optional()?;
        let Some(parent_id) = parent_id else {
            return Err(AppError::NotFound("找不到指定标签".into()));
        };

        let total_count: i64 =
            tx.query_row("SELECT COUNT(*) FROM tags", [], |r| r.get(0))?;

        if !parent_id.is_empty() {
            if total_count <= 1 {
                return Err(AppError::Domain("至少保留 1 个任务标签".into()));
            }
            let parent_exists: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM tags WHERE id = ?1)",
                [&parent_id],
                |r| r.get(0),
            )?;
            let fallback_tag_id = if parent_exists {
                parent_id.as_str()
            } else {
                ""
            };
            tx.execute("DELETE FROM tags WHERE id = ?1", [tag_id])?;
            tx.execute(
                "UPDATE tasks SET tag_id = ?1 WHERE tag_id = ?2",
                params![fallback_tag_id, tag_id],
            )?;
            tx.execute(
                "UPDATE drafts SET tag_id = ?1 WHERE tag_id = ?2",
                params![fallback_tag_id, tag_id],
            )?;
            tx.execute(
                "UPDATE notes SET tag_id = ?1 WHERE tag_id = ?2",
                params![fallback_tag_id, tag_id],
            )?;
            tx.execute(
                "UPDATE recurring_rules SET tag_id = ?1 WHERE tag_id = ?2",
                params![fallback_tag_id, tag_id],
            )?;
        } else {
            let child_ids: Vec<String> = {
                let mut stmt = tx.prepare("SELECT id FROM tags WHERE parent_id = ?1")?;
                let rows = stmt
                    .query_map([tag_id], |r| r.get::<_, String>(0))?
                    .collect::<Result<Vec<_>, _>>()?;
                rows
            };
            let remove_count = 1 + child_ids.len() as i64;
            if total_count <= remove_count {
                return Err(AppError::Domain("至少保留 1 个任务标签".into()));
            }
            tx.execute("DELETE FROM tags WHERE parent_id = ?1", [tag_id])?;
            tx.execute("DELETE FROM tags WHERE id = ?1", [tag_id])?;
            for removed_id in std::iter::once(tag_id).chain(child_ids.iter().map(String::as_str)) {
                tx.execute("UPDATE tasks SET tag_id = '' WHERE tag_id = ?1", [removed_id])?;
                tx.execute("UPDATE drafts SET tag_id = '' WHERE tag_id = ?1", [removed_id])?;
                tx.execute("UPDATE notes SET tag_id = '' WHERE tag_id = ?1", [removed_id])?;
                tx.execute(
                    "UPDATE recurring_rules SET tag_id = '' WHERE tag_id = ?1",
                    [removed_id],
                )?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    // ---- Tasks & Subtasks ----


    pub fn list_tasks(&self, deleted_only: bool) -> AppResult<Vec<TaskDto>> {
        self.list_tasks_with_subtasks(deleted_only, &mut self.load_subtasks_map()?)
    }

    fn list_tasks_with_subtasks(
        &self,
        deleted_only: bool,
        subtasks_map: &mut HashMap<String, Vec<SubtaskDto>>,
    ) -> AppResult<Vec<TaskDto>> {
        let sql = if deleted_only {
            "SELECT id, title, note, mode, tag_id, priority, done, date, start_min, duration, date_start, date_end, cancelled_at, deleted_at, created_at, updated_at
             FROM tasks WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC"
        } else {
            "SELECT id, title, note, mode, tag_id, priority, done, date, start_min, duration, date_start, date_end, cancelled_at, deleted_at, created_at, updated_at
             FROM tasks WHERE deleted_at IS NULL ORDER BY created_at DESC"
        };
        let mut stmt = self.connection.prepare(sql)?;
        let rows = stmt
            .query_map([], |r| {
                let id: String = r.get(0)?;
                Ok(TaskDto {
                    subtasks: subtasks_map.remove(&id).unwrap_or_default(),
                    id,
                    title: r.get(1)?,
                    note: r.get(2)?,
                    mode: r.get(3)?,
                    tag_id: r.get(4)?,
                    priority: r.get(5)?,
                    done: r.get::<_, i64>(6)? != 0,
                    date: r.get(7)?,
                    start_min: r.get(8)?,
                    duration: r.get(9)?,
                    date_start: r.get(10)?,
                    date_end: r.get(11)?,
                    cancelled_at: r.get(12)?,
                    deleted_at: r.get(13)?,
                    created_at: r.get(14)?,
                    updated_at: r.get(15)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn get_task(&self, task_id: &str) -> AppResult<TaskDto> {
        Self::read_task(&self.connection, task_id)
    }

    fn read_task(connection: &Connection, task_id: &str) -> AppResult<TaskDto> {
        let subtasks = Self::load_task_subtasks(connection, task_id)?;
        connection
            .query_row(
                "SELECT id, title, note, mode, tag_id, priority, done, date, start_min, duration, date_start, date_end, cancelled_at, deleted_at, created_at, updated_at
                 FROM tasks WHERE id = ?1",
                [task_id],
                |r| {
                    Ok(TaskDto {
                        id: r.get(0)?,
                        title: r.get(1)?,
                        note: r.get(2)?,
                        mode: r.get(3)?,
                        tag_id: r.get(4)?,
                        priority: r.get(5)?,
                        done: r.get::<_, i64>(6)? != 0,
                        date: r.get(7)?,
                        start_min: r.get(8)?,
                        duration: r.get(9)?,
                        date_start: r.get(10)?,
                        date_end: r.get(11)?,
                        subtasks: subtasks.clone(),
                        cancelled_at: r.get(12)?,
                        deleted_at: r.get(13)?,
                        created_at: r.get(14)?,
                        updated_at: r.get(15)?,
                    })
                },
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("找不到指定任务".into()))
    }

    fn normalize_task_input(input: TaskInput) -> AppResult<(String, String, ScheduleMode, String, Priority, bool, String, i64, i64, String, String, Vec<SubtaskInput>)> {
        let title = validate_title(&input.title)?;
        let mode = ScheduleMode::parse(&input.mode)?;
        let priority = Priority::parse(&input.priority)?;
        let _ = validate_date(&input.date, "任务日期")?;
        let (date_start, date_end) = if mode == ScheduleMode::Flex {
            let d_start = validate_date(&input.date_start, "开始日期")?;
            let d_end = validate_date(&input.date_end, "结束日期")?;
            if d_end < d_start {
                (input.date_start.clone(), input.date_start)
            } else {
                (input.date_start, input.date_end)
            }
        } else {
            (input.date.clone(), input.date.clone())
        };
        let start_min = clamp_start_min(input.start_min);
        let duration = clamp_duration(input.duration);
        Ok((
            title,
            input.note,
            mode,
            input.tag_id,
            priority,
            input.done,
            input.date,
            start_min,
            duration,
            date_start,
            date_end,
            input.subtasks,
        ))
    }

    fn insert_task_in_tx(
        tx: &rusqlite::Transaction<'_>,
        input: TaskInput,
        from_draft_id: Option<&str>,
        now: &str,
    ) -> AppResult<TaskDto> {
        let (title, note, mode, tag_id, priority, done, date, start_min, duration, date_start, date_end, subtasks) =
            Self::normalize_task_input(input)?;
        let id = format!("t-{}", Uuid::new_v4());
        tx.execute(
            "INSERT INTO tasks (id, title, note, mode, tag_id, priority, done, date, start_min, duration, date_start, date_end, deleted_at, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, NULL, ?13, ?14)",
            params![
                id,
                title,
                note,
                mode.as_str(),
                tag_id,
                priority.as_str(),
                i64::from(done),
                date,
                start_min,
                duration,
                date_start,
                date_end,
                now,
                now,
            ],
        )?;
        Self::sync_subtasks(tx, &id, subtasks, None, false, None, now)?;
        if let Some(draft_id) = from_draft_id {
            if tx.execute("DELETE FROM drafts WHERE id = ?1", [draft_id])? == 0 {
                return Err(AppError::NotFound("找不到待转换的草稿".into()));
            }
        }
        Self::read_task(tx, &id)
    }

    fn update_task_in_tx(
        tx: &rusqlite::Transaction<'_>,
        task_id: &str,
        mut input: TaskInput,
        now: &str,
    ) -> AppResult<TaskDto> {
        let changed_done = input.changed_subtask_done_ids.take();
        let clear_conflicts = input.clear_conflicting_subtask_schedules;
        let (title, note, mode, tag_id, priority, done, date, start_min, duration, date_start, date_end, subtasks) =
            Self::normalize_task_input(input)?;
        let existing = Self::read_task(tx, task_id)?;
        if existing.deleted_at.is_some() {
            return Err(AppError::NotFound("找不到可编辑的任务".into()));
        }
        if existing.cancelled_at.is_some() {
            return Err(AppError::Domain("已取消的任务不可编辑，请先重启任务".into()));
        }
        let parent_done_transition = (existing.done != done).then_some(done);
        let changed = tx.execute(
            "UPDATE tasks
             SET title = ?2, note = ?3, mode = ?4, tag_id = ?5, priority = ?6, done = ?7,
                 date = ?8, start_min = ?9, duration = ?10, date_start = ?11, date_end = ?12, updated_at = ?13
             WHERE id = ?1 AND deleted_at IS NULL AND cancelled_at IS NULL",
            params![
                task_id,
                title,
                note,
                mode.as_str(),
                tag_id,
                priority.as_str(),
                i64::from(done),
                date,
                start_min,
                duration,
                date_start,
                date_end,
                now,
            ],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound("找不到可编辑的任务".into()));
        }
        Self::sync_subtasks(
            tx,
            task_id,
            subtasks,
            changed_done.as_deref(),
            clear_conflicts,
            parent_done_transition,
            now,
        )?;
        Self::read_task(tx, task_id)
    }

    pub fn task_cancel_block_reason(task: &TaskDto) -> Option<&'static str> {
        if task.deleted_at.is_some() {
            return Some("找不到指定任务");
        }
        if task.cancelled_at.is_some() {
            return Some("该任务已取消");
        }
        if task.done {
            return Some("已完成任务不可取消，请先取消勾选完成");
        }
        let has_done_sub = task.subtasks.iter().any(|s| s.done);
        let has_scheduled_sub = task.subtasks.iter().any(|s| s.schedule.is_some());
        match (has_done_sub, has_scheduled_sub) {
            (true, true) => Some("请先取消子任务的完成状态与时间安排"),
            (true, false) => Some("请先取消子任务的完成状态"),
            (false, true) => Some("请先取消子任务的时间安排"),
            (false, false) => None,
        }
    }

    pub fn cancel_task(&mut self, task_id: &str) -> AppResult<TaskDto> {
        let now = now_rfc3339();
        let tx = self.connection.transaction()?;
        let task = Self::read_task(&tx, task_id)?;
        if task.deleted_at.is_some() {
            return Err(AppError::NotFound("找不到指定任务".into()));
        }
        if let Some(reason) = Self::task_cancel_block_reason(&task) {
            return Err(AppError::Domain(reason.into()));
        }
        tx.execute(
            "UPDATE tasks SET cancelled_at = ?2, updated_at = ?2 WHERE id = ?1 AND deleted_at IS NULL AND cancelled_at IS NULL",
            params![task_id, now],
        )?;
        let saved = Self::read_task(&tx, task_id)?;
        tx.commit()?;
        Ok(saved)
    }

    pub fn undo_cancel_task(&mut self, task_id: &str, expected_updated_at: Option<&str>) -> AppResult<TaskDto> {
        let now = now_rfc3339();
        let tx = self.connection.transaction()?;
        let task = Self::read_task(&tx, task_id)?;
        if task.deleted_at.is_some() {
            return Err(AppError::NotFound("找不到指定任务".into()));
        }
        if task.cancelled_at.is_none() {
            return Err(AppError::Domain("该任务未处于已取消状态".into()));
        }
        if let Some(expected) = expected_updated_at {
            if task.updated_at != expected {
                return Err(AppError::Domain("任务已变更，无法撤销取消".into()));
            }
        }
        tx.execute(
            "UPDATE tasks SET cancelled_at = NULL, updated_at = ?2 WHERE id = ?1 AND deleted_at IS NULL AND cancelled_at IS NOT NULL",
            params![task_id, now],
        )?;
        let saved = Self::read_task(&tx, task_id)?;
        tx.commit()?;
        Ok(saved)
    }

    pub fn restart_task(&mut self, task_id: &str) -> AppResult<TaskDto> {
        let today = shanghai_today_str();
        self.restart_task_on(task_id, &today)
    }

    fn restart_task_on(&mut self, task_id: &str, today: &str) -> AppResult<TaskDto> {
        let _ = validate_date(today, "当前日期")?;
        let now = now_rfc3339();
        let tx = self.connection.transaction()?;
        let task = Self::read_task(&tx, task_id)?;
        if task.deleted_at.is_some() {
            return Err(AppError::NotFound("找不到指定任务".into()));
        }
        if task.cancelled_at.is_none() {
            return Err(AppError::Domain("该任务未处于已取消状态".into()));
        }
        let expired = (task.mode == "timeline" && task.date.as_str() < today)
            || (task.mode == "flex" && task.date_end.as_str() < today);
        let (next_mode, next_date, next_date_start, next_date_end) = if expired {
            ("pool".to_string(), task.date.clone(), task.date.clone(), task.date.clone())
        } else {
            (task.mode.clone(), task.date.clone(), task.date_start.clone(), task.date_end.clone())
        };
        tx.execute(
            "UPDATE tasks
             SET cancelled_at = NULL, done = 0, mode = ?2, date = ?3, date_start = ?4, date_end = ?5, updated_at = ?6
             WHERE id = ?1 AND deleted_at IS NULL AND cancelled_at IS NOT NULL",
            params![task_id, next_mode, next_date, next_date_start, next_date_end, now],
        )?;
        let saved = Self::read_task(&tx, task_id)?;
        tx.commit()?;
        Ok(saved)
    }

    pub fn undo_restart_task(&mut self, input: UndoRestartTaskInput) -> AppResult<TaskDto> {
        let mode = ScheduleMode::parse(&input.mode)?;
        let _ = validate_date(&input.date, "任务日期")?;
        let _ = validate_date(&input.date_start, "开始日期")?;
        let _ = validate_date(&input.date_end, "结束日期")?;
        if chrono::DateTime::parse_from_rfc3339(&input.cancelled_at).is_err() {
            return Err(AppError::Schema("取消时间格式无效".into()));
        }
        let now = now_rfc3339();
        let tx = self.connection.transaction()?;
        let task = Self::read_task(&tx, &input.task_id)?;
        if task.deleted_at.is_some() {
            return Err(AppError::NotFound("找不到指定任务".into()));
        }
        if task.cancelled_at.is_some() || task.updated_at != input.expected_updated_at {
            return Err(AppError::Domain("任务已变更，无法撤销重启".into()));
        }
        if let Some(reason) = Self::task_cancel_block_reason(&task) {
            return Err(AppError::Domain(reason.into()));
        }
        tx.execute(
            "UPDATE tasks
             SET cancelled_at = ?2, mode = ?3, date = ?4, date_start = ?5, date_end = ?6, updated_at = ?7
             WHERE id = ?1 AND deleted_at IS NULL AND cancelled_at IS NULL",
            params![
                input.task_id,
                input.cancelled_at,
                mode.as_str(),
                input.date,
                input.date_start,
                input.date_end,
                now
            ],
        )?;
        let saved = Self::read_task(&tx, &input.task_id)?;
        tx.commit()?;
        Ok(saved)
    }

    fn soft_delete_task_in_tx(
        tx: &rusqlite::Transaction<'_>,
        task_id: &str,
        now: &str,
    ) -> AppResult<TaskDto> {
        let changed = tx.execute(
            "UPDATE tasks SET deleted_at = ?2, updated_at = ?2 WHERE id = ?1 AND deleted_at IS NULL",
            params![task_id, now],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound("找不到指定任务".into()));
        }
        Self::read_task(tx, task_id)
    }

    pub fn create_task(&mut self, input: TaskInput, from_draft_id: Option<&str>) -> AppResult<TaskDto> {
        let now = now_rfc3339();
        let tx = self.connection.transaction()?;
        let saved = Self::insert_task_in_tx(&tx, input, from_draft_id, &now)?;
        tx.commit()?;
        Ok(saved)
    }

    pub fn create_tasks_batch(&mut self, inputs: Vec<TaskInput>) -> AppResult<Vec<TaskDto>> {
        let now = now_rfc3339();
        let tx = self.connection.transaction()?;
        let mut saved = Vec::with_capacity(inputs.len());
        for input in inputs {
            saved.push(Self::insert_task_in_tx(&tx, input, None, &now)?);
        }
        tx.commit()?;
        Ok(saved)
    }

    pub fn update_task(&mut self, task_id: &str, input: TaskInput) -> AppResult<TaskDto> {
        let now = now_rfc3339();
        let tx = self.connection.transaction()?;
        let saved = Self::update_task_in_tx(&tx, task_id, input, &now)?;
        tx.commit()?;
        Ok(saved)
    }

    pub fn update_task_schedules(&mut self, changes: Vec<TaskScheduleChange>) -> AppResult<Vec<TaskDto>> {
        let task_ids = changes.iter().map(|change| change.task_id.clone()).collect::<Vec<_>>();
        self.update_tasks_batch_from_existing(&task_ids, |index, current| {
            let change = &changes[index];
            if current.updated_at != change.expected_updated_at {
                return Err(AppError::Domain(format!("「{}」已变更，请刷新后重试", current.title)));
            }
            let next = &change.schedule;
            Ok(TaskInput {
                title: current.title.clone(),
                note: current.note.clone(),
                mode: next.mode.clone(),
                tag_id: current.tag_id.clone(),
                priority: current.priority.clone(),
                done: next.done,
                date: next.date.clone(),
                start_min: next.start_min,
                duration: current.duration,
                date_start: next.date_start.clone(),
                date_end: next.date_end.clone(),
                subtasks: current.subtasks.iter().map(|subtask| SubtaskInput {
                    id: Some(subtask.id.clone()),
                    text: subtask.text.clone(),
                    done: subtask.done,
                    auto_completed_by_parent: subtask.auto_completed_by_parent,
                }).collect(),
                changed_subtask_done_ids: Some(Vec::new()),
                clear_conflicting_subtask_schedules: false,
            })
        })
    }

    pub fn update_tasks_batch_from_existing<F>(
        &mut self,
        task_ids: &[String],
        mut make_input: F,
    ) -> AppResult<Vec<TaskDto>>
    where
        F: FnMut(usize, &TaskDto) -> AppResult<TaskInput>,
    {
        let now = now_rfc3339();
        let tx = self.connection.transaction()?;
        let mut saved = Vec::with_capacity(task_ids.len());
        for (index, task_id) in task_ids.iter().enumerate() {
            let existing = Self::read_task(&tx, task_id)?;
            if existing.deleted_at.is_some() {
                return Err(AppError::NotFound(format!("找不到可编辑的任务：{task_id}")));
            }
            if existing.cancelled_at.is_some() {
                return Err(AppError::Domain("已取消的任务不可编辑，请先重启任务".into()));
            }
            let input = make_input(index, &existing)?;
            saved.push(Self::update_task_in_tx(&tx, task_id, input, &now)?);
        }
        tx.commit()?;
        Ok(saved)
    }

    pub fn soft_delete_task(&mut self, task_id: &str) -> AppResult<TaskDto> {
        let now = now_rfc3339();
        let tx = self.connection.transaction()?;
        let deleted = Self::soft_delete_task_in_tx(&tx, task_id, &now)?;
        tx.commit()?;
        Ok(deleted)
    }

    pub fn soft_delete_tasks_batch(&mut self, task_ids: &[String]) -> AppResult<Vec<TaskDto>> {
        let now = now_rfc3339();
        let tx = self.connection.transaction()?;
        let mut deleted = Vec::with_capacity(task_ids.len());
        for task_id in task_ids {
            deleted.push(Self::soft_delete_task_in_tx(&tx, task_id, &now)?);
        }
        tx.commit()?;
        Ok(deleted)
    }

    pub fn restore_task(&mut self, task_id: &str) -> AppResult<TaskDto> {
        let now = now_rfc3339();
        let changed = self.connection.execute(
            "UPDATE tasks SET deleted_at = NULL, updated_at = ?2 WHERE id = ?1 AND deleted_at IS NOT NULL",
            params![task_id, now],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound("回收站中找不到该任务".into()));
        }
        self.get_task(task_id)
    }

    pub fn purge_task(&mut self, task_id: &str) -> AppResult<()> {
        let changed = self.connection.execute(
            "DELETE FROM tasks WHERE id = ?1 AND deleted_at IS NOT NULL",
            [task_id],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound("回收站中找不到该任务".into()));
        }
        Ok(())
    }

    pub fn empty_trash(&mut self, kind: TrashKind) -> AppResult<usize> {
        let sql = match kind {
            TrashKind::Task => "DELETE FROM tasks WHERE deleted_at IS NOT NULL",
            TrashKind::Note => "DELETE FROM notes WHERE deleted_at IS NOT NULL",
        };
        Ok(self.connection.execute(sql, [])?)
    }

    pub fn purge_expired_trash(&mut self) -> AppResult<usize> {
        let cutoff = (shanghai_now() - Duration::days(TRASH_RETENTION_DAYS)).to_rfc3339();
        let tx = self.connection.transaction()?;
        let changed_tasks = tx.execute(
            "DELETE FROM tasks WHERE deleted_at IS NOT NULL AND julianday(deleted_at) <= julianday(?1)",
            [&cutoff],
        )?;
        let changed_notes = tx.execute(
            "DELETE FROM notes WHERE deleted_at IS NOT NULL AND julianday(deleted_at) <= julianday(?1)",
            [&cutoff],
        )?;
        tx.commit()?;
        Ok(changed_tasks + changed_notes)
    }

    // ---- Drafts ----

    pub fn list_drafts(&self) -> AppResult<Vec<DraftDto>> {
        let mut stmt = self.connection.prepare(
            "SELECT id, title, note, mode, tag_id, priority, duration, start_min, date_start, date_end, updated_at
             FROM drafts ORDER BY updated_at DESC",
        )?;
        let rows = stmt
            .query_map([], |r| {
                Ok(DraftDto {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    note: r.get(2)?,
                    mode: r.get(3)?,
                    tag_id: r.get(4)?,
                    priority: r.get(5)?,
                    duration: r.get(6)?,
                    start_min: r.get(7)?,
                    date_start: r.get(8)?,
                    date_end: r.get(9)?,
                    updated_at: r.get(10)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn upsert_draft(&mut self, input: DraftInput) -> AppResult<DraftDto> {
        let mode = ScheduleMode::parse(&input.mode)?;
        let priority = Priority::parse(&input.priority)?;
        let today = shanghai_today_str();
        let date_start = if input.date_start.trim().is_empty() {
            today.clone()
        } else {
            validate_date(&input.date_start, "草稿开始日期")?;
            input.date_start
        };
        let date_end = if mode != ScheduleMode::Flex || input.date_end.trim().is_empty() {
            date_start.clone()
        } else {
            let d_start = validate_date(&date_start, "草稿开始日期")?;
            let d_end = validate_date(&input.date_end, "草稿结束日期")?;
            if d_end < d_start {
                date_start.clone()
            } else {
                input.date_end
            }
        };
        let id = input
            .id
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| format!("d-{}", Uuid::new_v4()));
        let title = if input.title.trim().is_empty() {
            "（未命名草稿）".to_string()
        } else {
            input.title.trim().to_string()
        };
        let duration = clamp_duration(input.duration);
        let start_min = clamp_start_min(input.start_min);
        let updated_at = now_rfc3339();
        self.connection.execute(
            "INSERT INTO drafts (id, title, note, mode, tag_id, priority, duration, start_min, date_start, date_end, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(id) DO UPDATE SET
               title = excluded.title, note = excluded.note, mode = excluded.mode, tag_id = excluded.tag_id,
               priority = excluded.priority, duration = excluded.duration, start_min = excluded.start_min,
               date_start = excluded.date_start, date_end = excluded.date_end, updated_at = excluded.updated_at",
            params![
                id,
                title,
                input.note,
                mode.as_str(),
                input.tag_id,
                priority.as_str(),
                duration,
                start_min,
                date_start,
                date_end,
                updated_at,
            ],
        )?;
        Ok(DraftDto {
            id,
            title,
            note: input.note,
            mode: mode.as_str().to_string(),
            tag_id: input.tag_id,
            priority: priority.as_str().to_string(),
            duration,
            start_min,
            date_start,
            date_end,
            updated_at,
        })
    }

    pub fn delete_draft(&mut self, draft_id: &str) -> AppResult<()> {
        self.connection
            .execute("DELETE FROM drafts WHERE id = ?1", [draft_id])?;
        Ok(())
    }

    // ---- Recurring Rules & Occurrences ----

    fn list_recurring_rules_by_archived(&self, archived: bool) -> AppResult<Vec<RecurringRuleDto>> {
        let sql = if archived {
            "SELECT id, title, note, tag_id, priority, frequency, interval_count, weekdays_json, month_day, mode, start_min, duration, starts_on, ends_on, active, subtasks_json, created_at, updated_at
             FROM recurring_rules WHERE archived = 1 ORDER BY updated_at DESC"
        } else {
            "SELECT id, title, note, tag_id, priority, frequency, interval_count, weekdays_json, month_day, mode, start_min, duration, starts_on, ends_on, active, subtasks_json, created_at, updated_at
             FROM recurring_rules WHERE archived = 0 ORDER BY created_at DESC"
        };
        let mut stmt = self.connection.prepare(sql)?;
        let rows = stmt
            .query_map([], |r| {
                let interval = r.get::<_, i64>(6)?.clamp(1, 99) as u32;
                let weekdays_json: String = r.get(7)?;
                let weekdays: Vec<u32> = serde_json::from_str(&weekdays_json).unwrap_or_default();
                let subtasks_json: String = r.get(15)?;
                let subtasks: Vec<RecurringSubtaskTemplateDto> =
                    serde_json::from_str(&subtasks_json).unwrap_or_default();
                Ok(RecurringRuleDto {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    note: r.get(2)?,
                    tag_id: r.get(3)?,
                    priority: r.get(4)?,
                    frequency: r.get(5)?,
                    interval,
                    weekdays,
                    month_day: r.get::<_, Option<i64>>(8)?.map(|v| v as u32),
                    mode: r.get(9)?,
                    start_min: r.get(10)?,
                    duration: r.get(11)?,
                    starts_on: r.get(12)?,
                    ends_on: r.get(13)?,
                    active: r.get::<_, i64>(14)? != 0,
                    subtasks,
                    created_at: r.get(16)?,
                    updated_at: r.get(17)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn list_recurring_rules(&self) -> AppResult<Vec<RecurringRuleDto>> {
        self.list_recurring_rules_by_archived(false)
    }

    pub fn list_archived_recurring_rules(&self) -> AppResult<Vec<RecurringRuleDto>> {
        self.list_recurring_rules_by_archived(true)
    }

    fn normalize_recurring_subtasks(
        input: Vec<RecurringSubtaskInput>,
    ) -> AppResult<Vec<RecurringSubtaskTemplateDto>> {
        let mut seen = std::collections::HashSet::new();
        let mut subtasks = Vec::with_capacity(input.len());
        for sub in input {
            let text = sub.text.trim();
            if text.is_empty() {
                continue;
            }
            if text.chars().count() > 200 {
                return Err(AppError::Schema("子任务内容不能超过 200 个字符".into()));
            }
            let id = sub
                .id
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| format!("rs-{}", Uuid::new_v4()));
            if !seen.insert(id.clone()) {
                return Err(AppError::Schema(format!("重复的子任务 ID：{id}")));
            }
            subtasks.push(RecurringSubtaskTemplateDto {
                id,
                text: text.to_string(),
            });
        }
        Ok(subtasks)
    }

    fn normalize_recurring_input(
        input: RecurringRuleInput,
    ) -> AppResult<(
        String,
        String,
        String,
        Priority,
        RecurrenceFrequency,
        u32,
        Vec<u32>,
        Option<u32>,
        ScheduleMode,
        Option<i64>,
        i64,
        String,
        Option<String>,
        bool,
        Vec<RecurringSubtaskTemplateDto>,
    )> {
        let title = validate_title(&input.title)?;
        let priority = Priority::parse(&input.priority)?;
        let frequency = RecurrenceFrequency::parse(&input.frequency)?;
        let interval = if frequency == RecurrenceFrequency::Weekdays {
            1
        } else {
            input.interval.clamp(1, 99)
        };
        let mode = match ScheduleMode::parse(&input.mode)? {
            ScheduleMode::Timeline => ScheduleMode::Timeline,
            _ => ScheduleMode::Flex,
        };
        let start_d = validate_date(&input.starts_on, "重复开始日期")?;
        let ends_on = match input.ends_on.filter(|s| !s.trim().is_empty()) {
            Some(end_s) => {
                let end_d = validate_date(&end_s, "重复结束日期")?;
                if end_d < start_d {
                    return Err(AppError::Domain("结束日期不能早于开始日期".into()));
                }
                Some(end_s)
            }
            None => None,
        };
        let mut weekdays: Vec<u32> = if frequency == RecurrenceFrequency::WeeklyLastWorkday {
            Vec::new()
        } else {
            input
                .weekdays
                .into_iter()
                .filter(|w| (1..=7).contains(w))
                .collect()
        };
        weekdays.sort_unstable();
        weekdays.dedup();
        if frequency == RecurrenceFrequency::Weekly && weekdays.is_empty() {
            weekdays.push(start_d.weekday().number_from_monday());
        }
        let month_day = if frequency == RecurrenceFrequency::Monthly {
            Some(input.month_day.unwrap_or(start_d.day()).clamp(1, 31))
        } else {
            None
        };
        let start_min = if mode == ScheduleMode::Timeline {
            Some(clamp_start_min(input.start_min.unwrap_or(9 * 60 + 30)))
        } else {
            None
        };
        let duration = clamp_duration(input.duration);
        let subtasks = Self::normalize_recurring_subtasks(input.subtasks)?;
        Ok((
            title,
            input.note,
            input.tag_id,
            priority,
            frequency,
            interval,
            weekdays,
            month_day,
            mode,
            start_min,
            duration,
            input.starts_on,
            ends_on,
            input.active,
            subtasks,
        ))
    }

    pub fn create_recurring_rule(&mut self, input: RecurringRuleInput) -> AppResult<RecurringRuleDto> {
        let (title, note, tag_id, priority, frequency, interval, weekdays, month_day, mode, start_min, duration, starts_on, ends_on, active, subtasks) =
            Self::normalize_recurring_input(input)?;
        let id = format!("r-{}", Uuid::new_v4());
        let now = now_rfc3339();
        let weekdays_json = serde_json::to_string(&weekdays)?;
        let subtasks_json = serde_json::to_string(&subtasks)?;
        self.connection.execute(
            "INSERT INTO recurring_rules (id, title, note, tag_id, priority, frequency, interval_count, weekdays_json, month_day, mode, start_min, duration, starts_on, ends_on, active, subtasks_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
            params![
                id,
                title,
                note,
                tag_id,
                priority.as_str(),
                frequency.as_str(),
                i64::from(interval),
                weekdays_json,
                month_day.map(i64::from),
                mode.as_str(),
                start_min,
                duration,
                starts_on,
                ends_on,
                i64::from(active),
                subtasks_json,
                now,
                now,
            ],
        )?;
        Ok(RecurringRuleDto {
            id,
            title,
            note,
            tag_id,
            priority: priority.as_str().to_string(),
            frequency: frequency.as_str().to_string(),
            interval,
            weekdays,
            month_day,
            mode: mode.as_str().to_string(),
            start_min,
            duration,
            starts_on,
            ends_on,
            active,
            subtasks,
            created_at: now.clone(),
            updated_at: now,
        })
    }

    pub fn update_recurring_rule(
        &mut self,
        rule_id: &str,
        input: RecurringRuleInput,
    ) -> AppResult<RecurringRuleDto> {
        let (title, note, tag_id, priority, frequency, interval, weekdays, month_day, mode, start_min, duration, starts_on, ends_on, active, subtasks) =
            Self::normalize_recurring_input(input)?;
        let now = now_rfc3339();
        let weekdays_json = serde_json::to_string(&weekdays)?;
        let subtasks_json = serde_json::to_string(&subtasks)?;
        let changed = self.connection.execute(
            "UPDATE recurring_rules
             SET title = ?2, note = ?3, tag_id = ?4, priority = ?5, frequency = ?6,
                 interval_count = ?7, weekdays_json = ?8, month_day = ?9, mode = ?10,
                 start_min = ?11, duration = ?12, starts_on = ?13, ends_on = ?14,
                 active = ?15, subtasks_json = ?16, updated_at = ?17
             WHERE id = ?1 AND archived = 0",
            params![
                rule_id,
                title,
                note,
                tag_id,
                priority.as_str(),
                frequency.as_str(),
                i64::from(interval),
                weekdays_json,
                month_day.map(i64::from),
                mode.as_str(),
                start_min,
                duration,
                starts_on,
                ends_on,
                i64::from(active),
                subtasks_json,
                now,
            ],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound("找不到指定重复规则".into()));
        }
        self.list_recurring_rules()?
            .into_iter()
            .find(|r| r.id == rule_id)
            .ok_or_else(|| AppError::NotFound("找不到指定重复规则".into()))
    }

    fn delete_uncompleted_occurrences(&self, rule_id: &str) -> AppResult<()> {
        let mut stmt = self.connection.prepare(
            "SELECT id, record_json FROM recurring_occurrences WHERE rule_id = ?1",
        )?;
        let rows = stmt
            .query_map([rule_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        drop(stmt);
        for (id, json) in rows {
            if let Ok(record) = serde_json::from_str::<RecurringOccurrenceRecord>(&json) {
                if !record.occurrence.done && !record.occurrence.skipped {
                    self.connection.execute("DELETE FROM recurring_occurrences WHERE id = ?1", [id])?;
                }
            }
        }
        Ok(())
    }

    pub fn toggle_recurring_rule(&mut self, rule_id: &str, active: bool) -> AppResult<RecurringRuleDto> {
        let changed = self.connection.execute(
            "UPDATE recurring_rules SET active = ?2, updated_at = ?3 WHERE id = ?1 AND archived = 0",
            params![rule_id, i64::from(active), now_rfc3339()],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound("找不到指定重复规则".into()));
        }
        if !active {
            self.delete_uncompleted_occurrences(rule_id)?;
        }
        self.list_recurring_rules()?
            .into_iter()
            .find(|r| r.id == rule_id)
            .ok_or_else(|| AppError::NotFound("找不到指定重复规则".into()))
    }

    pub fn archive_recurring_rule(&mut self, rule_id: &str) -> AppResult<RecurringRuleDto> {
        let changed = self.connection.execute(
            "UPDATE recurring_rules SET archived = 1, active = 0, updated_at = ?2 WHERE id = ?1 AND archived = 0",
            params![rule_id, now_rfc3339()],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound("找不到指定重复规则".into()));
        }
        self.delete_uncompleted_occurrences(rule_id)?;
        self.list_archived_recurring_rules()?
            .into_iter()
            .find(|r| r.id == rule_id)
            .ok_or_else(|| AppError::NotFound("找不到指定重复规则".into()))
    }

    pub fn restore_recurring_rule(&mut self, rule_id: &str) -> AppResult<RecurringRuleDto> {
        let changed = self.connection.execute(
            "UPDATE recurring_rules SET archived = 0, active = 1, updated_at = ?2 WHERE id = ?1 AND archived = 1",
            params![rule_id, now_rfc3339()],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound("找不到指定已归档规则".into()));
        }
        self.list_recurring_rules()?
            .into_iter()
            .find(|r| r.id == rule_id)
            .ok_or_else(|| AppError::NotFound("找不到指定重复规则".into()))
    }

    pub fn delete_recurring_rule(&mut self, rule_id: &str) -> AppResult<()> {
        let tx = self.connection.transaction()?;
        let exists: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM recurring_rules WHERE id = ?1)",
            [rule_id],
            |r| r.get(0),
        )?;
        if !exists {
            return Err(AppError::NotFound("找不到指定重复规则".into()));
        }
        tx.execute("DELETE FROM recurring_occurrences WHERE rule_id = ?1", [rule_id])?;
        tx.execute("DELETE FROM recurring_rules WHERE id = ?1", [rule_id])?;
        tx.commit()?;
        Ok(())
    }

    fn is_statutory_workday(&self, date: NaiveDate) -> bool {
        match self.holiday_calendar.snapshot.workday_on(date) {
            Some(is_workday) => is_workday,
            None => date.weekday().number_from_monday() <= 5,
        }
    }

    fn is_last_statutory_workday_of_week(&self, date: NaiveDate) -> bool {
        if !self.is_statutory_workday(date) {
            return false;
        }
        let weekday = date.weekday().number_from_monday();
        for offset in 1..=(7 - weekday) {
            if let Some(later) = date.checked_add_signed(Duration::days(i64::from(offset))) {
                if self.is_statutory_workday(later) {
                    return false;
                }
            }
        }
        true
    }

    fn rule_occurs_on(&self, rule: &RecurringRuleDto, date: NaiveDate) -> bool {
        if !rule.active {
            return false;
        }
        let Ok(starts) = NaiveDate::parse_from_str(&rule.starts_on, "%Y-%m-%d") else {
            return false;
        };
        if date < starts {
            return false;
        }
        if let Some(ref end_s) = rule.ends_on {
            if let Ok(ends) = NaiveDate::parse_from_str(end_s, "%Y-%m-%d") {
                if date > ends {
                    return false;
                }
            }
        }
        let interval = rule.interval.clamp(1, 99) as i64;
        match rule.frequency.as_str() {
            "daily" => (date - starts).num_days() % interval == 0,
            "weekdays" => self.is_statutory_workday(date),
            "weekly" => {
                if !rule.weekdays.contains(&date.weekday().number_from_monday()) {
                    return false;
                }
                let start_mon = starts - Duration::days((starts.weekday().number_from_monday() - 1) as i64);
                let date_mon = date - Duration::days((date.weekday().number_from_monday() - 1) as i64);
                let weeks_diff = (date_mon - start_mon).num_days() / 7;
                weeks_diff >= 0 && weeks_diff % interval == 0
            }
            "weekly_last_workday" => {
                let start_mon = starts - Duration::days((starts.weekday().number_from_monday() - 1) as i64);
                let date_mon = date - Duration::days((date.weekday().number_from_monday() - 1) as i64);
                let weeks_diff = (date_mon - start_mon).num_days() / 7;
                weeks_diff >= 0
                    && weeks_diff % interval == 0
                    && self.is_last_statutory_workday_of_week(date)
            }
            "monthly" => {
                let months_diff = (date.year() - starts.year()) * 12
                    + (date.month() as i32 - starts.month() as i32);
                if months_diff < 0 || i64::from(months_diff) % interval != 0 {
                    return false;
                }
                let target_day = rule.month_day.unwrap_or(starts.day());
                let last_day = last_day_of_month(date.year(), date.month());
                date.day() == target_day.min(last_day)
            }
            "yearly" => {
                let years_diff = date.year() - starts.year();
                if years_diff < 0 || i64::from(years_diff) % interval != 0 {
                    return false;
                }
                let last_day = last_day_of_month(date.year(), starts.month());
                date.month() == starts.month() && date.day() == starts.day().min(last_day)
            }
            _ => false,
        }
    }

    pub fn list_recurring_occurrences_range(
        &self,
        from_date: &str,
        to_date: &str,
    ) -> AppResult<Vec<RecurringOccurrenceDto>> {
        let start = validate_date(from_date, "起始日期")?;
        let end = validate_date(to_date, "结束日期")?;
        if end < start || (end - start).num_days() > 400 {
            return Err(AppError::Schema("查询日期跨度无效（最多 400 天）".into()));
        }
        let rules = self.list_recurring_rules()?;
        let rules_by_id: HashMap<&str, &RecurringRuleDto> =
            rules.iter().map(|r| (r.id.as_str(), r)).collect();
        let active_rule_ids: std::collections::HashSet<&str> =
            rules.iter().filter(|r| r.active).map(|r| r.id.as_str()).collect();
        let mut stmt = self.connection.prepare(
            "SELECT record_json FROM recurring_occurrences
             WHERE occurrence_date BETWEEN ?1 AND ?2 ORDER BY occurrence_date, id",
        )?;
        let rows = stmt.query_map(params![from_date, to_date], |r| r.get::<_, String>(0))?;
        let mut recorded_ids = std::collections::HashSet::new();
        let mut results = Vec::new();
        for row in rows {
            let record: RecurringOccurrenceRecord = serde_json::from_str(&row?)?;
            let live_rule = rules_by_id.get(record.occurrence.rule_id.as_str()).copied();
            let occurrence = record.resolve_with_rule(live_rule);
            recorded_ids.insert(format!("ro:{}:{}", occurrence.rule_id, occurrence.occurrence_date));
            if !occurrence.skipped && (occurrence.done || active_rule_ids.contains(occurrence.rule_id.as_str())) {
                results.push(occurrence);
            }
        }
        let mut cur = start;
        while cur <= end {
            let cur_str = cur.format("%Y-%m-%d").to_string();
            for rule in &rules {
                if self.rule_occurs_on(rule, cur) {
                    let occurrence = RecurringOccurrenceDto::from_rule(rule, &cur_str);
                    if !recorded_ids.contains(&occurrence.id) {
                        results.push(occurrence);
                    }
                }
            }
            cur += Duration::days(1);
        }
        results.sort_by(|a, b| a.occurrence_date.cmp(&b.occurrence_date));
        Ok(results)
    }

    pub fn set_recurring_occurrence_state(
        &mut self,
        input: RecurringOccurrenceStateInput,
    ) -> AppResult<RecurringOccurrenceDto> {
        let date = validate_date(&input.occurrence_date, "发生日期")?;
        let existing: Option<String> = self.connection.query_row(
            "SELECT record_json FROM recurring_occurrences WHERE rule_id = ?1 AND occurrence_date = ?2",
            params![input.rule_id, input.occurrence_date],
            |r| r.get(0),
        ).optional()?;

        let live_rule = self
            .list_recurring_rules()?
            .into_iter()
            .find(|r| r.id == input.rule_id);
        let rule_is_active = live_rule.as_ref().is_some_and(|r| r.active);

        // Only a newly recorded occurrence uses the current rule. Saved dates own their snapshot.
        let mut record = if let Some(json) = existing {
            serde_json::from_str::<RecurringOccurrenceRecord>(&json)?
        } else {
            let rule = live_rule
                .as_ref()
                .filter(|r| self.rule_occurs_on(r, date))
                .ok_or_else(|| AppError::NotFound("指定日期没有可记录的重复事项".into()))?;
            RecurringOccurrenceRecord {
                occurrence: RecurringOccurrenceDto::from_rule(rule, &input.occurrence_date),
                override_start_min: None,
                override_duration: None,
                override_note: None,
            }
        };
        let prev_done = record.occurrence.done;
        if let Some(done) = input.done {
            if done && !prev_done && record.override_note.is_none() {
                if let Some(active_rule) = live_rule.as_ref().filter(|r| r.active) {
                    record.occurrence.note = active_rule.note.clone();
                }
            }
            record.occurrence.done = done;
            if done != prev_done {
                if done {
                    let now = now_rfc3339();
                    for sub in &mut record.occurrence.subtasks {
                        if !sub.done {
                            sub.done = true;
                            sub.completed_at = Some(now.clone());
                            sub.auto_completed_by_parent = true;
                        }
                    }
                } else {
                    for sub in &mut record.occurrence.subtasks {
                        if sub.auto_completed_by_parent {
                            sub.done = false;
                            sub.completed_at = None;
                            sub.auto_completed_by_parent = false;
                        }
                    }
                }
            }
        }
        if let Some(skipped) = input.skipped {
            record.occurrence.skipped = skipped;
        }
        if let Some(start) = input.override_start_min {
            record.override_start_min = start.map(clamp_start_min);
        }
        if let Some(duration) = input.override_duration {
            record.override_duration = duration.map(clamp_duration);
        }
        if let Some(note_patch) = input.override_note {
            match note_patch {
                None => {
                    record.override_note = None;
                    if let Some(r) = live_rule.as_ref() {
                        record.occurrence.note = r.note.clone();
                    }
                }
                Some(next_note) => {
                    let matches_active_rule = !record.occurrence.done
                        && live_rule
                            .as_ref()
                            .is_some_and(|r| r.active && r.note == next_note);
                    let matches_done_snapshot = record.occurrence.done
                        && record.override_note.is_none()
                        && record.occurrence.note == next_note;
                    if matches_active_rule {
                        record.override_note = None;
                        record.occurrence.note = next_note;
                    } else if matches_done_snapshot {
                        record.override_note = None;
                    } else {
                        record.override_note = Some(next_note);
                    }
                }
            }
        }

        let has_overrides = record.override_start_min.is_some()
            || record.override_duration.is_some()
            || record.override_note.is_some();
        let has_subtask_progress = record.occurrence.subtasks.iter().any(|s| s.done);
        if !record.occurrence.done
            && !record.occurrence.skipped
            && (!has_overrides || !rule_is_active)
            && (!has_subtask_progress || !rule_is_active)
        {
            self.connection.execute(
                "DELETE FROM recurring_occurrences WHERE rule_id = ?1 AND occurrence_date = ?2",
                params![input.rule_id, input.occurrence_date],
            )?;
            return Ok(record.resolve_with_rule(live_rule.as_ref()));
        }

        self.connection.execute(
            "INSERT INTO recurring_occurrences (id, rule_id, occurrence_date, record_json)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(rule_id, occurrence_date) DO UPDATE SET record_json = excluded.record_json",
            params![record.occurrence.id, input.rule_id, input.occurrence_date, serde_json::to_string(&record)?],
        )?;
        Ok(record.resolve_with_rule(live_rule.as_ref()))
    }

    pub fn set_recurring_occurrence_subtask_done(
        &mut self,
        rule_id: &str,
        occurrence_date: &str,
        subtask_id: &str,
        done: bool,
    ) -> AppResult<RecurringOccurrenceDto> {
        let date = validate_date(occurrence_date, "发生日期")?;
        let existing: Option<String> = self
            .connection
            .query_row(
                "SELECT record_json FROM recurring_occurrences WHERE rule_id = ?1 AND occurrence_date = ?2",
                params![rule_id, occurrence_date],
                |r| r.get(0),
            )
            .optional()?;

        let live_rule = self
            .list_recurring_rules()?
            .into_iter()
            .find(|r| r.id == rule_id);
        let rule_is_active = live_rule.as_ref().is_some_and(|r| r.active);

        let mut record = if let Some(json) = existing {
            serde_json::from_str::<RecurringOccurrenceRecord>(&json)?
        } else {
            let rule = live_rule
                .as_ref()
                .filter(|r| self.rule_occurs_on(r, date))
                .ok_or_else(|| AppError::NotFound("指定日期没有可记录的重复事项".into()))?;
            RecurringOccurrenceRecord {
                occurrence: RecurringOccurrenceDto::from_rule(rule, occurrence_date),
                override_start_min: None,
                override_duration: None,
                override_note: None,
            }
        };

        let Some(sub) = record.occurrence.subtasks.iter_mut().find(|s| s.id == subtask_id) else {
            return Err(AppError::NotFound("该重复事项中找不到指定子任务".into()));
        };
        if sub.done == done {
            return Ok(record.resolve_with_rule(live_rule.as_ref()));
        }
        sub.done = done;
        sub.completed_at = done.then(now_rfc3339);
        sub.auto_completed_by_parent = false;

        let has_overrides = record.override_start_min.is_some()
            || record.override_duration.is_some()
            || record.override_note.is_some();
        let has_subtask_progress = record.occurrence.subtasks.iter().any(|s| s.done);
        if !record.occurrence.done
            && !record.occurrence.skipped
            && (!has_overrides || !rule_is_active)
            && (!has_subtask_progress || !rule_is_active)
        {
            self.connection.execute(
                "DELETE FROM recurring_occurrences WHERE rule_id = ?1 AND occurrence_date = ?2",
                params![rule_id, occurrence_date],
            )?;
            return Ok(record.resolve_with_rule(live_rule.as_ref()));
        }

        self.connection.execute(
            "INSERT INTO recurring_occurrences (id, rule_id, occurrence_date, record_json)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(rule_id, occurrence_date) DO UPDATE SET record_json = excluded.record_json",
            params![record.occurrence.id, rule_id, occurrence_date, serde_json::to_string(&record)?],
        )?;
        Ok(record.resolve_with_rule(live_rule.as_ref()))
    }

    pub fn reschedule_recurring_occurrence(
        &mut self,
        input: RescheduleRecurringOccurrenceInput,
    ) -> AppResult<RescheduleRecurringResultDto> {
        let target_date = validate_date(&input.occurrence_date, "发生日期")?;
        let next_start_min = clamp_start_min(input.start_min);
        let next_duration = clamp_duration(input.duration);

        match input.scope.as_str() {
            "single" => {
                let occurrence = self.set_recurring_occurrence_state(RecurringOccurrenceStateInput {
                    rule_id: input.rule_id,
                    occurrence_date: input.occurrence_date,
                    done: None,
                    skipped: None,
                    override_start_min: Some(Some(next_start_min)),
                    override_duration: Some(Some(next_duration)),
                    override_note: None,
                })?;
                let recurring_rules = self.list_recurring_rules()?;
                Ok(RescheduleRecurringResultDto {
                    scope: "single".into(),
                    recurring_rules,
                    occurrence,
                })
            }
            "this_and_future" => {
                let rule = self
                    .list_recurring_rules()?
                    .into_iter()
                    .find(|r| r.id == input.rule_id)
                    .ok_or_else(|| AppError::NotFound("原重复规则已归档或不存在，仅支持调整本次安排".into()))?;
                let rule_starts = validate_date(&rule.starts_on, "重复开始日期")?;
                let now = now_rfc3339();
                let time_changed = rule.mode != "timeline"
                    || rule.start_min != Some(next_start_min)
                    || rule.duration != next_duration;

                // Collect past dates (< target_date) to snapshot with the old schedule before updating the single rule
                let mut past_dates_to_snapshot: Vec<String> = Vec::new();
                if time_changed && target_date > rule_starts {
                    let window_start = rule_starts.max(target_date - Duration::days(366));
                    let mut cur = window_start;
                    while cur < target_date {
                        if self.rule_occurs_on(&rule, cur) {
                            past_dates_to_snapshot.push(cur.format("%Y-%m-%d").to_string());
                        }
                        cur += Duration::days(1);
                    }
                }

                let tx = self.connection.transaction()?;

                // 1. Freeze unrecorded past dates at the old time so historical days never drift
                if !past_dates_to_snapshot.is_empty() {
                    let existing_past: std::collections::HashSet<String> = {
                        let mut stmt = tx.prepare(
                            "SELECT occurrence_date FROM recurring_occurrences
                             WHERE rule_id = ?1 AND occurrence_date < ?2",
                        )?;
                        let mapped = stmt.query_map(params![rule.id, input.occurrence_date], |r| r.get(0))?;
                        mapped.collect::<Result<std::collections::HashSet<_>, _>>()?
                    };
                    for past_date in past_dates_to_snapshot {
                        if existing_past.contains(&past_date) {
                            continue;
                        }
                        let occ = RecurringOccurrenceDto::from_rule(&rule, &past_date);
                        let record = RecurringOccurrenceRecord {
                            override_start_min: rule.start_min,
                            override_duration: Some(rule.duration),
                            override_note: None,
                            occurrence: occ,
                        };
                        tx.execute(
                            "INSERT INTO recurring_occurrences (id, rule_id, occurrence_date, record_json)
                             VALUES (?1, ?2, ?3, ?4)",
                            params![record.occurrence.id, rule.id, past_date, serde_json::to_string(&record)?],
                        )?;
                    }
                }

                // 2. Update the SINGLE existing rule in-place (never duplicate into 2 rules!)
                tx.execute(
                    "UPDATE recurring_rules
                     SET mode = 'timeline', start_min = ?2, duration = ?3, updated_at = ?4
                     WHERE id = ?1 AND archived = 0",
                    params![rule.id, next_start_min, next_duration, now],
                )?;

                // 3. Reconcile existing records on >= target_date
                let future_rows: Vec<(String, String, String)> = {
                    let mut stmt = tx.prepare(
                        "SELECT id, occurrence_date, record_json
                         FROM recurring_occurrences
                         WHERE rule_id = ?1 AND occurrence_date >= ?2",
                    )?;
                    let mapped = stmt.query_map(params![rule.id, input.occurrence_date], |r| {
                        Ok((r.get(0)?, r.get(1)?, r.get(2)?))
                    })?;
                    mapped.collect::<Result<Vec<_>, _>>()?
                };

                for (row_id, occ_date, json) in future_rows {
                    let Ok(mut record) = serde_json::from_str::<RecurringOccurrenceRecord>(&json) else {
                        continue;
                    };
                    let has_subtask_progress = record.occurrence.subtasks.iter().any(|s| s.done);
                    let has_note_override = record.override_note.is_some();
                    if !record.occurrence.done && !record.occurrence.skipped && !has_subtask_progress && !has_note_override {
                        tx.execute("DELETE FROM recurring_occurrences WHERE id = ?1", [row_id])?;
                    } else if record.occurrence.done || (!record.occurrence.skipped && (has_subtask_progress || has_note_override)) {
                        record.override_start_min = None;
                        record.override_duration = None;
                        if occ_date == input.occurrence_date || !record.occurrence.done {
                            record.occurrence.mode = "timeline".into();
                            record.occurrence.start_min = Some(next_start_min);
                            record.occurrence.duration = next_duration;
                        }
                        tx.execute(
                            "UPDATE recurring_occurrences SET record_json = ?2 WHERE id = ?1",
                            params![row_id, serde_json::to_string(&record)?],
                        )?;
                    }
                }

                tx.commit()?;

                let mut updated_rule = rule;
                updated_rule.mode = "timeline".into();
                updated_rule.start_min = Some(next_start_min);
                updated_rule.duration = next_duration;
                updated_rule.updated_at = now;

                let saved_occ: Option<String> = self
                    .connection
                    .query_row(
                        "SELECT record_json FROM recurring_occurrences WHERE rule_id = ?1 AND occurrence_date = ?2",
                        params![updated_rule.id, input.occurrence_date],
                        |r| r.get(0),
                    )
                    .optional()?;
                let occurrence = if let Some(json) = saved_occ {
                    serde_json::from_str::<RecurringOccurrenceRecord>(&json)?.resolve_with_rule(Some(&updated_rule))
                } else {
                    RecurringOccurrenceDto::from_rule(&updated_rule, &input.occurrence_date)
                };
                let recurring_rules = self.list_recurring_rules()?;
                Ok(RescheduleRecurringResultDto {
                    scope: "this_and_future".into(),
                    recurring_rules,
                    occurrence,
                })
            }
            _ => Err(AppError::Schema("调整范围仅支持 single 或 this_and_future".into())),
        }
    }

    pub fn postpone_recurring_occurrence(
        &mut self,
        input: PostponeRecurringOccurrenceInput,
    ) -> AppResult<PostponeRecurringResultDto> {
        let source_date = validate_date(&input.occurrence_date, "发生日期")?;
        let target_date_naive = source_date
            .succ_opt()
            .ok_or_else(|| AppError::Schema("目标日期溢出".into()))?;
        let target_date = target_date_naive.format("%Y-%m-%d").to_string();

        let rule = self
            .list_recurring_rules()?
            .into_iter()
            .find(|r| r.id == input.rule_id && r.active)
            .ok_or_else(|| AppError::NotFound("原重复规则已暂停或归档，无法推迟".into()))?;

        let existing: Option<String> = self
            .connection
            .query_row(
                "SELECT record_json FROM recurring_occurrences WHERE rule_id = ?1 AND occurrence_date = ?2",
                params![input.rule_id, input.occurrence_date],
                |r| r.get(0),
            )
            .optional()?;

        let mut record = if let Some(json) = existing {
            serde_json::from_str::<RecurringOccurrenceRecord>(&json)?
        } else {
            if !self.rule_occurs_on(&rule, source_date) {
                return Err(AppError::NotFound("指定日期没有可推迟的重复事项".into()));
            }
            RecurringOccurrenceRecord {
                occurrence: RecurringOccurrenceDto::from_rule(&rule, &input.occurrence_date),
                override_start_min: None,
                override_duration: None,
                override_note: None,
            }
        };

        if record.occurrence.done {
            return Err(AppError::Domain("已完成的重复事项无需推迟".into()));
        }
        if record.occurrence.skipped {
            return Err(AppError::Domain("该重复事项已从当日移除".into()));
        }

        let target_existing: Option<String> = self
            .connection
            .query_row(
                "SELECT record_json FROM recurring_occurrences WHERE rule_id = ?1 AND occurrence_date = ?2",
                params![input.rule_id, &target_date],
                |r| r.get(0),
            )
            .optional()?;
        let has_target_occurrence = if let Some(json) = target_existing {
            !serde_json::from_str::<RecurringOccurrenceRecord>(&json)?.occurrence.skipped
        } else {
            self.rule_occurs_on(&rule, target_date_naive)
        };
        if has_target_occurrence {
            return Ok(PostponeRecurringResultDto {
                status: "blocked_duplicate".into(),
                target_date,
                message: Some(format!(
                    "{}月{}日已有同一重复事项，无需推迟",
                    target_date_naive.month(),
                    target_date_naive.day()
                )),
                occurrence: None,
                created_task: None,
            });
        }

        let resolved = record.clone().resolve_with_rule(Some(&rule));
        record.occurrence.skipped = true;
        let is_timeline = resolved.mode == "timeline";
        let task_input = TaskInput {
            title: resolved.title.clone(),
            note: resolved.note.clone(),
            mode: if is_timeline { "timeline".into() } else { "flex".into() },
            tag_id: resolved.tag_id.clone(),
            priority: resolved.priority.clone(),
            done: false,
            date: target_date.clone(),
            start_min: resolved.start_min.unwrap_or(9 * 60 + 30),
            duration: resolved.duration,
            date_start: target_date.clone(),
            date_end: target_date.clone(),
            subtasks: resolved
                .subtasks
                .iter()
                .map(|sub| SubtaskInput {
                    id: None,
                    text: sub.text.clone(),
                    done: sub.done,
                    auto_completed_by_parent: false,
                })
                .collect(),
            changed_subtask_done_ids: None,
            clear_conflicting_subtask_schedules: false,
        };
        let now = now_rfc3339();
        let record_json = serde_json::to_string(&record)?;

        let tx = self.connection.transaction()?;
        tx.execute(
            "INSERT INTO recurring_occurrences (id, rule_id, occurrence_date, record_json)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(rule_id, occurrence_date) DO UPDATE SET record_json = excluded.record_json",
            params![record.occurrence.id, input.rule_id, input.occurrence_date, record_json],
        )?;
        let created_task = Self::insert_task_in_tx(&tx, task_input, None, &now)?;
        tx.commit()?;

        Ok(PostponeRecurringResultDto {
            status: "postponed".into(),
            target_date,
            message: None,
            occurrence: Some(record.resolve_with_rule(Some(&rule))),
            created_task: Some(created_task),
        })
    }

    pub fn undo_postpone_recurring_occurrence(
        &mut self,
        input: UndoPostponeRecurringOccurrenceInput,
    ) -> AppResult<RecurringOccurrenceDto> {
        let _ = validate_date(&input.occurrence_date, "发生日期")?;
        let live_rule = self
            .list_recurring_rules()?
            .into_iter()
            .find(|r| r.id == input.rule_id);
        let rule_is_active = live_rule.as_ref().is_some_and(|r| r.active);

        let tx = self.connection.transaction()?;
        let existing: Option<String> = tx
            .query_row(
                "SELECT record_json FROM recurring_occurrences WHERE rule_id = ?1 AND occurrence_date = ?2",
                params![input.rule_id, input.occurrence_date],
                |r| r.get(0),
            )
            .optional()?;
        let json = existing.ok_or_else(|| AppError::NotFound("找不到可撤销的重复事项记录".into()))?;
        let mut record = serde_json::from_str::<RecurringOccurrenceRecord>(&json)?;
        record.occurrence.skipped = false;

        let has_overrides = record.override_start_min.is_some()
            || record.override_duration.is_some()
            || record.override_note.is_some();
        let has_subtask_progress = record.occurrence.subtasks.iter().any(|s| s.done);
        if !record.occurrence.done
            && !record.occurrence.skipped
            && (!has_overrides || !rule_is_active)
            && (!has_subtask_progress || !rule_is_active)
        {
            tx.execute(
                "DELETE FROM recurring_occurrences WHERE rule_id = ?1 AND occurrence_date = ?2",
                params![input.rule_id, input.occurrence_date],
            )?;
        } else {
            tx.execute(
                "UPDATE recurring_occurrences SET record_json = ?3 WHERE rule_id = ?1 AND occurrence_date = ?2",
                params![input.rule_id, input.occurrence_date, serde_json::to_string(&record)?],
            )?;
        }

        tx.execute("DELETE FROM tasks WHERE id = ?1", [&input.task_id])?;
        tx.commit()?;
        Ok(record.resolve_with_rule(live_rule.as_ref()))
    }
}

fn last_day_of_month(year: i32, month: u32) -> u32 {
    let (next_y, next_m) = if month == 12 {
        (year + 1, 1)
    } else {
        (year, month + 1)
    };
    NaiveDate::from_ymd_opt(next_y, next_m, 1)
        .and_then(|d| d.pred_opt())
        .map(|d| d.day())
        .unwrap_or(28)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_task_input(title: &str, mode: &str) -> TaskInput {
        TaskInput {
            title: title.into(),
            note: "备注内容".into(),
            mode: mode.into(),
            tag_id: "work".into(),
            priority: "P1".into(),
            done: false,
            date: "2026-11-26".into(),
            start_min: 16 * 60,
            duration: 60,
            date_start: "2026-11-26".into(),
            date_end: "2026-11-26".into(),
            changed_subtask_done_ids: None,
            clear_conflicting_subtask_schedules: false,
            subtasks: vec![
                SubtaskInput {
                    id: None,
                    text: "步骤一".into(),
                    done: true,
                    auto_completed_by_parent: false,
                },
                SubtaskInput {
                    id: None,
                    text: "步骤二".into(),
                    done: false,
                    auto_completed_by_parent: false,
                },
            ],
        }
    }

    #[test]
    fn trash_kind_only_clears_deleted_rows_in_the_requested_category() {
        let mut db = Database::in_memory().unwrap();
        let make_note = || NoteInput {
            title: "便签".into(), content: "正文".into(), tag_id: String::new(),
            group_id: String::new(), pinned: false, linked_date: String::new(),
        };
        let keep = db.create_task(sample_task_input("保留", "pool"), None).unwrap();
        let note = db.create_note(make_note()).unwrap();
        for kind in [TrashKind::Task, TrashKind::Note] {
            let task = db.create_task(sample_task_input("删除", "pool"), None).unwrap();
            let deleted = db.create_note(make_note()).unwrap();
            db.soft_delete_task(&task.id).unwrap();
            db.soft_delete_note(&deleted.id).unwrap();
            assert_eq!(db.empty_trash(kind).unwrap(), 1);
            assert_eq!(db.empty_trash(kind).unwrap(), 0);
            assert_eq!(db.get_task(&task.id).is_err(), matches!(kind, TrashKind::Task));
            assert_eq!(db.get_note(&deleted.id).is_err(), matches!(kind, TrashKind::Note));
            db.empty_trash(TrashKind::Task).unwrap();
            db.empty_trash(TrashKind::Note).unwrap();
            assert!(db.get_task(&keep.id).is_ok() && db.get_note(&note.id).is_ok());
        }
        assert!(serde_json::from_str::<TrashKind>(r#""all""#).is_err());
    }

    #[test]
    fn overdue_schedule_batch_rolls_back_and_undo_preserves_subtask_facts() {
        let mut db = Database::in_memory().unwrap();
        let timed = db.create_task(sample_task_input("晚了的定时任务", "timeline"), None).unwrap();
        let flex = db.create_task(sample_task_input("多日事项", "flex"), None).unwrap();
        let flex = db.set_subtask_schedule(&flex.id, &flex.subtasks[1].id, Some(SubtaskSchedule {
            date: flex.date.clone(), start_min: 540, duration: 30,
        })).unwrap();
        let change = |task: &TaskDto| TaskScheduleChange {
            task_id: task.id.clone(), expected_updated_at: task.updated_at.clone(),
            schedule: TaskScheduleState {
                mode: task.mode.clone(), done: task.done, date: task.date.clone(), start_min: task.start_min,
                date_start: task.date_start.clone(), date_end: task.date_end.clone(),
            },
        };
        let today = "2026-11-28".to_string();
        let mut carry = change(&timed);
        carry.schedule.date = today.clone();
        carry.schedule.start_min = 615;
        let mut stale = change(&flex);
        stale.expected_updated_at = "stale".into();
        assert!(db.update_task_schedules(vec![carry.clone(), stale]).is_err());
        assert_eq!(db.get_task(&timed.id).unwrap(), timed);

        let mut conflict = change(&flex);
        conflict.schedule.mode = "pool".into();
        assert!(db.update_task_schedules(vec![carry.clone(), conflict]).is_err());
        assert_eq!(db.get_task(&timed.id).unwrap(), timed);
        assert_eq!(db.get_task(&flex.id).unwrap(), flex);

        let mut extend = change(&flex);
        extend.schedule.date_end = today.clone();
        let saved = db.update_task_schedules(vec![carry, extend]).unwrap();
        assert_eq!(saved[0].date, today);
        assert_eq!(saved[0].note, timed.note);
        assert_eq!(saved[0].subtasks, timed.subtasks);
        assert_eq!(saved[1].date_start, flex.date_start);
        assert_eq!(saved[1].date_end, today);
        assert_eq!(saved[1].subtasks, flex.subtasks);

        let undo = [&timed, &flex].into_iter().zip(&saved).map(|(before, after)| {
            let mut edit = change(before);
            edit.expected_updated_at = after.updated_at.clone();
            edit
        }).collect();
        let reversed = db.update_task_schedules(undo).unwrap();
        for (mut after, before) in reversed.into_iter().zip([timed, flex]) {
            after.updated_at = before.updated_at.clone();
            assert_eq!(after, before);
        }
    }

    #[test]
    fn fresh_database_seeds_default_tags_and_settings() {
        let db = Database::in_memory().unwrap();
        let snap = db.get_workspace_snapshot().unwrap();
        assert_eq!(snap.tags.len(), 5);
        assert_eq!(snap.tags[0].name, "工作");
        assert_eq!(snap.tags[0].color, "blue");
        assert_eq!(snap.settings.get("ui.snap_step").map(String::as_str), Some("15"));
        assert_eq!(snap.settings.get("ui.show_lunar").map(String::as_str), Some("true"));
    }

    #[test]
    fn legacy_v1_database_is_backed_up_before_creating_current_schema() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("dayweave.sqlite3");
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch("CREATE TABLE legacy_tasks(id TEXT); INSERT INTO legacy_tasks VALUES ('old');")
                .unwrap();
        }
        let db = Database::open(&db_path).unwrap();
        assert!(dir.path().join("dayweave.v1.bak.sqlite3").exists());
        assert_eq!(db.list_tags().unwrap().len(), 5);
    }

    fn create_presnapshot_v2(path: &Path) {
        let conn = Connection::open(path).unwrap();
        conn.execute_batch(BASE_SCHEMA_SQL).unwrap();
        conn.execute_batch(holiday_calendar::MIGRATION).unwrap();
        Database::seed_defaults(&conn).unwrap();
        conn.execute_batch(r#"
            ALTER TABLE recurring_rules DROP COLUMN archived;
            CREATE TABLE recurring_occurrences (
                id TEXT PRIMARY KEY,
                rule_id TEXT NOT NULL REFERENCES recurring_rules(id) ON DELETE CASCADE,
                occurrence_date TEXT NOT NULL,
                done INTEGER NOT NULL DEFAULT 0,
                skipped INTEGER NOT NULL DEFAULT 0,
                override_start_min INTEGER NULL,
                override_duration INTEGER NULL,
                UNIQUE(rule_id, occurrence_date)
            );
            CREATE INDEX idx_recurring_occ_date ON recurring_occurrences(occurrence_date);
            INSERT INTO recurring_rules (id, title, note, frequency, start_min, starts_on, created_at, updated_at)
                VALUES ('r1', '站会', '规则备注', 'daily', 540, '2026-11-23', 'old', 'old');
            INSERT INTO recurring_occurrences VALUES
                ('old-completed', 'r1', '2026-11-23', 1, 0, 607, 35),
                ('old-skipped', 'r1', '2026-11-24', 0, 1, NULL, NULL);
            INSERT INTO tasks (id, title, mode, date, date_start, date_end, created_at, updated_at)
                VALUES ('t1', '待保留任务', 'pool', '2026-11-23', '2026-11-23', '2026-11-23', 'old', 'old');
            INSERT INTO drafts (id, title, date_start, date_end, updated_at)
                VALUES ('d1', '待保留草稿', '2026-11-23', '2026-11-23', 'old');
            UPDATE ui_settings SET value = '30' WHERE key = 'ui.snap_step';
            PRAGMA user_version = 2;
        "#).unwrap();
    }

    #[test]
    fn presnapshot_v2_upgrades_without_reset_or_duplicate_occurrences() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v2.sqlite3");
        create_presnapshot_v2(&path);
        let original = Connection::open(&path).unwrap();
        assert!(original.prepare("SELECT id FROM recurring_rules WHERE archived = 0").is_err());
        drop(original);

        let mut db = Database::open(&path).unwrap();
        let snapshot = db.get_workspace_snapshot().unwrap();
        assert_eq!(snapshot.tasks[0].id, "t1");
        assert_eq!(snapshot.drafts[0].id, "d1");
        assert_eq!(snapshot.recurring_rules[0].id, "r1");
        assert_eq!(snapshot.settings["ui.snap_step"], "30");
        assert!(!dir.path().join("dayweave.v1.bak.sqlite3").exists());

        let range = |db: &Database| db.list_recurring_occurrences_range("2026-11-23", "2026-11-24").unwrap();
        let recorded = range(&db);
        assert_eq!(recorded.len(), 1);
        assert_eq!(recorded[0].id, "old-completed");
        assert!(recorded[0].done);
        assert_eq!(recorded[0].start_min, Some(607));
        assert_eq!(recorded[0].duration, 35);
        assert_eq!(recorded[0].note, "规则备注");
        db.archive_recurring_rule("r1").unwrap();
        drop(db);

        let db = Database::open(&path).unwrap();
        assert!(db.get_workspace_snapshot().unwrap().recurring_rules.is_empty());
        assert_eq!(range(&db), recorded);
        let version: i64 = db.connection.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        let count: i64 = db.connection.query_row("SELECT COUNT(*) FROM recurring_occurrences", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 2);
    }

    #[test]
    fn presnapshot_v2_migration_failure_leaves_original_schema_and_data() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v2.sqlite3");
        create_presnapshot_v2(&path);
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch("PRAGMA foreign_keys = OFF; UPDATE recurring_occurrences SET rule_id = 'missing' WHERE id = 'old-completed';").unwrap();
        drop(conn);

        assert!(Database::open(&path).is_err());
        let conn = Connection::open(&path).unwrap();
        let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(version, 2);
        assert!(conn.prepare("SELECT archived FROM recurring_rules").is_err());
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM recurring_occurrences WHERE done = 1 OR skipped = 1", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 2);
        assert!(!dir.path().join("dayweave.v1.bak.sqlite3").exists());
    }

    #[test]
    fn subtask_order_survives_workspace_reload() {
        let mut db = Database::in_memory().unwrap();
        let mut input = sample_task_input("子任务排序", "flex");
        let created = db.create_task(input.clone(), None).unwrap();
        let mut expected = created.subtasks;
        expected.reverse();
        input.subtasks = expected.iter().map(|s| SubtaskInput {
            id: Some(s.id.clone()), text: s.text.clone(), done: s.done, auto_completed_by_parent: s.auto_completed_by_parent,
        }).collect();
        db.update_task(&created.id, input).unwrap();
        let trash = db.create_task(sample_task_input("回收站任务", "pool"), None).unwrap();
        db.soft_delete_task(&trash.id).unwrap();
        let snapshot = db.get_workspace_snapshot().unwrap();
        assert_eq!(snapshot.tasks[0].subtasks, expected);
        assert_eq!(snapshot.trash[0].subtasks, trash.subtasks);
    }

    #[test]
    fn workspace_settings_exclude_local_service_secrets() {
        let mut db = Database::in_memory().unwrap();
        db.set_ui_setting("mcp.token", "dummy-token").unwrap();
        db.set_ui_setting("ui.theme_mode", "dark").unwrap();
        let snapshot = db.get_workspace_snapshot().unwrap();
        assert!(snapshot.settings.keys().all(|key| !key.starts_with("mcp.")));
        assert_eq!(snapshot.settings["ui.theme_mode"], "dark");
        assert_eq!(db.get_ui_setting("mcp.token").unwrap().as_deref(), Some("dummy-token"));
    }

    #[test]
    fn task_subtasks_soft_delete_restore_and_purge_flow() {
        let mut db = Database::in_memory().unwrap();
        let created = db.create_task(sample_task_input("编写重构代码", "timeline"), None).unwrap();
        assert_eq!(created.subtasks.len(), 2);
        assert!(created.subtasks[0].done);

        let mut upd = sample_task_input("编写重构代码（已更新）", "pool");
        upd.done = true;
        upd.subtasks.pop();
        let updated = db.update_task(&created.id, upd).unwrap();
        assert_eq!(updated.mode, "pool");
        assert!(updated.done);
        assert_eq!(updated.subtasks.len(), 1);

        let trashed = db.soft_delete_task(&created.id).unwrap();
        assert!(trashed.deleted_at.is_some());
        assert!(db.list_tasks(false).unwrap().is_empty());
        assert_eq!(db.list_tasks(true).unwrap().len(), 1);

        let restored = db.restore_task(&created.id).unwrap();
        assert!(restored.deleted_at.is_none());
        assert_eq!(db.list_tasks(false).unwrap().len(), 1);

        db.soft_delete_task(&created.id).unwrap();
        db.purge_task(&created.id).unwrap();
        assert!(db.list_tasks(true).unwrap().is_empty());
    }

    #[test]
    fn non_flex_tasks_and_drafts_collapse_multi_day_spans() {
        let mut db = Database::in_memory().unwrap();

        let mut pool_inp = sample_task_input("池子任务不保留多日", "pool");
        pool_inp.date = "2026-11-26".into();
        pool_inp.date_start = "2026-12-01".into();
        pool_inp.date_end = "2026-12-03".into();
        let pool_task = db.create_task(pool_inp, None).unwrap();
        assert_eq!(pool_task.date_start, "2026-11-26");
        assert_eq!(pool_task.date_end, "2026-11-26");

        let mut flex_inp = sample_task_input("多日不限时任务", "flex");
        flex_inp.date_start = "2026-12-01".into();
        flex_inp.date_end = "2026-12-03".into();
        let flex_task = db.create_task(flex_inp, None).unwrap();
        assert_eq!(flex_task.date_start, "2026-12-01");
        assert_eq!(flex_task.date_end, "2026-12-03");

        let mut to_timeline = sample_task_input("切换为时间轴单日", "timeline");
        to_timeline.date = "2026-11-27".into();
        to_timeline.date_start = "2026-12-01".into();
        to_timeline.date_end = "2026-12-03".into();
        let moved = db.update_task(&flex_task.id, to_timeline).unwrap();
        assert_eq!(moved.date_start, "2026-11-27");
        assert_eq!(moved.date_end, "2026-11-27");

        let pool_draft = db
            .upsert_draft(DraftInput {
                id: None,
                title: "池子草稿".into(),
                note: "".into(),
                mode: "pool".into(),
                tag_id: "work".into(),
                priority: "".into(),
                duration: 30,
                start_min: 600,
                date_start: "2026-12-01".into(),
                date_end: "2026-12-03".into(),
            })
            .unwrap();
        assert_eq!(pool_draft.date_start, "2026-12-01");
        assert_eq!(pool_draft.date_end, "2026-12-01");

        let flex_draft = db
            .upsert_draft(DraftInput {
                id: None,
                title: "多日草稿".into(),
                note: "".into(),
                mode: "flex".into(),
                tag_id: "work".into(),
                priority: "".into(),
                duration: 30,
                start_min: 600,
                date_start: "2026-12-01".into(),
                date_end: "2026-12-03".into(),
            })
            .unwrap();
        assert_eq!(flex_draft.date_start, "2026-12-01");
        assert_eq!(flex_draft.date_end, "2026-12-03");
    }

    #[test]
    fn tag_crud_and_cascade_clear() {
        let mut db = Database::in_memory().unwrap();
        let tg = db.create_tag("#副业", "emerald", None).unwrap();
        assert_eq!(tg.name, "副业");
        assert_eq!(tg.parent_id, "");
        let mut inp = sample_task_input("副业任务", "pool");
        inp.tag_id = tg.id.clone();
        let task = db.create_task(inp, None).unwrap();
        assert_eq!(task.tag_id, tg.id);
        let draft = db.upsert_draft(DraftInput {
            id: None,
            title: "副业草稿".into(),
            note: "草稿内容".into(),
            mode: "pool".into(),
            tag_id: tg.id.clone(),
            priority: "".into(),
            duration: 30,
            start_min: 600,
            date_start: "2026-10-01".into(),
            date_end: "2026-10-01".into(),
        }).unwrap();
        assert_eq!(draft.tag_id, tg.id);

        // Rename and recolor keep the same tag id so tasks/drafts automatically reflect changes
        let updated = db.update_tag(&tg.id, "#独立开发", "indigo", None).unwrap();
        assert_eq!((updated.id.as_str(), updated.name.as_str(), updated.color.as_str()), (tg.id.as_str(), "独立开发", "indigo"));
        // Color-only change with same name is allowed
        let recolored = db.update_tag(&tg.id, "独立开发", "rose", None).unwrap();
        assert_eq!((recolored.name.as_str(), recolored.color.as_str()), ("独立开发", "rose"));
        // Duplicate against another existing tag is rejected
        let other = db.create_tag("复盘", "amber", None).unwrap();
        assert!(db.update_tag(&tg.id, "复盘", "blue", None).is_err());
        assert!(db.update_tag("tg-nonexistent", "任意", "blue", None).is_err());
        db.delete_tag(&other.id).unwrap();

        db.delete_tag(&tg.id).unwrap();
        let reloaded = db.get_task(&task.id).unwrap();
        assert_eq!(reloaded.tag_id, "");
        let drafts = db.list_drafts().unwrap();
        assert_eq!((&drafts[0].id, drafts[0].tag_id.as_str(), drafts[0].note.as_str()), (&draft.id, "", "草稿内容"));

        // Deleting down to last tag succeeds; deleting the last remaining tag fails
        let remaining = db.list_tags().unwrap();
        for t in remaining.iter().skip(1) {
            db.delete_tag(&t.id).unwrap();
        }
        assert!(db.delete_tag(&remaining[0].id).is_err());
    }

    #[test]
    fn quick_tag_pair_is_atomic_and_inherits_color() {
        let mut db = Database::in_memory().unwrap();
        let before = db.list_tags().unwrap();
        assert!(db.create_tag_pair("新项目", "工作", "rose").is_err());
        assert!(db.create_tag_pair("新项目", "新项目", "rose").is_err());
        assert!(db.create_tag_pair("新项目", "", "rose").is_err());
        assert_eq!(db.list_tags().unwrap(), before);

        let (parent, child) = db.create_tag_pair("新项目", "联调", "emerald").unwrap();
        assert!(parent.parent_id.is_empty());
        assert_eq!(child.parent_id, parent.id);
        assert_eq!(parent.color, "emerald");
        assert_eq!(child.color, parent.color);
        let tags = db.list_tags().unwrap();
        assert_eq!(tags.len(), before.len() + 2);
        assert!(tags.contains(&parent) && tags.contains(&child));
        assert!(db.create_tag_pair("新项目", "其他", "blue").is_err());
        assert_eq!(db.list_tags().unwrap(), tags);
    }

    #[test]
    fn secondary_tags_inherit_color_enforce_uniqueness_and_delete_rules() {
        let mut db = Database::in_memory().unwrap();
        // Secondary tag adopts parent color even if another color is supplied
        let sub_a = db.create_tag("项目A", "rose", Some("work")).unwrap();
        assert_eq!((sub_a.name.as_str(), sub_a.color.as_str(), sub_a.parent_id.as_str()), ("项目A", "blue", "work"));
        let sub_b = db.create_tag("项目B", "amber", Some("work")).unwrap();
        assert_eq!(sub_b.color, "blue");

        // Global case-insensitive uniqueness across levels
        assert!(db.create_tag("项目a", "emerald", Some("study")).is_err());
        assert!(db.create_tag("工作", "emerald", Some("study")).is_err());
        // Strict 2-level limit: cannot nest under secondary tag
        assert!(db.create_tag("子子任务", "blue", Some(&sub_a.id)).is_err());
        // Parent with children cannot be converted into a secondary tag
        assert!(db.update_tag("work", "工作", "blue", Some("study")).is_err());

        // Recoloring parent automatically syncs all child tags' colors
        let updated_work = db.update_tag("work", "工作", "indigo", None).unwrap();
        assert_eq!(updated_work.color, "indigo");
        let tags = db.list_tags().unwrap();
        assert_eq!(tags.iter().find(|t| t.id == sub_a.id).unwrap().color, "indigo");
        assert_eq!(tags.iter().find(|t| t.id == sub_b.id).unwrap().color, "indigo");

        // Moving child tag to another parent adopts the new parent's color
        let moved_b = db.update_tag(&sub_b.id, "项目B", "rose", Some("study")).unwrap();
        assert_eq!((moved_b.parent_id.as_str(), moved_b.color.as_str()), ("study", "emerald"));
        // Moving back under work
        let moved_back = db.update_tag(&sub_b.id, "项目B", "blue", Some("work")).unwrap();
        assert_eq!((moved_back.parent_id.as_str(), moved_back.color.as_str()), ("work", "indigo"));

        // Attach task, draft, note, recurring rule to sub_a and sub_b
        let mut inp_a = sample_task_input("项目A任务", "pool");
        inp_a.tag_id = sub_a.id.clone();
        let task_a = db.create_task(inp_a, None).unwrap();
        let draft_a = db.upsert_draft(DraftInput {
            id: None,
            title: "项目A草稿".into(),
            note: "".into(),
            mode: "pool".into(),
            tag_id: sub_a.id.clone(),
            priority: "".into(),
            duration: 30,
            start_min: 600,
            date_start: "2026-10-01".into(),
            date_end: "2026-10-01".into(),
        }).unwrap();
        let note_a = db.create_note(NoteInput {
            title: "项目A纪要".into(),
            content: "正文".into(),
            tag_id: sub_a.id.clone(),
            group_id: "".into(),
            pinned: false,
            linked_date: "".into(),
        }).unwrap();
        let rule_a = db.create_recurring_rule(RecurringRuleInput {
            title: "项目A站会".into(),
            note: "".into(),
            tag_id: sub_a.id.clone(),
            priority: "".into(),
            frequency: "daily".into(),
            interval: 1,
            weekdays: vec![],
            month_day: None,
            mode: "flex".into(),
            start_min: None,
            duration: 30,
            starts_on: "2026-10-01".into(),
            ends_on: None,
            active: true,
            subtasks: vec![],
        }).unwrap();

        // Deleting a secondary tag falls back all linked records to its parent tag
        db.delete_tag(&sub_a.id).unwrap();
        assert_eq!(db.get_task(&task_a.id).unwrap().tag_id, "work");
        assert_eq!(db.list_drafts().unwrap().iter().find(|d| d.id == draft_a.id).unwrap().tag_id, "work");
        assert_eq!(db.get_note(&note_a.id).unwrap().tag_id, "work");
        assert_eq!(db.list_recurring_rules().unwrap().iter().find(|r| r.id == rule_a.id).unwrap().tag_id, "work");

        // Attach a task to sub_b and delete parent "work" (Plan B: cascade delete children & clear tags)
        let mut inp_b = sample_task_input("项目B任务", "pool");
        inp_b.tag_id = sub_b.id.clone();
        let task_b = db.create_task(inp_b, None).unwrap();

        db.delete_tag("work").unwrap();
        let remaining_tags = db.list_tags().unwrap();
        assert!(remaining_tags.iter().all(|t| t.id != "work" && t.id != sub_b.id));
        assert_eq!(db.get_task(&task_a.id).unwrap().tag_id, "");
        assert_eq!(db.get_task(&task_b.id).unwrap().tag_id, "");
        assert_eq!(db.list_drafts().unwrap().iter().find(|d| d.id == draft_a.id).unwrap().tag_id, "");
        assert_eq!(db.get_note(&note_a.id).unwrap().tag_id, "");
        assert_eq!(db.list_recurring_rules().unwrap().iter().find(|r| r.id == rule_a.id).unwrap().tag_id, "");

        // Deleting the last top-level tag that still has children must be rejected (0 tags would remain)
        for t in remaining_tags.iter().skip(1) {
            db.delete_tag(&t.id).unwrap();
        }
        let last_parent = &remaining_tags[0];
        let _last_child = db.create_tag("仅存子标签", "blue", Some(&last_parent.id)).unwrap();
        assert!(db.delete_tag(&last_parent.id).is_err());
    }

    #[test]
    fn v10_database_migrates_to_v11_tag_hierarchy() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("v10.sqlite3");
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                r#"
                PRAGMA user_version = 10;
                CREATE TABLE tags (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL UNIQUE,
                    color TEXT NOT NULL,
                    sort_order INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL
                );
                INSERT INTO tags (id, name, color, sort_order, created_at)
                VALUES ('work', '工作', 'blue', 0, '2026-01-01T00:00:00+08:00');
                CREATE TABLE tasks (
                    id TEXT PRIMARY KEY, title TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
                    mode TEXT NOT NULL, tag_id TEXT NOT NULL DEFAULT '', priority TEXT NOT NULL DEFAULT '',
                    done INTEGER NOT NULL DEFAULT 0, date TEXT NOT NULL, start_min INTEGER NOT NULL DEFAULT 1020,
                    duration INTEGER NOT NULL DEFAULT 60, date_start TEXT NOT NULL, date_end TEXT NOT NULL,
                    deleted_at TEXT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, cancelled_at TEXT NULL
                );
                CREATE TABLE task_subtasks (
                    id TEXT PRIMARY KEY, task_id TEXT NOT NULL, text TEXT NOT NULL,
                    done INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0,
                    completed_at TEXT NULL, scheduled_date TEXT NULL, scheduled_start_min INTEGER NULL,
                    scheduled_duration INTEGER NULL, auto_completed_by_parent INTEGER NOT NULL DEFAULT 0
                );
                CREATE TABLE drafts (
                    id TEXT PRIMARY KEY, title TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
                    mode TEXT NOT NULL DEFAULT 'pool', tag_id TEXT NOT NULL DEFAULT '',
                    priority TEXT NOT NULL DEFAULT 'P2', duration INTEGER NOT NULL DEFAULT 60,
                    start_min INTEGER NOT NULL DEFAULT 1020, date_start TEXT NOT NULL, date_end TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE recurring_rules (
                    id TEXT PRIMARY KEY, title TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
                    tag_id TEXT NOT NULL DEFAULT '', priority TEXT NOT NULL DEFAULT '',
                    frequency TEXT NOT NULL, weekdays_json TEXT NOT NULL DEFAULT '[]', month_day INTEGER NULL,
                    mode TEXT NOT NULL DEFAULT 'timeline', start_min INTEGER NULL, duration INTEGER NOT NULL DEFAULT 60,
                    starts_on TEXT NOT NULL, ends_on TEXT NULL, active INTEGER NOT NULL DEFAULT 1,
                    archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                    interval_count INTEGER NOT NULL DEFAULT 1, subtasks_json TEXT NOT NULL DEFAULT '[]'
                );
                CREATE TABLE recurring_occurrences (
                    id TEXT PRIMARY KEY, rule_id TEXT NOT NULL, occurrence_date TEXT NOT NULL, record_json TEXT NOT NULL
                );
                CREATE TABLE ui_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE note_groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
                CREATE TABLE notes (id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', content TEXT NOT NULL DEFAULT '', tag_id TEXT NOT NULL DEFAULT '', group_id TEXT NOT NULL DEFAULT '', pinned INTEGER NOT NULL DEFAULT 0, linked_date TEXT NOT NULL DEFAULT '', deleted_at TEXT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
                CREATE TABLE pomodoro_sessions (id TEXT PRIMARY KEY, date TEXT NOT NULL, phase TEXT NOT NULL, task_id TEXT NULL, subtask_id TEXT NULL, task_title_snapshot TEXT NULL, planned_minutes INTEGER NOT NULL, actual_seconds INTEGER NOT NULL, started_at TEXT NOT NULL, ended_at TEXT NOT NULL, completed INTEGER NOT NULL DEFAULT 1);
                "#,
            )
            .unwrap();
            conn.execute_batch(holiday_calendar::MIGRATION).unwrap();
        }
        let mut db = Database::open(&db_path).unwrap();
        let tags = db.list_tags().unwrap();
        assert_eq!(tags.len(), 1);
        assert_eq!(tags[0].parent_id, "");
        let sub = db.create_tag("后端重构", "rose", Some("work")).unwrap();
        assert_eq!((sub.parent_id.as_str(), sub.color.as_str()), ("work", "blue"));
    }

    #[test]
    fn converting_draft_and_creating_task_are_atomic() {
        let mut db = Database::in_memory().unwrap();
        let draft = db
            .upsert_draft(DraftInput {
                id: None,
                title: "半成品草稿".into(),
                note: "草稿内容".into(),
                mode: "pool".into(),
                tag_id: "focus".into(),
                priority: "P1".into(),
                duration: 45,
                start_min: 17 * 60,
                date_start: "2026-11-26".into(),
                date_end: "2026-11-26".into(),
            })
            .unwrap();
        assert_eq!(db.list_drafts().unwrap().len(), 1);
        db.connection.execute_batch(
            "CREATE TEMP TRIGGER reject_draft_delete BEFORE DELETE ON drafts
             BEGIN SELECT RAISE(ABORT, 'test delete failure'); END;",
        ).unwrap();
        assert!(db.create_task(sample_task_input("转换草稿", "pool"), Some(&draft.id)).is_err());
        assert!(db.list_tasks(false).unwrap().is_empty());
        assert!(db.load_subtasks_map().unwrap().is_empty());
        assert_eq!(db.list_drafts().unwrap()[0].id, draft.id);
        db.connection.execute_batch("DROP TRIGGER reject_draft_delete").unwrap();
        let saved = db.create_task(sample_task_input("转换草稿", "pool"), Some(&draft.id)).unwrap();
        assert!(db.list_drafts().unwrap().is_empty());
        assert_eq!(saved.subtasks.len(), 2);
        assert!(db.create_task(sample_task_input("重复转换", "pool"), Some(&draft.id)).is_err());
        assert_eq!(db.list_tasks(false).unwrap().len(), 1);
    }

    #[test]
    fn recorded_occurrences_survive_schedule_changes_and_archiving() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("fresh.sqlite3");
        let mut db = Database::open(&path).unwrap();

        let mut input = RecurringRuleInput {
                title: "晨间站会".into(),
                note: "".into(),
                tag_id: "work".into(),
                priority: "P2".into(),
                frequency: "weekdays".into(),
                interval: 1,
                weekdays: vec![],
                month_day: None,
                mode: "timeline".into(),
                start_min: Some(9 * 60 + 30),
                duration: 30,
                starts_on: "2026-11-23".into(),
                ends_on: None,
                active: true,
                subtasks: vec![],
        };
        let rule = db.create_recurring_rule(input.clone()).unwrap();
        let occs = db
            .list_recurring_occurrences_range("2026-11-23", "2026-11-29")
            .unwrap();
        // Mon..Fri = 5 weekdays in that week
        assert_eq!(occs.len(), 5);

        let updated_occ = db
            .set_recurring_occurrence_state(RecurringOccurrenceStateInput {
                rule_id: rule.id.clone(),
                occurrence_date: "2026-11-26".into(),
                done: Some(true),
                skipped: None,
                override_start_min: Some(Some(10 * 60)),
                override_duration: None,
                override_note: None,
            })
            .unwrap();
        assert!(updated_occ.done);
        assert_eq!(updated_occ.start_min, Some(10 * 60));
        let range = |db: &Database| db.list_recurring_occurrences_range("2026-11-23", "2026-11-29").unwrap();
        assert_eq!(range(&db).len(), 5);
        db.toggle_recurring_rule(&rule.id, false).unwrap();
        assert_eq!(range(&db), vec![updated_occ.clone()]);

        input.title = "改到周二".into();
        input.frequency = "weekly".into();
        input.weekdays = vec![2];
        input.start_min = Some(15 * 60);
        input.duration = 60;
        db.update_recurring_rule(&rule.id, input.clone()).unwrap();
        let after_edit = range(&db);
        assert_eq!(after_edit.len(), 2);
        assert_eq!(after_edit[0].occurrence_date, "2026-11-24");
        assert_eq!(after_edit[0].title, input.title);
        assert_eq!(after_edit[0].start_min, input.start_min);
        assert_eq!(after_edit[1], updated_occ);

        db.archive_recurring_rule(&rule.id).unwrap();
        // The previous package already used snapshots but still reported schema version 2.
        db.connection.execute_batch("ALTER TABLE task_subtasks DROP COLUMN scheduled_duration;
            ALTER TABLE task_subtasks DROP COLUMN scheduled_start_min;
            ALTER TABLE task_subtasks DROP COLUMN scheduled_date;
            ALTER TABLE task_subtasks DROP COLUMN completed_at;").unwrap();
        db.connection.pragma_update(None, "user_version", 2).unwrap();
        drop(db);
        let mut db = Database::open(&path).unwrap();
        assert!(db.list_recurring_rules().unwrap().is_empty());
        assert!(db.toggle_recurring_rule(&rule.id, true).is_err());
        assert!(db.update_recurring_rule(&rule.id, input).is_err());
        assert_eq!(range(&db), vec![updated_occ.clone()]);
        assert!(db.list_recurring_occurrences_range("2026-11-30", "2026-12-06").unwrap().is_empty());
        let changed = db.set_recurring_occurrence_state(RecurringOccurrenceStateInput {
            rule_id: rule.id,
            occurrence_date: updated_occ.occurrence_date.clone(),
            done: Some(false),
            skipped: None,
            override_start_min: None,
            override_duration: None,
            override_note: None,
        }).unwrap();
        assert_eq!(changed, RecurringOccurrenceDto { done: false, ..updated_occ });
        assert!(range(&db).is_empty());
    }

    #[test]
    fn pausing_archiving_unchecking_and_skipping_recurring_occurrences() {
        let mut db = Database::in_memory().unwrap();
        let rule = db
            .create_recurring_rule(RecurringRuleInput {
                title: "每日例会".into(),
                note: "".into(),
                tag_id: "work".into(),
                priority: "".into(),
                frequency: "daily".into(),
                interval: 1,
                weekdays: vec![],
                month_day: None,
                mode: "timeline".into(),
                start_min: Some(9 * 60 + 30),
                duration: 30,
                starts_on: "2026-11-26".into(),
                ends_on: Some("2026-11-28".into()),
                active: true,
                subtasks: vec![],
            })
            .unwrap();
        let range = |db: &Database| db.list_recurring_occurrences_range("2026-11-26", "2026-11-28").unwrap();
        assert_eq!(range(&db).len(), 3);

        // Check then uncheck 2026-11-27 -> should not permanently lock the day when paused
        db.set_recurring_occurrence_state(RecurringOccurrenceStateInput {
            rule_id: rule.id.clone(),
            occurrence_date: "2026-11-27".into(),
            done: Some(true),
            skipped: None,
            override_start_min: None,
            override_duration: None,
            override_note: None,
        })
        .unwrap();
        db.set_recurring_occurrence_state(RecurringOccurrenceStateInput {
            rule_id: rule.id.clone(),
            occurrence_date: "2026-11-27".into(),
            done: Some(false),
            skipped: None,
            override_start_min: None,
            override_duration: None,
            override_note: None,
        })
        .unwrap();

        // Mark 2026-11-26 completed (execution history)
        let done_occ = db
            .set_recurring_occurrence_state(RecurringOccurrenceStateInput {
                rule_id: rule.id.clone(),
                occurrence_date: "2026-11-26".into(),
                done: Some(true),
                skipped: None,
                override_start_min: None,
                override_duration: None,
                override_note: None,
            })
            .unwrap();

        // Pausing hides uncompleted 2026-11-27 and 2026-11-28 while keeping completed 2026-11-26
        db.toggle_recurring_rule(&rule.id, false).unwrap();
        assert_eq!(range(&db), vec![done_occ.clone()]);

        // Re-enabling and skipping 2026-11-27 hides only that single day
        db.toggle_recurring_rule(&rule.id, true).unwrap();
        assert_eq!(range(&db).len(), 3);
        db.set_recurring_occurrence_state(RecurringOccurrenceStateInput {
            rule_id: rule.id.clone(),
            occurrence_date: "2026-11-27".into(),
            done: None,
            skipped: Some(true),
            override_start_min: None,
            override_duration: None,
            override_note: None,
        })
        .unwrap();
        let after_skip: Vec<String> = range(&db).into_iter().map(|o| o.occurrence_date).collect();
        assert_eq!(after_skip, vec!["2026-11-26", "2026-11-28"]);

        // Archiving removes uncompleted 2026-11-28, preserves completed 2026-11-26, and skipping removes completed too
        db.archive_recurring_rule(&rule.id).unwrap();
        assert_eq!(range(&db), vec![done_occ]);
        db.set_recurring_occurrence_state(RecurringOccurrenceStateInput {
            rule_id: rule.id,
            occurrence_date: "2026-11-26".into(),
            done: None,
            skipped: Some(true),
            override_start_min: None,
            override_duration: None,
            override_note: None,
        })
        .unwrap();
        assert!(range(&db).is_empty());
    }

    #[test]
    fn reschedule_recurring_single_and_this_and_future_preserve_history() {
        let mut db = Database::in_memory().unwrap();
        let rule = db
            .create_recurring_rule(RecurringRuleInput {
                title: "晨间站会".into(),
                note: "同步进度".into(),
                tag_id: "work".into(),
                priority: "P2".into(),
                frequency: "daily".into(),
                interval: 1,
                weekdays: vec![],
                month_day: None,
                mode: "timeline".into(),
                start_min: Some(9 * 60 + 30),
                duration: 30,
                starts_on: "2026-11-25".into(),
                ends_on: None,
                active: true,
                subtasks: vec![],
            })
            .unwrap();

        // 1. Single-occurrence reschedule only changes 2026-11-26
        let single = db
            .reschedule_recurring_occurrence(RescheduleRecurringOccurrenceInput {
                rule_id: rule.id.clone(),
                occurrence_date: "2026-11-26".into(),
                start_min: 10 * 60,
                duration: 45,
                scope: "single".into(),
            })
            .unwrap();
        assert_eq!(single.occurrence.start_min, Some(10 * 60));
        assert_eq!(single.occurrence.duration, 45);
        let occs_after_single = db
            .list_recurring_occurrences_range("2026-11-25", "2026-11-28")
            .unwrap();
        let by_date = |list: &[RecurringOccurrenceDto], d: &str| {
            list.iter().find(|o| o.occurrence_date == d).unwrap().clone()
        };
        assert_eq!(by_date(&occs_after_single, "2026-11-25").start_min, Some(9 * 60 + 30));
        assert_eq!(by_date(&occs_after_single, "2026-11-26").start_min, Some(10 * 60));
        assert_eq!(by_date(&occs_after_single, "2026-11-27").start_min, Some(9 * 60 + 30));

        // Mark 2026-11-27 done and 2026-11-28 skipped before splitting at 2026-11-27
        db.set_recurring_occurrence_state(RecurringOccurrenceStateInput {
            rule_id: rule.id.clone(),
            occurrence_date: "2026-11-27".into(),
            done: Some(true),
            skipped: None,
            override_start_min: None,
            override_duration: None,
            override_note: None,
        })
        .unwrap();
        db.set_recurring_occurrence_state(RecurringOccurrenceStateInput {
            rule_id: rule.id.clone(),
            occurrence_date: "2026-11-28".into(),
            done: None,
            skipped: Some(true),
            override_start_min: None,
            override_duration: None,
            override_note: None,
        })
        .unwrap();

        // 2. Reschedule this_and_future at 2026-11-27 updates the SINGLE rule in-place while freezing past dates
        let split = db
            .reschedule_recurring_occurrence(RescheduleRecurringOccurrenceInput {
                rule_id: rule.id.clone(),
                occurrence_date: "2026-11-27".into(),
                start_min: 11 * 60,
                duration: 60,
                scope: "this_and_future".into(),
            })
            .unwrap();
        assert_eq!(split.recurring_rules.len(), 1);
        assert_eq!(split.recurring_rules[0].id, rule.id);
        assert_eq!(split.recurring_rules[0].start_min, Some(11 * 60));
        assert_eq!(split.recurring_rules[0].duration, 60);
        assert_eq!(split.occurrence.start_min, Some(11 * 60));
        assert_eq!(split.occurrence.duration, 60);
        assert!(split.occurrence.done);

        let occs_after_split = db
            .list_recurring_occurrences_range("2026-11-25", "2026-11-29")
            .unwrap();
        // Past dates keep their original / single-overridden times
        assert_eq!(by_date(&occs_after_split, "2026-11-25").start_min, Some(9 * 60 + 30));
        assert_eq!(by_date(&occs_after_split, "2026-11-26").start_min, Some(10 * 60));
        // 2026-11-27 & 2026-11-29 use new time; 2026-11-28 stays skipped
        assert_eq!(by_date(&occs_after_split, "2026-11-27").start_min, Some(11 * 60));
        assert!(by_date(&occs_after_split, "2026-11-27").done);
        assert!(occs_after_split.iter().all(|o| o.occurrence_date != "2026-11-28"));
        assert_eq!(by_date(&occs_after_split, "2026-11-29").start_min, Some(11 * 60));
        assert_eq!(by_date(&occs_after_split, "2026-11-29").duration, 60);
    }

    #[test]
    fn archive_and_restore_recurring_rule_roundtrip() {
        let mut db = Database::in_memory().unwrap();
        let rule = db
            .create_recurring_rule(RecurringRuleInput {
                title: "每日复盘".into(),
                note: "".into(),
                tag_id: "work".into(),
                priority: "".into(),
                frequency: "daily".into(),
                interval: 1,
                weekdays: vec![],
                month_day: None,
                mode: "timeline".into(),
                start_min: Some(18 * 60),
                duration: 30,
                starts_on: "2026-11-25".into(),
                ends_on: None,
                active: true,
                subtasks: vec![],
            })
            .unwrap();

        let archived = db.archive_recurring_rule(&rule.id).unwrap();
        assert_eq!(archived.id, rule.id);
        assert!(!archived.active);
        let snap_after_archive = db.get_workspace_snapshot().unwrap();
        assert!(snap_after_archive.recurring_rules.is_empty());
        assert_eq!(snap_after_archive.archived_recurring_rules.len(), 1);
        assert_eq!(snap_after_archive.archived_recurring_rules[0].id, rule.id);

        let restored = db.restore_recurring_rule(&rule.id).unwrap();
        assert_eq!(restored.id, rule.id);
        assert!(restored.active);
        let snap_after_restore = db.get_workspace_snapshot().unwrap();
        assert_eq!(snap_after_restore.recurring_rules.len(), 1);
        assert!(snap_after_restore.archived_recurring_rules.is_empty());
        let occs = db
            .list_recurring_occurrences_range("2026-11-25", "2026-11-27")
            .unwrap();
        assert_eq!(occs.len(), 3);
    }

    #[test]
    fn delete_recurring_rule_removes_active_and_archived_rules_with_all_occurrences() {
        let mut db = Database::in_memory().unwrap();
        let make_rule = |title: &str| RecurringRuleInput {
            title: title.into(),
            note: "模板备注".into(),
            tag_id: "work".into(),
            priority: "P2".into(),
            frequency: "daily".into(),
            interval: 1,
            weekdays: vec![],
            month_day: None,
            mode: "timeline".into(),
            start_min: Some(10 * 60),
            duration: 90,
            starts_on: "2026-11-25".into(),
            ends_on: None,
            active: true,
            subtasks: vec![],
        };
        let active_rule = db.create_recurring_rule(make_rule("待删当前规则")).unwrap();
        let archived_rule = db.create_recurring_rule(make_rule("待删归档规则")).unwrap();
        let kept_rule = db.create_recurring_rule(make_rule("保留规则")).unwrap();

        // Record completed, skipped, and note-overridden occurrences for active_rule
        let completed_occ = db
            .set_recurring_occurrence_state(RecurringOccurrenceStateInput {
                rule_id: active_rule.id.clone(),
                occurrence_date: "2026-11-25".into(),
                done: Some(true),
                skipped: None,
                override_start_min: None,
                override_duration: None,
                override_note: None,
            })
            .unwrap();
        db.set_recurring_occurrence_state(RecurringOccurrenceStateInput {
            rule_id: active_rule.id.clone(),
            occurrence_date: "2026-11-26".into(),
            done: None,
            skipped: Some(true),
            override_start_min: None,
            override_duration: None,
            override_note: None,
        })
        .unwrap();
        db.set_recurring_occurrence_state(RecurringOccurrenceStateInput {
            rule_id: active_rule.id.clone(),
            occurrence_date: "2026-11-27".into(),
            done: None,
            skipped: None,
            override_start_min: None,
            override_duration: None,
            override_note: Some(Some("临时备注".into())),
        })
        .unwrap();
        // Record a focus session bound to active_rule's completed occurrence (must survive deletion)
        db.insert_pomodoro_session(&PomodoroSession {
            date: "2026-11-25".into(),
            task_id: Some(completed_occ.id.clone()),
            subtask_id: None,
            task_title_snapshot: Some("待删当前规则".into()),
            planned_minutes: 25,
            actual_seconds: 1500,
            started_at: "2026-11-25T10:00:00+08:00".into(),
            ended_at: "2026-11-25T10:25:00+08:00".into(),
        })
        .unwrap();

        // Record completed history on archived_rule before archiving
        db.set_recurring_occurrence_state(RecurringOccurrenceStateInput {
            rule_id: archived_rule.id.clone(),
            occurrence_date: "2026-11-25".into(),
            done: Some(true),
            skipped: None,
            override_start_min: None,
            override_duration: None,
            override_note: None,
        })
        .unwrap();
        db.archive_recurring_rule(&archived_rule.id).unwrap();

        // Delete active rule: removes rule + all occurrences, preserves focus snapshot and other rules
        db.delete_recurring_rule(&active_rule.id).unwrap();
        let active_occ_rows: i64 = db
            .connection
            .query_row(
                "SELECT COUNT(*) FROM recurring_occurrences WHERE rule_id = ?1",
                [&active_rule.id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(active_occ_rows, 0);
        let focus_rows: i64 = db
            .connection
            .query_row(
                "SELECT COUNT(*) FROM pomodoro_sessions WHERE task_id = ?1",
                [&completed_occ.id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(focus_rows, 1);

        // Archived rule's completed history is still visible before permanent deletion
        let occs_before_purge = db
            .list_recurring_occurrences_range("2026-11-25", "2026-11-27")
            .unwrap();
        assert!(occs_before_purge.iter().any(|o| o.rule_id == archived_rule.id && o.done));
        assert!(occs_before_purge.iter().all(|o| o.rule_id != active_rule.id));

        // Permanently delete archived rule: removes rule + its completed history
        db.delete_recurring_rule(&archived_rule.id).unwrap();
        let archived_occ_rows: i64 = db
            .connection
            .query_row(
                "SELECT COUNT(*) FROM recurring_occurrences WHERE rule_id = ?1",
                [&archived_rule.id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(archived_occ_rows, 0);

        let snap = db.get_workspace_snapshot().unwrap();
        assert_eq!(snap.recurring_rules.len(), 1);
        assert_eq!(snap.recurring_rules[0].id, kept_rule.id);
        assert!(snap.archived_recurring_rules.is_empty());

        let occs_after = db
            .list_recurring_occurrences_range("2026-11-25", "2026-11-27")
            .unwrap();
        assert_eq!(occs_after.len(), 3);
        assert!(occs_after.iter().all(|o| o.rule_id == kept_rule.id));

        // Deleting an already-deleted or missing rule returns NotFound
        assert!(matches!(
            db.delete_recurring_rule(&archived_rule.id),
            Err(AppError::NotFound(_))
        ));
        assert!(matches!(
            db.delete_recurring_rule("missing-rule"),
            Err(AppError::NotFound(_))
        ));
    }

    #[test]
    fn recurring_occurrences_support_full_year_range_and_guard_overflow() {
        let mut db = Database::in_memory().unwrap();
        db.create_recurring_rule(RecurringRuleInput {
            title: "每月复盘".into(),
            note: "".into(),
            tag_id: "".into(),
            priority: "".into(),
            frequency: "monthly".into(),
            interval: 1,
            weekdays: vec![],
            month_day: Some(15),
            mode: "flex".into(),
            start_min: None,
            duration: 60,
            starts_on: "2026-01-01".into(),
            ends_on: None,
            active: true,
            subtasks: vec![],
        })
        .unwrap();

        let year_occs = db
            .list_recurring_occurrences_range("2026-01-01", "2026-12-31")
            .unwrap();
        assert_eq!(year_occs.len(), 12);
        assert!(db
            .list_recurring_occurrences_range("2026-01-01", "2027-03-01")
            .is_err());
    }

    #[test]
    fn postpone_recurring_occurrence_skips_source_creates_next_day_task_and_supports_undo() {
        let mut db = Database::in_memory().unwrap();
        let rule = db
            .create_recurring_rule(RecurringRuleInput {
                title: "每周复盘".into(),
                note: "整理本周关键事项".into(),
                tag_id: "tag-work".into(),
                priority: "P1".into(),
                frequency: "weekly".into(),
                interval: 1,
                weekdays: vec![3], // Wednesday
                month_day: None,
                mode: "timeline".into(),
                start_min: Some(10 * 60),
                duration: 45,
                starts_on: "2026-11-01".into(),
                ends_on: None,
                active: true,
                subtasks: vec![],
            })
            .unwrap();

        // First override single occurrence time to verify postponed task keeps effective start/duration
        db.reschedule_recurring_occurrence(RescheduleRecurringOccurrenceInput {
            rule_id: rule.id.clone(),
            occurrence_date: "2026-11-25".into(),
            start_min: 14 * 60 + 30,
            duration: 90,
            scope: "single".into(),
        })
        .unwrap();

        let postponed = db
            .postpone_recurring_occurrence(PostponeRecurringOccurrenceInput {
                rule_id: rule.id.clone(),
                occurrence_date: "2026-11-25".into(),
            })
            .unwrap();
        assert_eq!(postponed.status, "postponed");
        assert_eq!(postponed.target_date, "2026-11-26");
        let created = postponed.created_task.expect("created task");
        assert_eq!(created.title, "每周复盘");
        assert_eq!(created.note, "整理本周关键事项");
        assert_eq!(created.tag_id, "tag-work");
        assert_eq!(created.priority, "P1");
        assert_eq!(created.mode, "timeline");
        assert_eq!(created.date, "2026-11-26");
        assert_eq!(created.start_min, 14 * 60 + 30);
        assert_eq!(created.duration, 90);
        assert!(!created.done);

        // Source occurrence is hidden on 2026-11-25, next week 2026-12-02 still exists
        let occs = db
            .list_recurring_occurrences_range("2026-11-25", "2026-12-02")
            .unwrap();
        assert_eq!(occs.len(), 1);
        assert_eq!(occs[0].occurrence_date, "2026-12-02");

        // Undo restores source occurrence with its original single-day override and removes created task without trash
        let restored = db
            .undo_postpone_recurring_occurrence(UndoPostponeRecurringOccurrenceInput {
                rule_id: rule.id.clone(),
                occurrence_date: "2026-11-25".into(),
                task_id: created.id.clone(),
            })
            .unwrap();
        assert!(!restored.skipped);
        assert_eq!(restored.start_min, Some(14 * 60 + 30));
        assert_eq!(restored.duration, 90);

        let snap = db.get_workspace_snapshot().unwrap();
        assert!(snap.tasks.is_empty());
        assert!(snap.trash.is_empty());
        let occs_after_undo = db
            .list_recurring_occurrences_range("2026-11-25", "2026-11-26")
            .unwrap();
        assert_eq!(occs_after_undo.len(), 1);
        assert_eq!(occs_after_undo[0].occurrence_date, "2026-11-25");
        assert_eq!(occs_after_undo[0].start_min, Some(14 * 60 + 30));
    }

    #[test]
    fn postpone_recurring_occurrence_blocks_when_next_day_already_has_same_rule() {
        let mut db = Database::in_memory().unwrap();
        let daily_rule = db
            .create_recurring_rule(RecurringRuleInput {
                title: "每日站会".into(),
                note: "".into(),
                tag_id: "".into(),
                priority: "".into(),
                frequency: "daily".into(),
                interval: 1,
                weekdays: vec![],
                month_day: None,
                mode: "timeline".into(),
                start_min: Some(9 * 60 + 30),
                duration: 30,
                starts_on: "2026-11-25".into(),
                ends_on: None,
                active: true,
                subtasks: vec![],
            })
            .unwrap();

        let blocked = db
            .postpone_recurring_occurrence(PostponeRecurringOccurrenceInput {
                rule_id: daily_rule.id.clone(),
                occurrence_date: "2026-11-25".into(),
            })
            .unwrap();
        assert_eq!(blocked.status, "blocked_duplicate");
        assert_eq!(blocked.target_date, "2026-11-26");
        assert!(blocked.created_task.is_none());
        assert!(db.get_workspace_snapshot().unwrap().tasks.is_empty());
        assert_eq!(
            db.list_recurring_occurrences_range("2026-11-25", "2026-11-26")
                .unwrap()
                .len(),
            2
        );

        // If tomorrow's occurrence was explicitly skipped, postponing today is allowed
        db.set_recurring_occurrence_state(RecurringOccurrenceStateInput {
            rule_id: daily_rule.id.clone(),
            occurrence_date: "2026-11-26".into(),
            done: None,
            skipped: Some(true),
            override_start_min: None,
            override_duration: None,
            override_note: None,
        })
        .unwrap();

        let allowed = db
            .postpone_recurring_occurrence(PostponeRecurringOccurrenceInput {
                rule_id: daily_rule.id.clone(),
                occurrence_date: "2026-11-25".into(),
            })
            .unwrap();
        assert_eq!(allowed.status, "postponed");
        let created = allowed.created_task.expect("created task when tomorrow skipped");
        assert_eq!(created.date, "2026-11-26");
        assert_eq!(created.start_min, 9 * 60 + 30);
    }

    #[test]
    fn postpone_recurring_occurrence_handles_flex_and_rejects_done() {
        let mut db = Database::in_memory().unwrap();
        let flex_rule = db
            .create_recurring_rule(RecurringRuleInput {
                title: "每月交房租".into(),
                note: "转账备注".into(),
                tag_id: "".into(),
                priority: "P2".into(),
                frequency: "monthly".into(),
                interval: 1,
                weekdays: vec![],
                month_day: Some(10),
                mode: "flex".into(),
                start_min: None,
                duration: 60,
                starts_on: "2026-11-01".into(),
                ends_on: None,
                active: true,
                subtasks: vec![],
            })
            .unwrap();

        let postponed = db
            .postpone_recurring_occurrence(PostponeRecurringOccurrenceInput {
                rule_id: flex_rule.id.clone(),
                occurrence_date: "2026-11-10".into(),
            })
            .unwrap();
        assert_eq!(postponed.status, "postponed");
        let created = postponed.created_task.expect("flex created task");
        assert_eq!(created.mode, "flex");
        assert_eq!(created.date_start, "2026-11-11");
        assert_eq!(created.date_end, "2026-11-11");

        // Mark next month done and ensure postpone is rejected
        db.set_recurring_occurrence_state(RecurringOccurrenceStateInput {
            rule_id: flex_rule.id.clone(),
            occurrence_date: "2026-12-10".into(),
            done: Some(true),
            skipped: None,
            override_start_min: None,
            override_duration: None,
            override_note: None,
        })
        .unwrap();
        assert!(db
            .postpone_recurring_occurrence(PostponeRecurringOccurrenceInput {
                rule_id: flex_rule.id,
                occurrence_date: "2026-12-10".into(),
            })
            .is_err());
    }

    #[test]
    fn custom_interval_rules_support_daily_biweekly_quarterly_and_yearly_schedules() {
        let mut db = Database::in_memory().unwrap();

        // Every 3 days
        let daily3 = db
            .create_recurring_rule(RecurringRuleInput {
                title: "每3天浇花".into(),
                note: "".into(),
                tag_id: "".into(),
                priority: "".into(),
                frequency: "daily".into(),
                interval: 3,
                weekdays: vec![],
                month_day: None,
                mode: "flex".into(),
                start_min: None,
                duration: 30,
                starts_on: "2026-12-01".into(),
                ends_on: None,
                active: true,
                subtasks: vec![],
            })
            .unwrap();
        assert_eq!(daily3.interval, 3);
        let daily3_dates: Vec<String> = db
            .list_recurring_occurrences_range("2026-12-01", "2026-12-10")
            .unwrap()
            .into_iter()
            .filter(|o| o.rule_id == daily3.id)
            .map(|o| o.occurrence_date)
            .collect();
        assert_eq!(daily3_dates, vec!["2026-12-01", "2026-12-04", "2026-12-07", "2026-12-10"]);

        // Biweekly Mon & Fri starting Wed 2026-12-02 -> week 0 has Fri 12-04, week 2 has Mon 12-14 & Fri 12-18
        let biweekly = db
            .create_recurring_rule(RecurringRuleInput {
                title: "双周迭代同步".into(),
                note: "".into(),
                tag_id: "work".into(),
                priority: "P2".into(),
                frequency: "weekly".into(),
                interval: 2,
                weekdays: vec![1, 5],
                month_day: None,
                mode: "timeline".into(),
                start_min: Some(10 * 60),
                duration: 60,
                starts_on: "2026-12-02".into(),
                ends_on: None,
                active: true,
                subtasks: vec![],
            })
            .unwrap();
        let biweekly_dates: Vec<String> = db
            .list_recurring_occurrences_range("2026-12-01", "2026-12-25")
            .unwrap()
            .into_iter()
            .filter(|o| o.rule_id == biweekly.id)
            .map(|o| o.occurrence_date)
            .collect();
        assert_eq!(biweekly_dates, vec!["2026-12-04", "2026-12-14", "2026-12-18"]);

        // Quarterly on day 31 -> clamps to month end (Mar 31, Jun 30, Sep 30, Dec 31)
        let quarterly = db
            .create_recurring_rule(RecurringRuleInput {
                title: "季度复盘".into(),
                note: "".into(),
                tag_id: "".into(),
                priority: "P1".into(),
                frequency: "monthly".into(),
                interval: 3,
                weekdays: vec![],
                month_day: Some(31),
                mode: "flex".into(),
                start_min: None,
                duration: 60,
                starts_on: "2026-03-01".into(),
                ends_on: None,
                active: true,
                subtasks: vec![],
            })
            .unwrap();
        let quarterly_dates: Vec<String> = db
            .list_recurring_occurrences_range("2026-01-01", "2026-12-31")
            .unwrap()
            .into_iter()
            .filter(|o| o.rule_id == quarterly.id)
            .map(|o| o.occurrence_date)
            .collect();
        assert_eq!(quarterly_dates, vec!["2026-03-31", "2026-06-30", "2026-09-30", "2026-12-31"]);

        // Yearly on Feb 29 (leap day) -> clamps to Feb 28 in non-leap years, Feb 29 in leap years
        let leap_yearly = db
            .create_recurring_rule(RecurringRuleInput {
                title: "闰日体检".into(),
                note: "".into(),
                tag_id: "".into(),
                priority: "".into(),
                frequency: "yearly".into(),
                interval: 1,
                weekdays: vec![],
                month_day: None,
                mode: "flex".into(),
                start_min: None,
                duration: 60,
                starts_on: "2024-02-29".into(),
                ends_on: None,
                active: true,
                subtasks: vec![],
            })
            .unwrap();
        let y2025: Vec<String> = db
            .list_recurring_occurrences_range("2025-02-01", "2025-03-05")
            .unwrap()
            .into_iter()
            .filter(|o| o.rule_id == leap_yearly.id)
            .map(|o| o.occurrence_date)
            .collect();
        assert_eq!(y2025, vec!["2025-02-28"]);
        let y2028: Vec<String> = db
            .list_recurring_occurrences_range("2028-02-01", "2028-03-05")
            .unwrap()
            .into_iter()
            .filter(|o| o.rule_id == leap_yearly.id)
            .map(|o| o.occurrence_date)
            .collect();
        assert_eq!(y2028, vec!["2028-02-29"]);

        // Every 2 years starting 2026-06-15 -> occurs in 2026 and 2028, not 2027
        let biennial = db
            .create_recurring_rule(RecurringRuleInput {
                title: "两年证书续期".into(),
                note: "".into(),
                tag_id: "".into(),
                priority: "".into(),
                frequency: "yearly".into(),
                interval: 2,
                weekdays: vec![],
                month_day: None,
                mode: "flex".into(),
                start_min: None,
                duration: 60,
                starts_on: "2026-06-15".into(),
                ends_on: None,
                active: true,
                subtasks: vec![],
            })
            .unwrap();
        assert!(db
            .list_recurring_occurrences_range("2027-06-01", "2027-06-30")
            .unwrap()
            .into_iter()
            .all(|o| o.rule_id != biennial.id));
        let y2028_bi: Vec<String> = db
            .list_recurring_occurrences_range("2028-06-01", "2028-06-30")
            .unwrap()
            .into_iter()
            .filter(|o| o.rule_id == biennial.id)
            .map(|o| o.occurrence_date)
            .collect();
        assert_eq!(y2028_bi, vec!["2028-06-15"]);

        // Weekdays always normalizes interval to 1
        let weekdays_rule = db
            .create_recurring_rule(RecurringRuleInput {
                title: "工作日例会".into(),
                note: "".into(),
                tag_id: "".into(),
                priority: "".into(),
                frequency: "weekdays".into(),
                interval: 5,
                weekdays: vec![],
                month_day: None,
                mode: "timeline".into(),
                start_min: Some(9 * 60),
                duration: 30,
                starts_on: "2026-12-01".into(),
                ends_on: None,
                active: true,
                subtasks: vec![],
            })
            .unwrap();
        assert_eq!(weekdays_rule.interval, 1);
    }

    #[test]
    fn recurring_subtasks_isolate_per_day_preserve_history_and_carry_over_on_postpone_and_reschedule() {
        let mut db = Database::in_memory().unwrap();
        let mut rule_input = RecurringRuleInput {
            title: "每周发版检查".into(),
            note: "发版前逐项核对".into(),
            tag_id: "work".into(),
            priority: "P1".into(),
            frequency: "weekly".into(),
            interval: 1,
            weekdays: vec![5], // Friday
            month_day: None,
            mode: "timeline".into(),
            start_min: Some(16 * 60),
            duration: 60,
            starts_on: "2026-12-01".into(),
            ends_on: None,
            active: true,
            subtasks: vec![
                RecurringSubtaskInput { id: Some("s1".into()), text: "运行回归测试".into() },
                RecurringSubtaskInput { id: Some("s2".into()), text: "核对版本号".into() },
                RecurringSubtaskInput { id: None, text: "   ".into() }, // blank skipped
            ],
        };
        let rule = db.create_recurring_rule(rule_input.clone()).unwrap();
        assert_eq!(rule.subtasks.len(), 2);

        // Two Fridays: 2026-12-04 and 2026-12-11
        let dec04 = db
            .set_recurring_occurrence_subtask_done(&rule.id, "2026-12-04", "s1", true)
            .unwrap();
        assert!(!dec04.done);
        assert!(dec04.subtasks[0].done);
        assert!(dec04.subtasks[0].completed_at.is_some());
        assert!(!dec04.subtasks[1].done);

        // 2026-12-11 remains untouched
        let range = db.list_recurring_occurrences_range("2026-12-04", "2026-12-11").unwrap();
        assert_eq!(range.len(), 2);
        assert!(range[0].subtasks[0].done);
        assert!(!range[1].subtasks[0].done);

        // Rescheduling this_and_future on 2026-12-04 keeps checked subtask progress
        let resched = db
            .reschedule_recurring_occurrence(RescheduleRecurringOccurrenceInput {
                rule_id: rule.id.clone(),
                occurrence_date: "2026-12-04".into(),
                start_min: 17 * 60,
                duration: 45,
                scope: "this_and_future".into(),
            })
            .unwrap();
        assert_eq!(resched.occurrence.start_min, Some(17 * 60));
        assert!(resched.occurrence.subtasks[0].done);

        // Updating rule template subtasks updates unrecorded 2026-12-18 without mutating 2026-12-04 snapshot
        rule_input.subtasks = vec![
            RecurringSubtaskInput { id: Some("s1".into()), text: "运行回归测试（更新）".into() },
            RecurringSubtaskInput { id: Some("s3".into()), text: "生成 Release Notes".into() },
        ];
        db.update_recurring_rule(&rule.id, rule_input).unwrap();
        let after_edit = db.list_recurring_occurrences_range("2026-12-04", "2026-12-18").unwrap();
        let occ_04 = after_edit.iter().find(|o| o.occurrence_date == "2026-12-04").unwrap();
        let occ_18 = after_edit.iter().find(|o| o.occurrence_date == "2026-12-18").unwrap();
        assert_eq!(occ_04.subtasks[0].text, "运行回归测试");
        assert_eq!(occ_04.subtasks[1].text, "核对版本号");
        assert!(occ_04.subtasks[0].done);
        assert_eq!(occ_18.subtasks[0].text, "运行回归测试（更新）");
        assert_eq!(occ_18.subtasks[1].text, "生成 Release Notes");
        assert!(!occ_18.subtasks[0].done);

        // Postponing 2026-12-04 copies its checklist & checked state into the created task on 2026-12-05
        let postponed = db
            .postpone_recurring_occurrence(PostponeRecurringOccurrenceInput {
                rule_id: rule.id.clone(),
                occurrence_date: "2026-12-04".into(),
            })
            .unwrap();
        assert_eq!(postponed.status, "postponed");
        let created = postponed.created_task.expect("postponed task");
        assert_eq!(created.subtasks.len(), 2);
        assert_eq!(created.subtasks[0].text, "运行回归测试");
        assert!(created.subtasks[0].done);
        assert_eq!(created.subtasks[1].text, "核对版本号");
        assert!(!created.subtasks[1].done);

        // Unchecking the only checked subtask on 2026-12-11 cleans up the record cleanly
        db.set_recurring_occurrence_subtask_done(&rule.id, "2026-12-11", "s1", true).unwrap();
        let unchecked = db
            .set_recurring_occurrence_subtask_done(&rule.id, "2026-12-11", "s1", false)
            .unwrap();
        assert!(!unchecked.subtasks[0].done);
        assert!(unchecked.subtasks[0].completed_at.is_none());
        let row_count: i64 = db
            .connection
            .query_row(
                "SELECT COUNT(*) FROM recurring_occurrences WHERE rule_id = ?1 AND occurrence_date = '2026-12-11'",
                [&rule.id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(row_count, 0);
    }

    #[test]
    fn v5_database_migrates_recurring_interval_and_subtasks_columns_idempotently() {
        let mut db = Database::in_memory().unwrap();
        let rule = db
            .create_recurring_rule(RecurringRuleInput {
                title: "旧版每日任务".into(),
                note: "".into(),
                tag_id: "".into(),
                priority: "".into(),
                frequency: "daily".into(),
                interval: 1,
                weekdays: vec![],
                month_day: None,
                mode: "flex".into(),
                start_min: None,
                duration: 60,
                starts_on: "2026-12-01".into(),
                ends_on: None,
                active: true,
                subtasks: vec![],
            })
            .unwrap();
        db.connection
            .execute_batch(
                "ALTER TABLE recurring_rules DROP COLUMN subtasks_json;
                 ALTER TABLE recurring_rules DROP COLUMN interval_count;",
            )
            .unwrap();
        db.connection.pragma_update(None, "user_version", 5).unwrap();
        let Database { connection, .. } = db;
        let migrated = Database::init(connection).unwrap();
        let rules = migrated.list_recurring_rules().unwrap();
        let found = rules.into_iter().find(|r| r.id == rule.id).unwrap();
        assert_eq!(found.interval, 1);
        assert!(found.subtasks.is_empty());
    }

    #[test]
    fn cancel_task_enforces_merged_subtask_and_done_guards_and_blocks_edits() {
        let mut db = Database::in_memory().unwrap();
        let task = db
            .create_task(
                TaskInput {
                    title: "含子任务的全天任务".into(),
                    note: "待验证取消门禁".into(),
                    mode: "flex".into(),
                    tag_id: "work".into(),
                    priority: "P1".into(),
                    done: false,
                    date: "2026-12-22".into(),
                    start_min: 600,
                    duration: 60,
                    date_start: "2026-12-22".into(),
                    date_end: "2026-12-24".into(),
                    subtasks: vec![
                        SubtaskInput { id: None, text: "子任务A".into(), done: false, auto_completed_by_parent: false },
                        SubtaskInput { id: None, text: "子任务B".into(), done: false, auto_completed_by_parent: false },
                    ],
                    changed_subtask_done_ids: None,
                    clear_conflicting_subtask_schedules: false,
                },
                None,
            )
            .unwrap();
        let sub_a = task.subtasks[0].id.clone();
        let sub_b = task.subtasks[1].id.clone();

        // Done subtask only
        db.set_subtask_done(&task.id, &sub_a, true).unwrap();
        let err = db.cancel_task(&task.id).unwrap_err().to_string();
        assert_eq!(err, "请先取消子任务的完成状态");

        // Both done subtask and scheduled subtask -> single merged prompt
        db.set_subtask_schedule(
            &task.id,
            &sub_b,
            Some(SubtaskSchedule {
                date: "2026-12-22".into(),
                start_min: 600,
                duration: 30,
            }),
        )
        .unwrap();
        let err = db.cancel_task(&task.id).unwrap_err().to_string();
        assert_eq!(err, "请先取消子任务的完成状态与时间安排");

        // Scheduled subtask only
        db.set_subtask_done(&task.id, &sub_a, false).unwrap();
        let err = db.cancel_task(&task.id).unwrap_err().to_string();
        assert_eq!(err, "请先取消子任务的时间安排");

        // Clear schedule -> now cancel succeeds
        db.set_subtask_schedule(&task.id, &sub_b, None).unwrap();
        let cancelled = db.cancel_task(&task.id).unwrap();
        assert!(cancelled.cancelled_at.is_some());

        // Cancelled task is read-only for edits and subtask mutations
        let edit_err = db
            .set_subtask_done(&task.id, &sub_a, true)
            .unwrap_err()
            .to_string();
        assert!(edit_err.contains("已取消的任务不可编辑"));

        // Undo cancel preserves original schedule
        let undone = db
            .undo_cancel_task(&task.id, Some(&cancelled.updated_at))
            .unwrap();
        assert!(undone.cancelled_at.is_none());
        assert_eq!(undone.mode, "flex");
        assert_eq!(undone.date_start, "2026-12-22");
        assert_eq!(undone.date_end, "2026-12-24");

        // Completed task cannot be cancelled
        db.update_task(
            &task.id,
            TaskInput {
                title: undone.title.clone(),
                note: undone.note.clone(),
                mode: undone.mode.clone(),
                tag_id: undone.tag_id.clone(),
                priority: undone.priority.clone(),
                done: true,
                date: undone.date.clone(),
                start_min: undone.start_min,
                duration: undone.duration,
                date_start: undone.date_start.clone(),
                date_end: undone.date_end.clone(),
                subtasks: undone
                    .subtasks
                    .iter()
                    .map(|s| SubtaskInput {
                        id: Some(s.id.clone()),
                        text: s.text.clone(),
                        done: s.done,
                        auto_completed_by_parent: s.auto_completed_by_parent,
                    })
                    .collect(),
                changed_subtask_done_ids: Some(vec![]),
                clear_conflicting_subtask_schedules: false,
            },
        )
        .unwrap();
        let done_err = db.cancel_task(&task.id).unwrap_err().to_string();
        assert!(done_err.contains("已完成任务不可取消"));
    }

    #[test]
    fn restart_task_strategy_a_and_undo_and_v6_migration() {
        let mut db = Database::in_memory().unwrap();
        let past_timeline = db
            .create_task(
                TaskInput {
                    title: "过期定时任务".into(),
                    note: "保留备注".into(),
                    mode: "timeline".into(),
                    tag_id: "work".into(),
                    priority: "P2".into(),
                    done: false,
                    date: "2026-12-20".into(),
                    start_min: 540,
                    duration: 45,
                    date_start: "2026-12-20".into(),
                    date_end: "2026-12-20".into(),
                    subtasks: vec![],
                    changed_subtask_done_ids: None,
                    clear_conflicting_subtask_schedules: false,
                },
                None,
            )
            .unwrap();
        let future_flex = db
            .create_task(
                TaskInput {
                    title: "未过期多日任务".into(),
                    note: "".into(),
                    mode: "flex".into(),
                    tag_id: "work".into(),
                    priority: "".into(),
                    done: false,
                    date: "2026-12-21".into(),
                    start_min: 600,
                    duration: 60,
                    date_start: "2026-12-21".into(),
                    date_end: "2026-12-25".into(),
                    subtasks: vec![],
                    changed_subtask_done_ids: None,
                    clear_conflicting_subtask_schedules: false,
                },
                None,
            )
            .unwrap();

        let cancelled_past = db.cancel_task(&past_timeline.id).unwrap();
        let restarted_past = db.restart_task_on(&past_timeline.id, "2026-12-22").unwrap();
        assert!(restarted_past.cancelled_at.is_none());
        assert_eq!(restarted_past.mode, "pool");
        assert_eq!(restarted_past.note, "保留备注");
        assert_eq!(restarted_past.duration, 45);

        // Undo restart restores original timeline mode & cancelled_at
        let restored_cancelled = db
            .undo_restart_task(UndoRestartTaskInput {
                task_id: past_timeline.id.clone(),
                expected_updated_at: restarted_past.updated_at.clone(),
                mode: cancelled_past.mode.clone(),
                date: cancelled_past.date.clone(),
                date_start: cancelled_past.date_start.clone(),
                date_end: cancelled_past.date_end.clone(),
                cancelled_at: cancelled_past.cancelled_at.clone().unwrap(),
            })
            .unwrap();
        assert_eq!(restored_cancelled.mode, "timeline");
        assert_eq!(restored_cancelled.date, "2026-12-20");
        assert_eq!(restored_cancelled.cancelled_at, cancelled_past.cancelled_at);

        // Unexpired flex task preserves schedule on restart
        db.cancel_task(&future_flex.id).unwrap();
        let restarted_future = db.restart_task_on(&future_flex.id, "2026-12-22").unwrap();
        assert!(restarted_future.cancelled_at.is_none());
        assert_eq!(restarted_future.mode, "flex");
        assert_eq!(restarted_future.date_start, "2026-12-21");
        assert_eq!(restarted_future.date_end, "2026-12-25");

        // v6 database without cancelled_at migrates cleanly
        db.connection
            .execute_batch("ALTER TABLE tasks DROP COLUMN cancelled_at;")
            .unwrap();
        db.connection.pragma_update(None, "user_version", 6).unwrap();
        let Database { connection, .. } = db;
        let migrated = Database::init(connection).unwrap();
        let loaded = migrated.get_task(&future_flex.id).unwrap();
        assert!(loaded.cancelled_at.is_none());
    }

    #[test]
    fn recurring_occurrence_completion_auto_completes_and_restores_subtasks() {
        let mut db = Database::in_memory().unwrap();
        let rule = db
            .create_recurring_rule(RecurringRuleInput {
                title: "每周复盘".into(),
                note: String::new(),
                tag_id: "work".into(),
                priority: "P1".into(),
                frequency: "daily".into(),
                interval: 1,
                weekdays: vec![],
                month_day: None,
                mode: "timeline".into(),
                start_min: Some(600),
                duration: 60,
                starts_on: "2026-12-01".into(),
                ends_on: None,
                active: true,
                subtasks: vec![
                    RecurringSubtaskInput { id: Some("r-s1".into()), text: "看指标".into() },
                    RecurringSubtaskInput { id: Some("r-s2".into()), text: "写总结".into() },
                ],
            })
            .unwrap();

        // Day 1: s1 pre-done, s2 undone -> check occurrence -> both done (s1 keeps timestamp, s2 auto-done) -> uncheck -> s1 stays done, s2 restores undone.
        let pre = db.set_recurring_occurrence_subtask_done(&rule.id, "2026-12-01", "r-s1", true).unwrap();
        let pre_ts = pre.subtasks[0].completed_at.clone().unwrap();
        let done_occ = db
            .set_recurring_occurrence_state(RecurringOccurrenceStateInput {
                rule_id: rule.id.clone(),
                occurrence_date: "2026-12-01".into(),
                done: Some(true),
                skipped: None,
                override_start_min: None,
                override_duration: None,
                override_note: None,
            })
            .unwrap();
        assert!(done_occ.done);
        assert!(done_occ.subtasks[0].done && !done_occ.subtasks[0].auto_completed_by_parent);
        assert_eq!(done_occ.subtasks[0].completed_at.as_deref(), Some(pre_ts.as_str()));
        assert!(done_occ.subtasks[1].done && done_occ.subtasks[1].auto_completed_by_parent);

        let restored_occ = db
            .set_recurring_occurrence_state(RecurringOccurrenceStateInput {
                rule_id: rule.id.clone(),
                occurrence_date: "2026-12-01".into(),
                done: Some(false),
                skipped: None,
                override_start_min: None,
                override_duration: None,
                override_note: None,
            })
            .unwrap();
        assert!(!restored_occ.done);
        assert!(restored_occ.subtasks[0].done);
        assert_eq!(restored_occ.subtasks[0].completed_at.as_deref(), Some(pre_ts.as_str()));
        assert!(!restored_occ.subtasks[1].done && restored_occ.subtasks[1].completed_at.is_none());

        // Verify persisted state on reload
        let listed = db.list_recurring_occurrences_range("2026-12-01", "2026-12-01").unwrap();
        assert!(listed[0].subtasks[0].done);
        assert!(!listed[0].subtasks[1].done);

        // Day 2: neither subtask pre-done -> check occurrence -> both auto-done -> uncheck -> both undone and row cleaned up.
        let d2_done = db
            .set_recurring_occurrence_state(RecurringOccurrenceStateInput {
                rule_id: rule.id.clone(),
                occurrence_date: "2026-12-02".into(),
                done: Some(true),
                skipped: None,
                override_start_min: None,
                override_duration: None,
                override_note: None,
            })
            .unwrap();
        assert!(d2_done.subtasks.iter().all(|s| s.done && s.auto_completed_by_parent));

        let d2_reverted = db
            .set_recurring_occurrence_state(RecurringOccurrenceStateInput {
                rule_id: rule.id.clone(),
                occurrence_date: "2026-12-02".into(),
                done: Some(false),
                skipped: None,
                override_start_min: None,
                override_duration: None,
                override_note: None,
            })
            .unwrap();
        assert!(d2_reverted.subtasks.iter().all(|s| !s.done && !s.auto_completed_by_parent));
        let row_count: i64 = db
            .connection
            .query_row(
                "SELECT COUNT(*) FROM recurring_occurrences WHERE rule_id = ?1 AND occurrence_date = '2026-12-02'",
                [&rule.id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(row_count, 0);
    }

    #[test]
    fn overdue_schedule_done_and_undo_cascade_and_restore_subtasks() {
        let mut db = Database::in_memory().unwrap();
        let task = db.create_task(sample_task_input("逾期含子任务", "timeline"), None).unwrap();
        assert!(task.subtasks[0].done);
        assert!(!task.subtasks[1].done);
        let mark_done = db
            .update_task_schedules(vec![TaskScheduleChange {
                task_id: task.id.clone(),
                expected_updated_at: task.updated_at.clone(),
                schedule: TaskScheduleState {
                    mode: task.mode.clone(),
                    done: true,
                    date: task.date.clone(),
                    start_min: task.start_min,
                    date_start: task.date_start.clone(),
                    date_end: task.date_end.clone(),
                },
            }])
            .unwrap();
        assert!(mark_done[0].done);
        assert!(mark_done[0].subtasks[0].done && !mark_done[0].subtasks[0].auto_completed_by_parent);
        assert!(mark_done[0].subtasks[1].done && mark_done[0].subtasks[1].auto_completed_by_parent);

        let undone = db
            .update_task_schedules(vec![TaskScheduleChange {
                task_id: task.id.clone(),
                expected_updated_at: mark_done[0].updated_at.clone(),
                schedule: TaskScheduleState {
                    mode: task.mode.clone(),
                    done: false,
                    date: task.date.clone(),
                    start_min: task.start_min,
                    date_start: task.date_start.clone(),
                    date_end: task.date_end.clone(),
                },
            }])
            .unwrap();
        assert!(!undone[0].done);
        assert!(undone[0].subtasks[0].done);
        assert!(!undone[0].subtasks[1].done && !undone[0].subtasks[1].auto_completed_by_parent);
    }

    #[test]
    fn recurring_occurrence_note_override_inherits_overrides_restores_and_survives_mutations() {
        let mut db = Database::in_memory().unwrap();
        let mut rule_input = RecurringRuleInput {
            title: "晨间站会".into(),
            note: "会议号：111-222".into(),
            tag_id: "work".into(),
            priority: "P2".into(),
            frequency: "daily".into(),
            interval: 1,
            weekdays: vec![],
            month_day: None,
            mode: "timeline".into(),
            start_min: Some(9 * 60 + 30),
            duration: 30,
            starts_on: "2026-12-01".into(),
            ends_on: None,
            active: true,
            subtasks: vec![RecurringSubtaskInput {
                id: Some("rs-1".into()),
                text: "同步阻塞项".into(),
            }],
        };
        let rule = db.create_recurring_rule(rule_input.clone()).unwrap();

        // 1. Untouched dates inherit rule note with note_overridden = false
        let occs = db
            .list_recurring_occurrences_range("2026-12-01", "2026-12-04")
            .unwrap();
        assert!(occs.iter().all(|o| o.note == "会议号：111-222" && !o.note_overridden));

        // 2. Uncompleted date with time override (no note override) still follows updated rule note
        db.reschedule_recurring_occurrence(RescheduleRecurringOccurrenceInput {
            rule_id: rule.id.clone(),
            occurrence_date: "2026-12-01".into(),
            start_min: 10 * 60,
            duration: 45,
            scope: "single".into(),
        })
        .unwrap();

        // 3. Single-date note override isolates 2026-12-02 (and blanking 2026-12-03 keeps note_overridden = true)
        let d2 = db
            .set_recurring_occurrence_state(RecurringOccurrenceStateInput {
                rule_id: rule.id.clone(),
                occurrence_date: "2026-12-02".into(),
                done: None,
                skipped: None,
                override_start_min: None,
                override_duration: None,
                override_note: Some(Some("今天讨论登录页改版".into())),
            })
            .unwrap();
        assert_eq!(d2.note, "今天讨论登录页改版");
        assert!(d2.note_overridden);

        let d3_blank = db
            .set_recurring_occurrence_state(RecurringOccurrenceStateInput {
                rule_id: rule.id.clone(),
                occurrence_date: "2026-12-03".into(),
                done: None,
                skipped: None,
                override_start_min: None,
                override_duration: None,
                override_note: Some(Some("".into())),
            })
            .unwrap();
        assert_eq!(d3_blank.note, "");
        assert!(d3_blank.note_overridden);

        // 4. Mark 2026-12-01 done -> freezes snapshot note; then update rule note -> 12-01 stays frozen, 12-02/12-03 keep overrides, 12-04 tracks new rule note
        db.set_recurring_occurrence_state(RecurringOccurrenceStateInput {
            rule_id: rule.id.clone(),
            occurrence_date: "2026-12-01".into(),
            done: Some(true),
            skipped: None,
            override_start_min: None,
            override_duration: None,
            override_note: None,
        })
        .unwrap();
        rule_input.note = "会议号：888-999".into();
        db.update_recurring_rule(&rule.id, rule_input).unwrap();

        let after_rule_update = db
            .list_recurring_occurrences_range("2026-12-01", "2026-12-04")
            .unwrap();
        let find = |d: &str| after_rule_update.iter().find(|o| o.occurrence_date == d).unwrap();
        assert_eq!(find("2026-12-01").note, "会议号：111-222");
        assert!(!find("2026-12-01").note_overridden);
        assert_eq!(find("2026-12-02").note, "今天讨论登录页改版");
        assert!(find("2026-12-02").note_overridden);
        assert_eq!(find("2026-12-03").note, "");
        assert!(find("2026-12-03").note_overridden);
        assert_eq!(find("2026-12-04").note, "会议号：888-999");
        assert!(!find("2026-12-04").note_overridden);

        // 5. Reschedule this_and_future preserves existing single-date note override on 2026-12-02
        db.reschedule_recurring_occurrence(RescheduleRecurringOccurrenceInput {
            rule_id: rule.id.clone(),
            occurrence_date: "2026-12-02".into(),
            start_min: 11 * 60,
            duration: 60,
            scope: "this_and_future".into(),
        })
        .unwrap();
        let after_reschedule = db
            .list_recurring_occurrences_range("2026-12-02", "2026-12-02")
            .unwrap();
        assert_eq!(after_reschedule[0].start_min, Some(11 * 60));
        assert_eq!(after_reschedule[0].note, "今天讨论登录页改版");
        assert!(after_reschedule[0].note_overridden);

        // 6. Toggling subtask done & undone preserves single-date note override
        db.set_recurring_occurrence_subtask_done(&rule.id, "2026-12-02", "rs-1", true).unwrap();
        let d2_sub_undone = db
            .set_recurring_occurrence_subtask_done(&rule.id, "2026-12-02", "rs-1", false)
            .unwrap();
        assert_eq!(d2_sub_undone.note, "今天讨论登录页改版");
        assert!(d2_sub_undone.note_overridden);

        // 7. JSON deserialization with `"overrideNote": null` clears override and restores live rule note + cleans up row
        let restore_input: RecurringOccurrenceStateInput = serde_json::from_value(serde_json::json!({
            "ruleId": rule.id,
            "occurrenceDate": "2026-12-02",
            "overrideNote": null
        }))
        .unwrap();
        assert_eq!(restore_input.override_note, Some(None));
        let restored = db.set_recurring_occurrence_state(restore_input).unwrap();
        assert_eq!(restored.note, "会议号：888-999");
        assert!(!restored.note_overridden);
        let row_count: i64 = db
            .connection
            .query_row(
                "SELECT COUNT(*) FROM recurring_occurrences WHERE rule_id = ?1 AND occurrence_date = '2026-12-02'",
                [&rule.id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(row_count, 0);

        // 8. Postponing an occurrence with custom note transfers the overridden note to the created task
        db.set_recurring_occurrence_state(RecurringOccurrenceStateInput {
            rule_id: rule.id.clone(),
            occurrence_date: "2026-12-04".into(),
            done: None,
            skipped: Some(true),
            override_start_min: None,
            override_duration: None,
            override_note: None,
        })
        .unwrap();
        db.set_recurring_occurrence_state(RecurringOccurrenceStateInput {
            rule_id: rule.id.clone(),
            occurrence_date: "2026-12-03".into(),
            done: None,
            skipped: None,
            override_start_min: None,
            override_duration: None,
            override_note: Some(Some("推迟也带着的备注".into())),
        })
        .unwrap();
        let postponed = db
            .postpone_recurring_occurrence(PostponeRecurringOccurrenceInput {
                rule_id: rule.id.clone(),
                occurrence_date: "2026-12-03".into(),
            })
            .unwrap();
        assert_eq!(postponed.created_task.as_ref().unwrap().note, "推迟也带着的备注");
        let undone_postpone = db
            .undo_postpone_recurring_occurrence(UndoPostponeRecurringOccurrenceInput {
                rule_id: rule.id.clone(),
                occurrence_date: "2026-12-03".into(),
                task_id: postponed.created_task.unwrap().id,
            })
            .unwrap();
        assert_eq!(undone_postpone.note, "推迟也带着的备注");
        assert!(undone_postpone.note_overridden);
    }

    #[test]
    fn weekly_last_workday_follows_2026_holidays_makeup_workdays_intervals_and_backup() {
        let mut db = Database::in_memory().unwrap();
        let rule = db
            .create_recurring_rule(RecurringRuleInput {
                title: "提交周报".into(),
                note: "汇总本周进展".into(),
                tag_id: "work".into(),
                priority: "P2".into(),
                frequency: "weekly_last_workday".into(),
                interval: 1,
                weekdays: vec![1, 5], // should be cleared on normalize
                month_day: None,
                mode: "timeline".into(),
                start_min: Some(17 * 60),
                duration: 30,
                starts_on: "2026-01-01".into(),
                ends_on: None,
                active: true,
                subtasks: vec![],
            })
            .unwrap();
        assert_eq!(rule.frequency, "weekly_last_workday");
        assert_eq!(rule.interval, 1);
        assert!(rule.weekdays.is_empty());

        let dates = |db: &Database, from: &str, to: &str| -> Vec<String> {
            db.list_recurring_occurrences_range(from, to)
                .unwrap()
                .into_iter()
                .filter(|o| o.rule_id == rule.id)
                .map(|o| o.occurrence_date)
                .collect()
        };

        // Cross-year week with Sunday makeup workday (2026-01-04) + normal week (2026-01-09)
        assert_eq!(dates(&db, "2026-01-01", "2026-01-11"), vec!["2026-01-04", "2026-01-09"]);
        // Spring Festival: Sat makeup 02-14, full holiday week 02-16..02-22 skipped, post-holiday Sat makeup 02-28
        assert_eq!(dates(&db, "2026-02-09", "2026-03-01"), vec!["2026-02-14", "2026-02-28"]);
        // Dragon Boat (06-19 Fri holiday -> Thu 06-18)
        assert_eq!(dates(&db, "2026-06-15", "2026-06-21"), vec!["2026-06-18"]);
        // Mid-Autumn Sun makeup (09-20) -> Fri holiday (09-24 Thu) -> National Day Thu-Fri holiday (09-30 Wed) -> Oct Sat makeup (10-10)
        assert_eq!(
            dates(&db, "2026-09-14", "2026-10-11"),
            vec!["2026-09-20", "2026-09-24", "2026-09-30", "2026-10-10"]
        );

        // Biweekly interval=2 skips alternate weeks
        let biweekly = db
            .update_recurring_rule(
                &rule.id,
                RecurringRuleInput {
                    title: "提交双周报".into(),
                    note: String::new(),
                    tag_id: "work".into(),
                    priority: String::new(),
                    frequency: "weekly_last_workday".into(),
                    interval: 2,
                    weekdays: vec![3],
                    month_day: None,
                    mode: "flex".into(),
                    start_min: None,
                    duration: 30,
                    starts_on: "2026-06-08".into(),
                    ends_on: None,
                    active: true,
                    subtasks: vec![],
                },
            )
            .unwrap();
        assert_eq!(biweekly.interval, 2);
        assert!(biweekly.weekdays.is_empty());
        assert_eq!(dates(&db, "2026-06-08", "2026-06-28"), vec!["2026-06-12", "2026-06-26"]);
    }
}
