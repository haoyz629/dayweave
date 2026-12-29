use std::collections::HashMap;

use chrono::{Datelike, NaiveDate};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};

use crate::database::{
    Database, PostponeRecurringOccurrenceInput, RecurringOccurrenceDto,
    RecurringOccurrenceStateInput, RecurringRuleDto, SubtaskDto, SubtaskInput, SubtaskSchedule,
    TagDto, TaskDto, TaskInput,
};
use crate::domain::{
    shanghai_now, shanghai_today_str, validate_date, Priority, ScheduleMode, MAX_DURATION_MINUTES,
    MIN_DURATION_MINUTES,
};
use crate::error::AppError;

use super::{tools_notes, tools_recurring, tools_schedule, McpBackend};

pub const MAX_BATCH_SIZE: usize = 50;
pub const DEFAULT_LIST_LIMIT: usize = 50;
pub const MAX_LIST_LIMIT: usize = 200;

const CORE_TOOLS: &[&str] = &[
    "get_workspace_context",
    "list_tasks",
    "get_task",
    "create_task",
    "batch_create_tasks",
    "update_task",
    "batch_update_tasks",
    "delete_task",
    "batch_delete_tasks",
    "restore_task",
    "set_subtask_done",
    "set_subtask_schedule",
    "list_recurring_rules",
    "set_recurring_occurrence_state",
    "postpone_recurring_occurrence",
    "create_tag",
];

pub struct ToolSuccess {
    pub text: String,
    pub structured: Value,
}

#[derive(Debug)]
pub enum ToolCallError {
    InvalidInput(String),
    Business(String),
    Internal(String),
}

impl From<AppError> for ToolCallError {
    fn from(value: AppError) -> Self {
        match value {
            AppError::Schema(msg) => Self::InvalidInput(msg),
            AppError::Domain(msg) | AppError::NotFound(msg) => Self::Business(msg),
            AppError::InvalidConfirmation => Self::Business(value.to_string()),
            AppError::Database(err) => Self::Internal(format!("数据库错误：{err}")),
            AppError::Json(err) => Self::Internal(format!("序列化错误：{err}")),
        }
    }
}

pub fn is_known_tool(name: &str) -> bool {
    CORE_TOOLS.contains(&name)
        || tools_notes::KNOWN_TOOLS.contains(&name)
        || tools_recurring::KNOWN_TOOLS.contains(&name)
        || tools_schedule::KNOWN_TOOLS.contains(&name)
}

pub(super) fn deserialize_double_option<'de, T, D>(
    deserializer: D,
) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

pub fn format_minutes(min: i64) -> String {
    let clamped = min.clamp(0, 24 * 60);
    format!("{:02}:{:02}", clamped / 60, clamped % 60)
}

pub fn parse_time_str(raw: &str, allow_24_00: bool) -> Result<i64, String> {
    let trimmed = raw.trim();
    let Some((h_str, m_str)) = trimmed.split_once(':') else {
        return Err(format!("无效的时间格式「{raw}」，应为 HH:MM（如 09:30）"));
    };
    if h_str.is_empty() || h_str.len() > 2 || m_str.len() != 2 {
        return Err(format!("无效的时间格式「{raw}」，应为 HH:MM（如 09:30）"));
    }
    let hours: i64 = h_str
        .parse()
        .map_err(|_| format!("无效的时间格式「{raw}」，应为 HH:MM（如 09:30）"))?;
    let mins: i64 = m_str
        .parse()
        .map_err(|_| format!("无效的时间格式「{raw}」，应为 HH:MM（如 09:30）"))?;
    if allow_24_00 && hours == 24 && mins == 0 {
        return Ok(24 * 60);
    }
    if !(0..24).contains(&hours) || !(0..60).contains(&mins) {
        return Err(format!("无效的时间「{raw}」，小时须为 00–23，分钟须为 00–59"));
    }
    Ok(hours * 60 + mins)
}

pub(super) fn resolve_start_min(
    start_time: Option<&str>,
    start_min: Option<i64>,
) -> Result<Option<i64>, String> {
    let parsed_time = match start_time {
        Some(raw) if !raw.trim().is_empty() => Some(parse_time_str(raw, false)?),
        _ => None,
    };
    if let (Some(t), Some(m)) = (parsed_time, start_min) {
        if t != m {
            return Err(format!(
                "startTime（{}）与 startMin（{m}）不一致，请只传其一或保持一致",
                format_minutes(t)
            ));
        }
    }
    let resolved = parsed_time.or(start_min);
    if let Some(m) = resolved {
        if !(0..=24 * 60 - MIN_DURATION_MINUTES).contains(&m) {
            return Err(format!(
                "开始时间超出范围：{m}（必须在 00:00 至 23:45 之间）"
            ));
        }
    }
    Ok(resolved)
}

pub(super) fn validate_duration_value(duration: i64) -> Result<i64, String> {
    if !(MIN_DURATION_MINUTES..=MAX_DURATION_MINUTES).contains(&duration) {
        return Err(format!(
            "持续时长必须在 {MIN_DURATION_MINUTES} 至 {MAX_DURATION_MINUTES} 分钟之间"
        ));
    }
    Ok(duration)
}

pub(super) fn validate_timeline_bounds(start_min: i64, duration: i64) -> Result<(), String> {
    validate_duration_value(duration)?;
    if !(0..=24 * 60 - MIN_DURATION_MINUTES).contains(&start_min) {
        return Err("时间轴任务开始时间必须在 00:00 至 23:45 之间".into());
    }
    if start_min + duration > 24 * 60 {
        return Err(format!(
            "时间轴任务不能跨午夜（开始 {}，时长 {} 分钟，已超过 24:00）",
            format_minutes(start_min),
            duration
        ));
    }
    Ok(())
}

pub(super) fn resolve_tag_id(tags: &[TagDto], raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if let Some(found) = tags.iter().find(|t| t.id == trimmed) {
        return Ok(found.id.clone());
    }
    let cleaned = trimmed.trim_start_matches('#').trim();
    if cleaned.is_empty() {
        return Ok(String::new());
    }
    let lowered = cleaned.to_lowercase();
    if let Some(found) = tags.iter().find(|t| t.name.to_lowercase() == lowered) {
        return Ok(found.id.clone());
    }
    if let Some((parent_part, child_part)) = cleaned
        .split_once('/')
        .or_else(|| cleaned.split_once('／'))
    {
        let p_low = parent_part.trim().to_lowercase();
        let c_low = child_part.trim().to_lowercase();
        if !p_low.is_empty() && !c_low.is_empty() {
            if let Some(parent) = tags
                .iter()
                .find(|t| t.parent_id.is_empty() && t.name.to_lowercase() == p_low)
            {
                if let Some(child) = tags
                    .iter()
                    .find(|t| t.parent_id == parent.id && t.name.to_lowercase() == c_low)
                {
                    return Ok(child.id.clone());
                }
            }
        }
    }
    let available = tags
        .iter()
        .map(|t| {
            if t.parent_id.is_empty() {
                format!("{} (id: {})", t.name, t.id)
            } else if let Some(parent) = tags.iter().find(|p| p.id == t.parent_id) {
                format!("{}/{} (id: {})", parent.name, t.name, t.id)
            } else {
                format!("{} (id: {})", t.name, t.id)
            }
        })
        .collect::<Vec<_>>()
        .join("、");
    Err(format!("找不到标签「{raw}」。当前可用标签：{available}"))
}

pub(super) fn tag_matches_filter(tags: &[TagDto], item_tag_id: &str, filter_tag_id: &str) -> bool {
    if filter_tag_id.is_empty() {
        return item_tag_id.is_empty();
    }
    if item_tag_id == filter_tag_id {
        return true;
    }
    tags.iter()
        .any(|t| t.id == item_tag_id && t.parent_id == filter_tag_id)
}

pub(super) fn default_timed_duration(db: &Database) -> i64 {
    db.get_ui_setting("ui.default_duration")
        .ok()
        .flatten()
        .and_then(|v| v.parse::<i64>().ok())
        .filter(|&d| (15..=240).contains(&d))
        .unwrap_or(60)
}

pub(super) fn build_tag_name_map(tags: &[TagDto]) -> HashMap<String, String> {
    tags.iter()
        .map(|t| (t.id.clone(), t.name.clone()))
        .collect()
}

fn format_subtask(sub: &SubtaskDto) -> Value {
    let schedule = sub.schedule.as_ref().map(|s| {
        json!({
            "date": s.date,
            "startMin": s.start_min,
            "duration": s.duration,
            "startTime": format_minutes(s.start_min),
            "endTime": format_minutes(s.start_min + s.duration),
        })
    });
    json!({
        "id": sub.id,
        "text": sub.text,
        "done": sub.done,
        "completedAt": sub.completed_at,
        "schedule": schedule,
    })
}

pub(super) fn format_task(task: &TaskDto, tag_names: &HashMap<String, String>) -> Value {
    let is_timeline = task.mode == "timeline";
    let start_time = is_timeline.then(|| format_minutes(task.start_min));
    let end_time = is_timeline.then(|| format_minutes((task.start_min + task.duration).min(24 * 60)));
    let tag_name = tag_names
        .get(&task.tag_id)
        .cloned()
        .unwrap_or_default();

    json!({
        "id": task.id,
        "title": task.title,
        "note": task.note,
        "mode": task.mode,
        "tagId": task.tag_id,
        "tagName": tag_name,
        "priority": task.priority,
        "done": task.done,
        "date": task.date,
        "startMin": task.start_min,
        "duration": task.duration,
        "startTime": start_time,
        "endTime": end_time,
        "dateStart": task.date_start,
        "dateEnd": task.date_end,
        "subtasks": task.subtasks.iter().map(format_subtask).collect::<Vec<_>>(),
        "cancelledAt": task.cancelled_at,
        "deletedAt": task.deleted_at,
        "createdAt": task.created_at,
        "updatedAt": task.updated_at,
    })
}

pub(super) fn format_recurring_rule(
    rule: &RecurringRuleDto,
    tag_names: &HashMap<String, String>,
) -> Value {
    let start_time = rule.start_min.map(format_minutes);
    let end_time = rule
        .start_min
        .map(|s| format_minutes((s + rule.duration).min(24 * 60)));
    let tag_name = tag_names
        .get(&rule.tag_id)
        .cloned()
        .unwrap_or_default();

    json!({
        "id": rule.id,
        "title": rule.title,
        "note": rule.note,
        "tagId": rule.tag_id,
        "tagName": tag_name,
        "priority": rule.priority,
        "frequency": rule.frequency,
        "interval": rule.interval,
        "weekdays": rule.weekdays,
        "monthDay": rule.month_day,
        "mode": rule.mode,
        "startMin": rule.start_min,
        "duration": rule.duration,
        "startTime": start_time,
        "endTime": end_time,
        "startsOn": rule.starts_on,
        "endsOn": rule.ends_on,
        "active": rule.active,
        "subtasks": rule.subtasks,
        "createdAt": rule.created_at,
        "updatedAt": rule.updated_at,
    })
}

pub(super) fn format_occurrence(
    occ: &RecurringOccurrenceDto,
    tag_names: &HashMap<String, String>,
) -> Value {
    let start_time = occ.start_min.map(format_minutes);
    let end_time = occ
        .start_min
        .map(|s| format_minutes((s + occ.duration).min(24 * 60)));
    let tag_name = tag_names
        .get(&occ.tag_id)
        .cloned()
        .unwrap_or_default();

    json!({
        "id": occ.id,
        "ruleId": occ.rule_id,
        "occurrenceDate": occ.occurrence_date,
        "title": occ.title,
        "note": occ.note,
        "noteOverridden": occ.note_overridden,
        "tagId": occ.tag_id,
        "tagName": tag_name,
        "priority": occ.priority,
        "mode": occ.mode,
        "startMin": occ.start_min,
        "duration": occ.duration,
        "startTime": start_time,
        "endTime": end_time,
        "done": occ.done,
        "skipped": occ.skipped,
        "subtasks": occ.subtasks,
    })
}

pub(super) fn ok_json(structured: Value) -> ToolSuccess {
    let text = serde_json::to_string_pretty(&structured).unwrap_or_else(|_| structured.to_string());
    ToolSuccess { text, structured }
}

// ---- Tool Input DTOs ----

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum SubtaskArg {
    Text(String),
    Object {
        #[serde(default)]
        id: Option<String>,
        text: String,
        #[serde(default)]
        done: bool,
    },
}

impl SubtaskArg {
    fn into_subtask_input(self) -> SubtaskInput {
        match self {
            Self::Text(text) => SubtaskInput {
                id: None,
                text,
                done: false,
                auto_completed_by_parent: false,
            },
            Self::Object { id, text, done } => SubtaskInput {
                id,
                text,
                done,
                auto_completed_by_parent: false,
            },
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListTasksArgs {
    #[serde(default)]
    date: Option<String>,
    #[serde(default, alias = "date_from")]
    date_from: Option<String>,
    #[serde(default, alias = "date_to")]
    date_to: Option<String>,
    #[serde(default, alias = "time_from")]
    time_from: Option<Value>,
    #[serde(default, alias = "time_to")]
    time_to: Option<Value>,
    #[serde(default)]
    modes: Option<Vec<String>>,
    #[serde(default)]
    mode: Option<String>,
    #[serde(default, alias = "include_pool")]
    include_pool: Option<bool>,
    #[serde(default)]
    done: Option<bool>,
    #[serde(default)]
    tag: Option<String>,
    #[serde(default)]
    priority: Option<String>,
    #[serde(default)]
    query: Option<String>,
    #[serde(default, alias = "include_cancelled")]
    include_cancelled: Option<bool>,
    #[serde(default, alias = "include_deleted")]
    include_deleted: Option<bool>,
    #[serde(default, alias = "include_recurring")]
    include_recurring: Option<bool>,
    #[serde(default)]
    limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TaskIdArgs {
    #[serde(alias = "task_id")]
    task_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateTaskArgs {
    title: String,
    #[serde(default)]
    mode: Option<String>,
    #[serde(default)]
    date: Option<String>,
    #[serde(default, alias = "start_time")]
    start_time: Option<String>,
    #[serde(default, alias = "start_min")]
    start_min: Option<i64>,
    #[serde(default)]
    duration: Option<i64>,
    #[serde(default, alias = "date_start")]
    date_start: Option<String>,
    #[serde(default, alias = "date_end")]
    date_end: Option<String>,
    #[serde(default)]
    tag: Option<String>,
    #[serde(default)]
    priority: Option<String>,
    #[serde(default)]
    note: Option<String>,
    #[serde(default)]
    done: Option<bool>,
    #[serde(default)]
    subtasks: Option<Vec<SubtaskArg>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BatchCreateTasksArgs {
    tasks: Vec<CreateTaskArgs>,
    #[serde(default = "default_true")]
    atomic: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateTaskArgs {
    #[serde(alias = "task_id")]
    task_id: String,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    note: Option<String>,
    #[serde(default)]
    mode: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    tag: Option<Option<String>>,
    #[serde(default)]
    priority: Option<String>,
    #[serde(default)]
    done: Option<bool>,
    #[serde(default)]
    date: Option<String>,
    #[serde(default, alias = "start_time")]
    start_time: Option<String>,
    #[serde(default, alias = "start_min")]
    start_min: Option<i64>,
    #[serde(default)]
    duration: Option<i64>,
    #[serde(default, alias = "date_start")]
    date_start: Option<String>,
    #[serde(default, alias = "date_end")]
    date_end: Option<String>,
    #[serde(default)]
    subtasks: Option<Vec<SubtaskArg>>,
    #[serde(default, alias = "clear_conflicting_subtask_schedules")]
    clear_conflicting_subtask_schedules: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BatchUpdateTasksArgs {
    updates: Vec<UpdateTaskArgs>,
    #[serde(default = "default_true")]
    atomic: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BatchDeleteTasksArgs {
    #[serde(alias = "task_ids")]
    task_ids: Vec<String>,
    #[serde(default = "default_true")]
    atomic: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetSubtaskDoneArgs {
    #[serde(alias = "task_id")]
    task_id: String,
    #[serde(alias = "subtask_id")]
    subtask_id: String,
    done: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SubtaskScheduleArg {
    date: String,
    #[serde(default, alias = "start_time")]
    start_time: Option<String>,
    #[serde(default, alias = "start_min")]
    start_min: Option<i64>,
    duration: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetSubtaskScheduleArgs {
    #[serde(alias = "task_id")]
    task_id: String,
    #[serde(alias = "subtask_id")]
    subtask_id: String,
    schedule: Option<SubtaskScheduleArg>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListRecurringRulesArgs {
    #[serde(default, alias = "include_archived")]
    include_archived: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetRecurringOccurrenceStateArgs {
    #[serde(alias = "rule_id")]
    rule_id: String,
    #[serde(alias = "occurrence_date")]
    occurrence_date: String,
    #[serde(default)]
    done: Option<bool>,
    #[serde(default)]
    skipped: Option<bool>,
    #[serde(
        default,
        alias = "override_start_time",
        deserialize_with = "deserialize_double_option"
    )]
    override_start_time: Option<Option<String>>,
    #[serde(
        default,
        alias = "override_start_min",
        deserialize_with = "deserialize_double_option"
    )]
    override_start_min: Option<Option<i64>>,
    #[serde(
        default,
        alias = "override_duration",
        deserialize_with = "deserialize_double_option"
    )]
    override_duration: Option<Option<i64>>,
    #[serde(
        default,
        alias = "override_note",
        deserialize_with = "deserialize_double_option"
    )]
    override_note: Option<Option<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PostponeRecurringOccurrenceArgs {
    #[serde(alias = "rule_id")]
    rule_id: String,
    #[serde(alias = "occurrence_date")]
    occurrence_date: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateTagArgs {
    name: String,
    #[serde(default)]
    color: Option<String>,
    #[serde(default, alias = "parent_id", alias = "parentId")]
    parent: Option<String>,
}

fn default_true() -> bool {
    true
}

pub(super) fn parse_time_bound_value(
    val: &Value,
    field: &str,
    allow_24_00: bool,
) -> Result<i64, String> {
    if let Some(s) = val.as_str() {
        return parse_time_str(s, allow_24_00);
    }
    if let Some(n) = val.as_i64() {
        let upper = if allow_24_00 { 24 * 60 } else { 24 * 60 - 1 };
        if (0..=upper).contains(&n) {
            return Ok(n);
        }
        return Err(format!("{field} 分钟数超出合法范围（0..={upper}）"));
    }
    Err(format!("{field} 必须为 \"HH:MM\" 字符串或整数分钟"))
}

fn build_create_task_input(
    args: CreateTaskArgs,
    tags: &[TagDto],
    today: &str,
    default_dur: i64,
) -> Result<TaskInput, ToolCallError> {
    let start_min_opt = resolve_start_min(args.start_time.as_deref(), args.start_min)
        .map_err(ToolCallError::InvalidInput)?;

    let mode = match args.mode.as_deref() {
        Some(raw) => ScheduleMode::parse(raw)?,
        None => {
            if start_min_opt.is_some() {
                ScheduleMode::Timeline
            } else if args.date_start.is_some() || args.date_end.is_some() || args.date.is_some() {
                ScheduleMode::Flex
            } else {
                ScheduleMode::Pool
            }
        }
    };

    let tag_id = match args.tag.as_deref() {
        Some(raw) => resolve_tag_id(tags, raw).map_err(ToolCallError::InvalidInput)?,
        None => String::new(),
    };
    let priority = match args.priority.as_deref() {
        Some(raw) => Priority::parse(raw)?.as_str().to_string(),
        None => String::new(),
    };

    let duration = validate_duration_value(args.duration.unwrap_or(default_dur))
        .map_err(ToolCallError::InvalidInput)?;

    let (date, start_min, date_start, date_end) = match mode {
        ScheduleMode::Timeline => {
            let date = args.date.unwrap_or_else(|| today.to_string());
            validate_date(&date, "任务日期")?;
            let start = start_min_opt.ok_or_else(|| {
                ToolCallError::InvalidInput(
                    "timeline 模式任务必须提供 startTime（如 \"09:30\"）或 startMin".into(),
                )
            })?;
            validate_timeline_bounds(start, duration).map_err(ToolCallError::InvalidInput)?;
            (date.clone(), start, date.clone(), date)
        }
        ScheduleMode::Flex => {
            let d_start = args
                .date_start
                .or(args.date)
                .unwrap_or_else(|| today.to_string());
            let d_end = args.date_end.unwrap_or_else(|| d_start.clone());
            let parsed_start = validate_date(&d_start, "开始日期")?;
            let parsed_end = validate_date(&d_end, "结束日期")?;
            if parsed_end < parsed_start {
                return Err(ToolCallError::InvalidInput(
                    "结束日期 dateEnd 不能早于开始日期 dateStart".into(),
                ));
            }
            (d_start.clone(), start_min_opt.unwrap_or(17 * 60), d_start, d_end)
        }
        ScheduleMode::Pool => {
            let date = args.date.unwrap_or_else(|| today.to_string());
            validate_date(&date, "任务日期")?;
            (date.clone(), start_min_opt.unwrap_or(17 * 60), date.clone(), date)
        }
    };

    let subtasks = args
        .subtasks
        .unwrap_or_default()
        .into_iter()
        .map(SubtaskArg::into_subtask_input)
        .collect();

    Ok(TaskInput {
        title: args.title,
        note: args.note.unwrap_or_default(),
        mode: mode.as_str().to_string(),
        tag_id,
        priority,
        done: args.done.unwrap_or(false),
        date,
        start_min,
        duration,
        date_start,
        date_end,
        subtasks,
        changed_subtask_done_ids: None,
        clear_conflicting_subtask_schedules: false,
    })
}

fn build_patch_task_input(
    existing: &TaskDto,
    patch: &UpdateTaskArgs,
    tags: &[TagDto],
) -> Result<TaskInput, ToolCallError> {
    let old_mode = ScheduleMode::parse(&existing.mode)?;
    let next_mode = match patch.mode.as_deref() {
        Some(raw) => ScheduleMode::parse(raw)?,
        None => old_mode,
    };

    let start_min_patch = resolve_start_min(patch.start_time.as_deref(), patch.start_min)
        .map_err(ToolCallError::InvalidInput)?;

    let title = patch.title.clone().unwrap_or_else(|| existing.title.clone());
    let note = patch.note.clone().unwrap_or_else(|| existing.note.clone());
    let tag_id = match &patch.tag {
        None => existing.tag_id.clone(),
        Some(None) => String::new(),
        Some(Some(raw)) => resolve_tag_id(tags, raw).map_err(ToolCallError::InvalidInput)?,
    };
    let priority = match patch.priority.as_deref() {
        Some(raw) => Priority::parse(raw)?.as_str().to_string(),
        None => existing.priority.clone(),
    };
    let done = patch.done.unwrap_or(existing.done);

    let duration = match patch.duration {
        Some(d) => validate_duration_value(d).map_err(ToolCallError::InvalidInput)?,
        None => existing.duration,
    };

    let base_date = match &patch.date {
        Some(d) => {
            validate_date(d, "任务日期")?;
            d.clone()
        }
        None => {
            if old_mode == ScheduleMode::Flex && next_mode != ScheduleMode::Flex {
                existing.date_start.clone()
            } else {
                existing.date.clone()
            }
        }
    };

    let (date, start_min, date_start, date_end) = match next_mode {
        ScheduleMode::Timeline => {
            let start = match start_min_patch {
                Some(m) => m,
                None if old_mode == ScheduleMode::Timeline => existing.start_min,
                None => {
                    return Err(ToolCallError::InvalidInput(
                        "将任务切换为 timeline 模式时，必须提供 startTime（如 \"09:30\"）或 startMin".into(),
                    ));
                }
            };
            validate_timeline_bounds(start, duration).map_err(ToolCallError::InvalidInput)?;
            (base_date.clone(), start, base_date.clone(), base_date)
        }
        ScheduleMode::Flex => {
            let d_start = match &patch.date_start {
                Some(s) => s.clone(),
                None if old_mode == ScheduleMode::Flex && patch.date.is_none() => {
                    existing.date_start.clone()
                }
                None => base_date.clone(),
            };
            let d_end = match &patch.date_end {
                Some(e) => e.clone(),
                None if old_mode == ScheduleMode::Flex && patch.date.is_none() && patch.date_start.is_none() => {
                    existing.date_end.clone()
                }
                None if old_mode == ScheduleMode::Flex && patch.date_start.is_some() => {
                    let s = validate_date(&d_start, "开始日期")?;
                    let old_e = validate_date(&existing.date_end, "结束日期")?;
                    if old_e < s {
                        d_start.clone()
                    } else {
                        existing.date_end.clone()
                    }
                }
                None => d_start.clone(),
            };
            let s = validate_date(&d_start, "开始日期")?;
            let e = validate_date(&d_end, "结束日期")?;
            if e < s {
                return Err(ToolCallError::InvalidInput(
                    "结束日期 dateEnd 不能早于开始日期 dateStart".into(),
                ));
            }
            let start = start_min_patch.unwrap_or(existing.start_min);
            (d_start.clone(), start, d_start, d_end)
        }
        ScheduleMode::Pool => {
            let start = start_min_patch.unwrap_or(existing.start_min);
            (base_date.clone(), start, base_date.clone(), base_date)
        }
    };

    let (subtasks, changed_done_ids) = match &patch.subtasks {
        None => {
            let kept = existing
                .subtasks
                .iter()
                .map(|s| SubtaskInput {
                    id: Some(s.id.clone()),
                    text: s.text.clone(),
                    done: s.done,
                    auto_completed_by_parent: s.auto_completed_by_parent,
                })
                .collect();
            (kept, Some(Vec::new()))
        }
        Some(items) => {
            let prev_done: HashMap<&str, bool> = existing
                .subtasks
                .iter()
                .map(|s| (s.id.as_str(), s.done))
                .collect();
            let mut next_subs = Vec::with_capacity(items.len());
            let mut changed = Vec::new();
            for item in items {
                let sub_input = match item {
                    SubtaskArg::Text(text) => SubtaskInput {
                        id: None,
                        text: text.clone(),
                        done: false,
                        auto_completed_by_parent: false,
                    },
                    SubtaskArg::Object { id, text, done } => SubtaskInput {
                        id: id.clone(),
                        text: text.clone(),
                        done: *done,
                        auto_completed_by_parent: false,
                    },
                };
                if let Some(ref id) = sub_input.id {
                    if let Some(&was_done) = prev_done.get(id.as_str()) {
                        if was_done != sub_input.done {
                            changed.push(id.clone());
                        }
                    }
                }
                next_subs.push(sub_input);
            }
            (next_subs, Some(changed))
        }
    };

    Ok(TaskInput {
        title,
        note,
        mode: next_mode.as_str().to_string(),
        tag_id,
        priority,
        done,
        date,
        start_min,
        duration,
        date_start,
        date_end,
        subtasks,
        changed_subtask_done_ids: changed_done_ids,
        clear_conflicting_subtask_schedules: patch
            .clear_conflicting_subtask_schedules
            .unwrap_or(false),
    })
}

pub(super) fn weekday_cn(weekday_mon1: u32) -> &'static str {
    match weekday_mon1 {
        1 => "周一",
        2 => "周二",
        3 => "周三",
        4 => "周四",
        5 => "周五",
        6 => "周六",
        7 => "周日",
        _ => "",
    }
}

pub fn call_tool(
    backend: &McpBackend,
    name: &str,
    arguments: Value,
) -> Result<ToolSuccess, ToolCallError> {
    match name {
        "get_workspace_context" => tool_get_workspace_context(backend),
        "list_tasks" => {
            let args: ListTasksArgs = serde_json::from_value(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))?;
            tool_list_tasks(backend, args)
        }
        "get_task" => {
            let args: TaskIdArgs = serde_json::from_value(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))?;
            tool_get_task(backend, args)
        }
        "create_task" => {
            let args: CreateTaskArgs = serde_json::from_value(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))?;
            tool_create_task(backend, args)
        }
        "batch_create_tasks" => {
            let args: BatchCreateTasksArgs = serde_json::from_value(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))?;
            tool_batch_create_tasks(backend, args)
        }
        "update_task" => {
            let args: UpdateTaskArgs = serde_json::from_value(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))?;
            tool_update_task(backend, args)
        }
        "batch_update_tasks" => {
            let args: BatchUpdateTasksArgs = serde_json::from_value(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))?;
            tool_batch_update_tasks(backend, args)
        }
        "delete_task" => {
            let args: TaskIdArgs = serde_json::from_value(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))?;
            tool_delete_task(backend, args)
        }
        "batch_delete_tasks" => {
            let args: BatchDeleteTasksArgs = serde_json::from_value(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))?;
            tool_batch_delete_tasks(backend, args)
        }
        "restore_task" => {
            let args: TaskIdArgs = serde_json::from_value(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))?;
            tool_restore_task(backend, args)
        }
        "set_subtask_done" => {
            let args: SetSubtaskDoneArgs = serde_json::from_value(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))?;
            tool_set_subtask_done(backend, args)
        }
        "set_subtask_schedule" => {
            let args: SetSubtaskScheduleArgs = serde_json::from_value(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))?;
            tool_set_subtask_schedule(backend, args)
        }
        "list_recurring_rules" => {
            let args: ListRecurringRulesArgs = serde_json::from_value(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))?;
            tool_list_recurring_rules(backend, args)
        }
        "set_recurring_occurrence_state" => {
            let args: SetRecurringOccurrenceStateArgs = serde_json::from_value(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))?;
            tool_set_recurring_occurrence_state(backend, args)
        }
        "postpone_recurring_occurrence" => {
            let args: PostponeRecurringOccurrenceArgs = serde_json::from_value(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))?;
            tool_postpone_recurring_occurrence(backend, args)
        }
        "create_tag" => {
            let args: CreateTagArgs = serde_json::from_value(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))?;
            tool_create_tag(backend, args)
        }
        _ => {
            if let Some(res) = tools_notes::call_tool(backend, name, arguments.clone()) {
                return res;
            }
            if let Some(res) = tools_recurring::call_tool(backend, name, arguments.clone()) {
                return res;
            }
            if let Some(res) = tools_schedule::call_tool(backend, name, arguments) {
                return res;
            }
            Err(ToolCallError::InvalidInput(format!("未知工具：{name}")))
        }
    }
}

fn tool_get_workspace_context(backend: &McpBackend) -> Result<ToolSuccess, ToolCallError> {
    let now = shanghai_now();
    let today = now.format("%Y-%m-%d").to_string();
    let weekday_num = now.weekday().number_from_monday();

    let (
        tags,
        tasks,
        trash,
        rules,
        archived_rules,
        note_groups,
        active_notes,
        trashed_notes,
        default_duration,
    ) = backend.with_db(|db| {
        let tags = db.list_tags()?;
        let tasks = db.list_tasks(false)?;
        let trash = db.list_tasks(true)?;
        let rules = db.list_recurring_rules()?;
        let archived_rules = db.list_archived_recurring_rules()?;
        let note_groups = db.list_note_groups()?;
        let active_notes = db.list_notes(false)?;
        let trashed_notes = db.list_notes(true)?;
        let default_duration = db
            .get_ui_setting("ui.default_duration")?
            .and_then(|v| v.parse::<i64>().ok())
            .unwrap_or(0);
        Ok((
            tags,
            tasks,
            trash,
            rules,
            archived_rules,
            note_groups,
            active_notes,
            trashed_notes,
            default_duration,
        ))
    })?;

    let active_tasks: Vec<_> = tasks.iter().filter(|t| t.cancelled_at.is_none()).collect();
    let cancelled_tasks = tasks.len().saturating_sub(active_tasks.len());
    let incomplete_pool = active_tasks.iter().filter(|t| t.mode == "pool" && !t.done).count();
    let overdue_tasks = active_tasks
        .iter()
        .filter(|t| tools_schedule::is_task_overdue_on(t, &today))
        .count();
    let today_timeline = active_tasks
        .iter()
        .filter(|t| t.mode == "timeline" && t.date == today)
        .count();
    let today_flex = active_tasks
        .iter()
        .filter(|t| t.mode == "flex" && t.date_start <= today && t.date_end >= today)
        .count();
    let active_rules = rules.iter().filter(|r| r.active).count();

    Ok(ok_json(json!({
        "today": today,
        "now": now.to_rfc3339(),
        "weekday": weekday_num,
        "weekdayCn": weekday_cn(weekday_num),
        "timezone": "Asia/Shanghai (+08:00)",
        "defaultDuration": default_duration,
        "tags": tags,
        "noteGroups": note_groups,
        "summary": {
            "activeTasks": active_tasks.len(),
            "cancelledTasks": cancelled_tasks,
            "overdueTasks": overdue_tasks,
            "incompletePoolTasks": incomplete_pool,
            "todayTimelineTasks": today_timeline,
            "todayFlexTasks": today_flex,
            "activeRecurringRules": active_rules,
            "archivedRecurringRules": archived_rules.len(),
            "trashCount": trash.len(),
            "activeNotes": active_notes.len(),
            "trashedNotes": trashed_notes.len(),
            "noteGroups": note_groups.len(),
        }
    })))
}

fn tool_list_tasks(backend: &McpBackend, args: ListTasksArgs) -> Result<ToolSuccess, ToolCallError> {
    if args.date.is_some() && (args.date_from.is_some() || args.date_to.is_some()) {
        return Err(ToolCallError::InvalidInput(
            "date 与 dateFrom/dateTo 不能同时传入".into(),
        ));
    }

    let date_range: Option<(String, String)> = if let Some(date) = args.date {
        validate_date(&date, "查询日期")?;
        Some((date.clone(), date))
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
        let d_from = validate_date(&from, "起始日期")?;
        let d_to = validate_date(&to, "结束日期")?;
        if d_to < d_from || (d_to - d_from).num_days() > 400 {
            return Err(ToolCallError::InvalidInput(
                "查询日期范围无效（结束日期不能早于起始日期，且跨度最多 400 天）".into(),
            ));
        }
        Some((from, to))
    } else {
        None
    };

    let time_from = match &args.time_from {
        Some(v) => Some(parse_time_bound_value(v, "timeFrom", false).map_err(ToolCallError::InvalidInput)?),
        None => None,
    };
    let time_to = match &args.time_to {
        Some(v) => Some(parse_time_bound_value(v, "timeTo", true).map_err(ToolCallError::InvalidInput)?),
        None => None,
    };
    let time_window: Option<(i64, i64)> = match (time_from, time_to) {
        (None, None) => None,
        (Some(from), Some(to)) => {
            if to <= from {
                return Err(ToolCallError::InvalidInput(
                    "时段过滤参数 timeTo 必须晚于 timeFrom".into(),
                ));
            }
            Some((from, to))
        }
        (Some(from), None) => Some((from, 24 * 60)),
        (None, Some(to)) => {
            if to <= 0 {
                return Err(ToolCallError::InvalidInput(
                    "时段过滤参数 timeTo 必须晚于 00:00".into(),
                ));
            }
            Some((0, to))
        }
    };

    let mut explicit_modes: Vec<ScheduleMode> = Vec::new();
    if let Some(m) = args.mode.as_deref() {
        explicit_modes.push(ScheduleMode::parse(m)?);
    }
    if let Some(ms) = args.modes.as_ref() {
        for m in ms {
            let parsed = ScheduleMode::parse(m)?;
            if !explicit_modes.contains(&parsed) {
                explicit_modes.push(parsed);
            }
        }
    }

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

    let include_cancelled = args.include_cancelled.unwrap_or(false);
    let include_deleted = args.include_deleted.unwrap_or(false);
    let include_recurring = args.include_recurring.unwrap_or(date_range.is_some());
    let limit = args
        .limit
        .unwrap_or(DEFAULT_LIST_LIMIT)
        .clamp(1, MAX_LIST_LIMIT);

    let (tags, mut all_tasks, occurrences) = backend.with_db(|db| {
        let tags = db.list_tags()?;
        let mut tasks = db.list_tasks(false)?;
        if include_deleted {
            tasks.extend(db.list_tasks(true)?);
        }
        let occs = if include_recurring {
            if let Some((ref from, ref to)) = date_range {
                db.list_recurring_occurrences_range(from, to)?
            } else {
                Vec::new()
            }
        } else {
            Vec::new()
        };
        Ok((tags, tasks, occs))
    })?;

    let tag_filter_id = match args.tag.as_deref() {
        Some(raw) => Some(resolve_tag_id(&tags, raw).map_err(ToolCallError::InvalidInput)?),
        None => None,
    };
    let tag_names = build_tag_name_map(&tags);

    let include_pool_on_date = args.include_pool.unwrap_or(false);
    let mode_allowed = |mode: ScheduleMode| -> bool {
        if !explicit_modes.is_empty() {
            return explicit_modes.contains(&mode);
        }
        if date_range.is_some() && mode == ScheduleMode::Pool {
            return include_pool_on_date;
        }
        true
    };

    all_tasks.retain(|task| {
        if !include_cancelled && task.cancelled_at.is_some() && task.deleted_at.is_none() {
            return false;
        }
        let Ok(mode) = ScheduleMode::parse(&task.mode) else {
            return false;
        };
        if !mode_allowed(mode) {
            return false;
        }
        if let Some(done) = args.done {
            if task.done != done {
                return false;
            }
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
        if let Some((ref from, ref to)) = date_range {
            let matches_date = match mode {
                ScheduleMode::Timeline => task.date.as_str() >= from.as_str() && task.date.as_str() <= to.as_str(),
                ScheduleMode::Flex => {
                    task.date_start.as_str() <= to.as_str() && task.date_end.as_str() >= from.as_str()
                }
                ScheduleMode::Pool => true,
            };
            if !matches_date {
                return false;
            }
        }
        if let Some((win_start, win_end)) = time_window {
            let overlaps = match mode {
                ScheduleMode::Timeline => {
                    task.start_min < win_end && (task.start_min + task.duration) > win_start
                }
                ScheduleMode::Flex => task.subtasks.iter().any(|s| {
                    let Some(ref sched) = s.schedule else {
                        return false;
                    };
                    let date_ok = date_range.as_ref().is_none_or(|(from, to)| {
                        sched.date.as_str() >= from.as_str() && sched.date.as_str() <= to.as_str()
                    });
                    date_ok && sched.start_min < win_end && (sched.start_min + sched.duration) > win_start
                }),
                ScheduleMode::Pool => false,
            };
            if !overlaps {
                return false;
            }
        }
        true
    });

    all_tasks.sort_by(|a, b| {
        let date_a = if a.mode == "flex" { &a.date_start } else { &a.date };
        let date_b = if b.mode == "flex" { &b.date_start } else { &b.date };
        let mode_rank = |m: &str| match m {
            "flex" => 0,
            "timeline" => 1,
            _ => 2,
        };
        let start_a = if a.mode == "timeline" { a.start_min } else { 0 };
        let start_b = if b.mode == "timeline" { b.start_min } else { 0 };
        date_a
            .cmp(date_b)
            .then_with(|| mode_rank(&a.mode).cmp(&mode_rank(&b.mode)))
            .then_with(|| start_a.cmp(&start_b))
            .then_with(|| b.updated_at.cmp(&a.updated_at))
    });

    let total_tasks = all_tasks.len();
    let truncated = total_tasks > limit;
    let formatted_tasks: Vec<Value> = all_tasks
        .into_iter()
        .take(limit)
        .map(|t| format_task(&t, &tag_names))
        .collect();

    let filtered_occs: Vec<Value> = occurrences
        .into_iter()
        .filter(|occ| {
            if !explicit_modes.is_empty() {
                if let Ok(m) = ScheduleMode::parse(&occ.mode) {
                    if !explicit_modes.contains(&m) {
                        return false;
                    }
                }
            }
            if let Some(done) = args.done {
                if occ.done != done {
                    return false;
                }
            }
            if let Some(ref tid) = tag_filter_id {
                if !tag_matches_filter(&tags, &occ.tag_id, tid) {
                    return false;
                }
            }
            if let Some(ref prio) = priority_filter {
                if &occ.priority != prio {
                    return false;
                }
            }
            if let Some(ref q) = query_lower {
                let hit = occ.title.to_lowercase().contains(q)
                    || occ.note.to_lowercase().contains(q);
                if !hit {
                    return false;
                }
            }
            if let Some((win_start, win_end)) = time_window {
                let Some(s) = occ.start_min else {
                    return false;
                };
                if !(s < win_end && (s + occ.duration) > win_start) {
                    return false;
                }
            }
            true
        })
        .map(|occ| format_occurrence(&occ, &tag_names))
        .collect();

    Ok(ok_json(json!({
        "tasks": formatted_tasks,
        "recurringOccurrences": filtered_occs,
        "totalTasks": total_tasks,
        "returnedTasks": formatted_tasks.len(),
        "truncated": truncated,
    })))
}

fn tool_get_task(backend: &McpBackend, args: TaskIdArgs) -> Result<ToolSuccess, ToolCallError> {
    let (tags, task) = backend.with_db(|db| {
        let tags = db.list_tags()?;
        let task = db.get_task(&args.task_id)?;
        Ok((tags, task))
    })?;
    let tag_names = build_tag_name_map(&tags);
    Ok(ok_json(json!({
        "task": format_task(&task, &tag_names)
    })))
}

fn tool_create_task(
    backend: &McpBackend,
    args: CreateTaskArgs,
) -> Result<ToolSuccess, ToolCallError> {
    let today = shanghai_today_str();
    let (tags, saved) = backend.with_db_mut(|db| {
        let tags = db.list_tags()?;
        let default_dur = default_timed_duration(db);
        let input = build_create_task_input(args, &tags, &today, default_dur)?;
        let saved = db.create_task(input, None)?;
        Ok((tags, saved))
    })?;
    backend.emit_workspace_updated();
    let tag_names = build_tag_name_map(&tags);
    Ok(ok_json(json!({
        "task": format_task(&saved, &tag_names)
    })))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BatchCreateItemResult {
    index: usize,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    task: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

fn tool_batch_create_tasks(
    backend: &McpBackend,
    args: BatchCreateTasksArgs,
) -> Result<ToolSuccess, ToolCallError> {
    if args.tasks.is_empty() {
        return Err(ToolCallError::InvalidInput("tasks 数组不能为空".into()));
    }
    if args.tasks.len() > MAX_BATCH_SIZE {
        return Err(ToolCallError::InvalidInput(format!(
            "单次批量创建最多支持 {MAX_BATCH_SIZE} 条任务"
        )));
    }
    let today = shanghai_today_str();

    if args.atomic {
        let (tags, saved_list) = backend.with_db_mut(|db| {
            let tags = db.list_tags()?;
            let default_dur = default_timed_duration(db);
            let mut inputs = Vec::with_capacity(args.tasks.len());
            for (index, item) in args.tasks.into_iter().enumerate() {
                let input = build_create_task_input(item, &tags, &today, default_dur).map_err(
                    |err| match err {
                        ToolCallError::InvalidInput(m) => {
                            ToolCallError::InvalidInput(format!("第 {} 条任务参数错误：{m}", index + 1))
                        }
                        ToolCallError::Business(m) => {
                            ToolCallError::Business(format!("第 {} 条任务校验失败：{m}", index + 1))
                        }
                        ToolCallError::Internal(m) => ToolCallError::Internal(m),
                    },
                )?;
                inputs.push(input);
            }
            let saved = db.create_tasks_batch(inputs)?;
            Ok((tags, saved))
        })?;
        backend.emit_workspace_updated();
        let tag_names = build_tag_name_map(&tags);
        let items: Vec<BatchCreateItemResult> = saved_list
            .iter()
            .enumerate()
            .map(|(index, task)| BatchCreateItemResult {
                index,
                ok: true,
                task: Some(format_task(task, &tag_names)),
                error: None,
            })
            .collect();
        return Ok(ok_json(json!({
            "atomic": true,
            "createdCount": items.len(),
            "failedCount": 0,
            "items": items,
        })));
    }

    let (tags, results, created_count) = backend.with_db_mut(|db| {
        let tags = db.list_tags()?;
        let default_dur = default_timed_duration(db);
        let tag_names = build_tag_name_map(&tags);
        let mut results = Vec::with_capacity(args.tasks.len());
        let mut created_count = 0usize;
        for (index, item) in args.tasks.into_iter().enumerate() {
            match build_create_task_input(item, &tags, &today, default_dur)
                .and_then(|input| db.create_task(input, None).map_err(ToolCallError::from))
            {
                Ok(saved) => {
                    created_count += 1;
                    results.push(BatchCreateItemResult {
                        index,
                        ok: true,
                        task: Some(format_task(&saved, &tag_names)),
                        error: None,
                    });
                }
                Err(err) => {
                    let msg = match err {
                        ToolCallError::InvalidInput(m)
                        | ToolCallError::Business(m)
                        | ToolCallError::Internal(m) => m,
                    };
                    results.push(BatchCreateItemResult {
                        index,
                        ok: false,
                        task: None,
                        error: Some(msg),
                    });
                }
            }
        }
        Ok((tags, results, created_count))
    })?;
    let _ = tags;
    if created_count > 0 {
        backend.emit_workspace_updated();
    }
    let failed_count = results.len() - created_count;
    Ok(ok_json(json!({
        "atomic": false,
        "createdCount": created_count,
        "failedCount": failed_count,
        "items": results,
    })))
}

fn tool_update_task(
    backend: &McpBackend,
    args: UpdateTaskArgs,
) -> Result<ToolSuccess, ToolCallError> {
    let (tags, saved) = backend.with_db_mut(|db| {
        let tags = db.list_tags()?;
        let existing = db.get_task(&args.task_id)?;
        if existing.deleted_at.is_some() {
            return Err(ToolCallError::Business("找不到可编辑的任务（该任务已在回收站）".into()));
        }
        let input = build_patch_task_input(&existing, &args, &tags)?;
        let saved = db.update_task(&args.task_id, input)?;
        Ok((tags, saved))
    })?;
    backend.emit_workspace_updated();
    let tag_names = build_tag_name_map(&tags);
    Ok(ok_json(json!({
        "task": format_task(&saved, &tag_names)
    })))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BatchUpdateItemResult {
    index: usize,
    task_id: String,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    task: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

fn tool_batch_update_tasks(
    backend: &McpBackend,
    args: BatchUpdateTasksArgs,
) -> Result<ToolSuccess, ToolCallError> {
    if args.updates.is_empty() {
        return Err(ToolCallError::InvalidInput("updates 数组不能为空".into()));
    }
    if args.updates.len() > MAX_BATCH_SIZE {
        return Err(ToolCallError::InvalidInput(format!(
            "单次批量更新最多支持 {MAX_BATCH_SIZE} 条任务"
        )));
    }

    if args.atomic {
        let task_ids: Vec<String> = args.updates.iter().map(|u| u.task_id.clone()).collect();
        let (tags, saved_list) = backend.with_db_mut(|db| {
            let tags = db.list_tags()?;
            let updates = &args.updates;
            let saved = db.update_tasks_batch_from_existing(&task_ids, |index, existing| {
                build_patch_task_input(existing, &updates[index], &tags).map_err(|err| match err {
                    ToolCallError::InvalidInput(m) => {
                        AppError::Schema(format!("第 {} 条更新参数错误：{m}", index + 1))
                    }
                    ToolCallError::Business(m) => {
                        AppError::Domain(format!("第 {} 条更新失败：{m}", index + 1))
                    }
                    ToolCallError::Internal(m) => AppError::Domain(m),
                })
            })?;
            Ok((tags, saved))
        })?;
        backend.emit_workspace_updated();
        let tag_names = build_tag_name_map(&tags);
        let items: Vec<BatchUpdateItemResult> = saved_list
            .iter()
            .enumerate()
            .map(|(index, task)| BatchUpdateItemResult {
                index,
                task_id: task.id.clone(),
                ok: true,
                task: Some(format_task(task, &tag_names)),
                error: None,
            })
            .collect();
        return Ok(ok_json(json!({
            "atomic": true,
            "updatedCount": items.len(),
            "failedCount": 0,
            "items": items,
        })));
    }

    let (results, updated_count) = backend.with_db_mut(|db| {
        let tags = db.list_tags()?;
        let tag_names = build_tag_name_map(&tags);
        let mut results = Vec::with_capacity(args.updates.len());
        let mut updated_count = 0usize;
        for (index, item) in args.updates.into_iter().enumerate() {
            let task_id = item.task_id.clone();
            let outcome: Result<TaskDto, ToolCallError> = (|| {
                let existing = db.get_task(&task_id)?;
                if existing.deleted_at.is_some() {
                    return Err(ToolCallError::Business("找不到可编辑的任务（该任务已在回收站）".into()));
                }
                let input = build_patch_task_input(&existing, &item, &tags)?;
                Ok(db.update_task(&task_id, input)?)
            })();
            match outcome {
                Ok(saved) => {
                    updated_count += 1;
                    results.push(BatchUpdateItemResult {
                        index,
                        task_id,
                        ok: true,
                        task: Some(format_task(&saved, &tag_names)),
                        error: None,
                    });
                }
                Err(err) => {
                    let msg = match err {
                        ToolCallError::InvalidInput(m)
                        | ToolCallError::Business(m)
                        | ToolCallError::Internal(m) => m,
                    };
                    results.push(BatchUpdateItemResult {
                        index,
                        task_id,
                        ok: false,
                        task: None,
                        error: Some(msg),
                    });
                }
            }
        }
        Ok((results, updated_count))
    })?;
    if updated_count > 0 {
        backend.emit_workspace_updated();
    }
    let failed_count = results.len() - updated_count;
    Ok(ok_json(json!({
        "atomic": false,
        "updatedCount": updated_count,
        "failedCount": failed_count,
        "items": results,
    })))
}

fn tool_delete_task(
    backend: &McpBackend,
    args: TaskIdArgs,
) -> Result<ToolSuccess, ToolCallError> {
    let (tags, deleted) = backend.with_db_mut(|db| {
        let tags = db.list_tags()?;
        let deleted = db.soft_delete_task(&args.task_id)?;
        Ok((tags, deleted))
    })?;
    backend.emit_workspace_updated();
    let tag_names = build_tag_name_map(&tags);
    Ok(ok_json(json!({
        "deleted": true,
        "recoverable": true,
        "message": "任务已移入回收站，30 天内可通过 restore_task 或今序回收站恢复",
        "task": format_task(&deleted, &tag_names),
    })))
}

fn tool_batch_delete_tasks(
    backend: &McpBackend,
    args: BatchDeleteTasksArgs,
) -> Result<ToolSuccess, ToolCallError> {
    if args.task_ids.is_empty() {
        return Err(ToolCallError::InvalidInput("taskIds 数组不能为空".into()));
    }
    if args.task_ids.len() > MAX_BATCH_SIZE {
        return Err(ToolCallError::InvalidInput(format!(
            "单次批量删除最多支持 {MAX_BATCH_SIZE} 条任务"
        )));
    }

    if args.atomic {
        let (tags, deleted_list) = backend.with_db_mut(|db| {
            let tags = db.list_tags()?;
            let deleted = db.soft_delete_tasks_batch(&args.task_ids)?;
            Ok((tags, deleted))
        })?;
        backend.emit_workspace_updated();
        let tag_names = build_tag_name_map(&tags);
        let items: Vec<BatchUpdateItemResult> = deleted_list
            .iter()
            .enumerate()
            .map(|(index, task)| BatchUpdateItemResult {
                index,
                task_id: task.id.clone(),
                ok: true,
                task: Some(format_task(task, &tag_names)),
                error: None,
            })
            .collect();
        return Ok(ok_json(json!({
            "atomic": true,
            "recoverable": true,
            "deletedCount": items.len(),
            "failedCount": 0,
            "items": items,
        })));
    }

    let (results, deleted_count) = backend.with_db_mut(|db| {
        let tags = db.list_tags()?;
        let tag_names = build_tag_name_map(&tags);
        let mut results = Vec::with_capacity(args.task_ids.len());
        let mut deleted_count = 0usize;
        for (index, task_id) in args.task_ids.into_iter().enumerate() {
            match db.soft_delete_task(&task_id) {
                Ok(deleted) => {
                    deleted_count += 1;
                    results.push(BatchUpdateItemResult {
                        index,
                        task_id,
                        ok: true,
                        task: Some(format_task(&deleted, &tag_names)),
                        error: None,
                    });
                }
                Err(err) => {
                    results.push(BatchUpdateItemResult {
                        index,
                        task_id,
                        ok: false,
                        task: None,
                        error: Some(err.to_string()),
                    });
                }
            }
        }
        Ok((results, deleted_count))
    })?;
    if deleted_count > 0 {
        backend.emit_workspace_updated();
    }
    let failed_count = results.len() - deleted_count;
    Ok(ok_json(json!({
        "atomic": false,
        "recoverable": true,
        "deletedCount": deleted_count,
        "failedCount": failed_count,
        "items": results,
    })))
}

fn tool_restore_task(
    backend: &McpBackend,
    args: TaskIdArgs,
) -> Result<ToolSuccess, ToolCallError> {
    let (tags, restored) = backend.with_db_mut(|db| {
        let tags = db.list_tags()?;
        let restored = db.restore_task(&args.task_id)?;
        Ok((tags, restored))
    })?;
    backend.emit_workspace_updated();
    let tag_names = build_tag_name_map(&tags);
    Ok(ok_json(json!({
        "restored": true,
        "task": format_task(&restored, &tag_names),
    })))
}

fn tool_set_subtask_done(
    backend: &McpBackend,
    args: SetSubtaskDoneArgs,
) -> Result<ToolSuccess, ToolCallError> {
    let (tags, saved) = backend.with_db_mut(|db| {
        let tags = db.list_tags()?;
        let saved = db.set_subtask_done(&args.task_id, &args.subtask_id, args.done)?;
        Ok((tags, saved))
    })?;
    backend.emit_workspace_updated();
    let tag_names = build_tag_name_map(&tags);
    Ok(ok_json(json!({
        "task": format_task(&saved, &tag_names),
    })))
}

fn tool_set_subtask_schedule(
    backend: &McpBackend,
    args: SetSubtaskScheduleArgs,
) -> Result<ToolSuccess, ToolCallError> {
    let schedule = match args.schedule {
        None => None,
        Some(s) => {
            let start_min = resolve_start_min(s.start_time.as_deref(), s.start_min)
                .map_err(ToolCallError::InvalidInput)?
                .ok_or_else(|| {
                    ToolCallError::InvalidInput(
                        "设置子任务排期时必须提供 startTime（如 \"10:00\"）或 startMin".into(),
                    )
                })?;
            Some(SubtaskSchedule {
                date: s.date,
                start_min,
                duration: s.duration,
            })
        }
    };
    let (tags, saved) = backend.with_db_mut(|db| {
        let tags = db.list_tags()?;
        let saved = db.set_subtask_schedule(&args.task_id, &args.subtask_id, schedule)?;
        Ok((tags, saved))
    })?;
    backend.emit_workspace_updated();
    let tag_names = build_tag_name_map(&tags);
    Ok(ok_json(json!({
        "task": format_task(&saved, &tag_names),
    })))
}

fn tool_list_recurring_rules(
    backend: &McpBackend,
    args: ListRecurringRulesArgs,
) -> Result<ToolSuccess, ToolCallError> {
    let include_archived = args.include_archived.unwrap_or(false);
    let (tags, rules, archived) = backend.with_db(|db| {
        let tags = db.list_tags()?;
        let rules = db.list_recurring_rules()?;
        let archived = if include_archived {
            db.list_archived_recurring_rules()?
        } else {
            Vec::new()
        };
        Ok((tags, rules, archived))
    })?;
    let tag_names = build_tag_name_map(&tags);
    Ok(ok_json(json!({
        "rules": rules.iter().map(|r| format_recurring_rule(r, &tag_names)).collect::<Vec<_>>(),
        "archivedRules": archived.iter().map(|r| format_recurring_rule(r, &tag_names)).collect::<Vec<_>>(),
    })))
}

fn tool_set_recurring_occurrence_state(
    backend: &McpBackend,
    args: SetRecurringOccurrenceStateArgs,
) -> Result<ToolSuccess, ToolCallError> {
    let override_start_min: Option<Option<i64>> = match (args.override_start_time, args.override_start_min) {
        (None, None) => None,
        (Some(None), None) | (None, Some(None)) | (Some(None), Some(None)) => Some(None),
        (time_opt, min_opt) => {
            let t_str = time_opt.flatten();
            let m_val = min_opt.flatten();
            let resolved = resolve_start_min(t_str.as_deref(), m_val)
                .map_err(ToolCallError::InvalidInput)?;
            Some(resolved)
        }
    };
    let override_duration = match args.override_duration {
        None => None,
        Some(None) => Some(None),
        Some(Some(d)) => {
            validate_duration_value(d).map_err(ToolCallError::InvalidInput)?;
            Some(Some(d))
        }
    };

    let input = RecurringOccurrenceStateInput {
        rule_id: args.rule_id,
        occurrence_date: args.occurrence_date,
        done: args.done,
        skipped: args.skipped,
        override_start_min,
        override_duration,
        override_note: args.override_note,
    };

    let (tags, saved) = backend.with_db_mut(|db| {
        let tags = db.list_tags()?;
        let saved = db.set_recurring_occurrence_state(input)?;
        Ok((tags, saved))
    })?;
    backend.emit_workspace_updated();
    let tag_names = build_tag_name_map(&tags);
    Ok(ok_json(json!({
        "occurrence": format_occurrence(&saved, &tag_names),
    })))
}

fn tool_postpone_recurring_occurrence(
    backend: &McpBackend,
    args: PostponeRecurringOccurrenceArgs,
) -> Result<ToolSuccess, ToolCallError> {
    let input = PostponeRecurringOccurrenceInput {
        rule_id: args.rule_id,
        occurrence_date: args.occurrence_date,
    };
    let (tags, result) = backend.with_db_mut(|db| {
        let tags = db.list_tags()?;
        let result = db.postpone_recurring_occurrence(input)?;
        Ok((tags, result))
    })?;
    if result.status == "postponed" {
        backend.emit_workspace_updated();
    }
    let tag_names = build_tag_name_map(&tags);
    Ok(ok_json(json!({
        "status": result.status,
        "targetDate": result.target_date,
        "message": result.message,
        "occurrence": result.occurrence.as_ref().map(|o| format_occurrence(o, &tag_names)),
        "createdTask": result.created_task.as_ref().map(|t| format_task(t, &tag_names)),
    })))
}

fn tool_create_tag(
    backend: &McpBackend,
    args: CreateTagArgs,
) -> Result<ToolSuccess, ToolCallError> {
    let color = args.color.unwrap_or_else(|| "blue".to_string());
    let created = backend.with_db_mut(|db| {
        let parent_id = match args.parent.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw_parent) => {
                let tags = db.list_tags()?;
                Some(resolve_tag_id(&tags, raw_parent).map_err(ToolCallError::InvalidInput)?)
            }
            None => None,
        };
        Ok(db.create_tag(&args.name, &color, parent_id.as_deref())?)
    })?;
    backend.emit_workspace_updated();
    Ok(ok_json(json!({
        "tag": created
    })))
}

// ---- Tool Schema Definitions ----

fn subtask_item_schema() -> Value {
    json!({
        "oneOf": [
            { "type": "string", "description": "子任务文本" },
            {
                "type": "object",
                "properties": {
                    "id": { "type": "string", "description": "已有子任务 ID（更新时保留则复用原记录与排期）" },
                    "text": { "type": "string", "description": "子任务内容" },
                    "done": { "type": "boolean", "description": "是否已完成" }
                },
                "required": ["text"]
            }
        ]
    })
}

fn create_task_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "title": { "type": "string", "minLength": 1, "maxLength": 200, "description": "任务标题（必填）" },
            "mode": { "type": "string", "enum": ["pool", "flex", "timeline"], "description": "排程形态：pool=待办池，flex=全天/跨日，timeline=时间轴具体时段。省略时自动推断。" },
            "date": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$", "description": "任务日期 YYYY-MM-DD（默认今天）" },
            "startTime": { "type": "string", "pattern": "^\\d{1,2}:\\d{2}$", "description": "开始时间 HH:MM（timeline 模式必填其一，例如 \"14:30\"）" },
            "startMin": { "type": "integer", "minimum": 0, "maximum": 1425, "description": "从 00:00 起的开始分钟数（与 startTime 二选一）" },
            "duration": { "type": "integer", "minimum": 15, "maximum": 1440, "description": "持续时长（分钟，默认 60 或应用默认设置）" },
            "dateStart": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$", "description": "flex 全天/跨日任务的开始日期" },
            "dateEnd": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$", "description": "flex 全天/跨日任务的结束日期" },
            "tag": { "type": "string", "description": "标签名称（如 \"工作\"）或 tagId（如 \"work\"）" },
            "priority": { "type": "string", "enum": ["", "P1", "P2"], "description": "优先级（空字符串为无优先级）" },
            "note": { "type": "string", "description": "任务备注" },
            "done": { "type": "boolean", "description": "初始完成状态（默认 false）" },
            "subtasks": { "type": "array", "items": subtask_item_schema(), "description": "初始子任务列表" }
        },
        "required": ["title"]
    })
}

fn update_task_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "taskId": { "type": "string", "description": "目标任务 ID（必填）" },
            "title": { "type": "string", "minLength": 1, "maxLength": 200 },
            "note": { "type": "string" },
            "mode": { "type": "string", "enum": ["pool", "flex", "timeline"] },
            "tag": { "type": ["string", "null"], "description": "标签名称或 tagId；传空字符串或 null 清空标签" },
            "priority": { "type": "string", "enum": ["", "P1", "P2"] },
            "done": { "type": "boolean", "description": "标记已完成或取消完成" },
            "date": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$" },
            "startTime": { "type": "string", "pattern": "^\\d{1,2}:\\d{2}$" },
            "startMin": { "type": "integer", "minimum": 0, "maximum": 1425 },
            "duration": { "type": "integer", "minimum": 15, "maximum": 1440 },
            "dateStart": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$" },
            "dateEnd": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$" },
            "subtasks": { "type": "array", "items": subtask_item_schema(), "description": "省略时完整保留原任务的所有子任务、完成时间与排期" },
            "clearConflictingSubtaskSchedules": { "type": "boolean", "description": "修改日期范围导致子任务排期冲突时，是否自动清除冲突排期（默认 false）" }
        },
        "required": ["taskId"]
    })
}

pub fn list_tools() -> Value {
    let mut tools = vec![
        json!({
            "name": "get_workspace_context",
            "description": "获取今序当前上海时区日期时间、全部可用标签、笔记分组和基础待办/笔记摘要。建议每次会话先调用以校准日期、标签和笔记分组。",
            "inputSchema": {
                "type": "object",
                "properties": {}
            },
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true
            }
        }),
        json!({
            "name": "list_tasks",
            "description": "按日期/日期范围、时段、排程形态、完成状态、标签、优先级或关键词读取任务；按日期查询时默认一并返回重复事项发生实例。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "date": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$", "description": "查询单日安排（与 dateFrom/dateTo 互斥）" },
                    "dateFrom": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$", "description": "范围查询起始日期" },
                    "dateTo": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$", "description": "范围查询结束日期（跨度最多 400 天）" },
                    "timeFrom": { "type": ["string", "integer"], "description": "时段过滤起点，\"HH:MM\" 或分钟数" },
                    "timeTo": { "type": ["string", "integer"], "description": "时段过滤终点，\"HH:MM\"（含 \"24:00\"）或分钟数" },
                    "modes": { "type": "array", "items": { "type": "string", "enum": ["pool", "flex", "timeline"] }, "description": "按排程形态筛选" },
                    "includePool": { "type": "boolean", "description": "按日期查询且未指定 modes 时，是否同时包含待办池 pool 任务（默认 false）" },
                    "done": { "type": "boolean", "description": "按完成状态筛选，省略表示全部" },
                    "tag": { "type": "string", "description": "按标签名（或 父标签/子标签、tagId）筛选；传一级标签时自动包含其下二级标签，空字符串表示无标签" },
                    "priority": { "type": "string", "enum": ["", "P1", "P2"] },
                    "query": { "type": "string", "description": "关键词（匹配标题、备注与子任务）" },
                    "includeCancelled": { "type": "boolean", "description": "是否包含已取消的任务（默认 false）" },
                    "includeDeleted": { "type": "boolean", "description": "是否包含回收站任务（默认 false）" },
                    "includeRecurring": { "type": "boolean", "description": "按日期查询时是否附带重复事项实例（默认按日期查询时为 true）" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 200, "description": "最多返回任务条数（默认 50，最大 200）" }
                }
            },
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true
            }
        }),
        json!({
            "name": "get_task",
            "description": "按 taskId 获取单条任务的完整详情（含完整备注、所有子任务及子任务排期）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "taskId": { "type": "string", "description": "任务 ID" }
                },
                "required": ["taskId"]
            },
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true
            }
        }),
        json!({
            "name": "create_task",
            "description": "创建单条任务。支持自动推断 pool/flex/timeline 形态，支持传标签名和 \"HH:MM\" 时间。",
            "inputSchema": create_task_schema(),
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": false,
                "idempotentHint": false
            }
        }),
        json!({
            "name": "batch_create_tasks",
            "description": "一次批量创建多条任务（最多 50 条），适合将一句话拆分的多项安排一次落入今序。默认单事务原子执行。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tasks": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 50,
                        "items": create_task_schema()
                    },
                    "atomic": { "type": "boolean", "default": true, "description": "true 为单事务全成功或全回滚；false 为逐条执行并返回各自结果" }
                },
                "required": ["tasks"]
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": false,
                "idempotentHint": false
            }
        }),
        json!({
            "name": "update_task",
            "description": "局部 Patch 更新单条任务（调整时间、日期、排程形态、内容、标签、优先级或标记完成）。未传入的字段严格保留原值。",
            "inputSchema": update_task_schema(),
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": false,
                "idempotentHint": true
            }
        }),
        json!({
            "name": "batch_update_tasks",
            "description": "一次批量局部更新多条任务（最多 50 条，例如批量勾选完成或顺延日程）。默认单事务原子执行。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "updates": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 50,
                        "items": update_task_schema()
                    },
                    "atomic": { "type": "boolean", "default": true }
                },
                "required": ["updates"]
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": false,
                "idempotentHint": true
            }
        }),
        json!({
            "name": "delete_task",
            "description": "软删除单条任务（移入今序回收站，30 天内可恢复，不会直接永久清空）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "taskId": { "type": "string", "description": "要删除的任务 ID" }
                },
                "required": ["taskId"]
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": true,
                "idempotentHint": false
            }
        }),
        json!({
            "name": "batch_delete_tasks",
            "description": "批量软删除多条任务（最多 50 条，移入回收站可恢复）。默认单事务原子执行。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "taskIds": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 50,
                        "items": { "type": "string" }
                    },
                    "atomic": { "type": "boolean", "default": true }
                },
                "required": ["taskIds"]
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": true,
                "idempotentHint": false
            }
        }),
        json!({
            "name": "restore_task",
            "description": "将回收站中的任务恢复为正常任务。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "taskId": { "type": "string", "description": "回收站中的任务 ID" }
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
            "name": "set_subtask_done",
            "description": "独立勾选或取消勾选某条子任务的完成状态，准确记录完成时间并保留子任务排期。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "taskId": { "type": "string" },
                    "subtaskId": { "type": "string" },
                    "done": { "type": "boolean" }
                },
                "required": ["taskId", "subtaskId", "done"]
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": false,
                "idempotentHint": true
            }
        }),
        json!({
            "name": "set_subtask_schedule",
            "description": "为全天/跨日（flex）任务的未完成子任务安排或取消具体时间轴时段（对齐 5 分钟刻度，不可跨午夜）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "taskId": { "type": "string" },
                    "subtaskId": { "type": "string" },
                    "schedule": {
                        "type": ["object", "null"],
                        "description": "传 null 取消排期；传对象则设置具体时段",
                        "properties": {
                            "date": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$" },
                            "startTime": { "type": "string", "pattern": "^\\d{1,2}:\\d{2}$" },
                            "startMin": { "type": "integer", "minimum": 0, "maximum": 1425 },
                            "duration": { "type": "integer", "minimum": 15, "maximum": 1440 }
                        },
                        "required": ["date", "duration"]
                    }
                },
                "required": ["taskId", "subtaskId", "schedule"]
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": false,
                "idempotentHint": true
            }
        }),
        json!({
            "name": "list_recurring_rules",
            "description": "读取今序中的重复事项规则列表。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "includeArchived": { "type": "boolean", "default": false, "description": "是否同时返回已归档规则" }
                }
            },
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true
            }
        }),
        json!({
            "name": "set_recurring_occurrence_state",
            "description": "标记某一天重复事项发生实例的完成状态、跳过状态，或覆盖当次时段与备注。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "ruleId": { "type": "string", "description": "重复规则 ID" },
                    "occurrenceDate": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$", "description": "发生日期 YYYY-MM-DD" },
                    "done": { "type": "boolean", "description": "标记本次已完成或未完成" },
                    "skipped": { "type": "boolean", "description": "标记本次跳过或取消跳过" },
                    "overrideStartTime": { "type": ["string", "null"], "description": "覆盖当次开始时间 HH:MM；传 null 恢复默认" },
                    "overrideStartMin": { "type": ["integer", "null"], "description": "覆盖当次开始分钟数；传 null 恢复默认" },
                    "overrideDuration": { "type": ["integer", "null"], "description": "覆盖当次持续分钟数；传 null 恢复默认" },
                    "overrideNote": { "type": ["string", "null"], "description": "覆盖当次任务块备注；传 null 恢复跟随规则默认备注" }
                },
                "required": ["ruleId", "occurrenceDate"]
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": false,
                "idempotentHint": true
            }
        }),
        json!({
            "name": "postpone_recurring_occurrence",
            "description": "将某一天未完成的重复事项推迟一天（次日）：当日标记为跳过，并在次日生成一条保留原时段/全天模式的一次性任务；若次日已有同一重复规则实例则轻量拦截不写入。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "ruleId": { "type": "string", "description": "重复规则 ID" },
                    "occurrenceDate": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$", "description": "发生日期 YYYY-MM-DD" }
                },
                "required": ["ruleId", "occurrenceDate"]
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": false,
                "idempotentHint": false
            }
        }),
        json!({
            "name": "create_tag",
            "description": "新建任务标签。传入 parent 时创建为二级标签并自动沿用父标签颜色。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": { "type": "string", "minLength": 1, "maxLength": 24, "description": "标签名称（全局唯一，不含 #，1–24 字符）" },
                    "color": { "type": "string", "enum": ["blue", "indigo", "emerald", "amber", "rose"], "default": "blue", "description": "一级标签语义颜色（创建二级标签时自动采用父标签颜色）" },
                    "parent": { "type": "string", "description": "可选父标签名称或 tagId；传入时创建为该一级标签下的二级标签" }
                },
                "required": ["name"]
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": false,
                "idempotentHint": false
            }
        }),
    ];
    tools.extend(tools_schedule::tool_schemas());
    tools.extend(tools_recurring::tool_schemas());
    tools.extend(tools_notes::tool_schemas());
    Value::Array(tools)
}

#[allow(dead_code)]
fn _assert_date_helper(_: NaiveDate) {}
