use super::*;
use rusqlite::{Row, Transaction};
use std::collections::HashSet;

// NULL is meaningful: a legacy completed item has no known completion instant.
pub(super) const MIGRATION: &str = "
    ALTER TABLE task_subtasks ADD COLUMN completed_at TEXT CHECK(completed_at IS NULL OR done != 0);
    ALTER TABLE task_subtasks ADD COLUMN scheduled_date TEXT;
    ALTER TABLE task_subtasks ADD COLUMN scheduled_start_min INTEGER;
    ALTER TABLE task_subtasks ADD COLUMN scheduled_duration INTEGER CHECK (
        (scheduled_date IS NULL AND scheduled_start_min IS NULL AND scheduled_duration IS NULL) OR
        (scheduled_date IS NOT NULL AND scheduled_start_min IS NOT NULL AND scheduled_duration IS NOT NULL
         AND scheduled_start_min BETWEEN 0 AND 1425 AND scheduled_start_min % 5 = 0
         AND scheduled_duration BETWEEN 15 AND 1440 - scheduled_start_min AND scheduled_duration % 5 = 0)
    );";

pub(super) fn migrate_auto_completion(conn: &Connection) -> AppResult<()> {
    let has_col: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('task_subtasks') WHERE name = 'auto_completed_by_parent')",
        [],
        |r| r.get(0),
    )?;
    if !has_col {
        conn.execute_batch(
            "ALTER TABLE task_subtasks ADD COLUMN auto_completed_by_parent INTEGER NOT NULL DEFAULT 0
             CHECK (auto_completed_by_parent IN (0, 1) AND (auto_completed_by_parent = 0 OR done != 0));",
        )?;
    }
    Ok(())
}

const SELECT_SUBTASKS: &str = "SELECT id, text, done, completed_at, scheduled_date,
    scheduled_start_min, scheduled_duration, auto_completed_by_parent, task_id FROM task_subtasks";

fn decode(row: &Row<'_>) -> rusqlite::Result<SubtaskDto> {
    Ok(SubtaskDto {
        id: row.get(0)?,
        text: row.get(1)?,
        done: row.get(2)?,
        completed_at: row.get(3)?,
        schedule: match row.get::<_, Option<String>>(4)? {
            Some(date) => Some(SubtaskSchedule { date, start_min: row.get(5)?, duration: row.get(6)? }),
            None => None,
        },
        auto_completed_by_parent: row.get::<_, i64>(7)? != 0,
    })
}

fn date_fits(task: &TaskDto, date: &str) -> AppResult<bool> {
    let day = validate_date(date, "子任务排期日期")?;
    Ok(task.mode == "flex" && validate_date(&task.date_start, "开始日期")? <= day
        && day <= validate_date(&task.date_end, "结束日期")?)
}

impl Database {
    pub(super) fn load_subtasks_map(&self) -> AppResult<HashMap<String, Vec<SubtaskDto>>> {
        let mut stmt = self.connection.prepare(&format!("{SELECT_SUBTASKS} ORDER BY sort_order, rowid"))?;
        let mut map: HashMap<String, Vec<SubtaskDto>> = HashMap::new();
        let rows = stmt.query_map([], |r| Ok((r.get(8)?, decode(r)?)))?;
        for row in rows {
            let (task_id, sub) = row?;
            map.entry(task_id).or_default().push(sub);
        }
        Ok(map)
    }

    pub(super) fn load_task_subtasks(connection: &Connection, task_id: &str) -> AppResult<Vec<SubtaskDto>> {
        let mut stmt = connection.prepare(&format!("{SELECT_SUBTASKS} WHERE task_id = ?1 ORDER BY sort_order, rowid"))?;
        let rows = stmt.query_map([task_id], decode)?.collect::<rusqlite::Result<_>>()?;
        Ok(rows)
    }

    // Shared by explicit toggles and drawer saves. Replaying a state keeps its
    // existing timestamp (including migrated done=true rows with unknown time)
    // while clearing any prior parent auto-completion marker.
    fn write_done(tx: &Transaction<'_>, task_id: &str, id: &str, done: bool, now: &str) -> AppResult<()> {
        tx.execute(
            "UPDATE task_subtasks
             SET done = ?3,
                 completed_at = CASE WHEN done != ?3 THEN ?4 ELSE completed_at END,
                 auto_completed_by_parent = 0
             WHERE task_id = ?1 AND id = ?2",
            params![task_id, id, done, done.then_some(now)],
        )?;
        Ok(())
    }

    pub(super) fn cascade_parent_done_to_subtasks(
        tx: &Transaction<'_>,
        task_id: &str,
        parent_done: bool,
        skip_ids: &HashSet<String>,
        now: &str,
    ) -> AppResult<()> {
        let mut stmt = tx.prepare("SELECT id FROM task_subtasks WHERE task_id = ?1")?;
        let ids = stmt
            .query_map([task_id], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        drop(stmt);
        for id in ids {
            if skip_ids.contains(&id) {
                continue;
            }
            if parent_done {
                tx.execute(
                    "UPDATE task_subtasks
                     SET done = 1, completed_at = ?3, auto_completed_by_parent = 1
                     WHERE task_id = ?1 AND id = ?2 AND done = 0",
                    params![task_id, id, now],
                )?;
            } else {
                tx.execute(
                    "UPDATE task_subtasks
                     SET done = 0, completed_at = NULL, auto_completed_by_parent = 0
                     WHERE task_id = ?1 AND id = ?2 AND auto_completed_by_parent = 1",
                    params![task_id, id],
                )?;
            }
        }
        Ok(())
    }

    pub(super) fn sync_subtasks(
        tx: &Transaction<'_>,
        task_id: &str,
        input: Vec<SubtaskInput>,
        changed_done: Option<&[String]>,
        clear_conflicts: bool,
        parent_done_transition: Option<bool>,
        now: &str,
    ) -> AppResult<()> {
        // Parent fields have already been staged in this same transaction.
        let task = Self::read_task(tx, task_id)?;
        let mut kept = HashSet::new();
        let mut explicit_ids = HashSet::new();
        let existing_map: HashMap<&str, &SubtaskDto> =
            task.subtasks.iter().map(|s| (s.id.as_str(), s)).collect();
        let changed_done = changed_done.map(|ids| ids.iter().collect::<HashSet<_>>());
        for (order, sub) in input.into_iter().enumerate() {
            let text = sub.text.trim();
            if text.is_empty() { continue; }
            let id = sub.id.filter(|s| !s.trim().is_empty()).unwrap_or_else(|| format!("st-{}", Uuid::new_v4()));
            if !kept.insert(id.clone()) {
                return Err(AppError::Schema(format!("重复的子任务 ID：{id}")));
            }
            if let Some(old) = existing_map.get(id.as_str()) {
                tx.execute("UPDATE task_subtasks SET text = ?3, sort_order = ?4 WHERE task_id = ?1 AND id = ?2",
                           params![task_id, id, text, order as i64])?;
                let explicit_done = match &changed_done {
                    Some(ids) => ids.contains(&id),
                    None => sub.done != old.done,
                };
                if explicit_done {
                    Self::write_done(tx, task_id, &id, sub.done, now)?;
                    explicit_ids.insert(id.clone());
                }
            } else {
                let auto_by_parent = sub.done && task.done && sub.auto_completed_by_parent;
                // INSERT (not UPSERT): another parent's ID can never be reassigned.
                tx.execute(
                    "INSERT INTO task_subtasks (id, task_id, text, done, sort_order, completed_at, auto_completed_by_parent)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![id, task_id, text, sub.done, order as i64, sub.done.then_some(now), i64::from(auto_by_parent)],
                )?;
                explicit_ids.insert(id.clone());
            }
        }
        let mut conflicts = Vec::new();
        for sub in &task.subtasks {
            let removed = !kept.contains(&sub.id);
            if let Some(schedule) = &sub.schedule {
                let out_of_range = !date_fits(&task, &schedule.date)?;
                if removed || out_of_range {
                    if !clear_conflicts {
                        conflicts.push(format!("{}（{} {:02}:{:02}）", sub.text, schedule.date,
                                               schedule.start_min / 60, schedule.start_min % 60));
                        continue;
                    }
                    if !removed && out_of_range {
                        tx.execute(
                            "UPDATE task_subtasks SET scheduled_date = NULL, scheduled_start_min = NULL, scheduled_duration = NULL
                             WHERE task_id = ?1 AND id = ?2",
                            params![task_id, sub.id],
                        )?;
                    }
                }
            }
            if removed {
                tx.execute("DELETE FROM task_subtasks WHERE task_id = ?1 AND id = ?2", params![task_id, sub.id])?;
            }
        }
        if !conflicts.is_empty() {
            return Err(AppError::Domain(format!("请先调整或取消以下子任务的时间安排：{}", conflicts.join("、"))));
        }
        if let Some(parent_done) = parent_done_transition {
            Self::cascade_parent_done_to_subtasks(tx, task_id, parent_done, &explicit_ids, now)?;
        }
        Ok(())
    }

    fn editable_subtask<'a>(task: &'a TaskDto, subtask_id: &str) -> AppResult<&'a SubtaskDto> {
        if task.deleted_at.is_some() {
            return Err(AppError::NotFound("找不到可编辑的任务".into()));
        }
        if task.cancelled_at.is_some() {
            return Err(AppError::Domain("已取消的任务不可编辑，请先重启任务".into()));
        }
        task.subtasks.iter().find(|s| s.id == subtask_id)
            .ok_or_else(|| AppError::NotFound("该任务中找不到指定子任务".into()))
    }

    fn finish_subtask_edit(tx: Transaction<'_>, task_id: &str, now: &str) -> AppResult<TaskDto> {
        tx.execute("UPDATE tasks SET updated_at = ?2 WHERE id = ?1", params![task_id, now])?;
        let saved = Self::read_task(&tx, task_id)?;
        tx.commit()?;
        Ok(saved)
    }

    pub fn set_subtask_done(&mut self, task_id: &str, subtask_id: &str, done: bool) -> AppResult<TaskDto> {
        let tx = self.connection.transaction()?;
        let task = Self::read_task(&tx, task_id)?;
        if Self::editable_subtask(&task, subtask_id)?.done == done { return Ok(task); }
        let now = now_rfc3339();
        Self::write_done(&tx, task_id, subtask_id, done, &now)?;
        Self::finish_subtask_edit(tx, task_id, &now)
    }

    pub fn set_subtask_schedule(&mut self, task_id: &str, subtask_id: &str, schedule: Option<SubtaskSchedule>) -> AppResult<TaskDto> {
        let tx = self.connection.transaction()?;
        let task = Self::read_task(&tx, task_id)?;
        let sub = Self::editable_subtask(&task, subtask_id)?;
        if sub.done { return Err(AppError::Domain("请先取消子任务完成状态，再修改时间安排".into())); }
        if task.mode != "flex" { return Err(AppError::Domain("仅全天／多日任务的子任务可以排期".into())); }
        if let Some(s) = &schedule {
            if s.date.len() != 10 || !date_fits(&task, &s.date)? {
                return Err(AppError::Schema("排期日期必须在母任务日期范围内，格式为 YYYY-MM-DD".into()));
            }
            if !(0..1440).contains(&s.start_min) || !(15..=1440-s.start_min).contains(&s.duration)
                || s.start_min % 5 != 0 || s.duration % 5 != 0 {
                return Err(AppError::Schema("子任务排期须对齐 5 分钟刻度，且不能跨午夜".into()));
            }
        }
        if sub.schedule == schedule { return Ok(task); }
        let s = schedule.as_ref();
        tx.execute("UPDATE task_subtasks SET scheduled_date = ?3, scheduled_start_min = ?4, scheduled_duration = ?5
                    WHERE task_id = ?1 AND id = ?2", params![task_id, subtask_id, s.map(|s| &s.date),
                                                             s.map(|s| s.start_min), s.map(|s| s.duration)])?;
        Self::finish_subtask_edit(tx, task_id, &now_rfc3339())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn flex_input() -> TaskInput {
        TaskInput {
            title: "季度复盘".into(), note: String::new(), mode: "flex".into(), tag_id: String::new(),
            priority: String::new(), done: false, date: "2026-10-01".into(), start_min: 540, duration: 60,
            date_start: "2026-10-01".into(), date_end: "2026-10-03".into(), changed_subtask_done_ids: None,
            clear_conflicting_subtask_schedules: false,
            subtasks: vec![
                SubtaskInput { id: Some("sales".into()), text: "整理销售数据".into(), done: false, auto_completed_by_parent: false },
                SubtaskInput { id: Some("notes".into()), text: "整理复盘记录".into(), done: false, auto_completed_by_parent: false },
            ],
        }
    }

    #[test]
    fn schedule_stays_with_parent_and_completion_time_tracks_each_transition() {
        let mut db = Database::in_memory().unwrap();
        let parent = db.create_task(flex_input(), None).unwrap();
        let plan = SubtaskSchedule { date: "2026-10-02".into(), start_min: 600, duration: 30 };
        let arranged = db.set_subtask_schedule(&parent.id, "sales", Some(plan.clone())).unwrap();
        assert_eq!(arranged.subtasks[0].schedule, Some(plan.clone()));
        assert!(!arranged.done, "arranging the child must not complete its parent");

        let finished = db.set_subtask_done(&parent.id, "sales", true).unwrap();
        let completed_at = finished.subtasks[0].completed_at.clone().expect("a new completion records its instant");
        assert_eq!(finished.subtasks[0].schedule, Some(plan.clone()));
        let repeated = db.set_subtask_done(&parent.id, "sales", true).unwrap();
        assert_eq!(repeated.subtasks[0].completed_at.as_deref(), Some(completed_at.as_str()), "replaying the same state must not change its timestamp");

        let reopened = db.set_subtask_done(&parent.id, "sales", false).unwrap();
        assert_eq!(reopened.subtasks[0].completed_at, None);
        assert_eq!(reopened.subtasks[0].schedule, Some(plan));
        let finished_again = db.set_subtask_done(&parent.id, "sales", true).unwrap();
        assert!(finished_again.subtasks[0].completed_at.is_some());
        assert_eq!(finished_again.subtasks[0].schedule, reopened.subtasks[0].schedule);
    }

    #[test]
    fn stale_drawer_save_preserves_schedule_and_completion_facts() {
        let mut db = Database::in_memory().unwrap();
        let parent = db.create_task(flex_input(), None).unwrap();
        let plan = SubtaskSchedule { date: "2026-10-02".into(), start_min: 600, duration: 30 };
        db.set_subtask_schedule(&parent.id, "sales", Some(plan.clone())).unwrap();
        let current = db.set_subtask_done(&parent.id, "sales", true).unwrap();
        let completed_at = current.subtasks[0].completed_at.clone();

        let mut stale = flex_input();
        stale.title = "季度复盘（已改名）".into();
        stale.changed_subtask_done_ids = Some(Vec::new());
        let saved = db.update_task(&parent.id, stale).unwrap();
        assert_eq!(saved.subtasks[0].done, true);
        assert_eq!(saved.subtasks[0].completed_at, completed_at);
        assert_eq!(saved.subtasks[0].schedule, Some(plan));
    }

    #[test]
    fn invalid_or_out_of_range_schedules_and_parent_edits_roll_back() {
        let mut db = Database::in_memory().unwrap();
        let parent = db.create_task(flex_input(), None).unwrap();
        let plan = SubtaskSchedule { date: "2026-10-02".into(), start_min: 605, duration: 30 };
        db.set_subtask_schedule(&parent.id, "sales", Some(plan.clone())).unwrap();
        assert!(db.set_subtask_schedule(&parent.id, "sales", Some(SubtaskSchedule { date: "2026-10-04".into(), ..plan.clone() })).is_err());
        assert!(db.set_subtask_schedule(&parent.id, "sales", Some(SubtaskSchedule { start_min: 602, ..plan.clone() })).is_err());
        assert!(db.set_subtask_schedule(&parent.id, "sales", Some(SubtaskSchedule { start_min: 1430, ..plan.clone() })).is_err());

        let mut outside_range = flex_input();
        outside_range.date_start = "2026-10-03".into();
        outside_range.date_end = "2026-10-03".into();
        assert!(db.update_task(&parent.id, outside_range.clone()).is_err());

        let saved = db.list_tasks(false).unwrap().into_iter().find(|task| task.id == parent.id).unwrap();
        assert_eq!(saved.mode, "flex");
        assert_eq!(saved.date_start, "2026-10-01");
        assert_eq!(saved.subtasks[0].schedule, Some(plan));

        let mut remove_planned_child = flex_input();
        remove_planned_child.subtasks.clear();
        assert!(db.update_task(&parent.id, remove_planned_child.clone()).is_err());
        assert_eq!(db.list_tasks(false).unwrap()[0].subtasks.len(), 2);

        // Explicit confirmation clears out-of-range schedules instead of blocking edits.
        outside_range.clear_conflicting_subtask_schedules = true;
        let cleared = db.update_task(&parent.id, outside_range).unwrap();
        assert_eq!(cleared.date_start, "2026-10-03");
        assert_eq!(cleared.subtasks[0].schedule, None);

        db.set_subtask_schedule(&parent.id, "sales", Some(SubtaskSchedule { date: "2026-10-03".into(), start_min: 605, duration: 30 })).unwrap();
        remove_planned_child.date_start = "2026-10-03".into();
        remove_planned_child.date_end = "2026-10-03".into();
        remove_planned_child.clear_conflicting_subtask_schedules = true;
        let after_delete = db.update_task(&parent.id, remove_planned_child).unwrap();
        assert!(after_delete.subtasks.is_empty());
    }

    #[test]
    fn v3_completed_rows_migrate_with_unknown_completion_time() {
        let mut db = Database::in_memory().unwrap();
        let mut input = flex_input();
        input.subtasks[0].done = true;
        let parent = db.create_task(input, None).unwrap();
        db.connection.execute_batch("ALTER TABLE task_subtasks DROP COLUMN auto_completed_by_parent;
            ALTER TABLE task_subtasks DROP COLUMN scheduled_duration;
            ALTER TABLE task_subtasks DROP COLUMN scheduled_start_min;
            ALTER TABLE task_subtasks DROP COLUMN scheduled_date;
            ALTER TABLE task_subtasks DROP COLUMN completed_at;").unwrap();
        db.connection.pragma_update(None, "user_version", 3).unwrap();
        let Database { connection, .. } = db;
        let migrated = Database::init(connection).unwrap();
        let task = migrated.list_tasks(false).unwrap().into_iter().find(|task| task.id == parent.id).unwrap();
        assert!(task.subtasks[0].done);
        assert_eq!(task.subtasks[0].completed_at, None);
        assert_eq!(task.subtasks[0].schedule, None);
        assert!(!task.subtasks[0].auto_completed_by_parent);
    }

    fn task_to_input(task: &TaskDto, done: bool, changed_done_ids: Option<Vec<String>>) -> TaskInput {
        TaskInput {
            title: task.title.clone(),
            note: task.note.clone(),
            mode: task.mode.clone(),
            tag_id: task.tag_id.clone(),
            priority: task.priority.clone(),
            done,
            date: task.date.clone(),
            start_min: task.start_min,
            duration: task.duration,
            date_start: task.date_start.clone(),
            date_end: task.date_end.clone(),
            subtasks: task
                .subtasks
                .iter()
                .map(|s| SubtaskInput {
                    id: Some(s.id.clone()),
                    text: s.text.clone(),
                    done: s.done,
                    auto_completed_by_parent: s.auto_completed_by_parent,
                })
                .collect(),
            changed_subtask_done_ids: changed_done_ids,
            clear_conflicting_subtask_schedules: false,
        }
    }

    #[test]
    fn parent_completion_auto_completes_and_restores_across_restart() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("cascade.sqlite3");
        let task_id;
        let pre_done_at;
        let plan = SubtaskSchedule { date: "2026-10-02".into(), start_min: 600, duration: 30 };
        {
            let mut db = Database::open(&db_path).unwrap();
            let mut input = flex_input();
            input.subtasks.push(SubtaskInput {
                id: Some("extra".into()),
                text: "发送复盘邮件".into(),
                done: false,
                auto_completed_by_parent: false,
            });
            let parent = db.create_task(input, None).unwrap();
            task_id = parent.id.clone();
            db.set_subtask_schedule(&task_id, "notes", Some(plan.clone())).unwrap();
            let with_pre_done = db.set_subtask_done(&task_id, "sales", true).unwrap();
            pre_done_at = with_pre_done.subtasks[0].completed_at.clone().unwrap();

            // Check parent -> only previously undone subtasks auto-complete; pre-done keeps its timestamp & schedule stays intact.
            let completed = db
                .update_task(&task_id, task_to_input(&with_pre_done, true, Some(vec![])))
                .unwrap();
            assert!(completed.done);
            assert!(completed.subtasks[0].done);
            assert_eq!(completed.subtasks[0].completed_at.as_deref(), Some(pre_done_at.as_str()));
            assert!(!completed.subtasks[0].auto_completed_by_parent);
            assert!(completed.subtasks[1].done);
            assert!(completed.subtasks[1].completed_at.is_some());
            assert!(completed.subtasks[1].auto_completed_by_parent);
            assert_eq!(completed.subtasks[1].schedule, Some(plan.clone()));
            assert!(completed.subtasks[2].done);
            assert!(completed.subtasks[2].auto_completed_by_parent);
        }

        // Reopen database from disk to verify persistence across restart.
        let mut reopened_db = Database::open(&db_path).unwrap();
        let persisted = reopened_db.get_task(&task_id).unwrap();
        assert!(persisted.done);
        assert!(persisted.subtasks[1].auto_completed_by_parent);

        // Uncheck parent -> auto-completed subtasks restore to undone, pre-done subtask stays done with original timestamp.
        let unchecked = reopened_db
            .update_task(&task_id, task_to_input(&persisted, false, Some(vec![])))
            .unwrap();
        assert!(!unchecked.done);
        assert!(unchecked.subtasks[0].done);
        assert_eq!(unchecked.subtasks[0].completed_at.as_deref(), Some(pre_done_at.as_str()));
        assert!(!unchecked.subtasks[0].auto_completed_by_parent);
        assert!(!unchecked.subtasks[1].done);
        assert_eq!(unchecked.subtasks[1].completed_at, None);
        assert!(!unchecked.subtasks[1].auto_completed_by_parent);
        assert_eq!(unchecked.subtasks[1].schedule, Some(plan));
        assert!(!unchecked.subtasks[2].done);
        assert_eq!(unchecked.subtasks[2].completed_at, None);
        assert!(!unchecked.subtasks[2].auto_completed_by_parent);
    }

    #[test]
    fn manual_subtask_toggles_and_drawer_combined_edits_respect_explicit_intent() {
        let mut db = Database::in_memory().unwrap();
        let mut input = flex_input();
        input.subtasks.push(SubtaskInput {
            id: Some("extra".into()),
            text: "补充归档".into(),
            done: false,
            auto_completed_by_parent: false,
        });
        let parent = db.create_task(input, None).unwrap();
        let pre = db.set_subtask_done(&parent.id, "sales", true).unwrap();
        let completed = db.update_task(&parent.id, task_to_input(&pre, true, Some(vec![]))).unwrap();
        assert!(completed.done);

        // Manually uncheck then re-check an auto-completed subtask while parent is done -> now explicitly completed.
        let un_sub = db.set_subtask_done(&parent.id, "notes", false).unwrap();
        assert!(!un_sub.subtasks[1].done);
        assert!(!un_sub.subtasks[1].auto_completed_by_parent);
        let re_sub = db.set_subtask_done(&parent.id, "notes", true).unwrap();
        assert!(re_sub.subtasks[1].done);
        assert!(!re_sub.subtasks[1].auto_completed_by_parent);

        // Unchecking parent restores only still-auto-completed `extra`; `sales` and `notes` remain done.
        let after_uncheck = db.update_task(&parent.id, task_to_input(&re_sub, false, Some(vec![]))).unwrap();
        assert!(after_uncheck.subtasks[0].done);
        assert!(after_uncheck.subtasks[1].done);
        assert!(!after_uncheck.subtasks[2].done);

        // Drawer combo: check parent + manually uncheck `extra` + add new `added_before` (auto-completed) and `added_after` (undone).
        let mut drawer_complete = task_to_input(&after_uncheck, true, Some(vec!["extra".into()]));
        drawer_complete.subtasks[2].done = false;
        drawer_complete.subtasks.push(SubtaskInput {
            id: Some("added_before".into()),
            text: "先加再勾选主任务".into(),
            done: true,
            auto_completed_by_parent: true,
        });
        drawer_complete.subtasks.push(SubtaskInput {
            id: Some("added_after".into()),
            text: "主任务完成后新增".into(),
            done: false,
            auto_completed_by_parent: false,
        });
        let saved_combo = db.update_task(&parent.id, drawer_complete).unwrap();
        assert!(saved_combo.done);
        assert!(!saved_combo.subtasks[2].done, "explicitly unchecked subtask in drawer stays undone");
        assert!(saved_combo.subtasks[3].done && saved_combo.subtasks[3].auto_completed_by_parent);
        assert!(!saved_combo.subtasks[4].done && !saved_combo.subtasks[4].auto_completed_by_parent);

        // Drawer combo: uncheck parent + manually keep `added_before` done.
        let mut drawer_uncheck = task_to_input(&saved_combo, false, Some(vec!["added_before".into()]));
        drawer_uncheck.subtasks[3].done = true;
        drawer_uncheck.subtasks[3].auto_completed_by_parent = false;
        let saved_uncheck = db.update_task(&parent.id, drawer_uncheck).unwrap();
        assert!(!saved_uncheck.done);
        assert!(saved_uncheck.subtasks[3].done && !saved_uncheck.subtasks[3].auto_completed_by_parent);
    }
}
