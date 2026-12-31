use super::*;
use merge::Rows;
use rusqlite::params;
use serde_json::{json, Value};

// Reuse the backup allowlist. Neither UI settings nor sync credentials can be exported.
const SCHEDULE: &[&str] = &[
    "mode",
    "date",
    "start_min",
    "duration",
    "date_start",
    "date_end",
    "starts_on",
    "ends_on",
    "frequency",
    "interval_count",
    "weekdays_json",
    "month_day",
    "scheduled_date",
    "scheduled_start_min",
    "scheduled_duration",
];
const COMPLETION: &[&str] = &[
    "done",
    "completed_at",
    "auto_completed_by_parent",
    "cancelled_at",
];
fn packed(table: &str, cols: &str, cells: &[Cell]) -> AppResult<Value> {
    let mut v = json!({});
    if cols.split(',').count() != cells.len() {
        return Err(invalid("记录版本不兼容"));
    }
    for (col, cell) in cols.split(',').zip(cells) {
        let val = serde_json::to_value(cell)?;
        if table != "pomodoro_sessions" && SCHEDULE.contains(&col) {
            v["schedule"][col] = val;
        } else if COMPLETION.contains(&col) {
            v["completion"][col] = val;
        } else if col == "record_json" {
            v["occurrence"] =
                serde_json::from_str(val.as_str().ok_or_else(|| invalid("重复记录错误"))?)?;
        } else {
            v[col] = val;
        }
    }
    if table == "tasks" {
        v["children"] = json!({});
    }
    Ok(v)
}
pub fn records(b: &Backup) -> AppResult<Rows> {
    let mut result = Rows::new();
    for &(table, cols) in TABLES {
        for row in b.data.get(table).into_iter().flatten() {
            let v = packed(table, cols, row)?;
            let id = v["id"]
                .as_str()
                .ok_or_else(|| invalid("记录缺少编号"))?
                .to_owned();
            if table == "task_subtasks" {
                let key = format!("tasks:{}", v["task_id"].as_str().unwrap_or(""));
                result
                    .get_mut(&key)
                    .ok_or_else(|| invalid("子任务缺少所属任务"))?["children"][id] = v;
            } else {
                result.insert(format!("{table}:{id}"), v);
            }
        }
    }
    Ok(result)
}
fn unpack(table: &str, v: &Value) -> AppResult<Vec<Cell>> {
    let cols = TABLES
        .iter()
        .find(|(t, _)| *t == table)
        .ok_or_else(|| invalid("无法识别的数据表"))?
        .1;
    cols.split(',')
        .map(|c| {
            let value = if c == "record_json" {
                json!(serde_json::to_string(&v["occurrence"])?)
            } else if table != "pomodoro_sessions" && SCHEDULE.contains(&c) {
                v["schedule"][c].clone()
            } else if COMPLETION.contains(&c) {
                v["completion"][c].clone()
            } else {
                v[c].clone()
            };
            Ok(serde_json::from_value(value)?)
        })
        .collect()
}
pub fn backup(rows: &Rows) -> AppResult<Backup> {
    let mut b = Backup {
        format: FORMAT.into(),
        version: VERSION,
        exported_at: now_rfc3339(),
        data: TABLES
            .iter()
            .map(|(t, _)| (t.to_string(), vec![]))
            .collect(),
    };
    for (k, v) in rows {
        let (table, id) = k.split_once(':').ok_or_else(|| invalid("无效的同步编号"))?;
        if v["id"] != id || table == "task_subtasks" {
            return Err(invalid("同步编号不一致"));
        }
        let cells = unpack(table, v)?;
        b.data.get_mut(table).unwrap().push(cells);
        if table == "tasks" {
            for (sid, s) in v["children"]
                .as_object()
                .ok_or_else(|| invalid("子任务数据不完整"))?
            {
                if s["id"] != sid.as_str() || s["task_id"] != id {
                    return Err(invalid("子任务归属不一致"));
                }
                if let Some(date) = s["schedule"]["scheduled_date"].as_str() {
                    let p = &v["schedule"];
                    if p["mode"] != "flex"
                        || date < p["date_start"].as_str().unwrap_or("")
                        || date > p["date_end"].as_str().unwrap_or("")
                    {
                        return Err(invalid("子任务排期超出父任务日期，请先调整后再同步"));
                    }
                }
                b.data
                    .get_mut("task_subtasks")
                    .unwrap()
                    .push(unpack("task_subtasks", s)?);
            }
        }
    }
    validate_backup(&b, String::new())?;
    if records(&b)? != *rows {
        return Err(invalid("同步记录含有无法保存的字段，请检查客户端版本"));
    }
    Ok(b)
}

// Update in place so a note edit never triggers task deletion, cascades or
// snooze cleanup. Release unique tag names first so two names can swap.
pub fn apply(tx: &Connection, old: &Backup, new: &Backup) -> AppResult<()> {
    fn index(b: &Backup) -> BTreeMap<&str, BTreeMap<&str, &Vec<Cell>>> {
        b.data
            .iter()
            .map(|(t, rows)| {
                (
                    t.as_str(),
                    rows.iter()
                        .filter_map(|row| {
                            if let Cell::Text(id) = &row[0] {
                                Some((id.as_str(), row))
                            } else {
                                None
                            }
                        })
                        .collect(),
                )
            })
            .collect()
    }
    let previous = index(old);
    let next = index(new);
    for &(t, _) in TABLES.iter().rev() {
        let mut stmt = tx.prepare(&format!("DELETE FROM {t} WHERE id=?1"))?;
        for (id, row) in &previous[t] {
            if !next[t].contains_key(id) || (t == "tags" && next[t][id] != *row) {
                stmt.execute(params![id])?;
            }
        }
    }
    for &(t, columns) in TABLES {
        let names = columns.split(',').collect::<Vec<_>>();
        let placeholders = vec!["?"; names.len()].join(",");
        let updates = names
            .iter()
            .skip(1)
            .map(|c| format!("{c}=excluded.{c}"))
            .collect::<Vec<_>>()
            .join(",");
        let mut stmt=tx.prepare(&format!("INSERT INTO {t} ({columns}) VALUES ({placeholders}) ON CONFLICT(id) DO UPDATE SET {updates}"))?;
        for (id, row) in &next[t] {
            if previous[t].get(id) == Some(row) {
                continue;
            }
            stmt.execute(params_from_iter(row.iter().map(
                |cell| -> &dyn rusqlite::ToSql {
                    match cell {
                        Cell::Null => &rusqlite::types::Null,
                        Cell::Integer(n) => n,
                        Cell::Text(s) => s,
                    }
                },
            )))?;
        }
    }
    Ok(())
}
