use super::{validate_date, AppError, AppResult, Database};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

// Task references are snapshots: deleting a task must not remove focus history.
pub(super) const MIGRATION: &str = "
    CREATE TABLE IF NOT EXISTS pomodoro_sessions (
        id TEXT PRIMARY KEY,
        date TEXT NOT NULL,
        phase TEXT NOT NULL CHECK (phase IN ('focus', 'short', 'long')),
        task_id TEXT,
        subtask_id TEXT,
        task_title_snapshot TEXT,
        planned_minutes INTEGER NOT NULL CHECK (planned_minutes BETWEEN 1 AND 4294967295),
        actual_seconds INTEGER NOT NULL CHECK (actual_seconds BETWEEN 0 AND 4294967295),
        started_at TEXT NOT NULL,
        ended_at TEXT NOT NULL,
        completed INTEGER NOT NULL DEFAULT 1 CHECK (completed IN (0, 1))
    );
    CREATE INDEX IF NOT EXISTS idx_pomodoro_sessions_date ON pomodoro_sessions(date);
    CREATE INDEX IF NOT EXISTS idx_pomodoro_sessions_task ON pomodoro_sessions(task_id);

    INSERT OR IGNORE INTO ui_settings (key, value) VALUES
        ('pomodoro.focus_minutes', '25'),
        ('pomodoro.short_break_minutes', '5'),
        ('pomodoro.long_break_minutes', '15'),
        ('pomodoro.rounds_per_cycle', '4'),
        ('pomodoro.auto_start_break', 'false'),
        ('pomodoro.after_focus', 'flow'),
        ('pomodoro.keep_docked_visible', 'false'),
        ('pomodoro.sound_enabled', 'true'),
        ('pomodoro.mute_schedule_reminder', 'true'),
        ('pomodoro.theme', 'follow_main');";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PomodoroSession {
    pub date: String,
    pub task_id: Option<String>,
    pub subtask_id: Option<String>,
    pub task_title_snapshot: Option<String>,
    pub planned_minutes: u32,
    pub actual_seconds: u32,
    pub started_at: String,
    pub ended_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum PomodoroScope {
    Task { task_id: String },
    Period { from: String, to: String },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PomodoroTargetStat {
    pub task_id: String,
    pub subtask_id: Option<String>,
    pub count: u64,
    pub seconds: u64,
    pub today_count: u64,
    pub today_seconds: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PomodoroDailyStatDto {
    pub date: String,
    pub completed_count: u32,
    pub focus_minutes: u32,
}

impl Database {
    pub fn pomodoro_target_done(&self, id: &str, subtask_id: Option<&str>) -> bool {
        if let Ok(task) = self.get_task(id) {
            return task.deleted_at.is_some() || match subtask_id {
                Some(sub) => task.subtasks.iter().find(|item| item.id == sub).is_none_or(|item| item.done),
                None => task.done,
            };
        }
        self.connection.query_row("SELECT record_json FROM recurring_occurrences WHERE id = ?1",
            [id], |row| row.get::<_, String>(0)).ok()
            .and_then(|json| serde_json::from_str::<super::RecurringOccurrenceRecord>(&json).ok())
            .is_some_and(|record| record.occurrence.done || record.occurrence.skipped)
    }

    /// Called only when a focus countdown reaches zero, never for a skip or reset.
    pub fn insert_pomodoro_session(&self, session: &PomodoroSession) -> AppResult<String> {
        let date = validate_date(&session.date, "专注日期")?;
        if session.actual_seconds == 0 || session.planned_minutes == 0 {
            return Err(AppError::Schema("专注时长必须大于零".into()));
        }
        for id in [&session.task_id, &session.subtask_id].into_iter().flatten() {
            if id.trim().is_empty() {
                return Err(AppError::Schema("专注绑定的任务编号不能为空".into()));
            }
        }
        for timestamp in [&session.started_at, &session.ended_at] {
            chrono::DateTime::parse_from_rfc3339(timestamp)
                .map_err(|_| AppError::Schema("专注时间必须为 RFC3339 格式".into()))?;
        }
        let id = Uuid::new_v4().to_string();
        self.connection.execute(
            "INSERT INTO pomodoro_sessions
                (id, date, phase, task_id, subtask_id, task_title_snapshot, planned_minutes,
                 actual_seconds, started_at, ended_at, completed)
             VALUES (?1, ?2, 'focus', ?3, ?4, ?5, ?6, ?7, ?8, ?9, 1)",
            params![
                id,
                date.to_string(),
                session.task_id,
                session.subtask_id,
                session.task_title_snapshot,
                session.planned_minutes,
                session.actual_seconds,
                session.started_at,
                session.ended_at,
            ],
        )?;
        Ok(id)
    }

    /// Updates an already-committed focus session with final overtime flow seconds.
    pub fn update_pomodoro_session_duration(
        &self,
        id: &str,
        actual_seconds: u32,
        ended_at: &str,
    ) -> AppResult<()> {
        if id.trim().is_empty() || actual_seconds == 0 {
            return Err(AppError::Schema("专注会话更新参数无效".into()));
        }
        chrono::DateTime::parse_from_rfc3339(ended_at)
            .map_err(|_| AppError::Schema("专注时间必须为 RFC3339 格式".into()))?;
        let changed = self.connection.execute(
            "UPDATE pomodoro_sessions SET actual_seconds = ?1, ended_at = ?2 WHERE id = ?3",
            params![actual_seconds, ended_at, id],
        )?;
        if changed == 0 {
            return Err(AppError::Domain("专注记录不存在，无法更新时长".into()));
        }
        Ok(())
    }

    /// Inclusive range; pass the same date twice for today's totals.
    pub fn list_pomodoro_daily_stats(
        &self,
        from_date: &str,
        to_date: &str,
    ) -> AppResult<Vec<PomodoroDailyStatDto>> {
        let start = validate_date(from_date, "起始日期")?;
        let end = validate_date(to_date, "结束日期")?;
        if end < start {
            return Err(AppError::Schema("结束日期不能早于起始日期".into()));
        }
        let mut stmt = self.connection.prepare(
            "SELECT date, COUNT(*), SUM(actual_seconds) / 60 FROM pomodoro_sessions
             WHERE date BETWEEN ?1 AND ?2 AND phase = 'focus' AND completed = 1
             GROUP BY date ORDER BY date",
        )?;
        let rows = stmt.query_map(params![start.to_string(), end.to_string()], |row| {
            Ok(PomodoroDailyStatDto {
                date: row.get(0)?,
                completed_count: row.get(1)?,
                focus_minutes: row.get(2)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    // One row per direct target. The workbench rolls child rows into their parent once.
    pub fn pomodoro_target_stats(&self, today: &str) -> AppResult<Vec<PomodoroTargetStat>> {
        let date = validate_date(today, "专注日期")?;
        let mut stmt = self.connection.prepare(
            "SELECT task_id, subtask_id, COUNT(*), SUM(actual_seconds),
                    SUM(date = ?1), SUM(CASE WHEN date = ?1 THEN actual_seconds ELSE 0 END)
             FROM pomodoro_sessions
             WHERE phase = 'focus' AND completed = 1 AND task_id IS NOT NULL
             GROUP BY task_id, subtask_id",
        )?;
        let rows = stmt.query_map([date.to_string()], |row| {
            Ok(PomodoroTargetStat {
                task_id: row.get(0)?,
                subtask_id: row.get(1)?,
                count: row.get(2)?,
                seconds: row.get(3)?,
                today_count: row.get(4)?,
                today_seconds: row.get(5)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn pomodoro_history(&self, scope: PomodoroScope) -> AppResult<Vec<PomodoroSession>> {
        let (condition, values) = match scope {
            PomodoroScope::Task { task_id } => ("task_id = ?1", vec![task_id]),
            PomodoroScope::Period { from, to } => {
                let start = validate_date(&from, "起始日期")?;
                let end = validate_date(&to, "结束日期")?;
                if end < start {
                    return Err(AppError::Schema("结束日期不能早于起始日期".into()));
                }
                ("date BETWEEN ?1 AND ?2", vec![start.to_string(), end.to_string()])
            }
        };
        let mut stmt = self.connection.prepare(&format!(
            "SELECT date, task_id, subtask_id, task_title_snapshot, planned_minutes,
                    actual_seconds, started_at, ended_at
             FROM pomodoro_sessions WHERE phase = 'focus' AND completed = 1 AND {condition}
             ORDER BY date DESC, ended_at DESC, id"
        ))?;
        let rows = stmt.query_map(rusqlite::params_from_iter(values), |row| {
            Ok(PomodoroSession {
                date: row.get(0)?,
                task_id: row.get(1)?,
                subtask_id: row.get(2)?,
                task_title_snapshot: row.get(3)?,
                planned_minutes: row.get(4)?,
                actual_seconds: row.get(5)?,
                started_at: row.get(6)?,
                ended_at: row.get(7)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn save_pomodoro_settings(&mut self, settings: &[(&str, String)]) -> AppResult<()> {
        let tx = self.connection.transaction()?;
        for (key, value) in settings {
            if !key.strip_prefix("pomodoro.").is_some_and(|name| !name.trim().is_empty()) {
                return Err(AppError::Schema("番茄设置键无效".into()));
            }
            tx.execute(
                "INSERT INTO ui_settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )?;
        }
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn focus(date: &str, seconds: u32) -> PomodoroSession {
        PomodoroSession {
            date: date.into(),
            task_id: None,
            subtask_id: None,
            task_title_snapshot: None,
            planned_minutes: 25,
            actual_seconds: seconds,
            started_at: format!("{date}T10:00:00+08:00"),
            ended_at: format!("{date}T10:30:00+08:00"),
        }
    }

    #[test]
    fn v4_upgrade_preserves_data_and_seeds_only_missing_settings() {
        let db = Database::in_memory().unwrap();
        db.connection.execute_batch(
            "DROP TABLE pomodoro_sessions;
             DELETE FROM ui_settings WHERE key LIKE 'pomodoro.%';
             INSERT INTO ui_settings VALUES ('pomodoro.focus_minutes', '35');
             UPDATE tags SET name = '原标签' WHERE id = 'work';
             PRAGMA user_version = 4;",
        ).unwrap();
        let db = Database::init(db.connection).unwrap();
        let version: i64 = db.connection.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(version, super::super::SCHEMA_VERSION);
        assert_eq!(db.list_tags().unwrap()[0].name, "原标签");
        let settings = db.list_ui_settings().unwrap();
        assert_eq!(settings["pomodoro.focus_minutes"], "35");
        assert_eq!(settings["pomodoro.short_break_minutes"], "5");
        db.insert_pomodoro_session(&focus("2026-12-12", 1500)).unwrap();
        db.connection.execute_batch(MIGRATION).unwrap();
        let stats = db.list_pomodoro_daily_stats("2026-12-12", "2026-12-12").unwrap();
        assert_eq!(stats[0].completed_count, 1);
    }

    #[test]
    fn daily_stats_sum_only_completed_focus_seconds_in_inclusive_date_order() {
        let db = Database::in_memory().unwrap();
        for (date, seconds) in [
            ("2026-12-13", 1500),
            ("2026-12-11", 1500),
            ("2026-12-12", 1530),
            ("2026-12-12", 1530),
        ] {
            db.insert_pomodoro_session(&focus(date, seconds)).unwrap();
        }
        db.connection.execute_batch(
            "INSERT INTO pomodoro_sessions (id, date, phase, planned_minutes, actual_seconds, started_at, ended_at, completed)
             VALUES ('break', '2026-12-12', 'short', 5, 300, '2026-12-12T10:00:00Z', '2026-12-12T10:05:00Z', 1),
                    ('skip', '2026-12-12', 'focus', 25, 300, '2026-12-12T10:05:00Z', '2026-12-12T10:10:00Z', 0);",
        ).unwrap();
        let stats = db.list_pomodoro_daily_stats("2026-12-12", "2026-12-13").unwrap();
        assert_eq!(serde_json::to_value(stats).unwrap(), serde_json::json!([
            {"date": "2026-12-12", "completedCount": 2, "focusMinutes": 51},
            {"date": "2026-12-13", "completedCount": 1, "focusMinutes": 25}
        ]));
        assert!(db.list_pomodoro_daily_stats("2026-12-14", "2026-12-14").unwrap().is_empty());
        assert!(db.list_pomodoro_daily_stats("2026-12-14", "2026-12-13").is_err());
        assert!(db.list_pomodoro_daily_stats("invalid", "2026-12-13").is_err());
    }

    #[test]
    fn focus_history_preserves_identity_and_counts_only_completed_sessions() {
        let db = Database::in_memory().unwrap();
        let day = "2026-12-12";
        let mut session = focus(day, 1500);
        db.insert_pomodoro_session(&session).unwrap();
        session.task_id = Some("removed".into());
        session.task_title_snapshot = Some("旧标题".into());
        let id = db.insert_pomodoro_session(&session).unwrap();
        assert!(db.update_pomodoro_session_duration("missing", 1531, "2026-12-12T10:31:00+08:00").is_err());
        db.update_pomodoro_session_duration(&id, 1531, "2026-12-12T10:31:00+08:00").unwrap();
        session.subtask_id = Some("child".into());
        session.date = "2026-12-13".into();
        db.insert_pomodoro_session(&session).unwrap();
        let skipped = db.insert_pomodoro_session(&session).unwrap();
        db.connection.execute("UPDATE pomodoro_sessions SET completed = 0 WHERE id = ?1", [skipped]).unwrap();
        let rest = db.insert_pomodoro_session(&session).unwrap();
        db.connection.execute("UPDATE pomodoro_sessions SET phase = 'short' WHERE id = ?1", [rest]).unwrap();

        let stats = db.pomodoro_target_stats(day).unwrap();
        assert_eq!(stats.len(), 2);
        let parent = stats.iter().find(|s| s.subtask_id.is_none()).unwrap();
        assert_eq!((parent.count, parent.today_count, parent.today_seconds), (1, 1, 1531));
        let child = stats.iter().find(|s| s.subtask_id.is_some()).unwrap();
        assert_eq!((child.count, child.today_count, child.seconds), (1, 0, 1500));
        let scope = serde_json::from_str(r#"{"kind":"task","taskId":"removed"}"#).unwrap();
        let task = db.pomodoro_history(scope).unwrap();
        assert_eq!(task.len(), 2);
        assert_eq!(task[0].subtask_id.as_deref(), Some("child"));
        assert_eq!(task[1].task_title_snapshot.as_deref(), Some("旧标题"));
        let period = db.pomodoro_history(PomodoroScope::Period { from: day.into(), to: day.into() }).unwrap();
        assert_eq!(period.len(), 2);
        assert!(period.iter().any(|s| s.task_id.is_none()));
        assert!(db.pomodoro_history(PomodoroScope::Period { from: session.date, to: day.into() }).is_err());
    }

    #[test]
    fn pomodoro_settings_commit_or_roll_back_together() {
        let mut db = Database::in_memory().unwrap();
        db.save_pomodoro_settings(&[
            ("pomodoro.focus_minutes", "30".into()),
            ("pomodoro.auto_start_break", "false".into()),
        ]).unwrap();
        let saved = db.list_ui_settings().unwrap();
        assert_eq!(saved["pomodoro.focus_minutes"], "30");
        assert_eq!(saved["pomodoro.auto_start_break"], "false");
        assert!(db.save_pomodoro_settings(&[
            ("pomodoro.focus_minutes", "15".into()),
            ("ui.theme_mode", "dark".into()),
        ]).is_err());
        assert_eq!(db.list_ui_settings().unwrap(), saved);
    }
}
