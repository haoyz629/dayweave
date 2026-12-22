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

const SELECT_SUBTASKS: &str = "SELECT id, text, done, completed_at, scheduled_date,
    scheduled_start_min, scheduled_duration, task_id FROM task_subtasks";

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
        let rows = stmt.query_map([], |r| Ok((r.get(7)?, decode(r)?)))?;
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

    // Shared by explicit toggles and drawer saves. Replaying a state is a no-op,
    // even for migrated done=true rows with an intentionally unknown timestamp.
    fn write_done(tx: &Transaction<'_>, task_id: &str, id: &str, done: bool, now: &str) -> AppResult<()> {
        tx.execute("UPDATE task_subtasks SET done = ?3, completed_at = ?4
                    WHERE task_id = ?1 AND id = ?2 AND done != ?3",
                   params![task_id, id, done, done.then_some(now)])?;
        Ok(())
    }

    pub(super) fn sync_subtasks(tx: &Transaction<'_>, task_id: &str, input: Vec<SubtaskInput>,
                                changed_done: Option<&[String]>, clear_conflicts: bool, now: &str) -> AppResult<()> {
        // Parent fields have already been staged in this same transaction.
        let task = Self::read_task(tx, task_id)?;
        let mut kept = HashSet::new();
        let existing: HashSet<_> = task.subtasks.iter().map(|s| s.id.as_str()).collect();
        let changed_done = changed_done.map(|ids| ids.iter().collect::<HashSet<_>>());
        for (order, sub) in input.into_iter().enumerate() {
            let text = sub.text.trim();
            if text.is_empty() { continue; }
            let id = sub.id.filter(|s| !s.trim().is_empty()).unwrap_or_else(|| format!("st-{}", Uuid::new_v4()));
            if !kept.insert(id.clone()) {
                return Err(AppError::Schema(format!("重复的子任务 ID：{id}")));
            }
            if existing.contains(id.as_str()) {
                tx.execute("UPDATE task_subtasks SET text = ?3, sort_order = ?4 WHERE task_id = ?1 AND id = ?2",
                           params![task_id, id, text, order as i64])?;
                if changed_done.as_ref().map_or(true, |ids| ids.contains(&id)) {
                    Self::write_done(tx, task_id, &id, sub.done, now)?;
                }
            } else {
                // INSERT (not UPSERT): another parent's ID can never be reassigned.
                tx.execute("INSERT INTO task_subtasks (id, task_id, text, done, sort_order, completed_at)
                            VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                           params![id, task_id, text, sub.done, order as i64, sub.done.then_some(now)])?;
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
                SubtaskInput { id: Some("sales".into()), text: "整理销售数据".into(), done: false },
                SubtaskInput { id: Some("notes".into()), text: "整理复盘记录".into(), done: false },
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
        db.connection.execute_batch("ALTER TABLE task_subtasks DROP COLUMN scheduled_duration;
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
    }
}
