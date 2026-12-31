use chrono::{DateTime, Duration, FixedOffset};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::domain::{minutes_to_rfc3339, shanghai_now};
use crate::error::AppResult;

use super::{Database, RecurringOccurrenceDto, RecurringOccurrenceStateInput, TaskBlockNotificationDto};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DueReminderSnooze {
    pub reminder: TaskBlockNotificationDto,
    pub is_snoozed: bool,
}

pub const MIGRATION: &str = r#"
    CREATE TABLE IF NOT EXISTS task_reminder_sent (
        reminder_key TEXT PRIMARY KEY,
        sent_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS task_reminder_snoozes (
        id TEXT PRIMARY KEY,
        reminder_key TEXT NOT NULL UNIQUE,
        payload TEXT NOT NULL,
        fire_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending'
    );
    UPDATE task_reminder_snoozes SET payload = '{}' WHERE status = 'sent' AND payload <> '{}';
    CREATE TRIGGER IF NOT EXISTS purge_task_snoozes AFTER DELETE ON tasks
    BEGIN
        DELETE FROM task_reminder_snoozes WHERE status = 'pending'
            AND json_extract(CASE WHEN json_valid(payload) THEN payload ELSE '{}' END, '$.task_id') = OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS purge_recurring_rule_snoozes AFTER DELETE ON recurring_rules
    BEGIN
        DELETE FROM task_reminder_snoozes WHERE status = 'pending'
            AND json_extract(CASE WHEN json_valid(payload) THEN payload ELSE '{}' END, '$.task_id') = OLD.id;
    END;
"#;

impl Database {
    fn reminder_subtask_id(block_id: &str) -> Option<&str> {
        block_id.strip_prefix("subtask:")
    }

    fn reminder_recurring_date(reminder: &TaskBlockNotificationDto) -> Option<&str> {
        let (rule_id, date) = reminder.block_id.strip_prefix("ro:")?.rsplit_once(':')?;
        (rule_id == reminder.task_id).then_some(date)
    }

    fn timed_recurring_reminder_occurrences(
        &self,
        from: &str,
        to: &str,
    ) -> AppResult<impl Iterator<Item = (RecurringOccurrenceDto, i64)>> {
        Ok(self.list_recurring_occurrences_range(from, to)?.into_iter().filter_map(|occurrence| {
            let start = occurrence.start_min?;
            (occurrence.mode == "timeline" && !occurrence.done && !occurrence.skipped)
                .then_some((occurrence, start))
        }))
    }

    fn reminder_task_is_current(&self, reminder: &TaskBlockNotificationDto) -> AppResult<bool> {
        if super::backup::sync::time_notice(&self.connection, &reminder.task_id, &reminder.block_id)? != reminder.sync_notice {
            return Ok(false);
        }
        let row: Option<(String, i64, i64, Option<String>)> =
            if let Some(date) = Self::reminder_recurring_date(reminder) {
                self.timed_recurring_reminder_occurrences(date, date)?
                    .find(|(occurrence, _)| occurrence.id == reminder.block_id)
                    .map(|(occurrence, start)| (occurrence.occurrence_date, start, occurrence.duration, None))
            } else if let Some(sub_id) = Self::reminder_subtask_id(&reminder.block_id) {
                self.connection
                    .query_row(
                        "SELECT s.scheduled_date, s.scheduled_start_min, s.scheduled_duration, t.updated_at
                         FROM task_subtasks s
                         JOIN tasks t ON t.id = s.task_id
                         WHERE t.id = ?1 AND s.id = ?2 AND t.mode = 'flex' AND t.deleted_at IS NULL AND t.cancelled_at IS NULL
                           AND s.done = 0 AND s.scheduled_date IS NOT NULL
                           AND s.scheduled_start_min IS NOT NULL AND s.scheduled_duration IS NOT NULL",
                        params![&reminder.task_id, sub_id],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                    )
                    .optional()?
            } else {
                self.connection
                    .query_row(
                        "SELECT date, start_min, duration, updated_at FROM tasks WHERE id = ?1 AND mode = 'timeline' AND done = 0 AND deleted_at IS NULL AND cancelled_at IS NULL",
                        [&reminder.task_id],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                    )
                    .optional()?
            };
        let Some((date, start_min, duration, revision)) = row else {
            return Ok(false);
        };
        let starts_at = minutes_to_rfc3339(&date, start_min)?;
        let ends_at = minutes_to_rfc3339(&date, (start_min + duration).min(24 * 60))?;
        Ok(starts_at == reminder.starts_at
            && ends_at == reminder.ends_at
            && reminder.schedule_revision == revision)
    }

    pub(crate) fn reminder_retry_is_current(
        &self, reminder: &TaskBlockNotificationDto, snoozed: bool, lead: i64, now: i64,
    ) -> AppResult<bool> {
        let key = format!("{}:{}:{}", reminder.block_id, if reminder.is_end { "end" } else { "start" }, reminder.event_at);
        // Restore clears both tables. Never replay a reservation from the old workspace.
        let reserved: bool = if snoozed {
            self.connection.query_row(
                "SELECT EXISTS(SELECT 1 FROM task_reminder_snoozes WHERE reminder_key=?1 AND status='sent')",
                [key], |r| r.get(0),
            )?
        } else {
            let Ok(event) = DateTime::parse_from_rfc3339(&reminder.event_at) else { return Ok(false); };
            if !(-60..=lead.saturating_mul(60)).contains(&(event.timestamp() - now)) {
                return Ok(false);
            }
            let revision = reminder.sync_notice.as_deref().or(reminder.schedule_revision.as_deref()).unwrap_or_default();
            self.connection.query_row(
                "SELECT EXISTS(SELECT 1 FROM task_reminder_sent WHERE reminder_key=?1)",
                [format!("{key}:{revision}")], |r| r.get(0),
            )?
        };
        Ok(reserved && self.reminder_task_is_current(reminder)?)
    }

    pub fn claim_due_task_block_notifications(
        &mut self,
        lead_minutes: i64,
    ) -> AppResult<Vec<TaskBlockNotificationDto>> {
        self.claim_due_task_block_notifications_at(lead_minutes, shanghai_now())
    }

    pub(super) fn claim_due_task_block_notifications_at(
        &mut self,
        lead_minutes: i64,
        now: DateTime<FixedOffset>,
    ) -> AppResult<Vec<TaskBlockNotificationDto>> {
        if lead_minutes <= 0 {
            return Ok(Vec::new());
        }
        let today = now.format("%Y-%m-%d").to_string();
        let now_ts = now.timestamp();
        let window_secs = lead_minutes.saturating_mul(60);

        let mut stmt = self.connection.prepare(
            "SELECT t.id, t.id, t.title, t.note, t.priority, COALESCE(tg.name, ''), t.date, t.start_min, t.duration, t.updated_at
             FROM tasks t
             LEFT JOIN tags tg ON tg.id = t.tag_id
             WHERE t.mode = 'timeline' AND t.done = 0 AND t.deleted_at IS NULL AND t.cancelled_at IS NULL AND t.date = ?1
             UNION ALL
             SELECT 'subtask:' || s.id, t.id, s.text, '所属任务：' || t.title, t.priority, COALESCE(tg.name, ''),
                    s.scheduled_date, s.scheduled_start_min, s.scheduled_duration, t.updated_at
             FROM task_subtasks s
             JOIN tasks t ON t.id = s.task_id
             LEFT JOIN tags tg ON tg.id = t.tag_id
             WHERE t.mode = 'flex' AND t.deleted_at IS NULL AND t.cancelled_at IS NULL AND s.done = 0
               AND s.scheduled_date = ?1 AND s.scheduled_start_min IS NOT NULL AND s.scheduled_duration IS NOT NULL",
        )?;
        let mut candidates: Vec<(String, String, String, String, String, String, String, i64, i64, Option<String>)> = stmt
            .query_map([&today], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                    r.get(9)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        drop(stmt);

        // A block ending at midnight belongs to the previous day, including the 60s grace period.
        let from = (now - Duration::seconds(61)).format("%Y-%m-%d").to_string();
        let to = (now + Duration::seconds(window_secs.min(24 * 60 * 60))).format("%Y-%m-%d").to_string();
        let mut tag_name = self.connection.prepare_cached("SELECT name FROM tags WHERE id = ?1")?;
        for (occurrence, start_min) in self.timed_recurring_reminder_occurrences(&from, &to)? {
            let name = tag_name.query_row([&occurrence.tag_id], |r| r.get(0)).optional()?.unwrap_or_default();
            candidates.push((
                occurrence.id, occurrence.rule_id, occurrence.title, occurrence.note, occurrence.priority,
                name, occurrence.occurrence_date, start_min, occurrence.duration, None,
            ));
        }
        drop(tag_name);

        let mut due = Vec::new();
        for (block_id, task_id, title, note, priority, tag_name, date, start_min, duration, revision) in candidates {
            let starts_at = minutes_to_rfc3339(&date, start_min)?;
            let ends_at = minutes_to_rfc3339(&date, (start_min + duration).min(24 * 60))?;
            let start_dt = DateTime::parse_from_rfc3339(&starts_at)
                .map_err(|e| crate::error::AppError::Schema(e.to_string()))?;
            let end_dt = DateTime::parse_from_rfc3339(&ends_at)
                .map_err(|e| crate::error::AppError::Schema(e.to_string()))?;

            let tags = if tag_name.is_empty() {
                Vec::new()
            } else {
                vec![tag_name]
            };

            let sync_notice = super::backup::sync::time_notice(&self.connection, &task_id, &block_id)?;
            for (is_end, event_dt, event_str) in [
                (false, start_dt, &starts_at),
                (true, end_dt, &ends_at),
            ] {
                if is_end && sync_notice.is_some() { continue; }
                let diff = event_dt.timestamp() - now_ts;
                // Fire if event is within [0, lead_minutes] from now (allow 60s grace)
                if diff <= window_secs && diff >= -60 {
                    let key = format!(
                        "{}:{}:{}:{}",
                        block_id,
                        if is_end { "end" } else { "start" },
                        event_str,
                        sync_notice.as_deref().or(revision.as_deref()).unwrap_or_default()
                    );
                    let inserted = self.connection.execute(
                        "INSERT OR IGNORE INTO task_reminder_sent (reminder_key, sent_at) VALUES (?1, ?2)",
                        params![key, now.to_rfc3339()],
                    )?;
                    if inserted == 1 {
                        due.push(TaskBlockNotificationDto {
                            block_id: block_id.clone(),
                            task_id: task_id.clone(),
                            task_title: title.clone(),
                            task_notes: if note.trim().is_empty() { None } else { Some(note.clone()) },
                            task_priority: if priority.is_empty() { None } else { Some(priority.clone()) },
                            task_tags: tags.clone(),
                            starts_at: starts_at.clone(),
                            ends_at: ends_at.clone(),
                            event_at: event_str.clone(),
                            is_end,
                            schedule_revision: revision.clone(),
                            sync_notice: sync_notice.clone(),
                        });
                    }
                }
            }
        }
        Ok(due)
    }

    pub fn complete_task_block_reminder(
        &mut self,
        reminder: &TaskBlockNotificationDto,
    ) -> AppResult<bool> {
        if !reminder.is_end || !self.reminder_task_is_current(reminder)? {
            return Ok(false);
        }
        if let Some(date) = Self::reminder_recurring_date(reminder) {
            self.set_recurring_occurrence_state(RecurringOccurrenceStateInput {
                rule_id: reminder.task_id.clone(),
                occurrence_date: date.into(),
                done: Some(true),
                skipped: None,
                override_start_min: None,
                override_duration: None,
                override_note: None,
            })?;
            return Ok(true);
        }
        let now = crate::domain::now_rfc3339();
        if let Some(sub_id) = Self::reminder_subtask_id(&reminder.block_id) {
            let tx = self.connection.transaction()?;
            let changed = tx.execute(
                "UPDATE task_subtasks SET done = 1, completed_at = ?3 WHERE task_id = ?1 AND id = ?2 AND done = 0",
                params![reminder.task_id, sub_id, now],
            )?;
            if changed == 1 {
                tx.execute("UPDATE tasks SET updated_at = ?2 WHERE id = ?1", params![reminder.task_id, now])?;
                tx.commit()?;
                return Ok(true);
            }
            return Ok(false);
        }
        let tx = self.connection.transaction()?;
        let changed = tx.execute(
            "UPDATE tasks SET done = 1, updated_at = ?2 WHERE id = ?1 AND done = 0 AND deleted_at IS NULL",
            params![reminder.task_id, now],
        )?;
        if changed == 1 {
            Self::cascade_parent_done_to_subtasks(
                &tx,
                &reminder.task_id,
                true,
                &std::collections::HashSet::new(),
                &now,
            )?;
            tx.commit()?;
            return Ok(true);
        }
        Ok(false)
    }

    pub fn snooze_task_block_reminder(
        &mut self,
        reminder: &TaskBlockNotificationDto,
        now: &str,
    ) -> AppResult<bool> {
        if !self.reminder_task_is_current(reminder)? {
            return Ok(false);
        }
        let key = format!(
            "{}:{}:{}",
            reminder.block_id,
            if reminder.is_end { "end" } else { "start" },
            reminder.event_at
        );
        let payload = serde_json::to_string(reminder)?;
        let fire_at = (DateTime::parse_from_rfc3339(now)
            .map_err(|e| crate::error::AppError::Schema(e.to_string()))?
            + chrono::Duration::minutes(5))
        .to_rfc3339();
        let changed = self.connection.execute(
            "INSERT OR IGNORE INTO task_reminder_snoozes (id, reminder_key, payload, fire_at, status) VALUES (?1, ?2, ?3, ?4, 'pending')",
            params![Uuid::new_v4().to_string(), key, payload, fire_at],
        )?;
        Ok(changed == 1)
    }

    pub fn claim_due_task_block_reminder_snoozes(
        &mut self,
        now: &str,
    ) -> AppResult<Vec<DueReminderSnooze>> {
        let transaction = self.connection.unchecked_transaction()?;
        let due = {
            let mut stmt = transaction.prepare(
                "SELECT id, payload FROM task_reminder_snoozes WHERE status = 'pending' AND julianday(fire_at) <= julianday(?1)",
            )?;
            let rows = stmt
                .query_map([now], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?
                .collect::<Result<Vec<_>, _>>()?;
            rows
        };
        let mut claimed = Vec::new();
        for (id, payload) in due {
            let reminder: TaskBlockNotificationDto = serde_json::from_str(&payload)?;
            let changed = transaction.execute(
                "UPDATE task_reminder_snoozes SET status = 'sent', payload = '{}' WHERE id = ?1 AND status = 'pending'",
                [&id],
            )?;
            if changed == 1 && self.reminder_task_is_current(&reminder)? {
                claimed.push(DueReminderSnooze {
                    reminder,
                    is_snoozed: true,
                });
            }
        }
        transaction.commit()?;
        Ok(claimed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::{RecurringRuleInput, SubtaskInput, SubtaskSchedule, TaskInput};

    const TODAY: &str = "2026-11-23";
    const TOMORROW: &str = "2026-11-24";

    fn at(value: &str) -> DateTime<FixedOffset> {
        DateTime::parse_from_rfc3339(value).unwrap()
    }

    fn daily_rule() -> RecurringRuleInput {
        serde_json::from_value(serde_json::json!({
            "title": "每日练习",
            "note": "记得热身",
            "priority": "P2",
            "frequency": "daily",
            "startsOn": TODAY,
            "startMin": 540,
            "duration": 15
        })).unwrap()
    }

    #[test]
    fn recurring_reminders_follow_schedule_dedupe_snooze_and_complete_only_one_date() {
        let mut db = Database::in_memory().unwrap();
        let tag = db.create_tag("练习", "blue", None).unwrap();
        let rule = db.create_recurring_rule(RecurringRuleInput { tag_id: tag.id, ..daily_rule() }).unwrap();
        let now = at("2026-11-23T08:55:00+08:00");
        assert!(db.claim_due_task_block_notifications_at(0, now).unwrap().is_empty());
        let due = db.claim_due_task_block_notifications_at(5, now).unwrap();
        let [start] = due.as_slice() else { panic!("expected only a start reminder: {due:?}") };
        assert!(!start.is_end);
        assert_eq!(start.block_id, format!("ro:{}:{TODAY}", rule.id));
        assert_eq!(start.task_id, rule.id);
        assert_eq!(start.task_title, "每日练习");
        assert_eq!(start.task_notes.as_deref(), Some("记得热身"));
        assert_eq!(start.task_priority.as_deref(), Some("P2"));
        assert_eq!(start.task_tags, ["练习"]);
        assert!(!db.complete_task_block_reminder(start).unwrap());
        assert!(db.claim_due_task_block_notifications_at(5, now).unwrap().is_empty());

        assert!(db.snooze_task_block_reminder(start, &now.to_rfc3339()).unwrap());
        assert!(!db.snooze_task_block_reminder(start, &now.to_rfc3339()).unwrap());
        assert!(db.claim_due_task_block_reminder_snoozes("2026-11-23T08:59:59+08:00").unwrap().is_empty());
        let snoozed = db.claim_due_task_block_reminder_snoozes("2026-11-23T09:00:00+08:00").unwrap();
        assert_eq!(snoozed.len(), 1);
        assert!(snoozed[0].is_snoozed);
        assert_eq!(&snoozed[0].reminder, start);
        assert_eq!(db.connection.query_row("SELECT payload FROM task_reminder_snoozes", [], |r| r.get::<_, String>(0)).unwrap(), "{}");
        assert!(db.reminder_retry_is_current(start, true, 5, now.timestamp()+315).unwrap());
        assert!(db.reminder_retry_is_current(start, false, 5, now.timestamp()+15).unwrap());
        assert!(!db.reminder_retry_is_current(start, false, 5, now.timestamp()+361).unwrap());
        assert!(db.claim_due_task_block_reminder_snoozes("2026-11-23T09:00:00+08:00").unwrap().is_empty());

        let due = db.claim_due_task_block_notifications_at(5, at("2026-11-23T09:10:00+08:00")).unwrap();
        let [end] = due.as_slice() else { panic!("expected only an end reminder: {due:?}") };
        assert!(end.is_end);
        assert_eq!(end.event_at, "2026-11-23T09:15:00+08:00");
        assert!(db.complete_task_block_reminder(end).unwrap());
        assert!(!db.complete_task_block_reminder(end).unwrap());
        let occurrences = db.list_recurring_occurrences_range(TODAY, TOMORROW).unwrap();
        assert!(occurrences[0].done);
        assert!(!occurrences[1].done);
        assert_eq!(db.claim_due_task_block_notifications_at(5, at("2026-11-24T08:55:00+08:00")).unwrap()[0].block_id, occurrences[1].id);
    }

    #[test]
    fn recurring_reminders_ignore_unscheduled_and_inactive_occurrences_and_reject_stale_actions() {
        let mut db = Database::in_memory().unwrap();
        db.create_recurring_rule(RecurringRuleInput { mode: "pool".into(), ..daily_rule() }).unwrap();
        db.create_recurring_rule(RecurringRuleInput { active: false, ..daily_rule() }).unwrap();
        db.create_recurring_rule(RecurringRuleInput { starts_on: TOMORROW.into(), ..daily_rule() }).unwrap();
        let archived = db.create_recurring_rule(daily_rule()).unwrap();
        db.archive_recurring_rule(&archived.id).unwrap();
        for done in [true, false] {
            let rule = db.create_recurring_rule(daily_rule()).unwrap();
            db.set_recurring_occurrence_state(RecurringOccurrenceStateInput {
                rule_id: rule.id,
                occurrence_date: TODAY.into(),
                done: Some(done),
                skipped: Some(!done),
                override_start_min: None,
                override_duration: None,
                override_note: None,
            }).unwrap();
        }
        let rule = db.create_recurring_rule(daily_rule()).unwrap();
        let now = at("2026-11-23T08:55:00+08:00");
        let due = db.claim_due_task_block_notifications_at(20, now).unwrap();
        assert_eq!(due.len(), 2);
        assert!(due.iter().all(|reminder| reminder.task_id == rule.id));
        let end = due.iter().find(|reminder| reminder.is_end).unwrap();
        assert!(db.snooze_task_block_reminder(end, &now.to_rfc3339()).unwrap());
        db.set_recurring_occurrence_state(RecurringOccurrenceStateInput {
            rule_id: rule.id.clone(),
            occurrence_date: TODAY.into(),
            done: None,
            skipped: None,
            override_start_min: Some(Some(570)),
            override_duration: Some(Some(20)),
            override_note: None,
        }).unwrap();
        assert!(!db.complete_task_block_reminder(end).unwrap());
        assert!(!db.snooze_task_block_reminder(end, &now.to_rfc3339()).unwrap());
        assert!(db.claim_due_task_block_reminder_snoozes("2026-11-23T09:00:00+08:00").unwrap().is_empty());
        assert!(db.claim_due_task_block_notifications_at(5, at("2026-11-23T09:10:00+08:00")).unwrap().is_empty());
        let due = db.claim_due_task_block_notifications_at(5, at("2026-11-23T09:45:00+08:00")).unwrap();
        let [end] = due.as_slice() else { panic!("expected rescheduled end: {due:?}") };
        assert_eq!(end.starts_at, "2026-11-23T09:30:00+08:00");
        assert_eq!(end.event_at, "2026-11-23T09:50:00+08:00");
        db.toggle_recurring_rule(&rule.id, false).unwrap();
        assert!(!db.complete_task_block_reminder(end).unwrap());
    }

    #[test]
    fn recurring_reminders_use_the_occurrence_date_across_midnight() {
        let mut db = Database::in_memory().unwrap();
        let late = db.create_recurring_rule(RecurringRuleInput { start_min: Some(1425), ..daily_rule() }).unwrap();
        let early = db.create_recurring_rule(RecurringRuleInput { start_min: Some(0), starts_on: TOMORROW.into(), ..daily_rule() }).unwrap();
        let due = db.claim_due_task_block_notifications_at(5, at("2026-11-24T00:01:00+08:00")).unwrap();
        let end = due.iter().find(|r| r.is_end).unwrap();
        assert_eq!(end.block_id, format!("ro:{}:{TODAY}", late.id));
        assert_eq!(end.event_at, "2026-11-24T00:00:00+08:00");
        assert!(db.complete_task_block_reminder(end).unwrap());
        let start = due.iter().find(|r| !r.is_end).unwrap();
        assert_eq!(start.block_id, format!("ro:{}:{TOMORROW}", early.id));

        let due = db.claim_due_task_block_notifications_at(5, at("2026-11-24T23:55:00+08:00")).unwrap();
        assert_eq!(due.len(), 2);
        assert!(due.iter().any(|r| !r.is_end && r.block_id == format!("ro:{}:2026-11-25", early.id)));
    }

    #[test]
    fn scheduled_subtask_reminder_claims_snoozes_and_completes_subtask() {
        let mut db = Database::in_memory().unwrap();
        let now = at("2026-11-23T08:55:00+08:00");
        let today = TODAY.to_string();
        let start_min = 540;
        let duration = 20;
        let parent = db
            .create_task(
                TaskInput {
                    title: "年度规划".into(),
                    note: String::new(),
                    mode: "flex".into(),
                    tag_id: String::new(),
                    priority: "P1".into(),
                    done: false,
                    date: today.clone(),
                    start_min: 540,
                    duration: 60,
                    date_start: today.clone(),
                    date_end: today.clone(),
                    changed_subtask_done_ids: None,
                    clear_conflicting_subtask_schedules: false,
                    subtasks: vec![SubtaskInput {
                        id: Some("sub-rem".into()),
                        text: "对齐指标".into(),
                        done: false,
                        auto_completed_by_parent: false,
                    }],
                },
                None,
            )
            .unwrap();
        let saved = db
            .set_subtask_schedule(
                &parent.id,
                "sub-rem",
                Some(SubtaskSchedule {
                    date: today.clone(),
                    start_min,
                    duration,
                }),
            )
            .unwrap();

        let due = db.claim_due_task_block_notifications_at(35, now).unwrap();
        let start_rem = due.iter().find(|r| r.block_id == "subtask:sub-rem" && !r.is_end).unwrap();
        let end_rem = due.iter().find(|r| r.block_id == "subtask:sub-rem" && r.is_end).unwrap();
        assert_eq!(start_rem.task_id, parent.id);
        assert_eq!(start_rem.task_title, "对齐指标");
        assert_eq!(start_rem.task_notes.as_deref(), Some("所属任务：年度规划"));
        assert!(db.snooze_task_block_reminder(start_rem, &now.to_rfc3339()).unwrap());
        assert!(db.complete_task_block_reminder(end_rem).unwrap());

        let after = db.list_tasks(false).unwrap().into_iter().find(|t| t.id == parent.id).unwrap();
        assert!(!after.done);
        assert!(after.subtasks[0].done);
        assert!(after.subtasks[0].completed_at.is_some());
        assert_eq!(saved.subtasks[0].schedule, after.subtasks[0].schedule);
        db.soft_delete_task(&parent.id).unwrap();
        db.purge_task(&parent.id).unwrap();
        assert_eq!(db.connection.query_row("SELECT COUNT(*) FROM task_reminder_snoozes", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
    }

    #[test]
    fn startup_scrubs_historical_sent_payloads_without_losing_dedupe() {
        let db = Database::in_memory().unwrap();
        db.connection.execute_batch("INSERT INTO task_reminder_snoozes VALUES ('1','key','private','past','sent');").unwrap();
        db.connection.execute_batch(MIGRATION).unwrap();
        let text: String = db.connection.query_row("SELECT payload FROM task_reminder_snoozes WHERE reminder_key='key'", [], |r| r.get(0)).unwrap();
        assert_eq!(text, "{}");
    }

    #[test]
    fn completing_main_task_from_reminder_auto_completes_and_allows_restore() {
        let mut db = Database::in_memory().unwrap();
        let now = at("2026-11-23T09:15:00+08:00");
        let task = db
            .create_task(
                TaskInput {
                    title: "发版检查".into(),
                    note: String::new(),
                    mode: "timeline".into(),
                    tag_id: String::new(),
                    priority: "P1".into(),
                    done: false,
                    date: TODAY.into(),
                    start_min: 540,
                    duration: 15,
                    date_start: TODAY.into(),
                    date_end: TODAY.into(),
                    changed_subtask_done_ids: None,
                    clear_conflicting_subtask_schedules: false,
                    subtasks: vec![
                        SubtaskInput { id: Some("s1".into()), text: "已做完的".into(), done: true, auto_completed_by_parent: false },
                        SubtaskInput { id: Some("s2".into()), text: "未做完的".into(), done: false, auto_completed_by_parent: false },
                    ],
                },
                None,
            )
            .unwrap();
        let due = db.claim_due_task_block_notifications_at(5, now).unwrap();
        let end_rem = due.iter().find(|r| r.block_id == task.id && r.is_end).unwrap();
        assert!(db.complete_task_block_reminder(end_rem).unwrap());
        let after = db.get_task(&task.id).unwrap();
        assert!(after.done);
        assert!(after.subtasks[0].done && !after.subtasks[0].auto_completed_by_parent);
        assert!(after.subtasks[1].done && after.subtasks[1].auto_completed_by_parent);
    }

    #[test]
    fn deleting_recurring_rule_purges_pending_snoozes() {
        let mut db = Database::in_memory().unwrap();
        let target = db.create_recurring_rule(daily_rule()).unwrap();
        let other = db.create_recurring_rule(daily_rule()).unwrap();
        let now = at("2026-11-23T08:55:00+08:00");
        let due = db.claim_due_task_block_notifications_at(20, now).unwrap();
        let target_rem = due.iter().find(|r| r.task_id == target.id && !r.is_end).unwrap();
        let other_rem = due.iter().find(|r| r.task_id == other.id && !r.is_end).unwrap();
        assert!(db.snooze_task_block_reminder(target_rem, &now.to_rfc3339()).unwrap());
        assert!(db.snooze_task_block_reminder(other_rem, &now.to_rfc3339()).unwrap());

        db.delete_recurring_rule(&target.id).unwrap();
        let remaining: Vec<String> = db
            .connection
            .prepare("SELECT json_extract(payload, '$.task_id') FROM task_reminder_snoozes WHERE status = 'pending'")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(remaining, vec![other.id]);
    }
}
