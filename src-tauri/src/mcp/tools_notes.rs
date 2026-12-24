use std::collections::HashMap;

use serde::Deserialize;
use serde_json::{json, Value};

use crate::database::{NoteDto, NoteGroupDto, NoteInput};
use crate::domain::validate_date;

use super::tools::{
    build_tag_name_map, deserialize_double_option, ok_json, resolve_tag_id, tag_matches_filter,
    ToolCallError, ToolSuccess, DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT,
};
use super::McpBackend;

pub const KNOWN_TOOLS: &[&str] = &[
    "list_notes",
    "get_note",
    "create_note",
    "update_note",
    "append_note",
    "delete_note",
    "restore_note",
    "list_note_groups",
    "create_note_group",
    "update_note_group",
    "delete_note_group",
];

fn build_group_name_map(groups: &[NoteGroupDto]) -> HashMap<String, String> {
    groups
        .iter()
        .map(|g| (g.id.clone(), g.name.clone()))
        .collect()
}

fn resolve_note_group_id(groups: &[NoteGroupDto], raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if let Some(found) = groups.iter().find(|g| g.id == trimmed) {
        return Ok(found.id.clone());
    }
    let lowered = trimmed.to_lowercase();
    if let Some(found) = groups.iter().find(|g| g.name.to_lowercase() == lowered) {
        return Ok(found.id.clone());
    }
    if groups.is_empty() {
        return Err(format!(
            "找不到笔记分组「{raw}」。当前尚未创建任何笔记分组，可先调用 create_note_group 创建"
        ));
    }
    let available = groups
        .iter()
        .map(|g| format!("{} (id: {})", g.name, g.id))
        .collect::<Vec<_>>()
        .join("、");
    Err(format!("找不到笔记分组「{raw}」。当前可用分组：{available}"))
}

fn format_note(
    note: &NoteDto,
    tag_names: &HashMap<String, String>,
    group_names: &HashMap<String, String>,
) -> Value {
    let tag_name = tag_names.get(&note.tag_id).cloned().unwrap_or_default();
    let group_name = group_names.get(&note.group_id).cloned().unwrap_or_default();
    json!({
        "id": note.id,
        "title": note.title,
        "content": note.content,
        "tagId": note.tag_id,
        "tagName": tag_name,
        "groupId": note.group_id,
        "groupName": group_name,
        "pinned": note.pinned,
        "linkedDate": note.linked_date,
        "deletedAt": note.deleted_at,
        "createdAt": note.created_at,
        "updatedAt": note.updated_at,
    })
}

// ---- Input DTOs ----

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListNotesArgs {
    #[serde(default)]
    group: Option<String>,
    #[serde(default)]
    tag: Option<String>,
    #[serde(default, alias = "linked_date")]
    linked_date: Option<String>,
    #[serde(default, alias = "linked_date_from")]
    linked_date_from: Option<String>,
    #[serde(default, alias = "linked_date_to")]
    linked_date_to: Option<String>,
    #[serde(default)]
    pinned: Option<bool>,
    #[serde(default)]
    query: Option<String>,
    #[serde(default, alias = "include_deleted")]
    include_deleted: Option<bool>,
    #[serde(default)]
    limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NoteIdArgs {
    #[serde(alias = "note_id")]
    note_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateNoteArgs {
    #[serde(default)]
    title: String,
    #[serde(default)]
    content: String,
    #[serde(default)]
    tag: Option<String>,
    #[serde(default)]
    group: Option<String>,
    #[serde(default)]
    pinned: Option<bool>,
    #[serde(default, alias = "linked_date")]
    linked_date: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateNoteArgs {
    #[serde(alias = "note_id")]
    note_id: String,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    content: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    tag: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    group: Option<Option<String>>,
    #[serde(default)]
    pinned: Option<bool>,
    #[serde(
        default,
        alias = "linked_date",
        deserialize_with = "deserialize_double_option"
    )]
    linked_date: Option<Option<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppendNoteArgs {
    #[serde(alias = "note_id")]
    note_id: String,
    content: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateNoteGroupArgs {
    name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateNoteGroupArgs {
    #[serde(alias = "group_id")]
    group_id: String,
    name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteNoteGroupArgs {
    #[serde(alias = "group_id")]
    group_id: String,
}

// ---- Dispatcher ----

pub fn call_tool(
    backend: &McpBackend,
    name: &str,
    arguments: Value,
) -> Option<Result<ToolSuccess, ToolCallError>> {
    match name {
        "list_notes" => Some(
            serde_json::from_value::<ListNotesArgs>(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))
                .and_then(|args| tool_list_notes(backend, args)),
        ),
        "get_note" => Some(
            serde_json::from_value::<NoteIdArgs>(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))
                .and_then(|args| tool_get_note(backend, args)),
        ),
        "create_note" => Some(
            serde_json::from_value::<CreateNoteArgs>(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))
                .and_then(|args| tool_create_note(backend, args)),
        ),
        "update_note" => Some(
            serde_json::from_value::<UpdateNoteArgs>(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))
                .and_then(|args| tool_update_note(backend, args)),
        ),
        "append_note" => Some(
            serde_json::from_value::<AppendNoteArgs>(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))
                .and_then(|args| tool_append_note(backend, args)),
        ),
        "delete_note" => Some(
            serde_json::from_value::<NoteIdArgs>(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))
                .and_then(|args| tool_delete_note(backend, args)),
        ),
        "restore_note" => Some(
            serde_json::from_value::<NoteIdArgs>(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))
                .and_then(|args| tool_restore_note(backend, args)),
        ),
        "list_note_groups" => Some(tool_list_note_groups(backend)),
        "create_note_group" => Some(
            serde_json::from_value::<CreateNoteGroupArgs>(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))
                .and_then(|args| tool_create_note_group(backend, args)),
        ),
        "update_note_group" => Some(
            serde_json::from_value::<UpdateNoteGroupArgs>(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))
                .and_then(|args| tool_update_note_group(backend, args)),
        ),
        "delete_note_group" => Some(
            serde_json::from_value::<DeleteNoteGroupArgs>(arguments)
                .map_err(|e| ToolCallError::InvalidInput(format!("参数错误：{e}")))
                .and_then(|args| tool_delete_note_group(backend, args)),
        ),
        _ => None,
    }
}

// ---- Implementations ----

fn tool_list_notes(
    backend: &McpBackend,
    args: ListNotesArgs,
) -> Result<ToolSuccess, ToolCallError> {
    if args.linked_date.is_some()
        && (args.linked_date_from.is_some() || args.linked_date_to.is_some())
    {
        return Err(ToolCallError::InvalidInput(
            "linkedDate 与 linkedDateFrom/linkedDateTo 不能同时传入".into(),
        ));
    }

    let linked_date_exact = match args.linked_date.as_deref() {
        Some(raw) => {
            let trimmed = raw.trim();
            validate_date(trimmed, "关联日期")?;
            Some(trimmed.to_string())
        }
        None => None,
    };
    let linked_date_from = match args.linked_date_from.as_deref() {
        Some(raw) => {
            let trimmed = raw.trim();
            validate_date(trimmed, "关联起始日期")?;
            Some(trimmed.to_string())
        }
        None => None,
    };
    let linked_date_to = match args.linked_date_to.as_deref() {
        Some(raw) => {
            let trimmed = raw.trim();
            validate_date(trimmed, "关联结束日期")?;
            Some(trimmed.to_string())
        }
        None => None,
    };
    if let (Some(ref from), Some(ref to)) = (&linked_date_from, &linked_date_to) {
        if to < from {
            return Err(ToolCallError::InvalidInput(
                "关联结束日期 linkedDateTo 不能早于 linkedDateFrom".into(),
            ));
        }
    }

    let query_lower = args
        .query
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_lowercase);
    let include_deleted = args.include_deleted.unwrap_or(false);
    let limit = args
        .limit
        .unwrap_or(DEFAULT_LIST_LIMIT)
        .clamp(1, MAX_LIST_LIMIT);

    let (tags, groups, mut notes) = backend.with_db(|db| {
        let tags = db.list_tags()?;
        let groups = db.list_note_groups()?;
        let mut notes = db.list_notes(false)?;
        if include_deleted {
            notes.extend(db.list_notes(true)?);
        }
        Ok((tags, groups, notes))
    })?;

    let tag_filter_id = match args.tag.as_deref() {
        Some(raw) => Some(resolve_tag_id(&tags, raw).map_err(ToolCallError::InvalidInput)?),
        None => None,
    };
    let group_filter_id = match args.group.as_deref() {
        Some(raw) => {
            Some(resolve_note_group_id(&groups, raw).map_err(ToolCallError::InvalidInput)?)
        }
        None => None,
    };

    notes.retain(|note| {
        if let Some(ref tid) = tag_filter_id {
            if !tag_matches_filter(&tags, &note.tag_id, tid) {
                return false;
            }
        }
        if let Some(ref gid) = group_filter_id {
            if &note.group_id != gid {
                return false;
            }
        }
        if let Some(pinned) = args.pinned {
            if note.pinned != pinned {
                return false;
            }
        }
        if let Some(ref exact) = linked_date_exact {
            if &note.linked_date != exact {
                return false;
            }
        }
        if linked_date_from.is_some() || linked_date_to.is_some() {
            if note.linked_date.is_empty() {
                return false;
            }
            if let Some(ref from) = linked_date_from {
                if note.linked_date.as_str() < from.as_str() {
                    return false;
                }
            }
            if let Some(ref to) = linked_date_to {
                if note.linked_date.as_str() > to.as_str() {
                    return false;
                }
            }
        }
        if let Some(ref q) = query_lower {
            let hit = note.title.to_lowercase().contains(q)
                || note.content.to_lowercase().contains(q);
            if !hit {
                return false;
            }
        }
        true
    });

    let tag_names = build_tag_name_map(&tags);
    let group_names = build_group_name_map(&groups);
    let total_notes = notes.len();
    let truncated = total_notes > limit;
    let formatted: Vec<Value> = notes
        .into_iter()
        .take(limit)
        .map(|n| format_note(&n, &tag_names, &group_names))
        .collect();

    Ok(ok_json(json!({
        "notes": formatted,
        "totalNotes": total_notes,
        "returnedNotes": formatted.len(),
        "truncated": truncated,
    })))
}

fn tool_get_note(backend: &McpBackend, args: NoteIdArgs) -> Result<ToolSuccess, ToolCallError> {
    let (tags, groups, note) = backend.with_db(|db| {
        let tags = db.list_tags()?;
        let groups = db.list_note_groups()?;
        let note = db.get_note(&args.note_id)?;
        Ok((tags, groups, note))
    })?;
    let tag_names = build_tag_name_map(&tags);
    let group_names = build_group_name_map(&groups);
    Ok(ok_json(json!({
        "note": format_note(&note, &tag_names, &group_names),
    })))
}

fn tool_create_note(
    backend: &McpBackend,
    args: CreateNoteArgs,
) -> Result<ToolSuccess, ToolCallError> {
    if args.title.trim().is_empty() && args.content.trim().is_empty() {
        return Err(ToolCallError::InvalidInput(
            "笔记标题和正文不能同时为空".into(),
        ));
    }
    let linked_date = match args.linked_date.as_deref() {
        Some(raw) if !raw.trim().is_empty() => {
            let trimmed = raw.trim();
            validate_date(trimmed, "关联日期")?;
            trimmed.to_string()
        }
        _ => String::new(),
    };

    let (tags, groups, saved) = backend.with_db_mut(|db| {
        let tags = db.list_tags()?;
        let groups = db.list_note_groups()?;
        let tag_id = match args.tag.as_deref() {
            Some(raw) => resolve_tag_id(&tags, raw).map_err(ToolCallError::InvalidInput)?,
            None => String::new(),
        };
        let group_id = match args.group.as_deref() {
            Some(raw) => {
                resolve_note_group_id(&groups, raw).map_err(ToolCallError::InvalidInput)?
            }
            None => String::new(),
        };
        let saved = db.create_note(NoteInput {
            title: args.title,
            content: args.content,
            tag_id,
            group_id,
            pinned: args.pinned.unwrap_or(false),
            linked_date,
        })?;
        Ok((tags, groups, saved))
    })?;
    backend.emit_workspace_updated();

    let tag_names = build_tag_name_map(&tags);
    let group_names = build_group_name_map(&groups);
    Ok(ok_json(json!({
        "note": format_note(&saved, &tag_names, &group_names),
    })))
}

fn tool_update_note(
    backend: &McpBackend,
    args: UpdateNoteArgs,
) -> Result<ToolSuccess, ToolCallError> {
    let (tags, groups, saved) = backend.with_db_mut(|db| {
        let tags = db.list_tags()?;
        let groups = db.list_note_groups()?;
        let existing = db.get_note(&args.note_id)?;
        if existing.deleted_at.is_some() {
            return Err(ToolCallError::Business(
                "回收站中的便签无法直接编辑，请先恢复".into(),
            ));
        }

        let title = args.title.unwrap_or(existing.title);
        let content = args.content.unwrap_or(existing.content);
        let tag_id = match args.tag {
            None => existing.tag_id,
            Some(None) => String::new(),
            Some(Some(raw)) => resolve_tag_id(&tags, &raw).map_err(ToolCallError::InvalidInput)?,
        };
        let group_id = match args.group {
            None => existing.group_id,
            Some(None) => String::new(),
            Some(Some(raw)) => {
                resolve_note_group_id(&groups, &raw).map_err(ToolCallError::InvalidInput)?
            }
        };
        let pinned = args.pinned.unwrap_or(existing.pinned);
        let linked_date = match args.linked_date {
            None => existing.linked_date,
            Some(None) => String::new(),
            Some(Some(raw)) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    String::new()
                } else {
                    validate_date(trimmed, "关联日期")?;
                    trimmed.to_string()
                }
            }
        };

        let saved = db.update_note(
            &args.note_id,
            NoteInput {
                title,
                content,
                tag_id,
                group_id,
                pinned,
                linked_date,
            },
        )?;
        Ok((tags, groups, saved))
    })?;
    backend.emit_workspace_updated();

    let tag_names = build_tag_name_map(&tags);
    let group_names = build_group_name_map(&groups);
    Ok(ok_json(json!({
        "note": format_note(&saved, &tag_names, &group_names),
    })))
}

fn tool_append_note(
    backend: &McpBackend,
    args: AppendNoteArgs,
) -> Result<ToolSuccess, ToolCallError> {
    let (tags, groups, saved) = backend.with_db_mut(|db| {
        let tags = db.list_tags()?;
        let groups = db.list_note_groups()?;
        let saved = db.append_note(&args.note_id, &args.content)?;
        Ok((tags, groups, saved))
    })?;
    backend.emit_workspace_updated();

    let tag_names = build_tag_name_map(&tags);
    let group_names = build_group_name_map(&groups);
    Ok(ok_json(json!({
        "note": format_note(&saved, &tag_names, &group_names),
    })))
}

fn tool_delete_note(
    backend: &McpBackend,
    args: NoteIdArgs,
) -> Result<ToolSuccess, ToolCallError> {
    let (tags, groups, deleted) = backend.with_db_mut(|db| {
        let tags = db.list_tags()?;
        let groups = db.list_note_groups()?;
        let deleted = db.soft_delete_note(&args.note_id)?;
        Ok((tags, groups, deleted))
    })?;
    backend.emit_workspace_updated();

    let tag_names = build_tag_name_map(&tags);
    let group_names = build_group_name_map(&groups);
    Ok(ok_json(json!({
        "deleted": true,
        "recoverable": true,
        "message": "笔记已移入回收站，30 天内可通过 restore_note 或今序回收站恢复",
        "note": format_note(&deleted, &tag_names, &group_names),
    })))
}

fn tool_restore_note(
    backend: &McpBackend,
    args: NoteIdArgs,
) -> Result<ToolSuccess, ToolCallError> {
    let (tags, groups, restored) = backend.with_db_mut(|db| {
        let tags = db.list_tags()?;
        let groups = db.list_note_groups()?;
        let restored = db.restore_note(&args.note_id)?;
        Ok((tags, groups, restored))
    })?;
    backend.emit_workspace_updated();

    let tag_names = build_tag_name_map(&tags);
    let group_names = build_group_name_map(&groups);
    Ok(ok_json(json!({
        "restored": true,
        "note": format_note(&restored, &tag_names, &group_names),
    })))
}

fn tool_list_note_groups(backend: &McpBackend) -> Result<ToolSuccess, ToolCallError> {
    let (groups, notes) = backend.with_db(|db| {
        let groups = db.list_note_groups()?;
        let notes = db.list_notes(false)?;
        Ok((groups, notes))
    })?;

    let mut counts: HashMap<&str, usize> = HashMap::new();
    let mut ungrouped_count = 0usize;
    for note in &notes {
        if note.group_id.is_empty() {
            ungrouped_count += 1;
        } else {
            *counts.entry(note.group_id.as_str()).or_insert(0) += 1;
        }
    }

    let formatted: Vec<Value> = groups
        .iter()
        .map(|g| {
            json!({
                "id": g.id,
                "name": g.name,
                "sortOrder": g.sort_order,
                "noteCount": counts.get(g.id.as_str()).copied().unwrap_or(0),
                "createdAt": g.created_at,
                "updatedAt": g.updated_at,
            })
        })
        .collect();

    Ok(ok_json(json!({
        "groups": formatted,
        "ungroupedNoteCount": ungrouped_count,
    })))
}

fn tool_create_note_group(
    backend: &McpBackend,
    args: CreateNoteGroupArgs,
) -> Result<ToolSuccess, ToolCallError> {
    let created = backend.with_db_mut(|db| Ok(db.create_note_group(&args.name)?))?;
    backend.emit_workspace_updated();
    Ok(ok_json(json!({
        "group": created,
    })))
}

fn tool_update_note_group(
    backend: &McpBackend,
    args: UpdateNoteGroupArgs,
) -> Result<ToolSuccess, ToolCallError> {
    let updated = backend.with_db_mut(|db| Ok(db.update_note_group(&args.group_id, &args.name)?))?;
    backend.emit_workspace_updated();
    Ok(ok_json(json!({
        "group": updated,
    })))
}

fn tool_delete_note_group(
    backend: &McpBackend,
    args: DeleteNoteGroupArgs,
) -> Result<ToolSuccess, ToolCallError> {
    backend.with_db_mut(|db| Ok(db.delete_note_group(&args.group_id)?))?;
    backend.emit_workspace_updated();
    Ok(ok_json(json!({
        "deleted": true,
        "groupId": args.group_id,
        "message": "分组已删除，该分组下的笔记已保留并移至「未分组」",
    })))
}

// ---- Tool Schemas ----

pub fn tool_schemas() -> Vec<Value> {
    vec![
        json!({
            "name": "list_notes",
            "description": "按分组、标签、关联日期、置顶状态或关键词读取今序 Markdown 笔记/便签列表。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "group": { "type": "string", "description": "按分组名称或 groupId 筛选，空字符串表示仅看未分组笔记" },
                    "tag": { "type": "string", "description": "按标签名或 tagId 筛选，空字符串表示仅看无标签笔记" },
                    "linkedDate": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$", "description": "按关联日期精确筛选（与 linkedDateFrom/linkedDateTo 互斥）" },
                    "linkedDateFrom": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$", "description": "按关联日期范围起始日筛选" },
                    "linkedDateTo": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$", "description": "按关联日期范围结束日筛选" },
                    "pinned": { "type": "boolean", "description": "按置顶状态筛选" },
                    "query": { "type": "string", "description": "关键词（匹配笔记标题与 Markdown 正文）" },
                    "includeDeleted": { "type": "boolean", "default": false, "description": "是否包含回收站中的笔记" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 200, "description": "最多返回笔记条数（默认 50，最大 200）" }
                }
            },
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true
            }
        }),
        json!({
            "name": "get_note",
            "description": "按 noteId 获取单条笔记/便签的完整详情与 Markdown 正文。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "noteId": { "type": "string", "description": "笔记 ID" }
                },
                "required": ["noteId"]
            },
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true
            }
        }),
        json!({
            "name": "create_note",
            "description": "新建一条 Markdown 笔记/便签，支持指定分组、标签、置顶和关联日期。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": { "type": "string", "description": "笔记标题（可省略以创建无标题随手记，但标题与正文不能同时为空）" },
                    "content": { "type": "string", "description": "Markdown 正文内容" },
                    "group": { "type": "string", "description": "所属分组名称或 groupId" },
                    "tag": { "type": "string", "description": "标签名称或 tagId" },
                    "pinned": { "type": "boolean", "default": false, "description": "是否置顶" },
                    "linkedDate": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$", "description": "关联日期 YYYY-MM-DD（如日记、会议日期）" }
                }
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": false,
                "idempotentHint": false
            }
        }),
        json!({
            "name": "update_note",
            "description": "局部 Patch 更新单条笔记（修改标题、正文、分组、标签、置顶或关联日期）。未传入的字段严格保留原值。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "noteId": { "type": "string", "description": "目标笔记 ID（必填）" },
                    "title": { "type": "string" },
                    "content": { "type": "string", "description": "完整替换后的 Markdown 正文（若只需末尾追加，优先用 append_note）" },
                    "group": { "type": ["string", "null"], "description": "分组名称或 groupId；传空字符串或 null 移回未分组" },
                    "tag": { "type": ["string", "null"], "description": "标签名称或 tagId；传空字符串或 null 清空标签" },
                    "pinned": { "type": "boolean" },
                    "linkedDate": { "type": ["string", "null"], "description": "关联日期 YYYY-MM-DD；传空字符串或 null 清空关联日期" }
                },
                "required": ["noteId"]
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": false,
                "idempotentHint": true
            }
        }),
        json!({
            "name": "append_note",
            "description": "向已有笔记末尾原子追加 Markdown 内容（自动以空行分隔），不会覆盖原正文或元数据，适合持续记日志与会议纪要。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "noteId": { "type": "string", "description": "目标笔记 ID" },
                    "content": { "type": "string", "minLength": 1, "description": "要追加的非空内容" }
                },
                "required": ["noteId", "content"]
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": false,
                "idempotentHint": false
            }
        }),
        json!({
            "name": "delete_note",
            "description": "软删除单条笔记（移入回收站，30 天内可通过 restore_note 恢复）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "noteId": { "type": "string", "description": "要删除的笔记 ID" }
                },
                "required": ["noteId"]
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": true,
                "idempotentHint": false
            }
        }),
        json!({
            "name": "restore_note",
            "description": "将回收站中的笔记恢复为正常笔记。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "noteId": { "type": "string", "description": "回收站中的笔记 ID" }
                },
                "required": ["noteId"]
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": false,
                "idempotentHint": false
            }
        }),
        json!({
            "name": "list_note_groups",
            "description": "读取全部笔记分组及其包含的活跃笔记数量与未分组笔记数量。",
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
            "name": "create_note_group",
            "description": "新建笔记分组（名称 1–32 字符，不可与已有分组重名）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": { "type": "string", "minLength": 1, "maxLength": 32, "description": "分组名称" }
                },
                "required": ["name"]
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": false,
                "idempotentHint": false
            }
        }),
        json!({
            "name": "update_note_group",
            "description": "重命名已有笔记分组。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "groupId": { "type": "string", "description": "分组 ID" },
                    "name": { "type": "string", "minLength": 1, "maxLength": 32, "description": "新的分组名称" }
                },
                "required": ["groupId", "name"]
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": false,
                "idempotentHint": true
            }
        }),
        json!({
            "name": "delete_note_group",
            "description": "删除笔记分组。分组下的笔记不会被删除，而是自动移至「未分组」。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "groupId": { "type": "string", "description": "要删除的分组 ID" }
                },
                "required": ["groupId"]
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": true,
                "idempotentHint": false
            }
        }),
    ]
}
