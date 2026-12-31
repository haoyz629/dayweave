use serde::Deserialize;
use serde_json::{json, Value};

use crate::database::{
    RecurringRuleInput, RecurringSubtaskInput, RescheduleRecurringOccurrenceInput,
};
use crate::domain::{
    shanghai_today_str, validate_date, Priority, RecurrenceFrequency, ScheduleMode,
};

use super::tools::{
    build_tag_name_map, default_timed_duration, deserialize_double_option, format_occurrence,
    format_recurring_rule, ok_json, resolve_start_min, resolve_tag_id, validate_duration_value,
    validate_timeline_bounds, ToolCallError, ToolSuccess,
};
use super::McpBackend;

pub const KNOWN_TOOLS: &[&str] = &[
    "create_recurring_rule",
    "update_recurring_rule",
    "toggle_recurring_rule",
    "archive_recurring_rule",
    "restore_recurring_rule",
    "set_recurring_occurrence_subtask_done",
    "reschedule_recurring_occurrence",
];

// ---- Helpers ----

fn parse_recurring_mode(raw: &str) -> Result<ScheduleMode, ToolCallError> {
    match ScheduleMode::parse(raw)? {
        ScheduleMode::Timeline => Ok(ScheduleMode::Timeline),
        ScheduleMode::Flex => Ok(ScheduleMode::Flex),
        ScheduleMode::Pool => Err(ToolCallError::InvalidInput(
            "重复事项排程形态仅支持 timeline（时间轴）或 flex（全天）".into(),
        )),
    }
}

fn validate_interval(freq: RecurrenceFrequency, interval: u32) -> Result<u32, ToolCallError> {
    if !(1..=99).contains(&interval) {
        return Err(ToolCallError::InvalidInput(
            "重复间隔 interval 必须在 1 至 99 之间".into(),
        ));
    }
    if freq == RecurrenceFrequency::Weekdays && interval != 1 {
        return Err(ToolCallError::InvalidInput(
            "法定工作日重复（weekdays）不支持自定义间隔，interval 必须为 1".into(),
        ));
    }
    Ok(interval)
}

fn validate_weekdays(raw: &[u32]) -> Result<Vec<u32>, ToolCallError> {
    let mut out = Vec::with_capacity(raw.len());
    for &w in raw {
        if !(1..=7).contains(&w) {
            return Err(ToolCallError::InvalidInput(format!(
                "weekdays 包含无效星期值 {w}（必须为 1=周一 至 7=周日）"
            )));
        }
        out.push(w);
    }
    out.sort_unstable();
    out.dedup();
    Ok(out)
}

fn validate_month_day(day: u32) -> Result<u32, ToolCallError> {
    if !(1..=31).contains(&day) {
        return Err(ToolCallError::InvalidInput(format!(
            "monthDay 必须在 1 至 31 之间，收到 {day}"
        )));
    }
    Ok(day)
}

// ---- Input DTOs ----

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum RecurringSubtaskArg {
    Text(String),
    Object {
        #[serde(default)]
        id: Option<String>,
        text: String,
    },
}

impl RecurringSubtaskArg {
    fn into_input(self) -> RecurringSubtaskInput {
        match self {
            Self::Text(text) => RecurringSubtaskInput { id: None, text },
            Self::Object { id, text } => RecurringSubtaskInput { id, text },
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateRecurringRuleArgs {
    title: String,
    #[serde(default)]
    note: Option<String>,
    #[serde(default)]
    tag: Option<String>,
    #[serde(default)]
    priority: Option<String>,
    frequency: String,
    #[serde(default)]
    interval: Option<u32>,
    #[serde(default)]
    weekdays: Option<Vec<u32>>,
    #[serde(default, alias = "month_day")]
    month_day: Option<u32>,
    #[serde(default)]
    mode: Option<String>,
    #[serde(default, alias = "start_time")]
    start_time: Option<String>,
    #[serde(default, alias = "start_min")]
    start_min: Option<i64>,
    #[serde(default)]
    duration: Option<i64>,
    #[serde(default, alias = "starts_on")]
    starts_on: Option<String>,
    #[serde(default, alias = "ends_on")]
    ends_on: Option<String>,
    #[serde(default)]
    active: Option<bool>,
    #[serde(default)]
    subtasks: Option<Vec<RecurringSubtaskArg>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateRecurringRuleArgs {
    #[serde(alias = "rule_id")]
    rule_id: String,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    note: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    tag: Option<Option<String>>,
    #[serde(default)]
    priority: Option<String>,
    #[serde(default)]
    frequency: Option<String>,
    #[serde(default)]
    interval: Option<u32>,
    #[serde(default)]
    weekdays: Option<Vec<u32>>,
    #[serde(
        default,
        alias = "month_day",
        deserialize_with = "deserialize_double_option"
    )]
    month_day: Option<Option<u32>>,
    #[serde(default)]
    mode: Option<String>,
    #[serde(default, alias = "start_time")]
    start_time: Option<String>,
    #[serde(default, alias = "start_min")]
    start_min: Option<i64>,
    #[serde(default)]
    duration: Option<i64>,
    #[serde(default, alias = "starts_on")]
    starts_on: Option<String>,
    #[serde(
        default,
        alias = "ends_on",
        deserialize_with = "deserialize_double_option"
    )]
    ends_on: Option<Option<String>>,
    #[serde(default)]
    active: Option<bool>,
    #[serde(default)]
    subtasks: Option<Vec<RecurringSubtaskArg>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToggleRecurringRuleArgs {
    #[serde(alias = "rule_id")]
    rule_id: String,
    active: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RuleIdArgs {
    #[serde(alias = "rule_id")]
    rule_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetRecurringOccurrenceSubtaskDoneArgs {
    #[serde(alias = "rule_id")]
    rule_id: String,
    #[serde(alias = "occurrence_date")]
    occurrence_date: String,
    #[serde(alias = "subtask_id")]
    subtask_id: String,
    done: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RescheduleRecurringOccurrenceArgs {
    #[serde(alias = "rule_id")]
    rule_id: String,
    #[serde(alias = "occurrence_date")]
    occurrence_date: String,
    #[serde(default, alias = "start_time")]
    start_time: Option<String>,
    #[serde(default, alias = "start_min")]
    start_min: Option<i64>,
    #[serde(default)]
    duration: Option<i64>,
    scope: String,
}

// ---- Dispatcher ----

pub fn call_tool(
    backend: &McpBackend,
    name: &str,
    arguments: Value,
) -> Option<Result<ToolSuccess, ToolCallError>> {
    match name {
        "create_recurring_rule" => Some(
            serde_json::from_value::<CreateRecurringRuleArgs>(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))
                .and_then(|args| tool_create_recurring_rule(backend, args)),
        ),
        "update_recurring_rule" => Some(
            serde_json::from_value::<UpdateRecurringRuleArgs>(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))
                .and_then(|args| tool_update_recurring_rule(backend, args)),
        ),
        "toggle_recurring_rule" => Some(
            serde_json::from_value::<ToggleRecurringRuleArgs>(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))
                .and_then(|args| tool_toggle_recurring_rule(backend, args)),
        ),
        "archive_recurring_rule" => Some(
            serde_json::from_value::<RuleIdArgs>(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))
                .and_then(|args| tool_archive_recurring_rule(backend, args)),
        ),
        "restore_recurring_rule" => Some(
            serde_json::from_value::<RuleIdArgs>(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))
                .and_then(|args| tool_restore_recurring_rule(backend, args)),
        ),
        "set_recurring_occurrence_subtask_done" => Some(
            serde_json::from_value::<SetRecurringOccurrenceSubtaskDoneArgs>(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))
                .and_then(|args| tool_set_recurring_occurrence_subtask_done(backend, args)),
        ),
        "reschedule_recurring_occurrence" => Some(
            serde_json::from_value::<RescheduleRecurringOccurrenceArgs>(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))
                .and_then(|args| tool_reschedule_recurring_occurrence(backend, args)),
        ),
        _ => None,
    }
}

// ---- Implementations ----

fn tool_create_recurring_rule(
    backend: &McpBackend,
    args: CreateRecurringRuleArgs,
) -> Result<ToolSuccess, ToolCallError> {
    let freq = RecurrenceFrequency::parse(&args.frequency)?;
    let interval = validate_interval(freq, args.interval.unwrap_or(1))?;
    let weekdays = match args.weekdays.as_deref() {
        Some(raw) => validate_weekdays(raw)?,
        None => Vec::new(),
    };
    let month_day = match args.month_day {
        Some(d) => Some(validate_month_day(d)?),
        None => None,
    };
    let start_min_opt = resolve_start_min(args.start_time.as_deref(), args.start_min)
        .map_err(ToolCallError::InvalidInput)?;
    let mode = match args.mode.as_deref() {
        Some(raw) => parse_recurring_mode(raw)?,
        None => {
            if start_min_opt.is_some() {
                ScheduleMode::Timeline
            } else {
                ScheduleMode::Flex
            }
        }
    };

    let starts_on = args.starts_on.unwrap_or_else(shanghai_today_str);
    let start_d = validate_date(&starts_on, "重复开始日期")?;
    let ends_on = match args.ends_on.filter(|s| !s.trim().is_empty()) {
        Some(raw) => {
            let trimmed = raw.trim().to_string();
            let end_d = validate_date(&trimmed, "重复结束日期")?;
            if end_d < start_d {
                return Err(ToolCallError::InvalidInput(
                    "重复结束日期 endsOn 不能早于开始日期 startsOn".into(),
                ));
            }
            Some(trimmed)
        }
        None => None,
    };
    let priority = match args.priority.as_deref() {
        Some(raw) => Priority::parse(raw)?.as_str().to_string(),
        None => String::new(),
    };
    let subtasks: Vec<RecurringSubtaskInput> = args
        .subtasks
        .unwrap_or_default()
        .into_iter()
        .map(RecurringSubtaskArg::into_input)
        .collect();

    let (tags, created) = backend.with_db_mut(|db| {
        let tags = db.list_tags()?;
        let default_dur = default_timed_duration(db);
        let duration = validate_duration_value(args.duration.unwrap_or(default_dur))
            .map_err(ToolCallError::InvalidInput)?;
        let start_min = match mode {
            ScheduleMode::Timeline => {
                let start = start_min_opt.ok_or_else(|| {
                    ToolCallError::InvalidInput(
                        "timeline 模式重复规则必须提供 startTime（如 \"09:30\"）或 startMin"
                            .into(),
                    )
                })?;
                validate_timeline_bounds(start, duration).map_err(ToolCallError::InvalidInput)?;
                Some(start)
            }
            ScheduleMode::Flex | ScheduleMode::Pool => None,
        };
        let tag_id = match args.tag.as_deref() {
            Some(raw) => resolve_tag_id(&tags, raw).map_err(ToolCallError::InvalidInput)?,
            None => String::new(),
        };
        let created = db.create_recurring_rule(RecurringRuleInput {
            title: args.title,
            note: args.note.unwrap_or_default(),
            tag_id,
            priority,
            frequency: freq.as_str().to_string(),
            interval,
            weekdays,
            month_day,
            mode: mode.as_str().to_string(),
            start_min,
            duration,
            starts_on,
            ends_on,
            active: args.active.unwrap_or(true),
            subtasks,
        })?;
        Ok((tags, created))
    })?;
    backend.emit_workspace_updated();

    let tag_names = build_tag_name_map(&tags);
    Ok(ok_json(json!({
        "rule": format_recurring_rule(&created, &tag_names),
    })))
}

fn tool_update_recurring_rule(
    backend: &McpBackend,
    args: UpdateRecurringRuleArgs,
) -> Result<ToolSuccess, ToolCallError> {
    let start_min_patch = resolve_start_min(args.start_time.as_deref(), args.start_min)
        .map_err(ToolCallError::InvalidInput)?;

    let (tags, saved) = backend.with_db_mut(|db| {
        let tags = db.list_tags()?;
        let existing = match db
            .list_recurring_rules()?
            .into_iter()
            .find(|r| r.id == args.rule_id)
        {
            Some(rule) => rule,
            None => {
                let is_archived = db
                    .list_archived_recurring_rules()?
                    .iter()
                    .any(|r| r.id == args.rule_id);
                if is_archived {
                    return Err(ToolCallError::Business(
                        "该重复规则已归档，请先调用 restore_recurring_rule 恢复后再编辑".into(),
                    ));
                }
                return Err(ToolCallError::Business("找不到指定重复规则".into()));
            }
        };

        let old_mode = parse_recurring_mode(&existing.mode)?;
        let next_mode = match args.mode.as_deref() {
            Some(raw) => parse_recurring_mode(raw)?,
            None => old_mode,
        };
        let next_freq = match args.frequency.as_deref() {
            Some(raw) => RecurrenceFrequency::parse(raw)?,
            None => RecurrenceFrequency::parse(&existing.frequency)?,
        };
        let next_interval = match args.interval {
            Some(iv) => validate_interval(next_freq, iv)?,
            None => {
                if next_freq == RecurrenceFrequency::Weekdays {
                    1
                } else {
                    existing.interval
                }
            }
        };
        let weekdays = match args.weekdays.as_deref() {
            Some(raw) => validate_weekdays(raw)?,
            None => existing.weekdays.clone(),
        };
        let month_day = match args.month_day {
            None => existing.month_day,
            Some(None) => None,
            Some(Some(d)) => Some(validate_month_day(d)?),
        };
        let duration = match args.duration {
            Some(d) => validate_duration_value(d).map_err(ToolCallError::InvalidInput)?,
            None => existing.duration,
        };
        let start_min = match next_mode {
            ScheduleMode::Timeline => {
                let start = match start_min_patch {
                    Some(m) => m,
                    None if old_mode == ScheduleMode::Timeline => existing
                        .start_min
                        .ok_or_else(|| {
                            ToolCallError::InvalidInput(
                                "timeline 模式重复规则必须提供 startTime 或 startMin".into(),
                            )
                        })?,
                    None => {
                        return Err(ToolCallError::InvalidInput(
                            "将重复规则切换为 timeline 模式时，必须提供 startTime（如 \"09:30\"）或 startMin".into(),
                        ));
                    }
                };
                validate_timeline_bounds(start, duration).map_err(ToolCallError::InvalidInput)?;
                Some(start)
            }
            ScheduleMode::Flex | ScheduleMode::Pool => None,
        };

        let starts_on = args.starts_on.unwrap_or(existing.starts_on);
        let start_d = validate_date(&starts_on, "重复开始日期")?;
        let ends_on = match args.ends_on {
            None => existing.ends_on,
            Some(None) => None,
            Some(Some(raw)) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    None
                } else {
                    let end_d = validate_date(trimmed, "重复结束日期")?;
                    if end_d < start_d {
                        return Err(ToolCallError::InvalidInput(
                            "重复结束日期 endsOn 不能早于开始日期 startsOn".into(),
                        ));
                    }
                    Some(trimmed.to_string())
                }
            }
        };
        if let Some(ref end_s) = ends_on {
            let end_d = validate_date(end_s, "重复结束日期")?;
            if end_d < start_d {
                return Err(ToolCallError::InvalidInput(
                    "重复结束日期 endsOn 不能早于开始日期 startsOn".into(),
                ));
            }
        }

        let tag_id = match args.tag {
            None => existing.tag_id,
            Some(None) => String::new(),
            Some(Some(raw)) => resolve_tag_id(&tags, &raw).map_err(ToolCallError::InvalidInput)?,
        };
        let priority = match args.priority.as_deref() {
            Some(raw) => Priority::parse(raw)?.as_str().to_string(),
            None => existing.priority,
        };
        let subtasks = match args.subtasks {
            None => existing
                .subtasks
                .into_iter()
                .map(|s| RecurringSubtaskInput {
                    id: Some(s.id),
                    text: s.text,
                })
                .collect(),
            Some(items) => items.into_iter().map(RecurringSubtaskArg::into_input).collect(),
        };

        let saved = db.update_recurring_rule(
            &args.rule_id,
            RecurringRuleInput {
                title: args.title.unwrap_or(existing.title),
                note: args.note.unwrap_or(existing.note),
                tag_id,
                priority,
                frequency: next_freq.as_str().to_string(),
                interval: next_interval,
                weekdays,
                month_day,
                mode: next_mode.as_str().to_string(),
                start_min,
                duration,
                starts_on,
                ends_on,
                active: args.active.unwrap_or(existing.active),
                subtasks,
            },
        )?;
        Ok((tags, saved))
    })?;
    backend.emit_workspace_updated();

    let tag_names = build_tag_name_map(&tags);
    Ok(ok_json(json!({
        "rule": format_recurring_rule(&saved, &tag_names),
    })))
}

fn tool_toggle_recurring_rule(
    backend: &McpBackend,
    args: ToggleRecurringRuleArgs,
) -> Result<ToolSuccess, ToolCallError> {
    let (tags, rule) = backend.with_db_mut(|db| {
        let tags = db.list_tags()?;
        let rule = db.toggle_recurring_rule(&args.rule_id, args.active)?;
        Ok((tags, rule))
    })?;
    backend.emit_workspace_updated();
    let tag_names = build_tag_name_map(&tags);
    Ok(ok_json(json!({
        "rule": format_recurring_rule(&rule, &tag_names),
    })))
}

fn tool_archive_recurring_rule(
    backend: &McpBackend,
    args: RuleIdArgs,
) -> Result<ToolSuccess, ToolCallError> {
    let (tags, rule) = backend.with_db_mut(|db| {
        let tags = db.list_tags()?;
        let rule = db.archive_recurring_rule(&args.rule_id)?;
        Ok((tags, rule))
    })?;
    backend.emit_workspace_updated();
    let tag_names = build_tag_name_map(&tags);
    Ok(ok_json(json!({
        "archived": true,
        "recoverable": true,
        "message": "重复规则已归档，历史完成记录已保留，可通过 restore_recurring_rule 恢复",
        "rule": format_recurring_rule(&rule, &tag_names),
    })))
}

fn tool_restore_recurring_rule(
    backend: &McpBackend,
    args: RuleIdArgs,
) -> Result<ToolSuccess, ToolCallError> {
    let (tags, rule) = backend.with_db_mut(|db| {
        let tags = db.list_tags()?;
        let rule = db.restore_recurring_rule(&args.rule_id)?;
        Ok((tags, rule))
    })?;
    backend.emit_workspace_updated();
    let tag_names = build_tag_name_map(&tags);
    Ok(ok_json(json!({
        "restored": true,
        "rule": format_recurring_rule(&rule, &tag_names),
    })))
}

fn tool_set_recurring_occurrence_subtask_done(
    backend: &McpBackend,
    args: SetRecurringOccurrenceSubtaskDoneArgs,
) -> Result<ToolSuccess, ToolCallError> {
    validate_date(&args.occurrence_date, "发生日期")?;
    let (tags, occ) = backend.with_db_mut(|db| {
        let tags = db.list_tags()?;
        let occ = db.set_recurring_occurrence_subtask_done(
            &args.rule_id,
            &args.occurrence_date,
            &args.subtask_id,
            args.done,
        )?;
        Ok((tags, occ))
    })?;
    backend.emit_workspace_updated();
    let tag_names = build_tag_name_map(&tags);
    Ok(ok_json(json!({
        "occurrence": format_occurrence(&occ, &tag_names),
    })))
}

fn tool_reschedule_recurring_occurrence(
    backend: &McpBackend,
    args: RescheduleRecurringOccurrenceArgs,
) -> Result<ToolSuccess, ToolCallError> {
    validate_date(&args.occurrence_date, "发生日期")?;
    if !matches!(args.scope.as_str(), "single" | "this_and_future") {
        return Err(ToolCallError::InvalidInput(
            "scope 仅支持 \"single\"（仅本次）或 \"this_and_future\"（本次及后续）".into(),
        ));
    }
    let start_min = resolve_start_min(args.start_time.as_deref(), args.start_min)
        .map_err(ToolCallError::InvalidInput)?
        .ok_or_else(|| {
            ToolCallError::InvalidInput(
                "调整重复事项时段必须提供 startTime（如 \"10:00\"）或 startMin".into(),
            )
        })?;
    if let Some(d) = args.duration {
        validate_duration_value(d).map_err(ToolCallError::InvalidInput)?;
    }

    let (tags, result) = backend.with_db_mut(|db| {
        let tags = db.list_tags()?;
        let duration = match args.duration {
            Some(d) => d,
            None => {
                let occ_dur = db
                    .list_recurring_occurrences_range(&args.occurrence_date, &args.occurrence_date)?
                    .into_iter()
                    .find(|o| o.rule_id == args.rule_id)
                    .map(|o| o.duration);
                match occ_dur {
                    Some(d) => d,
                    None => db
                        .list_recurring_rules()?
                        .into_iter()
                        .find(|r| r.id == args.rule_id)
                        .map(|r| r.duration)
                        .ok_or_else(|| {
                            ToolCallError::Business("找不到指定重复规则或该日期的发生实例".into())
                        })?,
                }
            }
        };
        validate_timeline_bounds(start_min, duration).map_err(ToolCallError::InvalidInput)?;
        let result = db.reschedule_recurring_occurrence(RescheduleRecurringOccurrenceInput {
            rule_id: args.rule_id.clone(),
            occurrence_date: args.occurrence_date,
            start_min,
            duration,
            scope: args.scope,
        })?;
        Ok((tags, result))
    })?;
    backend.emit_workspace_updated();

    let tag_names = build_tag_name_map(&tags);
    let updated_rule = result
        .recurring_rules
        .iter()
        .find(|r| r.id == args.rule_id)
        .map(|r| format_recurring_rule(r, &tag_names));
    Ok(ok_json(json!({
        "scope": result.scope,
        "occurrence": format_occurrence(&result.occurrence, &tag_names),
        "rule": updated_rule,
    })))
}

// ---- Tool Schemas ----

fn recurring_subtask_item_schema() -> Value {
    json!({
        "oneOf": [
            { "type": "string", "description": "子任务模板文本" },
            {
                "type": "object",
                "properties": {
                    "id": { "type": "string", "description": "已有子任务模板 ID（更新时保留则沿用原 ID）" },
                    "text": { "type": "string", "description": "子任务模板内容" }
                },
                "required": ["text"]
            }
        ]
    })
}

pub fn tool_schemas() -> Vec<Value> {
    vec![
        json!({
            "name": "create_recurring_rule",
            "description": "新建重复事项规则（支持每天、法定工作日、每周、每周最后一个法定工作日、每月、每年及自定义间隔与子任务模板）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": { "type": "string", "minLength": 1, "maxLength": 200, "description": "重复事项标题（必填）" },
                    "frequency": { "type": "string", "enum": ["daily", "weekdays", "weekly", "weekly_last_workday", "monthly", "yearly"], "description": "重复频率：daily=每天，weekdays=法定工作日，weekly=每周指定星期，weekly_last_workday=每周最后一个法定工作日（支持 interval 如每 2 周），monthly=每月，yearly=每年" },
                    "interval": { "type": "integer", "minimum": 1, "maximum": 99, "default": 1, "description": "重复间隔（例如每 2 周填 2；weekdays 仅支持 1）" },
                    "weekdays": { "type": "array", "items": { "type": "integer", "minimum": 1, "maximum": 7 }, "description": "每周重复的星期几（1=周一 … 7=周日；frequency=weekly 时省略则默认取 startsOn 所在星期）" },
                    "monthDay": { "type": "integer", "minimum": 1, "maximum": 31, "description": "每月几号（frequency=monthly 时省略则默认取 startsOn 的日期号）" },
                    "mode": { "type": "string", "enum": ["timeline", "flex"], "description": "排程形态：timeline=固定时段，flex=全天。省略时若传了 startTime/startMin 则为 timeline，否则为 flex" },
                    "startTime": { "type": "string", "pattern": "^\\d{1,2}:\\d{2}$", "description": "开始时间 HH:MM（timeline 模式必填其一）" },
                    "startMin": { "type": "integer", "minimum": 0, "maximum": 1425, "description": "从 00:00 起的开始分钟数（与 startTime 二选一）" },
                    "duration": { "type": "integer", "minimum": 15, "maximum": 1440, "description": "持续时长（分钟）" },
                    "startsOn": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$", "description": "生效开始日期 YYYY-MM-DD（默认今天）" },
                    "endsOn": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$", "description": "可选结束日期 YYYY-MM-DD" },
                    "tag": { "type": "string", "description": "标签名称或 tagId" },
                    "priority": { "type": "string", "enum": ["", "P1", "P2"] },
                    "note": { "type": "string", "description": "备注" },
                    "active": { "type": "boolean", "default": true, "description": "是否立即启用（默认 true）" },
                    "subtasks": { "type": "array", "items": recurring_subtask_item_schema(), "description": "每次发生时自动带出的子任务模板列表" }
                },
                "required": ["title", "frequency"]
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": false,
                "idempotentHint": false
            }
        }),
        json!({
            "name": "update_recurring_rule",
            "description": "局部 Patch 更新已有重复规则（修改标题、频率、间隔、时段、标签、子任务模板等）。未传入的字段严格保留原值，不影响历史已完成记录。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "ruleId": { "type": "string", "description": "重复规则 ID（必填）" },
                    "title": { "type": "string", "minLength": 1, "maxLength": 200 },
                    "note": { "type": "string" },
                    "tag": { "type": ["string", "null"], "description": "标签名称或 tagId；传空字符串或 null 清空标签" },
                    "priority": { "type": "string", "enum": ["", "P1", "P2"] },
                    "frequency": { "type": "string", "enum": ["daily", "weekdays", "weekly", "weekly_last_workday", "monthly", "yearly"] },
                    "interval": { "type": "integer", "minimum": 1, "maximum": 99 },
                    "weekdays": { "type": "array", "items": { "type": "integer", "minimum": 1, "maximum": 7 } },
                    "monthDay": { "type": ["integer", "null"], "minimum": 1, "maximum": 31 },
                    "mode": { "type": "string", "enum": ["timeline", "flex"] },
                    "startTime": { "type": "string", "pattern": "^\\d{1,2}:\\d{2}$" },
                    "startMin": { "type": "integer", "minimum": 0, "maximum": 1425 },
                    "duration": { "type": "integer", "minimum": 15, "maximum": 1440 },
                    "startsOn": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$" },
                    "endsOn": { "type": ["string", "null"], "description": "结束日期 YYYY-MM-DD；传空字符串或 null 清除结束日期" },
                    "active": { "type": "boolean" },
                    "subtasks": { "type": "array", "items": recurring_subtask_item_schema(), "description": "省略时保留原规则所有子任务模板" }
                },
                "required": ["ruleId"]
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": false,
                "idempotentHint": true
            }
        }),
        json!({
            "name": "toggle_recurring_rule",
            "description": "暂停（active=false）或重新启用（active=true）一条重复规则；暂停时会清理未完成的临时记录，保留已完成/跳过历史。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "ruleId": { "type": "string", "description": "重复规则 ID" },
                    "active": { "type": "boolean", "description": "true 启用，false 暂停" }
                },
                "required": ["ruleId", "active"]
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": false,
                "idempotentHint": true
            }
        }),
        json!({
            "name": "archive_recurring_rule",
            "description": "归档重复规则（停止未来生成，同时保留历史完成记录，可通过 restore_recurring_rule 恢复）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "ruleId": { "type": "string", "description": "要归档的重复规则 ID" }
                },
                "required": ["ruleId"]
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": true,
                "idempotentHint": false
            }
        }),
        json!({
            "name": "restore_recurring_rule",
            "description": "从归档中恢复重复规则并重新启用。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "ruleId": { "type": "string", "description": "已归档的重复规则 ID" }
                },
                "required": ["ruleId"]
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": false,
                "idempotentHint": false
            }
        }),
        json!({
            "name": "set_recurring_occurrence_subtask_done",
            "description": "独立勾选或取消勾选某一天重复事项发生实例中的单条子任务。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "ruleId": { "type": "string", "description": "重复规则 ID" },
                    "occurrenceDate": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$", "description": "发生日期 YYYY-MM-DD" },
                    "subtaskId": { "type": "string", "description": "子任务 ID（从发生实例的 subtasks 获取）" },
                    "done": { "type": "boolean", "description": "是否已完成" }
                },
                "required": ["ruleId", "occurrenceDate", "subtaskId", "done"]
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": false,
                "idempotentHint": true
            }
        }),
        json!({
            "name": "reschedule_recurring_occurrence",
            "description": "调整重复事项的具体时段：scope=\"single\" 仅改当天这一次；scope=\"this_and_future\" 冻结过去历史时段并将本次及未来统一改为新时段。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "ruleId": { "type": "string", "description": "重复规则 ID" },
                    "occurrenceDate": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$", "description": "基准发生日期 YYYY-MM-DD" },
                    "startTime": { "type": "string", "pattern": "^\\d{1,2}:\\d{2}$", "description": "新的开始时间 HH:MM（与 startMin 二选一）" },
                    "startMin": { "type": "integer", "minimum": 0, "maximum": 1425, "description": "新的开始分钟数（与 startTime 二选一）" },
                    "duration": { "type": "integer", "minimum": 15, "maximum": 1440, "description": "新的持续分钟数（省略则沿用当前时长）" },
                    "scope": { "type": "string", "enum": ["single", "this_and_future"], "description": "调整范围：single=仅本次，this_and_future=本次及以后（不影响历史日期）" }
                },
                "required": ["ruleId", "occurrenceDate", "scope"]
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": false,
                "idempotentHint": true
            }
        }),
    ]
}
