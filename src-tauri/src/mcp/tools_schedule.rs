use chrono::{Datelike, Duration, Timelike};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::database::TaskDto;
use crate::domain::{shanghai_now, shanghai_today_str, validate_date, Priority};

use super::tools::{
    build_tag_name_map, format_minutes, format_task, ok_json, parse_time_bound_value,
    resolve_tag_id, tag_matches_filter, validate_duration_value, weekday_cn, ToolCallError,
    ToolSuccess, DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT,
};
use super::McpBackend;

pub const KNOWN_TOOLS: &[&str] = &[
    "cancel_task",
    "restart_task",
    "list_overdue_tasks",
    "find_free_slots",
];

const MAX_FREE_SLOT_DAYS: i64 = 31;
const DEFAULT_FREE_WINDOW_START: i64 = 8 * 60; // 08:00
const DEFAULT_FREE_WINDOW_END: i64 = 22 * 60; // 22:00
const DEFAULT_MIN_SLOT_DURATION: i64 = 30;
const DEFAULT_STEP_MINUTES: i64 = 5;

pub(super) fn task_overdue_date(task: &TaskDto) -> &str {
    if task.mode == "flex" {
        task.date_end.as_str()
    } else {
        task.date.as_str()
    }
}

pub(super) fn is_task_overdue_on(task: &TaskDto, today: &str) -> bool {
    task.deleted_at.is_none()
        && task.cancelled_at.is_none()
        && !task.done
        && task.mode != "pool"
        && task_overdue_date(task) < today
}

fn ceil_step(value: i64, step: i64) -> i64 {
    if step <= 1 {
        return value;
    }
    ((value + step - 1) / step) * step
}

fn merge_intervals(mut intervals: Vec<(i64, i64)>) -> Vec<(i64, i64)> {
    intervals.retain(|&(s, e)| e > s);
    if intervals.is_empty() {
        return Vec::new();
    }
    intervals.sort_by_key(|&(s, e)| (s, e));
    let mut merged: Vec<(i64, i64)> = Vec::with_capacity(intervals.len());
    for (s, e) in intervals {
        if let Some(last) = merged.last_mut() {
            if s <= last.1 {
                if e > last.1 {
                    last.1 = e;
                }
                continue;
            }
        }
        merged.push((s, e));
    }
    merged
}

// ---- Input DTOs ----

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TaskIdArgs {
    #[serde(alias = "task_id")]
    task_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListOverdueTasksArgs {
    #[serde(default, alias = "as_of_date")]
    as_of_date: Option<String>,
    #[serde(default)]
    tag: Option<String>,
    #[serde(default)]
    priority: Option<String>,
    #[serde(default)]
    query: Option<String>,
    #[serde(default)]
    limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FindFreeSlotsArgs {
    #[serde(default)]
    date: Option<String>,
    #[serde(default, alias = "date_from")]
    date_from: Option<String>,
    #[serde(default, alias = "date_to")]
    date_to: Option<String>,
    #[serde(default, alias = "min_duration")]
    min_duration: Option<i64>,
    #[serde(default, alias = "window_start")]
    window_start: Option<Value>,
    #[serde(default, alias = "window_end")]
    window_end: Option<Value>,
    #[serde(default, alias = "step_minutes")]
    step_minutes: Option<i64>,
    #[serde(default, alias = "exclude_past")]
    exclude_past: Option<bool>,
}

// ---- Dispatcher ----

pub fn call_tool(
    backend: &McpBackend,
    name: &str,
    arguments: Value,
) -> Option<Result<ToolSuccess, ToolCallError>> {
    match name {
        "cancel_task" => Some(
            serde_json::from_value::<TaskIdArgs>(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))
                .and_then(|args| tool_cancel_task(backend, args)),
        ),
        "restart_task" => Some(
            serde_json::from_value::<TaskIdArgs>(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))
                .and_then(|args| tool_restart_task(backend, args)),
        ),
        "list_overdue_tasks" => Some(
            serde_json::from_value::<ListOverdueTasksArgs>(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))
                .and_then(|args| tool_list_overdue_tasks(backend, args)),
        ),
        "find_free_slots" => Some(
            serde_json::from_value::<FindFreeSlotsArgs>(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))
                .and_then(|args| tool_find_free_slots(backend, args)),
        ),
        _ => None,
    }
}

// ---- Implementations ----

fn tool_cancel_task(
    backend: &McpBackend,
    args: TaskIdArgs,
) -> Result<ToolSuccess, ToolCallError> {
    if backend.is_task_actively_bound(&args.task_id) {
        return Err(ToolCallError::Business(
            "该任务正在番茄专注中，请先结束或解绑当前专注后再取消".into(),
        ));
    }
    let (tags, cancelled) = backend.with_db_mut(|db| {
        let tags = db.list_tags()?;
        let cancelled = db.cancel_task(&args.task_id)?;
        Ok((tags, cancelled))
    })?;
    backend.emit_workspace_updated();

    let tag_names = build_tag_name_map(&tags);
    Ok(ok_json(json!({
        "cancelled": true,
        "recoverable": true,
        "message": "任务已取消，可通过 restart_task 重启",
        "task": format_task(&cancelled, &tag_names),
    })))
}

fn tool_restart_task(
    backend: &McpBackend,
    args: TaskIdArgs,
) -> Result<ToolSuccess, ToolCallError> {
    let (tags, previous_mode, restarted) = backend.with_db_mut(|db| {
        let tags = db.list_tags()?;
        let existing = db.get_task(&args.task_id)?;
        let prev_mode = existing.mode.clone();
        let restarted = db.restart_task(&args.task_id)?;
        Ok((tags, prev_mode, restarted))
    })?;
    backend.emit_workspace_updated();

    let moved_to_pool = previous_mode != "pool" && restarted.mode == "pool";
    let tag_names = build_tag_name_map(&tags);
    Ok(ok_json(json!({
        "restarted": true,
        "movedToPool": moved_to_pool,
        "task": format_task(&restarted, &tag_names),
    })))
}

fn tool_list_overdue_tasks(
    backend: &McpBackend,
    args: ListOverdueTasksArgs,
) -> Result<ToolSuccess, ToolCallError> {
    let as_of_str = args.as_of_date.unwrap_or_else(shanghai_today_str);
    let as_of_naive = validate_date(&as_of_str, "基准日期")?;

    let priority_filter = match args.priority.as_deref() {
        Some(raw) => Some(Priority::parse(raw)?.as_str().to_string()),
        None => None,
    };
    let query_lower = args
        .query
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_lowercase);
    let limit = args
        .limit
        .unwrap_or(DEFAULT_LIST_LIMIT)
        .clamp(1, MAX_LIST_LIMIT);

    let (tags, tasks) = backend.with_db(|db| {
        let tags = db.list_tags()?;
        let tasks = db.list_tasks(false)?;
        Ok((tags, tasks))
    })?;

    let tag_filter_id = match args.tag.as_deref() {
        Some(raw) => Some(resolve_tag_id(&tags, raw).map_err(ToolCallError::InvalidInput)?),
        None => None,
    };
    let tag_names = build_tag_name_map(&tags);

    let mut overdue: Vec<TaskDto> = tasks
        .into_iter()
        .filter(|task| {
            if !is_task_overdue_on(task, &as_of_str) {
                return false;
            }
            if let Some(ref tid) = tag_filter_id {
                if !tag_matches_filter(&tags, &task.tag_id, tid) {
                    return false;
                }
            }
            if let Some(ref prio) = priority_filter {
                if &task.priority != prio {
                    return false;
                }
            }
            if let Some(ref q) = query_lower {
                let hit = task.title.to_lowercase().contains(q)
                    || task.note.to_lowercase().contains(q)
                    || task
                        .subtasks
                        .iter()
                        .any(|s| s.text.to_lowercase().contains(q));
                if !hit {
                    return false;
                }
            }
            true
        })
        .collect();

    // Match overdueRollover.ts sorting: most recently overdue first, then startMin asc, then id asc.
    overdue.sort_by(|a, b| {
        task_overdue_date(b)
            .cmp(task_overdue_date(a))
            .then_with(|| a.start_min.cmp(&b.start_min))
            .then_with(|| a.id.cmp(&b.id))
    });

    let total_overdue = overdue.len();
    let truncated = total_overdue > limit;
    let formatted: Vec<Value> = overdue
        .into_iter()
        .take(limit)
        .map(|task| {
            let eff_date = task_overdue_date(&task).to_string();
            let overdue_days = validate_date(&eff_date, "逾期日期")
                .map(|d| (as_of_naive - d).num_days().max(1))
                .unwrap_or(1);
            let has_scheduled_subtasks = task.subtasks.iter().any(|s| s.schedule.is_some());
            let mut obj = format_task(&task, &tag_names);
            if let Some(map) = obj.as_object_mut() {
                map.insert("overdueDate".into(), json!(eff_date));
                map.insert("overdueDays".into(), json!(overdue_days));
                map.insert("hasScheduledSubtasks".into(), json!(has_scheduled_subtasks));
            }
            obj
        })
        .collect();

    Ok(ok_json(json!({
        "asOfDate": as_of_str,
        "tasks": formatted,
        "totalOverdue": total_overdue,
        "returnedTasks": formatted.len(),
        "truncated": truncated,
    })))
}

fn tool_find_free_slots(
    backend: &McpBackend,
    args: FindFreeSlotsArgs,
) -> Result<ToolSuccess, ToolCallError> {
    if args.date.is_some() && (args.date_from.is_some() || args.date_to.is_some()) {
        return Err(ToolCallError::InvalidInput(
            "date 与 dateFrom/dateTo 不能同时传入".into(),
        ));
    }

    let now = shanghai_now();
    let today_date = now.date_naive();
    let today_str = today_date.format("%Y-%m-%d").to_string();
    let now_minutes = i64::from(now.hour()) * 60 + i64::from(now.minute());

    let (from_str, to_str) = if let Some(d) = args.date {
        validate_date(&d, "查询日期")?;
        (d.clone(), d)
    } else if args.date_from.is_some() || args.date_to.is_some() {
        let from = args
            .date_from
            .clone()
            .or_else(|| args.date_to.clone())
            .unwrap();
        let to = args
            .date_to
            .clone()
            .or_else(|| args.date_from.clone())
            .unwrap();
        (from, to)
    } else {
        (today_str.clone(), today_str.clone())
    };

    let d_from = validate_date(&from_str, "起始日期")?;
    let d_to = validate_date(&to_str, "结束日期")?;
    if d_to < d_from {
        return Err(ToolCallError::InvalidInput(
            "结束日期 dateTo 不能早于起始日期 dateFrom".into(),
        ));
    }
    if (d_to - d_from).num_days() + 1 > MAX_FREE_SLOT_DAYS {
        return Err(ToolCallError::InvalidInput(format!(
            "单次查询空档最多支持连续 {MAX_FREE_SLOT_DAYS} 天"
        )));
    }

    let min_duration =
        validate_duration_value(args.min_duration.unwrap_or(DEFAULT_MIN_SLOT_DURATION))
            .map_err(ToolCallError::InvalidInput)?;

    let window_start = match &args.window_start {
        Some(v) => {
            parse_time_bound_value(v, "windowStart", false).map_err(ToolCallError::InvalidInput)?
        }
        None => DEFAULT_FREE_WINDOW_START,
    };
    let window_end = match &args.window_end {
        Some(v) => {
            parse_time_bound_value(v, "windowEnd", true).map_err(ToolCallError::InvalidInput)?
        }
        None => DEFAULT_FREE_WINDOW_END,
    };
    if window_end <= window_start {
        return Err(ToolCallError::InvalidInput(
            "windowEnd 必须晚于 windowStart".into(),
        ));
    }

    let step_minutes = args.step_minutes.unwrap_or(DEFAULT_STEP_MINUTES);
    if !(1..=60).contains(&step_minutes) {
        return Err(ToolCallError::InvalidInput(
            "stepMinutes 必须在 1 至 60 之间".into(),
        ));
    }
    let exclude_past = args.exclude_past.unwrap_or(true);

    let (tasks, occurrences) = backend.with_db(|db| {
        let tasks = db.list_tasks(false)?;
        let occurrences = db.list_recurring_occurrences_range(&from_str, &to_str)?;
        Ok((tasks, occurrences))
    })?;

    let mut days_out = Vec::new();
    let mut total_slots = 0usize;
    let mut cur = d_from;
    while cur <= d_to {
        let day_str = cur.format("%Y-%m-%d").to_string();

        // Collect all occupied timeline blocks for this date (matches overdueRollover::todayOccupancy).
        let mut raw_busy: Vec<(i64, i64)> = Vec::new();
        for task in &tasks {
            if task.deleted_at.is_some() || task.cancelled_at.is_some() {
                continue;
            }
            if task.mode == "timeline" && task.date == day_str {
                let s = task.start_min.clamp(0, 24 * 60);
                let e = (task.start_min + task.duration).clamp(0, 24 * 60);
                if e > s {
                    raw_busy.push((s, e));
                }
            } else if task.mode == "flex" {
                for sub in &task.subtasks {
                    if let Some(ref sched) = sub.schedule {
                        if sched.date == day_str {
                            let s = sched.start_min.clamp(0, 24 * 60);
                            let e = (sched.start_min + sched.duration).clamp(0, 24 * 60);
                            if e > s {
                                raw_busy.push((s, e));
                            }
                        }
                    }
                }
            }
        }
        for occ in &occurrences {
            if occ.occurrence_date == day_str && occ.mode == "timeline" && !occ.skipped {
                let start = occ.start_min.unwrap_or(9 * 60 + 30).clamp(0, 24 * 60);
                let end = (start + occ.duration).clamp(0, 24 * 60);
                if end > start {
                    raw_busy.push((start, end));
                }
            }
        }

        // Busy stats across the full requested window [window_start, window_end].
        let busy_in_window: Vec<(i64, i64)> = raw_busy
            .iter()
            .filter_map(|&(s, e)| {
                let cs = s.max(window_start);
                let ce = e.min(window_end);
                (ce > cs).then_some((cs, ce))
            })
            .collect();
        let busy_count = busy_in_window.len();
        let merged_window_busy = merge_intervals(busy_in_window);
        let busy_minutes: i64 = merged_window_busy.iter().map(|&(s, e)| e - s).sum();

        // Effective search start after optional exclude_past trimming.
        let effective_start = if exclude_past {
            if cur < today_date {
                window_end
            } else if cur == today_date {
                ceil_step(now_minutes, step_minutes)
                    .max(window_start)
                    .min(window_end)
            } else {
                window_start
            }
        } else {
            window_start
        };

        let mut slots = Vec::new();
        let mut free_minutes = 0i64;
        if effective_start < window_end {
            let clipped_busy = merge_intervals(
                raw_busy
                    .iter()
                    .filter_map(|&(s, e)| {
                        let cs = s.max(effective_start);
                        let ce = e.min(window_end);
                        (ce > cs).then_some((cs, ce))
                    })
                    .collect(),
            );

            let mut cursor = effective_start;
            for (bs, be) in clipped_busy {
                if bs > cursor {
                    let aligned = ceil_step(cursor, step_minutes);
                    if bs > aligned && bs - aligned >= min_duration {
                        let dur = bs - aligned;
                        free_minutes += dur;
                        slots.push(json!({
                            "startMin": aligned,
                            "endMin": bs,
                            "startTime": format_minutes(aligned),
                            "endTime": format_minutes(bs),
                            "duration": dur,
                        }));
                    }
                }
                if be > cursor {
                    cursor = be;
                }
            }
            if window_end > cursor {
                let aligned = ceil_step(cursor, step_minutes);
                if window_end > aligned && window_end - aligned >= min_duration {
                    let dur = window_end - aligned;
                    free_minutes += dur;
                    slots.push(json!({
                        "startMin": aligned,
                        "endMin": window_end,
                        "startTime": format_minutes(aligned),
                        "endTime": format_minutes(window_end),
                        "duration": dur,
                    }));
                }
            }
        }

        total_slots += slots.len();
        let wd = cur.weekday().number_from_monday();
        days_out.push(json!({
            "date": day_str,
            "weekday": wd,
            "weekdayCn": weekday_cn(wd),
            "busyCount": busy_count,
            "busyMinutes": busy_minutes,
            "freeMinutes": free_minutes,
            "slots": slots,
        }));

        cur += Duration::days(1);
    }

    Ok(ok_json(json!({
        "dateFrom": from_str,
        "dateTo": to_str,
        "windowStart": format_minutes(window_start),
        "windowEnd": format_minutes(window_end),
        "minDuration": min_duration,
        "stepMinutes": step_minutes,
        "excludePast": exclude_past,
        "days": days_out,
        "totalSlots": total_slots,
    })))
}

// ---- Tool Schemas ----

pub fn tool_schemas() -> Vec<Value> {
    vec![
        json!({
            "name": "cancel_task",
            "description": "将未完成的普通任务标记为「已取消」（不删除，保留记录且可通过 restart_task 重启）。若任务正在番茄专注中、已完成或存在已完成/已排期子任务，将返回明确原因并拒绝取消。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "taskId": { "type": "string", "description": "要取消的任务 ID" }
                },
                "required": ["taskId"]
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": false,
                "idempotentHint": false
            }
        }),
        json!({
            "name": "restart_task",
            "description": "重启一条「已取消」的任务：若原排期尚未过期则恢复原日程，若原排期已过期则自动转入待办池（pool）等待重新安排。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "taskId": { "type": "string", "description": "已取消的任务 ID" }
                },
                "required": ["taskId"]
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": false,
                "idempotentHint": false
            }
        }),
        json!({
            "name": "list_overdue_tasks",
            "description": "列出所有未完成、未取消且已逾期的普通任务（timeline 日期早于今天，或 flex 结束日期早于今天），并附带逾期天数与是否存在子任务排期的提示。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "asOfDate": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$", "description": "基准日期 YYYY-MM-DD（默认今天上海日期）" },
                    "tag": { "type": "string", "description": "按标签名或 tagId 筛选" },
                    "priority": { "type": "string", "enum": ["", "P1", "P2"] },
                    "query": { "type": "string", "description": "关键词（匹配标题、备注与子任务）" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 200, "description": "最多返回条数（默认 50，最大 200）" }
                }
            },
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true
            }
        }),
        json!({
            "name": "find_free_slots",
            "description": "查询指定日期或连续多日内的时间轴可用空档。综合考虑普通时间轴任务、跨日任务已排期子任务和未跳过的重复事项时段，适合自动安排日程或接续逾期任务。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "date": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$", "description": "查询单日空档（与 dateFrom/dateTo 互斥；全部省略时默认今天）" },
                    "dateFrom": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$", "description": "查询起始日期" },
                    "dateTo": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$", "description": "查询结束日期（最多连续 31 天）" },
                    "minDuration": { "type": "integer", "minimum": 15, "maximum": 1440, "default": 30, "description": "所需最小连续空档时长（分钟，默认 30）" },
                    "windowStart": { "type": ["string", "integer"], "default": "08:00", "description": "每日可用时间窗起点，\"HH:MM\" 或分钟数（默认 \"08:00\"）" },
                    "windowEnd": { "type": ["string", "integer"], "default": "22:00", "description": "每日可用时间窗终点，\"HH:MM\"（含 \"24:00\"）或分钟数（默认 \"22:00\"）" },
                    "stepMinutes": { "type": "integer", "minimum": 1, "maximum": 60, "default": 5, "description": "空档起始时间向上对齐刻度（分钟，默认 5）" },
                    "excludePast": { "type": "boolean", "default": true, "description": "是否自动排除今天当前时刻之前及过去日期的时段（默认 true）" }
                }
            },
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true
            }
        }),
    ]
}
