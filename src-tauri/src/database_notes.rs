use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{now_rfc3339, validate_date, AppError, AppResult, Database};

pub const MIGRATION: &str = r#"
    CREATE TABLE IF NOT EXISTS note_groups (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notes (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL DEFAULT '',
        tag_id TEXT NOT NULL DEFAULT '',
        group_id TEXT NOT NULL DEFAULT '',
        pinned INTEGER NOT NULL DEFAULT 0,
        linked_date TEXT NOT NULL DEFAULT '',
        deleted_at TEXT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_notes_active
        ON notes(pinned DESC, updated_at DESC)
        WHERE deleted_at IS NULL;

    CREATE INDEX IF NOT EXISTS idx_notes_deleted
        ON notes(deleted_at DESC)
        WHERE deleted_at IS NOT NULL;
"#;

pub fn migrate_note_groups(connection: &rusqlite::Connection) -> AppResult<()> {
    connection.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS note_groups (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        "#,
    )?;
    let has_group_id: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('notes') WHERE name = 'group_id')",
        [],
        |r| r.get(0),
    )?;
    if !has_group_id {
        connection.execute(
            "ALTER TABLE notes ADD COLUMN group_id TEXT NOT NULL DEFAULT ''",
            [],
        )?;
    }
    connection.execute_batch(
        r#"
        CREATE INDEX IF NOT EXISTS idx_notes_group
            ON notes(group_id)
            WHERE deleted_at IS NULL;
        "#,
    )?;
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NoteGroupDto {
    pub id: String,
    pub name: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NoteDto {
    pub id: String,
    pub title: String,
    pub content: String,
    pub tag_id: String,
    pub group_id: String,
    pub pinned: bool,
    pub linked_date: String,
    pub deleted_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteInput {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub tag_id: String,
    #[serde(default)]
    pub group_id: String,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub linked_date: String,
}

fn map_note_group_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<NoteGroupDto> {
    Ok(NoteGroupDto {
        id: r.get(0)?,
        name: r.get(1)?,
        sort_order: r.get(2)?,
        created_at: r.get(3)?,
        updated_at: r.get(4)?,
    })
}

fn map_note_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<NoteDto> {
    Ok(NoteDto {
        id: r.get(0)?,
        title: r.get(1)?,
        content: r.get(2)?,
        tag_id: r.get(3)?,
        group_id: r.get(4)?,
        pinned: r.get::<_, i64>(5)? != 0,
        linked_date: r.get(6)?,
        deleted_at: r.get(7)?,
        created_at: r.get(8)?,
        updated_at: r.get(9)?,
    })
}

fn validate_note_group_name(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::Domain("分组名称不能为空".into()));
    }
    if trimmed.chars().count() > 32 {
        return Err(AppError::Domain("分组名称最多 32 个字符".into()));
    }
    Ok(trimmed.to_string())
}

impl Database {
    fn normalize_note_tag_id(&self, raw_tag_id: &str) -> AppResult<String> {
        let trimmed = raw_tag_id.trim();
        if trimmed.is_empty() {
            return Ok(String::new());
        }
        let exists: bool = self.connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM tags WHERE id = ?1)",
            [trimmed],
            |r| r.get(0),
        )?;
        if exists {
            Ok(trimmed.to_string())
        } else {
            Ok(String::new())
        }
    }

    fn normalize_note_group_id(&self, raw_group_id: &str) -> AppResult<String> {
        let trimmed = raw_group_id.trim();
        if trimmed.is_empty() {
            return Ok(String::new());
        }
        let exists: bool = self.connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM note_groups WHERE id = ?1)",
            [trimmed],
            |r| r.get(0),
        )?;
        if exists {
            Ok(trimmed.to_string())
        } else {
            Ok(String::new())
        }
    }

    fn validate_note_linked_date(raw: &str) -> AppResult<String> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Ok(String::new());
        }
        validate_date(trimmed, "关联日期")?;
        Ok(trimmed.to_string())
    }

    // ---- Note Groups ----

    pub fn list_note_groups(&self) -> AppResult<Vec<NoteGroupDto>> {
        let mut stmt = self.connection.prepare(
            "SELECT id, name, sort_order, created_at, updated_at
             FROM note_groups
             ORDER BY sort_order ASC, created_at ASC",
        )?;
        let rows = stmt
            .query_map([], map_note_group_row)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn get_note_group(&self, group_id: &str) -> AppResult<NoteGroupDto> {
        self.connection
            .query_row(
                "SELECT id, name, sort_order, created_at, updated_at
                 FROM note_groups WHERE id = ?1",
                [group_id],
                map_note_group_row,
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("找不到指定笔记分组".into()))
    }

    pub fn create_note_group(&mut self, raw_name: &str) -> AppResult<NoteGroupDto> {
        let name = validate_note_group_name(raw_name)?;
        let duplicate: bool = self.connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM note_groups WHERE LOWER(name) = LOWER(?1))",
            [&name],
            |r| r.get(0),
        )?;
        if duplicate {
            return Err(AppError::Domain("已存在同名分组".into()));
        }
        let next_order: i64 = self.connection.query_row(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM note_groups",
            [],
            |r| r.get(0),
        )?;
        let id = format!("ng-{}", Uuid::new_v4());
        let now = now_rfc3339();
        self.connection.execute(
            "INSERT INTO note_groups (id, name, sort_order, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id, name, next_order, now, now],
        )?;
        self.get_note_group(&id)
    }

    pub fn update_note_group(&mut self, group_id: &str, raw_name: &str) -> AppResult<NoteGroupDto> {
        let _existing = self.get_note_group(group_id)?;
        let name = validate_note_group_name(raw_name)?;
        let duplicate: bool = self.connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM note_groups WHERE LOWER(name) = LOWER(?1) AND id != ?2)",
            params![name, group_id],
            |r| r.get(0),
        )?;
        if duplicate {
            return Err(AppError::Domain("已存在同名分组".into()));
        }
        let now = now_rfc3339();
        self.connection.execute(
            "UPDATE note_groups SET name = ?1, updated_at = ?2 WHERE id = ?3",
            params![name, now, group_id],
        )?;
        self.get_note_group(group_id)
    }

    pub fn delete_note_group(&mut self, group_id: &str) -> AppResult<()> {
        let tx = self.connection.transaction()?;
        let exists: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM note_groups WHERE id = ?1)",
            [group_id],
            |r| r.get(0),
        )?;
        if !exists {
            return Err(AppError::NotFound("找不到指定笔记分组".into()));
        }
        tx.execute("UPDATE notes SET group_id = '' WHERE group_id = ?1", [group_id])?;
        tx.execute("DELETE FROM note_groups WHERE id = ?1", [group_id])?;
        tx.commit()?;
        Ok(())
    }

    pub fn reorder_note_groups(&mut self, group_ids: &[String]) -> AppResult<Vec<NoteGroupDto>> {
        let tx = self.connection.transaction()?;
        let mut stmt = tx.prepare(
            "SELECT id FROM note_groups ORDER BY sort_order ASC, created_at ASC",
        )?;
        let existing_ids = stmt
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        drop(stmt);

        let mut ordered = Vec::with_capacity(existing_ids.len());
        for id in group_ids {
            if existing_ids.contains(id) && !ordered.contains(id) {
                ordered.push(id.clone());
            }
        }
        for id in existing_ids {
            if !ordered.contains(&id) {
                ordered.push(id);
            }
        }

        let now = now_rfc3339();
        for (idx, id) in ordered.iter().enumerate() {
            tx.execute(
                "UPDATE note_groups SET sort_order = ?1, updated_at = ?2 WHERE id = ?3",
                params![idx as i64, now, id],
            )?;
        }
        tx.commit()?;
        self.list_note_groups()
    }

    // ---- Notes ----

    pub fn list_notes(&self, deleted_only: bool) -> AppResult<Vec<NoteDto>> {
        let sql = if deleted_only {
            "SELECT id, title, content, tag_id, group_id, pinned, linked_date, deleted_at, created_at, updated_at
             FROM notes WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC"
        } else {
            "SELECT id, title, content, tag_id, group_id, pinned, linked_date, deleted_at, created_at, updated_at
             FROM notes WHERE deleted_at IS NULL ORDER BY pinned DESC, updated_at DESC, created_at DESC"
        };
        let mut stmt = self.connection.prepare(sql)?;
        let rows = stmt
            .query_map([], map_note_row)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn get_note(&self, note_id: &str) -> AppResult<NoteDto> {
        self.connection
            .query_row(
                "SELECT id, title, content, tag_id, group_id, pinned, linked_date, deleted_at, created_at, updated_at
                 FROM notes WHERE id = ?1",
                [note_id],
                map_note_row,
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("找不到指定便签".into()))
    }

    pub fn create_note(&mut self, input: NoteInput) -> AppResult<NoteDto> {
        let id = format!("n-{}", Uuid::new_v4());
        let title = input.title.trim().to_string();
        let tag_id = self.normalize_note_tag_id(&input.tag_id)?;
        let group_id = self.normalize_note_group_id(&input.group_id)?;
        let linked_date = Self::validate_note_linked_date(&input.linked_date)?;
        let now = now_rfc3339();
        self.connection.execute(
            "INSERT INTO notes (id, title, content, tag_id, group_id, pinned, linked_date, deleted_at, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, ?8, ?9)",
            params![
                id,
                title,
                input.content,
                tag_id,
                group_id,
                if input.pinned { 1_i64 } else { 0_i64 },
                linked_date,
                now,
                now
            ],
        )?;
        self.get_note(&id)
    }

    // Called under the same database lock used by MCP. Preserve both versions
    // when an editor's debounce overlaps another writer.
    pub fn save_note_draft(&mut self, note_id: &str, expected_updated_at: &str, mut input: NoteInput) -> AppResult<NoteDto> {
        let current = self.get_note(note_id)?;
        if current.updated_at != expected_updated_at || current.deleted_at.is_some() {
            input.title = format!("{}（冲突副本）", input.title.trim());
            return self.create_note(input);
        }
        self.update_note(note_id, input)
    }

    pub fn update_note(&mut self, note_id: &str, input: NoteInput) -> AppResult<NoteDto> {
        let existing = self.get_note(note_id)?;
        if existing.deleted_at.is_some() {
            return Err(AppError::Domain("回收站中的便签无法直接编辑，请先恢复".into()));
        }
        let title = input.title.trim().to_string();
        let tag_id = self.normalize_note_tag_id(&input.tag_id)?;
        let group_id = self.normalize_note_group_id(&input.group_id)?;
        let linked_date = Self::validate_note_linked_date(&input.linked_date)?;
        let now = now_rfc3339();
        self.connection.execute(
            "UPDATE notes
             SET title = ?1, content = ?2, tag_id = ?3, group_id = ?4, pinned = ?5, linked_date = ?6, updated_at = ?7
             WHERE id = ?8 AND deleted_at IS NULL",
            params![
                title,
                input.content,
                tag_id,
                group_id,
                if input.pinned { 1_i64 } else { 0_i64 },
                linked_date,
                now,
                note_id
            ],
        )?;
        self.get_note(note_id)
    }

    pub fn append_note(&mut self, note_id: &str, content: &str) -> AppResult<NoteDto> {
        if content.trim().is_empty() {
            return Err(AppError::Domain("请输入要追加的内容".into()));
        }
        // Append to the stored text, never replace it with a stale window snapshot.
        let changed = self.connection.execute(
            "UPDATE notes SET content = CASE WHEN content = '' THEN ?1
             ELSE content || char(10, 10) || ?1 END, updated_at = ?2
             WHERE id = ?3 AND deleted_at IS NULL",
            params![content, now_rfc3339(), note_id],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound("找不到可追加的便签".into()));
        }
        self.get_note(note_id)
    }

    pub fn move_note_to_group(&mut self, note_id: &str, raw_group_id: &str) -> AppResult<NoteDto> {
        let existing = self.get_note(note_id)?;
        if existing.deleted_at.is_some() {
            return Err(AppError::Domain("回收站中的便签无法移动分组，请先恢复".into()));
        }
        let trimmed = raw_group_id.trim();
        let group_id = if trimmed.is_empty() {
            String::new()
        } else {
            let exists: bool = self.connection.query_row(
                "SELECT EXISTS(SELECT 1 FROM note_groups WHERE id = ?1)",
                [trimmed],
                |r| r.get(0),
            )?;
            if !exists {
                return Err(AppError::NotFound("找不到指定笔记分组".into()));
            }
            trimmed.to_string()
        };
        if existing.group_id == group_id {
            return Ok(existing);
        }
        let now = now_rfc3339();
        self.connection.execute(
            "UPDATE notes SET group_id = ?1, updated_at = ?2 WHERE id = ?3 AND deleted_at IS NULL",
            params![group_id, now, note_id],
        )?;
        self.get_note(note_id)
    }

    pub fn soft_delete_note(&mut self, note_id: &str) -> AppResult<NoteDto> {
        let now = now_rfc3339();
        let changed = self.connection.execute(
            "UPDATE notes SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2 AND deleted_at IS NULL",
            params![now, note_id],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound("找不到指定便签".into()));
        }
        self.get_note(note_id)
    }

    pub fn restore_note(&mut self, note_id: &str) -> AppResult<NoteDto> {
        let now = now_rfc3339();
        let changed = self.connection.execute(
            "UPDATE notes SET deleted_at = NULL, updated_at = ?1 WHERE id = ?2 AND deleted_at IS NOT NULL",
            params![now, note_id],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound("回收站中找不到该便签".into()));
        }
        self.get_note(note_id)
    }

    pub fn purge_note(&mut self, note_id: &str) -> AppResult<()> {
        let changed = self.connection.execute(
            "DELETE FROM notes WHERE id = ?1 AND deleted_at IS NOT NULL",
            [note_id],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound("回收站中找不到该便签".into()));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notes_crud_pin_ordering_tag_cleanup_and_trash_lifecycle() {
        let mut db = Database::in_memory().unwrap();

        let first = db
            .create_note(NoteInput {
                title: "普通便签".into(),
                content: "第一条内容".into(),
                tag_id: "work".into(),
                group_id: "".into(),
                pinned: false,
                linked_date: "2026-12-22".into(),
            })
            .unwrap();
        assert_eq!(first.tag_id, "work");
        assert_eq!(first.group_id, "");
        assert_eq!(first.linked_date, "2026-12-22");
        assert!(!first.pinned);

        let second = db
            .create_note(NoteInput {
                title: "".into(),
                content: "置顶随手记".into(),
                tag_id: "unknown-tag".into(),
                group_id: "unknown-group".into(),
                pinned: true,
                linked_date: "".into(),
            })
            .unwrap();
        assert_eq!(second.tag_id, "");
        assert_eq!(second.group_id, "");
        assert!(second.pinned);

        let active = db.list_notes(false).unwrap();
        assert_eq!(active.len(), 2);
        assert_eq!(active[0].id, second.id);
        assert_eq!(active[1].id, first.id);

        assert!(db
            .update_note(
                &first.id,
                NoteInput {
                    title: "普通便签".into(),
                    content: "更新".into(),
                    tag_id: "work".into(),
                    group_id: "".into(),
                    pinned: false,
                    linked_date: "2026-13-45".into(),
                },
            )
            .is_err());

        db.delete_tag("work").unwrap();
        assert_eq!(db.get_note(&first.id).unwrap().tag_id, "");

        db.soft_delete_note(&first.id).unwrap();
        assert_eq!(db.list_notes(false).unwrap().len(), 1);
        assert_eq!(db.list_notes(true).unwrap().len(), 1);
        assert!(db
            .update_note(
                &first.id,
                NoteInput {
                    title: "不应成功".into(),
                    content: "".into(),
                    tag_id: "".into(),
                    group_id: "".into(),
                    pinned: false,
                    linked_date: "".into(),
                },
            )
            .is_err());

        db.restore_note(&first.id).unwrap();
        assert_eq!(db.list_notes(false).unwrap().len(), 2);
        assert_eq!(db.list_notes(true).unwrap().len(), 0);

        db.soft_delete_note(&first.id).unwrap();
        let purged = db.empty_trash(super::super::TrashKind::Note).unwrap();
        assert_eq!(purged, 1);
        assert!(db.get_note(&first.id).is_err());
    }

    #[test]
    fn stale_draft_cannot_replace_an_external_append() {
        let mut db = Database::in_memory().unwrap();
        let draft = |text: &str| NoteInput {
            title: "记录".into(), content: text.into(), group_id: String::new(),
            tag_id: String::new(), pinned: false, linked_date: String::new(),
        };
        let note = db.create_note(draft("初稿")).unwrap();
        let saved = db.save_note_draft(&note.id, &note.updated_at, draft("编辑")).unwrap();
        assert_eq!(saved.id, note.id);
        let external = db.append_note(&note.id, "MCP").unwrap();
        let copy = db.save_note_draft(&note.id, &saved.updated_at, draft("本地")).unwrap();
        assert_ne!(copy.id, note.id);
        assert_eq!(copy.content, "本地");
        assert_eq!(db.get_note(&note.id).unwrap(), external);
        assert_eq!(db.list_notes(false).unwrap().len(), 2);
    }

    #[test]
    fn append_note_preserves_text_and_metadata_and_rejects_deleted_notes() {
        let mut db = Database::in_memory().unwrap();
        let group = db.create_note_group("记录").unwrap();
        let note = db.create_note(NoteInput {
            title: "原题".into(), content: String::new(), group_id: group.id.clone(),
            tag_id: String::new(), pinned: true, linked_date: "2026-12-23".into(),
        }).unwrap();
        assert_eq!(db.append_note(&note.id, "第一行  ").unwrap().content, "第一行  ");
        let updated = db.append_note(&note.id, "第二行\n第三行").unwrap();
        assert_eq!(updated.content, "第一行  \n\n第二行\n第三行");
        assert_eq!(updated.title, note.title);
        assert_eq!(updated.group_id, group.id);
        assert_eq!(updated.linked_date, note.linked_date);
        assert!(updated.pinned);
        assert!(db.append_note(&note.id, " ").is_err());
        db.soft_delete_note(&note.id).unwrap();
        assert!(db.append_note(&note.id, "不可写入").is_err());
        assert_eq!(db.get_note(&note.id).unwrap().content, updated.content);
    }

    #[test]
    fn note_groups_crud_reorder_move_and_delete_ungroups_notes() {
        let mut db = Database::in_memory().unwrap();

        let g1 = db.create_note_group("工作笔记").unwrap();
        let g2 = db.create_note_group("灵感收集").unwrap();
        let g3 = db.create_note_group("阅读摘录").unwrap();
        assert_eq!(g1.sort_order, 0);
        assert_eq!(g2.sort_order, 1);
        assert_eq!(g3.sort_order, 2);

        // Reject empty and duplicate names
        assert!(db.create_note_group("   ").is_err());
        assert!(db.create_note_group("工作笔记").is_err());

        // Rename
        let g2_renamed = db.update_note_group(&g2.id, "产品灵感").unwrap();
        assert_eq!(g2_renamed.name, "产品灵感");
        assert!(db.update_note_group(&g2.id, "工作笔记").is_err());

        // Reorder
        let reordered = db
            .reorder_note_groups(&[g3.id.clone(), g1.id.clone(), g2.id.clone()])
            .unwrap();
        assert_eq!(
            reordered.iter().map(|g| g.id.as_str()).collect::<Vec<_>>(),
            vec![g3.id.as_str(), g1.id.as_str(), g2.id.as_str()]
        );
        assert_eq!(reordered[0].sort_order, 0);
        assert_eq!(reordered[1].sort_order, 1);
        assert_eq!(reordered[2].sort_order, 2);

        // Create note in group & move between groups
        let note = db
            .create_note(NoteInput {
                title: "接口设计".into(),
                content: "正文".into(),
                tag_id: "".into(),
                group_id: g1.id.clone(),
                pinned: false,
                linked_date: "".into(),
            })
            .unwrap();
        assert_eq!(note.group_id, g1.id);

        let moved = db.move_note_to_group(&note.id, &g3.id).unwrap();
        assert_eq!(moved.group_id, g3.id);
        assert!(db.move_note_to_group(&note.id, "missing-group").is_err());

        // Deleting a group leaves its notes intact as ungrouped
        db.delete_note_group(&g3.id).unwrap();
        assert_eq!(db.get_note(&note.id).unwrap().group_id, "");
        assert_eq!(db.list_note_groups().unwrap().len(), 2);

        // Move back to g1 then ungroup explicitly
        let moved_again = db.move_note_to_group(&note.id, &g1.id).unwrap();
        assert_eq!(moved_again.group_id, g1.id);
        let ungrouped = db.move_note_to_group(&note.id, "").unwrap();
        assert_eq!(ungrouped.group_id, "");
    }
}
