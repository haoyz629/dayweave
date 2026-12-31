#![recursion_limit = "256"]

mod app_update;
mod database;
use database::backup::sync as cloud;
mod desktop_notifications;
mod domain;
mod error;
mod floating_window;
mod holiday_calendar;
mod legacy;
mod mcp;
mod pomodoro;
mod pomodoro_sound;
mod pomodoro_window;

#[cfg(test)]
mod logo_test;

use std::{
    fs,
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};

use database::{
    Database, DraftDto, DraftInput, NoteDto, NoteGroupDto, NoteInput, PostponeRecurringOccurrenceInput,
    PostponeRecurringResultDto, RecurringOccurrenceDto, RecurringOccurrenceStateInput,
    RecurringRuleDto, RecurringRuleInput, RescheduleRecurringOccurrenceInput,
    RescheduleRecurringResultDto, SubtaskSchedule, TagDto, TaskBlockNotificationDto, TaskDto,
    TaskInput, TaskScheduleChange, UndoPostponeRecurringOccurrenceInput, UndoRestartTaskInput,
    TrashKind, WorkspaceSnapshotDto,
};
use floating_window::FloatingStateDto;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, State, Window, WindowEvent,
};
use tauri_plugin_autostart::ManagerExt as AutostartExt;
use tauri_plugin_opener::OpenerExt;

pub(crate) const DISABLE_CONTEXT_MENU_SCRIPT: &str =
    "window.addEventListener('contextmenu', function (e) { e.preventDefault(); }, true);";

pub(crate) struct AppState {
    pub(crate) database: Arc<Mutex<Database>>,
}

fn with_database<T>(
    state: &State<'_, AppState>,
    operation: impl FnOnce(&mut Database) -> crate::error::AppResult<T>,
) -> Result<T, String> {
    let mut database = state
        .database
        .lock()
        .map_err(|_| "数据库锁不可用，请重试".to_string())?;
    operation(&mut database).map_err(|error| error.to_string())
}

fn with_database_emit<T>(
    app: &AppHandle,
    state: &State<'_, AppState>,
    operation: impl FnOnce(&mut Database) -> crate::error::AppResult<T>,
) -> Result<T, String> {
    let result = with_database(state, operation)?;
    let _ = app.emit("workspace-updated", ());
    Ok(result)
}

// ---- Holiday Calendar ----

#[tauri::command]
fn get_holiday_calendar(state: State<'_, AppState>) -> Result<holiday_calendar::Snapshot, String> {
    with_database(&state, |database| Ok(database.get_holiday_calendar()))
}

fn run_holiday_check(
    app: &AppHandle,
    years: Vec<i32>,
    force: bool,
) -> Result<holiday_calendar::Snapshot, String> {
    let state = app.state::<AppState>();
    let (job, snapshot) = {
        let mut database = state
            .database
            .lock()
            .map_err(|_| "数据库锁不可用".to_string())?;
        let job = database
            .begin_holiday_update(years, force)
            .map_err(|error| error.to_string())?;
        (job, database.get_holiday_calendar())
    };
    let Some(job) = job else {
        return Ok(snapshot);
    };
    let _ = app.emit("holiday-calendar-updated", &snapshot);
    let result = job.download();
    let snapshot = {
        let mut database = state
            .database
            .lock()
            .map_err(|_| "数据库锁不可用".to_string())?;
        database.finish_holiday_update(result)
    };
    let _ = app.emit("holiday-calendar-updated", &snapshot);
    Ok(snapshot)
}

#[tauri::command]
async fn check_holiday_updates(
    app: AppHandle,
    years: Vec<i32>,
    force: bool,
) -> Result<holiday_calendar::Snapshot, String> {
    tauri::async_runtime::spawn_blocking(move || run_holiday_check(&app, years, force))
        .await
        .map_err(|error| error.to_string())?
}

fn launch_holiday_worker(app: AppHandle) {
    thread::spawn(move || loop {
        let _ = run_holiday_check(&app, Vec::new(), false);
        thread::sleep(Duration::from_secs(3600));
    });
}

// ---- Workspace Snapshot ----

#[tauri::command]
fn get_workspace_snapshot(state: State<'_, AppState>) -> Result<WorkspaceSnapshotDto, String> {
    with_database(&state, |db| db.get_workspace_snapshot())
}

// ---- Tags ----

#[tauri::command]
fn create_tag(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    color: String,
    parent_id: Option<String>,
) -> Result<TagDto, String> {
    with_database_emit(&app, &state, |db| {
        db.create_tag(&name, &color, parent_id.as_deref())
    })
}

#[tauri::command]
fn create_tag_pair(
    app: AppHandle,
    state: State<'_, AppState>,
    parent_name: String,
    name: String,
    color: String,
) -> Result<(TagDto, TagDto), String> {
    with_database_emit(&app, &state, |db| db.create_tag_pair(&parent_name, &name, &color))
}

#[tauri::command]
fn update_tag(
    app: AppHandle,
    state: State<'_, AppState>,
    tag_id: String,
    name: String,
    color: String,
    parent_id: Option<String>,
) -> Result<TagDto, String> {
    with_database_emit(&app, &state, |db| {
        db.update_tag(&tag_id, &name, &color, parent_id.as_deref())
    })
}

#[tauri::command]
fn delete_tag(app: AppHandle, state: State<'_, AppState>, tag_id: String) -> Result<(), String> {
    with_database_emit(&app, &state, |db| db.delete_tag(&tag_id))
}

// ---- Tasks ----

#[tauri::command]
fn create_task(
    app: AppHandle,
    state: State<'_, AppState>,
    input: TaskInput,
    from_draft_id: Option<String>,
) -> Result<TaskDto, String> {
    with_database_emit(&app, &state, |db| {
        db.create_task(input, from_draft_id.as_deref())
    })
}

#[tauri::command]
fn update_task(
    app: AppHandle,
    state: State<'_, AppState>,
    task_id: String,
    input: TaskInput,
) -> Result<TaskDto, String> {
    with_database_emit(&app, &state, |db| db.update_task(&task_id, input))
}

#[tauri::command]
fn update_task_schedules(
    app: AppHandle,
    state: State<'_, AppState>,
    changes: Vec<TaskScheduleChange>,
) -> Result<Vec<TaskDto>, String> {
    with_database_emit(&app, &state, |db| db.update_task_schedules(changes))
}

#[tauri::command]
fn set_subtask_done(
    app: AppHandle,
    state: State<'_, AppState>,
    task_id: String,
    subtask_id: String,
    done: bool,
) -> Result<TaskDto, String> {
    with_database_emit(&app, &state, |db| db.set_subtask_done(&task_id, &subtask_id, done))
}

#[tauri::command]
fn set_subtask_schedule(
    app: AppHandle,
    state: State<'_, AppState>,
    task_id: String,
    subtask_id: String,
    schedule: Option<SubtaskSchedule>,
) -> Result<TaskDto, String> {
    with_database_emit(&app, &state, |db| db.set_subtask_schedule(&task_id, &subtask_id, schedule))
}

#[tauri::command]
fn cancel_task(
    app: AppHandle,
    state: State<'_, AppState>,
    pomo: State<'_, pomodoro::PomodoroRuntime>,
    task_id: String,
) -> Result<TaskDto, String> {
    if pomo.is_task_actively_bound(&task_id) {
        return Err("该任务正在番茄专注中，请先结束或解绑当前专注后再取消".into());
    }
    with_database_emit(&app, &state, |db| db.cancel_task(&task_id))
}

#[tauri::command]
fn undo_cancel_task(
    app: AppHandle,
    state: State<'_, AppState>,
    task_id: String,
    expected_updated_at: Option<String>,
) -> Result<TaskDto, String> {
    with_database_emit(&app, &state, |db| {
        db.undo_cancel_task(&task_id, expected_updated_at.as_deref())
    })
}

#[tauri::command]
fn restart_task(
    app: AppHandle,
    state: State<'_, AppState>,
    task_id: String,
) -> Result<TaskDto, String> {
    with_database_emit(&app, &state, |db| db.restart_task(&task_id))
}

#[tauri::command]
fn undo_restart_task(
    app: AppHandle,
    state: State<'_, AppState>,
    pomo: State<'_, pomodoro::PomodoroRuntime>,
    input: UndoRestartTaskInput,
) -> Result<TaskDto, String> {
    if pomo.is_task_actively_bound(&input.task_id) {
        return Err("该任务正在番茄专注中，暂无法撤销重启".into());
    }
    with_database_emit(&app, &state, |db| db.undo_restart_task(input))
}

#[tauri::command]
fn soft_delete_task(
    app: AppHandle,
    state: State<'_, AppState>,
    task_id: String,
) -> Result<TaskDto, String> {
    with_database_emit(&app, &state, |db| db.soft_delete_task(&task_id))
}

#[tauri::command]
fn restore_task(
    app: AppHandle,
    state: State<'_, AppState>,
    task_id: String,
) -> Result<TaskDto, String> {
    with_database_emit(&app, &state, |db| db.restore_task(&task_id))
}

#[tauri::command]
fn purge_task(app: AppHandle, state: State<'_, AppState>, task_id: String) -> Result<(), String> {
    with_database_emit(&app, &state, |db| db.purge_task(&task_id))
}

#[tauri::command]
fn empty_trash(app: AppHandle, state: State<'_, AppState>, kind: TrashKind) -> Result<usize, String> {
    with_database_emit(&app, &state, |db| db.empty_trash(kind))
}

// ---- Drafts ----

#[tauri::command]
fn upsert_draft(
    app: AppHandle,
    state: State<'_, AppState>,
    input: DraftInput,
) -> Result<DraftDto, String> {
    with_database_emit(&app, &state, |db| db.upsert_draft(input))
}

#[tauri::command]
fn delete_draft(
    app: AppHandle,
    state: State<'_, AppState>,
    draft_id: String,
) -> Result<(), String> {
    with_database_emit(&app, &state, |db| db.delete_draft(&draft_id))
}

// ---- Note Groups ----

#[tauri::command]
fn create_note_group(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
) -> Result<NoteGroupDto, String> {
    with_database_emit(&app, &state, |db| db.create_note_group(&name))
}

#[tauri::command]
fn update_note_group(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
    name: String,
) -> Result<NoteGroupDto, String> {
    with_database_emit(&app, &state, |db| db.update_note_group(&group_id, &name))
}

#[tauri::command]
fn delete_note_group(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
) -> Result<(), String> {
    with_database_emit(&app, &state, |db| db.delete_note_group(&group_id))
}

#[tauri::command]
fn reorder_note_groups(
    app: AppHandle,
    state: State<'_, AppState>,
    group_ids: Vec<String>,
) -> Result<Vec<NoteGroupDto>, String> {
    with_database_emit(&app, &state, |db| db.reorder_note_groups(&group_ids))
}

// ---- Notes ----

#[tauri::command]
fn create_note(
    app: AppHandle,
    state: State<'_, AppState>,
    input: NoteInput,
) -> Result<NoteDto, String> {
    with_database_emit(&app, &state, |db| db.create_note(input))
}

#[tauri::command]
fn append_note(
    app: AppHandle,
    state: State<'_, AppState>,
    note_id: String,
    content: String,
) -> Result<NoteDto, String> {
    with_database_emit(&app, &state, |db| db.append_note(&note_id, &content))
}

#[tauri::command]
fn update_note(
    app: AppHandle,
    state: State<'_, AppState>,
    note_id: String,
    input: NoteInput,
    expected_updated_at: String,
) -> Result<NoteDto, String> {
    with_database_emit(&app, &state, |db| db.save_note_draft(&note_id, &expected_updated_at, input))
}

#[tauri::command]
fn move_note_to_group(
    app: AppHandle,
    state: State<'_, AppState>,
    note_id: String,
    group_id: String,
) -> Result<NoteDto, String> {
    with_database_emit(&app, &state, |db| db.move_note_to_group(&note_id, &group_id))
}

#[tauri::command]
fn soft_delete_note(
    app: AppHandle,
    state: State<'_, AppState>,
    note_id: String,
) -> Result<NoteDto, String> {
    with_database_emit(&app, &state, |db| db.soft_delete_note(&note_id))
}

#[tauri::command]
fn restore_note(
    app: AppHandle,
    state: State<'_, AppState>,
    note_id: String,
) -> Result<NoteDto, String> {
    with_database_emit(&app, &state, |db| db.restore_note(&note_id))
}

#[tauri::command]
fn purge_note(
    app: AppHandle,
    state: State<'_, AppState>,
    note_id: String,
) -> Result<(), String> {
    with_database_emit(&app, &state, |db| db.purge_note(&note_id))
}

#[tauri::command]
fn open_external_url(app: AppHandle, url: String) -> Result<(), String> {
    let clean = url.trim();
    let lower = clean.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://"))
        || clean.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err("仅支持打开 http:// 或 https:// 链接".into());
    }
    app.opener()
        .open_url(clean, None::<&str>)
        .map_err(|error| format!("无法打开外部链接：{error}"))
}

// ---- Recurring Rules & Occurrences ----

#[tauri::command]
fn create_recurring_rule(
    app: AppHandle,
    state: State<'_, AppState>,
    input: RecurringRuleInput,
) -> Result<RecurringRuleDto, String> {
    with_database_emit(&app, &state, |db| db.create_recurring_rule(input))
}

#[tauri::command]
fn update_recurring_rule(
    app: AppHandle,
    state: State<'_, AppState>,
    rule_id: String,
    input: RecurringRuleInput,
) -> Result<RecurringRuleDto, String> {
    with_database_emit(&app, &state, |db| db.update_recurring_rule(&rule_id, input))
}

#[tauri::command]
fn toggle_recurring_rule(
    app: AppHandle,
    state: State<'_, AppState>,
    rule_id: String,
    active: bool,
) -> Result<RecurringRuleDto, String> {
    with_database_emit(&app, &state, |db| db.toggle_recurring_rule(&rule_id, active))
}

#[tauri::command]
fn archive_recurring_rule(
    app: AppHandle,
    state: State<'_, AppState>,
    rule_id: String,
) -> Result<RecurringRuleDto, String> {
    with_database_emit(&app, &state, |db| db.archive_recurring_rule(&rule_id))
}

#[tauri::command]
fn restore_recurring_rule(
    app: AppHandle,
    state: State<'_, AppState>,
    rule_id: String,
) -> Result<RecurringRuleDto, String> {
    with_database_emit(&app, &state, |db| db.restore_recurring_rule(&rule_id))
}

#[tauri::command]
fn delete_recurring_rule(
    app: AppHandle,
    state: State<'_, AppState>,
    rule_id: String,
) -> Result<(), String> {
    with_database_emit(&app, &state, |db| db.delete_recurring_rule(&rule_id))
}

#[tauri::command]
fn list_recurring_occurrences_range(
    state: State<'_, AppState>,
    from_date: String,
    to_date: String,
) -> Result<Vec<RecurringOccurrenceDto>, String> {
    with_database(&state, |db| {
        db.list_recurring_occurrences_range(&from_date, &to_date)
    })
}

#[tauri::command]
fn set_recurring_occurrence_state(
    app: AppHandle,
    state: State<'_, AppState>,
    input: RecurringOccurrenceStateInput,
) -> Result<RecurringOccurrenceDto, String> {
    with_database_emit(&app, &state, |db| db.set_recurring_occurrence_state(input))
}

#[tauri::command]
fn set_recurring_occurrence_subtask_done(
    app: AppHandle,
    state: State<'_, AppState>,
    rule_id: String,
    occurrence_date: String,
    subtask_id: String,
    done: bool,
) -> Result<RecurringOccurrenceDto, String> {
    with_database_emit(&app, &state, |db| {
        db.set_recurring_occurrence_subtask_done(&rule_id, &occurrence_date, &subtask_id, done)
    })
}

#[tauri::command]
fn reschedule_recurring_occurrence(
    app: AppHandle,
    state: State<'_, AppState>,
    input: RescheduleRecurringOccurrenceInput,
) -> Result<RescheduleRecurringResultDto, String> {
    with_database_emit(&app, &state, |db| db.reschedule_recurring_occurrence(input))
}

#[tauri::command]
fn postpone_recurring_occurrence(
    app: AppHandle,
    state: State<'_, AppState>,
    input: PostponeRecurringOccurrenceInput,
) -> Result<PostponeRecurringResultDto, String> {
    let result = with_database(&state, |db| db.postpone_recurring_occurrence(input))?;
    if result.status == "postponed" {
        let _ = app.emit("workspace-updated", ());
    }
    Ok(result)
}

#[tauri::command]
fn undo_postpone_recurring_occurrence(
    app: AppHandle,
    state: State<'_, AppState>,
    input: UndoPostponeRecurringOccurrenceInput,
) -> Result<RecurringOccurrenceDto, String> {
    with_database_emit(&app, &state, |db| db.undo_postpone_recurring_occurrence(input))
}

// ---- Local MCP Server ----

fn require_mcp_window(label: &str) -> Result<(), String> {
    if label != "main" {
        return Err("仅主窗口可以管理 MCP 服务".into());
    }
    Ok(())
}

fn require_shared_setting(key: &str) -> Result<(), String> {
    if key.starts_with("mcp.") {
        return Err("请通过 MCP 设置管理本地服务".into());
    }
    Ok(())
}

#[test]
fn only_main_can_manage_private_settings() {
    assert!(require_mcp_window("main").is_ok());
    assert!(require_mcp_window("floating").is_err());
    assert!(require_mcp_window("pomodoro").is_err());
    assert!(require_shared_setting("mcp.token").is_err());
    assert!(require_shared_setting("ui.theme_mode").is_ok());
}

#[tauri::command]
async fn get_mcp_status(
    window: tauri::WebviewWindow,
    mcp: State<'_, mcp::McpRuntime>,
) -> Result<mcp::config::McpStatusDto, String> {
    require_mcp_window(window.label())?;
    Ok(mcp.status().await)
}

#[tauri::command]
async fn set_mcp_enabled(
    window: tauri::WebviewWindow,
    app: AppHandle,
    mcp: State<'_, mcp::McpRuntime>,
    enabled: bool,
) -> Result<mcp::config::McpStatusDto, String> {
    require_mcp_window(window.label())?;
    let backend = mcp::McpBackend::from_app(&app)?;
    mcp.set_enabled(backend, enabled).await
}

#[tauri::command]
async fn set_mcp_port(
    window: tauri::WebviewWindow,
    app: AppHandle,
    mcp: State<'_, mcp::McpRuntime>,
    port: u16,
) -> Result<mcp::config::McpStatusDto, String> {
    require_mcp_window(window.label())?;
    let backend = mcp::McpBackend::from_app(&app)?;
    mcp.set_port(backend, port).await
}

#[tauri::command]
async fn regenerate_mcp_token(
    window: tauri::WebviewWindow,
    app: AppHandle,
    mcp: State<'_, mcp::McpRuntime>,
) -> Result<mcp::config::McpStatusDto, String> {
    require_mcp_window(window.label())?;
    let backend = mcp::McpBackend::from_app(&app)?;
    mcp.regenerate_token(backend).await
}

// ---- UI Settings & Desktop ----

#[tauri::command]
fn get_ui_setting(state: State<'_, AppState>, key: String) -> Result<Option<String>, String> {
    require_shared_setting(&key)?;
    with_database(&state, |db| db.get_ui_setting(&key))
}

#[tauri::command]
fn set_ui_setting(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
    value: String,
) -> Result<(), String> {
    require_shared_setting(&key)?;
    with_database_emit(&app, &state, |db| db.set_ui_setting(&key, &value))?;
    #[cfg(target_os = "macos")]
    if key == "ui.theme_style" {
        floating_window::sync_native_backdrop_if_open(&app);
    }
    Ok(())
}

#[tauri::command]
fn sync_main_window_theme(app: AppHandle, resolved_theme: String) -> Result<(), String> {
    floating_window::sync_main_window_theme(&app, &resolved_theme);
    Ok(())
}

// ---- Desktop Floating Window ----

#[tauri::command]
fn get_floating_state(app: AppHandle) -> Result<FloatingStateDto, String> {
    Ok(floating_window::read_state(&app))
}

#[tauri::command]
async fn set_floating_visible(app: AppHandle, visible: bool) -> Result<FloatingStateDto, String> {
    tauri::async_runtime::spawn_blocking(move || floating_window::set_visible(&app, visible))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn toggle_floating_window(app: AppHandle) -> Result<FloatingStateDto, String> {
    tauri::async_runtime::spawn_blocking(move || floating_window::toggle_visible(&app))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn set_floating_view(app: AppHandle, view: String) -> Result<FloatingStateDto, String> {
    tauri::async_runtime::spawn_blocking(move || floating_window::set_view(&app, &view))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn set_floating_capsule_quick_open(app: AppHandle, open: bool, menu: Option<bool>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || floating_window::set_capsule_quick_open(&app, open, menu.unwrap_or(false)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn set_floating_notes_open(app: AppHandle, open: bool) -> Result<FloatingStateDto, String> {
    tauri::async_runtime::spawn_blocking(move || floating_window::set_notes_open(&app, open))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn animate_floating_notes_wing(
    app: AppHandle,
    phase: String,
    open: bool,
) -> Result<FloatingStateDto, String> {
    tauri::async_runtime::spawn_blocking(move || {
        floating_window::animate_notes_wing(&app, &phase, open)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn set_floating_layer(app: AppHandle, layer: String) -> Result<FloatingStateDto, String> {
    tauri::async_runtime::spawn_blocking(move || floating_window::set_layer(&app, &layer))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn set_floating_locked(app: AppHandle, locked: bool) -> Result<FloatingStateDto, String> {
    floating_window::set_locked(&app, locked)
}

#[tauri::command]
async fn set_floating_edge_snap(app: AppHandle, enabled: bool) -> Result<FloatingStateDto, String> {
    tauri::async_runtime::spawn_blocking(move || floating_window::set_edge_snap(&app, enabled))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn set_floating_dock_hold(app: AppHandle, hold: bool, seq: Option<u64>) -> Result<(), String> {
    floating_window::set_dock_hold(&app, hold, seq.unwrap_or(0))
}

#[tauri::command]
async fn expand_floating_dock(app: AppHandle) -> Result<FloatingStateDto, String> {
    tauri::async_runtime::spawn_blocking(move || floating_window::expand_dock(&app))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn undock_floating_window(app: AppHandle) -> Result<FloatingStateDto, String> {
    tauri::async_runtime::spawn_blocking(move || floating_window::undock(&app))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn set_floating_appearance(
    app: AppHandle,
    opacity: u8,
    hover_clarify: bool,
) -> Result<FloatingStateDto, String> {
    floating_window::set_appearance(&app, opacity, hover_clarify)
}

#[tauri::command]
fn set_floating_theme(app: AppHandle, theme: String) -> Result<FloatingStateDto, String> {
    floating_window::set_theme(&app, &theme)
}

#[tauri::command]
fn set_floating_launch_on_start(
    app: AppHandle,
    enabled: bool,
) -> Result<FloatingStateDto, String> {
    floating_window::set_launch_on_start(&app, enabled)
}

#[tauri::command]
async fn check_floating_shortcut(app: AppHandle, shortcut: String) -> Result<&'static str, String> {
    tauri::async_runtime::spawn_blocking(move || floating_window::check_shortcut(&app, &shortcut))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn set_floating_shortcut(app: AppHandle, shortcut: String) -> Result<FloatingStateDto, String> {
    tauri::async_runtime::spawn_blocking(move || floating_window::set_shortcut(&app, &shortcut))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn reset_floating_position(app: AppHandle) -> Result<FloatingStateDto, String> {
    tauri::async_runtime::spawn_blocking(move || floating_window::reset_position(&app))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn open_main_window_focus(
    app: AppHandle,
    date: Option<String>,
    task_id: Option<String>,
    calendar_view: Option<String>,
    module: Option<String>,
    note_id: Option<String>,
) -> Result<(), String> {
    floating_window::open_main_with_focus(&app, date, task_id, calendar_view, module, note_id);
    Ok(())
}

#[tauri::command]
fn begin_floating_drag(app: AppHandle) -> Result<(), String> {
    floating_window::begin_drag(&app)
}

#[tauri::command]
fn update_floating_drag(app: AppHandle) -> Result<String, String> {
    floating_window::update_drag(&app)
}

#[tauri::command]
fn end_floating_drag(app: AppHandle) -> Result<(), String> {
    floating_window::end_drag(&app)
}

#[tauri::command]
fn begin_floating_resize(app: AppHandle, edge: Option<String>) -> Result<(), String> {
    floating_window::begin_resize(&app, edge.as_deref().unwrap_or("bottom"))
}

#[tauri::command]
fn update_floating_resize(app: AppHandle) -> Result<(), String> {
    floating_window::update_resize(&app)
}

#[tauri::command]
fn end_floating_resize(app: AppHandle) -> Result<(), String> {
    floating_window::end_resize(&app)
}

const KEY_DESKTOP_AUTOSTART: &str = "ui.desktop.autostart";
#[cfg(windows)]
const WINDOWS_RUN_SUBKEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
#[cfg(windows)]
const INSTALLER_REG_SUBKEY: &str = r"Software\今序\dayweave";
#[cfg(windows)]
const INSTALLER_AUTOSTART_VALUE: &str = "AutostartPreference";

fn is_cargo_target_executable(exe_path: &std::path::Path) -> bool {
    let Some(profile_dir) = exe_path.parent() else {
        return false;
    };
    let Some(profile_name) = profile_dir.file_name().and_then(|name| name.to_str()) else {
        return false;
    };
    if !profile_name.eq_ignore_ascii_case("debug") && !profile_name.eq_ignore_ascii_case("release") {
        return false;
    }
    let Some(parent) = profile_dir.parent() else {
        return false;
    };
    let candidates = [Some(parent), parent.parent()];
    candidates.into_iter().flatten().any(|dir| {
        dir.join("CACHEDIR.TAG").is_file()
            || (dir
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.eq_ignore_ascii_case("target"))
                && dir.parent().is_some_and(|root| root.join("Cargo.toml").is_file()))
    })
}

#[cfg(any(windows, test))]
fn format_windows_run_command(exe_path: &std::path::Path) -> String {
    format!("\"{}\"", exe_path.display())
}

#[cfg(any(windows, test))]
fn parse_windows_run_exe_path(raw: &str) -> Option<&str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix('"') {
        let end = rest.find('"')?;
        let inner = rest[..end].trim();
        return (!inner.is_empty()).then_some(inner);
    }
    let lower = trimmed.to_ascii_lowercase();
    if let Some(idx) = lower.find(".exe") {
        let end = idx + 4;
        if end == trimmed.len() || trimmed.as_bytes()[end].is_ascii_whitespace() {
            return Some(&trimmed[..end]);
        }
    }
    Some(trimmed.split_whitespace().next().unwrap_or(trimmed))
}

#[cfg(any(windows, test))]
fn should_update_autostart_command(current_value: &str, expected_exe: &std::path::Path) -> bool {
    let expected = expected_exe.to_string_lossy();
    let trimmed = current_value.trim();
    let is_quoted = trimmed.starts_with('"');
    let Some(existing_exe) = parse_windows_run_exe_path(current_value) else {
        return true;
    };
    !existing_exe.eq_ignore_ascii_case(expected.as_ref())
        || (!is_quoted && expected.contains(' '))
}

#[cfg(windows)]
fn read_windows_autostart_command() -> Option<String> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let key = RegKey::predef(HKEY_CURRENT_USER).open_subkey(WINDOWS_RUN_SUBKEY).ok()?;
    key.get_value::<String, _>(legacy::AUTOSTART_NAME).ok()
}

#[cfg(windows)]
fn write_windows_autostart_command(exe_path: &std::path::Path) -> std::io::Result<()> {
    use winreg::{
        enums::{HKEY_CURRENT_USER, KEY_SET_VALUE},
        RegKey,
    };
    let key = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(WINDOWS_RUN_SUBKEY, KEY_SET_VALUE)?;
    key.set_value(legacy::AUTOSTART_NAME, &format_windows_run_command(exe_path))
}

#[cfg(any(windows, test))]
fn is_startup_approved_disabled(bytes: &[u8]) -> bool {
    bytes.first().is_some_and(|byte| (byte & 1) != 0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AutostartStartupAction {
    NoOp,
    PersistToDb(bool),
    EnableAndPersist,
}

fn decide_autostart_on_startup(
    db_pref: Option<bool>,
    installer_pref: Option<bool>,
    reg_enabled: Option<bool>,
    task_manager_disabled: Option<bool>,
) -> AutostartStartupAction {
    use AutostartStartupAction::*;
    match (reg_enabled, task_manager_disabled) {
        (Some(true), Some(false)) if db_pref != Some(true) => PersistToDb(true),
        (Some(false), Some(false)) if installer_pref == Some(false) => {
            if db_pref == Some(false) { NoOp } else { PersistToDb(false) }
        }
        (Some(false), Some(false)) if db_pref == Some(true) || installer_pref == Some(true) => {
            EnableAndPersist
        }
        _ => NoOp,
    }
}

#[cfg(windows)]
fn read_installer_autostart_pref() -> Option<bool> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let key = RegKey::predef(HKEY_CURRENT_USER).open_subkey(INSTALLER_REG_SUBKEY).ok()?;
    match key.get_value::<String, _>(INSTALLER_AUTOSTART_VALUE).ok()?.as_str() {
        "1" => Some(true),
        "0" => Some(false),
        _ => None,
    }
}

#[cfg(not(windows))]
fn read_installer_autostart_pref() -> Option<bool> { None }

#[cfg(windows)]
fn write_installer_autostart_pref(enabled: bool) {
    use winreg::{enums::{HKEY_CURRENT_USER, KEY_SET_VALUE}, RegKey};
    if let Ok(key) = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(INSTALLER_REG_SUBKEY, KEY_SET_VALUE)
    {
        let _ = key.set_value(INSTALLER_AUTOSTART_VALUE, &if enabled { "1" } else { "0" });
    }
}

#[cfg(not(windows))]
fn write_installer_autostart_pref(_enabled: bool) {}

#[cfg(windows)]
fn read_task_manager_autostart_disabled() -> Option<bool> {
    use std::io::ErrorKind::NotFound;
    use winreg::{enums::{HKEY_CURRENT_USER, REG_BINARY}, RegKey};
    let key = match RegKey::predef(HKEY_CURRENT_USER).open_subkey(
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run",
    ) {
        Ok(key) => key,
        Err(error) if error.kind() == NotFound => return Some(false),
        Err(_) => return None,
    };
    match key.get_raw_value(legacy::AUTOSTART_NAME) {
        Ok(raw) if raw.vtype == REG_BINARY && !raw.bytes.is_empty() => {
            Some(is_startup_approved_disabled(&raw.bytes))
        }
        Err(error) if error.kind() == NotFound => Some(false),
        _ => None,
    }
}

#[cfg(not(windows))]
fn read_task_manager_autostart_disabled() -> Option<bool> { Some(false) }

fn persist_autostart_pref(app: &AppHandle, enabled: bool) {
    if let Some(state) = app.try_state::<AppState>() {
        if let Ok(mut db) = state.database.lock() {
            let _ = db.set_ui_setting(KEY_DESKTOP_AUTOSTART, if enabled { "true" } else { "false" });
        }
    }
    write_installer_autostart_pref(enabled);
}

#[cfg(target_os = "macos")]
fn macos_launch_agent_plist_path() -> Option<std::path::PathBuf> {
    let home = std::env::var_os("HOME")?;
    Some(
        std::path::PathBuf::from(home)
            .join("Library")
            .join("LaunchAgents")
            .join("com.dayweave.desktop.plist"),
    )
}

#[cfg(any(target_os = "macos", test))]
fn macos_launch_agent_needs_repair(plist_content: &str, expected_exe: &std::path::Path) -> bool {
    let expected = expected_exe.to_string_lossy();
    !plist_content.contains(expected.as_ref())
}

fn reconcile_autostart_on_startup(app: &AppHandle) {
    let current_exe = std::env::current_exe().ok();
    if current_exe.as_deref().is_some_and(is_cargo_target_executable) {
        return;
    }
    let db_pref = app.try_state::<AppState>().and_then(|state| {
        match state.database.lock().ok()?.get_ui_setting(KEY_DESKTOP_AUTOSTART).ok()?.as_deref() {
            Some("true") => Some(true),
            Some("false") => Some(false),
            _ => None,
        }
    });
    let launch = app.autolaunch();
    let reg_enabled = launch.is_enabled().ok();
    let task_manager_disabled = read_task_manager_autostart_disabled();
    match decide_autostart_on_startup(
        db_pref,
        read_installer_autostart_pref(),
        reg_enabled,
        task_manager_disabled,
    ) {
        AutostartStartupAction::NoOp => {}
        AutostartStartupAction::PersistToDb(enabled) => persist_autostart_pref(app, enabled),
        AutostartStartupAction::EnableAndPersist => {
            if launch.enable().is_ok() && launch.is_enabled().unwrap_or(false) {
                #[cfg(windows)]
                if let Some(exe) = current_exe.as_deref() {
                    let _ = write_windows_autostart_command(exe);
                }
                persist_autostart_pref(app, true);
            }
        }
    }
    #[cfg(windows)]
    if reg_enabled == Some(true) && task_manager_disabled == Some(false) {
        if let (Some(exe), Some(existing)) =
            (current_exe.as_deref(), read_windows_autostart_command())
        {
            if should_update_autostart_command(&existing, exe) {
                let _ = write_windows_autostart_command(exe);
            }
        }
    }
    #[cfg(target_os = "macos")]
    if reg_enabled == Some(true) {
        if let (Some(exe), Some(plist_path)) = (
            current_exe.as_deref().and_then(|p| p.canonicalize().ok()),
            macos_launch_agent_plist_path(),
        ) {
            if let Ok(content) = fs::read_to_string(&plist_path) {
                if macos_launch_agent_needs_repair(&content, &exe) {
                    let _ = launch.disable();
                    let _ = launch.enable();
                }
            }
        }
    }
}

#[tauri::command]
fn get_autostart_enabled(app: AppHandle) -> Result<bool, String> {
    let registered = app.autolaunch().is_enabled().map_err(|error| error.to_string())?;
    Ok(registered && !read_task_manager_autostart_disabled().unwrap_or(false))
}

#[tauri::command]
fn set_autostart_enabled(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let current_exe = std::env::current_exe().ok();
    if current_exe.as_deref().is_some_and(is_cargo_target_executable) {
        return Err("开发构建目录中的程序不能修改开机自启，请从已安装版本中设置".into());
    }
    if enabled {
        #[cfg(windows)]
        match read_task_manager_autostart_disabled() {
            Some(false) => {}
            Some(true) => return Err("已在 Windows 系统启动项中禁用，请在「系统设置 → 应用 → 启动」或任务管理器中重新启用".into()),
            None => return Err("无法读取 Windows 系统启动项状态，请在系统设置中检查后重试".into()),
        }
        app.autolaunch().enable().map_err(|error| error.to_string())?;
        #[cfg(windows)]
        if let Some(exe) = current_exe.as_deref() {
            write_windows_autostart_command(exe).map_err(|error| error.to_string())?;
        }
    } else {
        app.autolaunch().disable().map_err(|error| error.to_string())?;
    }
    let actual = get_autostart_enabled(app.clone())?;
    persist_autostart_pref(&app, actual);
    Ok(actual)
}

#[tauri::command]
async fn get_notification_status(
    app: AppHandle,
) -> Result<desktop_notifications::SystemNotificationStatus, String> {
    desktop_notifications::get_status(&app).await
}

#[tauri::command]
async fn request_notification_permission(
    app: AppHandle,
) -> Result<desktop_notifications::SystemNotificationStatus, String> {
    desktop_notifications::request_permission(&app).await
}

#[tauri::command]
fn open_notification_settings(app: AppHandle) -> Result<(), String> {
    desktop_notifications::open_settings(&app)
}

#[tauri::command]
async fn send_test_notification(app: AppHandle) -> Result<(), String> {
    desktop_notifications::show_verified(
        &app,
        "提醒已准备好",
        "之后的任务提醒会显示在这里。",
    )
    .await
}

#[tauri::command]
fn set_app_window_title(window: tauri::WebviewWindow, title: String) -> Result<(), String> {
    window.set_title(&title).map_err(|error| error.to_string())
}

// ---- Window, Tray & Reminder Worker ----

fn single_instance_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri_plugin_single_instance::init(|app, _args, _cwd| show_main_window(app))
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    floating_window::activate_app(app);
}

fn toggle_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let visible = window.is_visible().unwrap_or(false);
        let minimized = window.is_minimized().unwrap_or(false);
        if visible && !minimized {
            let _ = window.hide();
        } else {
            show_main_window(app);
        }
    }
}

#[cfg(any(test, all(not(windows), not(target_os = "macos"))))]
fn app_logo(mode: &str) -> Result<tauri::image::Image<'static>, String> {
    if !matches!(mode, "light" | "dark") {
        return Err("不支持的明暗模式".into());
    }
    let rgba: &'static [u8] = include_bytes!("../icons/logo-light.rgba");
    Ok(tauri::image::Image::new(rgba, 128, 128))
}

#[cfg(any(test, not(target_os = "macos")))]
fn tray_logo() -> tauri::image::Image<'static> {
    tauri::image::Image::new(include_bytes!("../icons/tray.rgba"), 32, 32)
}

#[cfg(any(test, target_os = "macos"))]
fn tray_logo_macos() -> tauri::image::Image<'static> {
    tauri::image::Image::new(include_bytes!("../icons/tray-macos.rgba"), 44, 44)
}

#[cfg(windows)]
fn apply_windows_window_icons(hwnd: isize) {
    use windows_sys::Win32::{
        Foundation::HWND,
        System::LibraryLoader::GetModuleHandleW,
        UI::WindowsAndMessaging::{
            GetSystemMetrics, LoadImageW, SendMessageW, ICON_BIG, ICON_SMALL, IMAGE_ICON,
            LR_SHARED, SM_CXSMICON, SM_CYSMICON, WM_SETICON,
        },
    };

    const TAURI_EXE_ICON_ID: usize = 32512;
    const TASKBAR_ICON_SIZE: i32 = 128;

    unsafe {
        let hmodule = GetModuleHandleW(std::ptr::null());
        if hmodule.is_null() {
            return;
        }
        let icon_id = TAURI_EXE_ICON_ID as *const u16;

        let small_w = GetSystemMetrics(SM_CXSMICON).max(16);
        let small_h = GetSystemMetrics(SM_CYSMICON).max(16);
        let small_icon = LoadImageW(hmodule, icon_id, IMAGE_ICON, small_w, small_h, LR_SHARED);
        if !small_icon.is_null() {
            SendMessageW(
                hwnd as HWND,
                WM_SETICON,
                ICON_SMALL as usize,
                small_icon as isize,
            );
        }

        let big_icon = LoadImageW(
            hmodule,
            icon_id,
            IMAGE_ICON,
            TASKBAR_ICON_SIZE,
            TASKBAR_ICON_SIZE,
            LR_SHARED,
        );
        if !big_icon.is_null() {
            SendMessageW(
                hwnd as HWND,
                WM_SETICON,
                ICON_BIG as usize,
                big_icon as isize,
            );
        }
    }
}

fn initialize_app_logo(app: AppHandle) -> Result<(), String> {
    // On Windows, Tauri's default_window_icon reads icon.ico entry[0] (16x16) for ICON_SMALL and
    // leaves ICON_BIG unset, causing Taskbar to upscale 16x16 into a blurry icon. Load native
    // 32-bit PNG frames directly from the embedded multi-size icon.ico resource (32512) for both
    // ICON_SMALL (Task Manager / small UI) and ICON_BIG (Taskbar / Alt+Tab).
    #[cfg(windows)]
    {
        if let Some(window) = app.get_webview_window("main") {
            let hwnd = window.hwnd().map_err(|error| error.to_string())?.0 as isize;
            apply_windows_window_icons(hwnd);
        }
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        let icon = app_logo("light")?;
        if let Some(window) = app.get_webview_window("main") {
            window
                .set_icon(icon)
                .map_err(|error| error.to_string())?;
        }
    }
    #[cfg(target_os = "macos")]
    {
        let _ = app;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn setup_macos_app_menu(app: &mut tauri::App) -> tauri::Result<()> {
    use tauri::menu::Submenu;

    let open_settings = MenuItem::with_id(
        app,
        "macos_open_settings",
        "偏好设置…",
        true,
        Some("CmdOrCtrl+,"),
    )?;
    let app_submenu = Submenu::with_items(
        app,
        "今序 · Dayweave",
        true,
        &[
            &PredefinedMenuItem::about(app, Some("关于今序 · Dayweave"), None)?,
            &PredefinedMenuItem::separator(app)?,
            &open_settings,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, Some("隐藏今序"))?,
            &PredefinedMenuItem::hide_others(app, Some("隐藏其他"))?,
            &PredefinedMenuItem::show_all(app, Some("全部显示"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, Some("退出今序"))?,
        ],
    )?;

    let edit_submenu = Submenu::with_items(
        app,
        "编辑",
        true,
        &[
            &PredefinedMenuItem::undo(app, Some("撤销"))?,
            &PredefinedMenuItem::redo(app, Some("重做"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, Some("剪切"))?,
            &PredefinedMenuItem::copy(app, Some("复制"))?,
            &PredefinedMenuItem::paste(app, Some("粘贴"))?,
            &PredefinedMenuItem::select_all(app, Some("全选"))?,
        ],
    )?;

    let window_submenu = Submenu::with_items(
        app,
        "窗口",
        true,
        &[
            &PredefinedMenuItem::minimize(app, Some("最小化"))?,
            &PredefinedMenuItem::fullscreen(app, Some("切换全屏"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, Some("关闭窗口"))?,
        ],
    )?;

    let menu = Menu::with_items(app, &[&app_submenu, &edit_submenu, &window_submenu])?;
    app.set_menu(menu)?;
    Ok(())
}

struct TrayPomodoroMenu {
    primary: MenuItem<tauri::Wry>,
    skip: MenuItem<tauri::Wry>,
    reset: MenuItem<tauri::Wry>,
    last: Mutex<Option<pomodoro::TrayPomodoroLabels>>,
}

pub(crate) fn sync_tray_pomodoro_menu(app: &AppHandle, state: &pomodoro::PomodoroStateDto) {
    apply_tray_pomodoro_labels(app, state.tray_labels());
}

fn apply_tray_pomodoro_labels(app: &AppHandle, next: pomodoro::TrayPomodoroLabels) {
    let Some(menu) = app.try_state::<TrayPomodoroMenu>() else {
        return;
    };
    let prev = match menu.last.lock() {
        Ok(mut guard) => {
            if guard.as_ref() == Some(&next) {
                return;
            }
            guard.replace(next.clone())
        }
        Err(_) => return,
    };
    if prev.as_ref().map(|p| p.primary_text.as_str()) != Some(next.primary_text.as_str()) {
        let _ = menu.primary.set_text(&next.primary_text);
    }
    if prev.as_ref().map(|p| p.skip_text.as_str()) != Some(next.skip_text.as_str()) {
        let _ = menu.skip.set_text(&next.skip_text);
    }
    if prev.as_ref().map(|p| p.reset_text.as_str()) != Some(next.reset_text.as_str()) {
        let _ = menu.reset.set_text(&next.reset_text);
    }
    if prev.as_ref().map(|p| p.reset_enabled) != Some(next.reset_enabled) {
        let _ = menu.reset.set_enabled(next.reset_enabled);
    }
    if prev.as_ref().map(|p| p.tooltip.as_str()) != Some(next.tooltip.as_str()) {
        if let Some(tray) = app.tray_by_id("main-tray") {
            let _ = tray.set_tooltip(Some(next.tooltip.as_str()));
        }
    }
}

fn setup_tray(app: &mut tauri::App) -> tauri::Result<()> {
    let initial = pomodoro::current_tray_labels(app.handle());
    let primary_text = initial
        .as_ref()
        .map(|l| l.primary_text.as_str())
        .unwrap_or("开始专注 (25:00)");
    let skip_text = initial
        .as_ref()
        .map(|l| l.skip_text.as_str())
        .unwrap_or("跳过专注，切到休息");
    let reset_text = initial
        .as_ref()
        .map(|l| l.reset_text.as_str())
        .unwrap_or("重置专注");
    let reset_enabled = initial.as_ref().map(|l| l.reset_enabled).unwrap_or(false);
    let initial_tooltip = initial
        .as_ref()
        .map(|l| l.tooltip.clone())
        .unwrap_or_else(|| "今序 · Dayweave".to_string());

    let toggle_main = MenuItem::with_id(app, "main_toggle", "显示 / 隐藏主窗口", true, None::<&str>)?;
    let toggle_floating = MenuItem::with_id(app, "floating_toggle", "显示 / 隐藏桌面浮窗", true, None::<&str>)?;
    let toggle_pomodoro = MenuItem::with_id(app, "pomodoro_toggle", "显示 / 隐藏番茄浮窗", true, None::<&str>)?;
    let sep_pomo = PredefinedMenuItem::separator(app)?;
    let pomo_primary = MenuItem::with_id(app, "pomodoro_primary", primary_text, true, None::<&str>)?;
    let pomo_skip = MenuItem::with_id(app, "pomodoro_skip", skip_text, true, None::<&str>)?;
    let pomo_reset = MenuItem::with_id(app, "pomodoro_reset", reset_text, reset_enabled, None::<&str>)?;
    let sep_quit = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &toggle_main,
            &toggle_floating,
            &toggle_pomodoro,
            &sep_pomo,
            &pomo_primary,
            &pomo_skip,
            &pomo_reset,
            &sep_quit,
            &quit,
        ],
    )?;
    app.manage(TrayPomodoroMenu {
        primary: pomo_primary,
        skip: pomo_skip,
        reset: pomo_reset,
        last: Mutex::new(initial),
    });
    #[cfg(target_os = "macos")]
    let tray_icon_img = tray_logo_macos();
    #[cfg(not(target_os = "macos"))]
    let tray_icon_img = tray_logo();

    let builder = TrayIconBuilder::with_id("main-tray")
        .icon(tray_icon_img)
        .menu(&menu)
        .tooltip(initial_tooltip)
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(|app, event| match event.id.as_ref() {
            "main_toggle" => toggle_main_window(app),
            "floating_toggle" => {
                let app_clone = app.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    let _ = floating_window::toggle_visible(&app_clone);
                });
            }
            "pomodoro_toggle" => {
                let app_clone = app.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    let _ = pomodoro_window::toggle_window(&app_clone);
                });
            }
            "pomodoro_primary" => {
                let app_clone = app.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    let _ = pomodoro::tray_primary_action(&app_clone);
                });
            }
            "pomodoro_skip" => {
                let app_clone = app.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    let _ = pomodoro::tray_skip_action(&app_clone);
                });
            }
            "pomodoro_reset" => {
                let app_clone = app.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    let _ = pomodoro::tray_reset_action(&app_clone);
                });
            }
            "quit" => app.exit(0),
            _ => {}
        });
    #[cfg(target_os = "macos")]
    let builder = builder.icon_as_template(true);
    #[cfg(not(target_os = "macos"))]
    let builder = builder.on_tray_icon_event(|tray, event| {
        if let tauri::tray::TrayIconEvent::Click {
            button: tauri::tray::MouseButton::Left,
            button_state: tauri::tray::MouseButtonState::Up,
            ..
        } = event
        {
            show_main_window(tray.app_handle());
        }
    });
    builder.build(app)?;
    Ok(())
}

fn reminders_enabled_for_settings(enabled_raw: Option<&str>, task_lead: i64) -> bool {
    let enabled = enabled_raw.map(|value| value != "false").unwrap_or(true);
    enabled && task_lead > 0
}

// Reservations stay in SQLite to exclude duplicate claims. Only definite
// submission failures are retried, on the next two worker ticks.
struct ReminderDelivery {
    block: TaskBlockNotificationDto,
    snoozed: bool,
    retries: u8,
    expires: std::time::Instant,
}

impl ReminderDelivery {
    fn new(block: TaskBlockNotificationDto, snoozed: bool) -> Self {
        Self { block, snoozed, retries: 0, expires: std::time::Instant::now() + Duration::from_secs(60) }
    }

    fn deliver(mut self, send: impl FnOnce(&TaskBlockNotificationDto, bool) -> Result<(), String>) -> Option<Self> {
        let error = send(&self.block, self.snoozed).err()?;
        eprintln!("任务提醒发送失败：{error}");
        self.retries += 1;
        (self.retries <= 2).then_some(self)
    }
}

fn launch_reminder_worker(app: AppHandle) {
    thread::spawn(move || {
        let mut pending: Vec<ReminderDelivery> = Vec::new();
        loop {
            let state = app.state::<AppState>();
            let foreground_only = state.database.lock().ok()
                .and_then(|db| db.get_ui_setting("ui.reminder.foreground_only").ok().flatten())
                .as_deref() == Some("true");
            let can_notify = !foreground_only || app.webview_windows().values().any(|window| window.is_focused().unwrap_or(false));
            if let Ok(mut database) = state.database.lock() {
                let enabled = database.get_ui_setting("ui.reminder.enabled").ok().flatten();
                let lead = database.get_ui_setting("ui.reminder.task_lead").ok().flatten()
                    .and_then(|value| value.parse::<i64>().ok()).unwrap_or(5);
                if can_notify && reminders_enabled_for_settings(enabled.as_deref(), lead) {
                    let now = chrono::Utc::now();
                    pending.retain(|item| std::time::Instant::now() < item.expires
                        && database.reminder_retry_is_current(&item.block, item.snoozed, lead, now.timestamp()).unwrap_or(false));
                    pending.extend(database.claim_due_task_block_notifications(lead).unwrap_or_default()
                        .into_iter().map(|block| ReminderDelivery::new(block, false)));
                    pending.extend(database.claim_due_task_block_reminder_snoozes(&now.to_rfc3339()).unwrap_or_default()
                        .into_iter().map(|item| ReminderDelivery::new(item.reminder, true)));
                } else {
                    pending.clear();
                }
            } else {
                pending.clear();
            }
            // Release the database before acquiring the timer or waiting for the OS.
            pending = pending.into_iter()
                .filter_map(|item| item.deliver(|block, snoozed| show_task_reminder(&app, block, snoozed)))
                .collect();
            thread::sleep(Duration::from_secs(15));
        }
    });
}

fn show_task_reminder(app: &AppHandle, block: &TaskBlockNotificationDto, is_snoozed: bool) -> Result<(), String> {
    if app.state::<pomodoro::PomodoroRuntime>().mutes(&block.task_id, &block.block_id) {
        return Ok(());
    }
    if let Some(message) = &block.sync_notice {
        return desktop_notifications::show(app, &format!("{} · 时间待确认", block.task_title), message, Some(block.clone()), is_snoozed);
    }
    match desktop_notifications::task_reminder(
        &block.block_id,
        &block.task_id,
        &block.task_title,
        block.task_notes.as_deref(),
        block.task_priority.as_deref(),
        &block.task_tags,
        &block.starts_at,
        &block.ends_at,
        &block.event_at,
        block.is_end,
        chrono::Utc::now(),
    ) {
        Ok((title, body, _)) => desktop_notifications::show(app, &title, &body, Some(block.clone()), is_snoozed),
        Err(error) => {
            eprintln!("任务提醒无效：{error}");
            Ok(())
        }
    }
}

#[test]
fn reminder_delivery_retries_only_failures_and_stops_after_three_attempts() {
    let block = TaskBlockNotificationDto {
        block_id: "task".into(), task_id: "task".into(), task_title: "test".into(),
        task_notes: None, task_priority: None, task_tags: vec![], starts_at: String::new(),
        ends_at: String::new(), event_at: String::new(), is_end: false, schedule_revision: None, sync_notice: None,
    };
    for snoozed in [true, false] {
        let fail = |_: &TaskBlockNotificationDto, _: bool| Err("temporary".into());
        let retry = ReminderDelivery::new(block.clone(), snoozed).deliver(fail).unwrap();
        assert!(retry.deliver(|_, delayed| { assert_eq!(delayed, snoozed); Ok(()) }).is_none());
        let last = ReminderDelivery::new(block.clone(), snoozed).deliver(fail).unwrap().deliver(fail).unwrap();
        assert!(last.deliver(fail).is_none());
    }
}

pub(crate) fn snooze_task_block_reminder(
    app: &AppHandle,
    reminder: TaskBlockNotificationDto,
) -> Result<(), String> {
    let state = app
        .try_state::<AppState>()
        .ok_or_else(|| "提醒数据库尚未就绪".to_string())?;
    let mut database = state
        .database
        .lock()
        .map_err(|_| "提醒数据库暂不可用".to_string())?;
    if !database
        .snooze_task_block_reminder(&reminder, &chrono::Utc::now().to_rfc3339())
        .map_err(|error| error.to_string())?
    {
        return Err("这条提醒已经延后过".into());
    }
    Ok(())
}

pub(crate) fn complete_task_block_reminder(
    app: &AppHandle,
    reminder: &TaskBlockNotificationDto,
) -> Result<bool, String> {
    let state = app
        .try_state::<AppState>()
        .ok_or_else(|| "提醒数据库尚未就绪".to_string())?;
    let mut database = state
        .database
        .lock()
        .map_err(|_| "提醒数据库暂不可用".to_string())?;
    let completed = database
        .complete_task_block_reminder(reminder)
        .map_err(|error| error.to_string())?;
    if completed {
        let _ = app.emit("workspace-updated", ());
    }
    Ok(completed)
}

fn sanitize_export_filename(raw: &str) -> String {
    let base = raw
        .rsplit(|c| c == '/' || c == '\\')
        .next()
        .unwrap_or("")
        .trim();
    let mut cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '-'
            } else {
                c
            }
        })
        .collect();
    cleaned = cleaned.trim().trim_matches('.').to_string();
    if cleaned.is_empty() {
        return "dayweave-export.md".to_string();
    }
    let lower = cleaned.to_ascii_lowercase();
    if lower.ends_with(".md") || lower.ends_with(".txt") {
        cleaned
    } else {
        format!("{cleaned}.md")
    }
}

fn resolve_unique_export_path(dir: &std::path::Path, filename: &str) -> std::path::PathBuf {
    let candidate = dir.join(filename);
    if !candidate.exists() {
        return candidate;
    }
    let path = std::path::Path::new(filename);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("dayweave-export");
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("md");
    for idx in 2..=999 {
        let next = dir.join(format!("{stem} ({idx}).{ext}"));
        if !next.exists() {
            return next;
        }
    }
    dir.join(format!("{stem}-{}.{ext}", chrono::Utc::now().timestamp()))
}

#[derive(Debug, PartialEq, Eq)]
enum RevealTarget {
    Item(std::path::PathBuf),
    Dir(std::path::PathBuf),
}

fn resolve_reveal_target(raw_path: &str) -> Result<RevealTarget, String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err("文件路径为空".to_string());
    }
    let path = std::path::PathBuf::from(trimmed);
    if path.is_file() {
        return Ok(RevealTarget::Item(path));
    }
    if path.is_dir() {
        return Ok(RevealTarget::Dir(path));
    }
    if let Some(parent) = path.parent().filter(|p| p.is_dir()) {
        return Ok(RevealTarget::Dir(parent.to_path_buf()));
    }
    Err("导出文件或所在文件夹不存在".to_string())
}

#[tauri::command]
fn reveal_exported_file(app: AppHandle, path: String) -> Result<(), String> {
    match resolve_reveal_target(&path)? {
        RevealTarget::Item(file_path) => app
            .opener()
            .reveal_item_in_dir(&file_path)
            .map_err(|error| format!("无法打开所在文件夹：{error}")),
        RevealTarget::Dir(dir_path) => app
            .opener()
            .open_path(dir_path.to_string_lossy().to_string(), None::<&str>)
            .map_err(|error| format!("无法打开所在文件夹：{error}")),
    }
}

#[tauri::command]
fn export_text_to_downloads(
    app: AppHandle,
    filename: String,
    content: String,
) -> Result<String, String> {
    let target_dir = app
        .path()
        .download_dir()
        .or_else(|_| app.path().document_dir())
        .or_else(|_| app.path().desktop_dir())
        .map_err(|error| format!("无法定位下载目录：{error}"))?;
    fs::create_dir_all(&target_dir).map_err(|error| format!("无法创建导出目录：{error}"))?;
    let safe_name = sanitize_export_filename(&filename);
    let target_path = resolve_unique_export_path(&target_dir, &safe_name);
    fs::write(&target_path, content.as_bytes()).map_err(|error| format!("导出文件写入失败：{error}"))?;
    Ok(target_path.to_string_lossy().to_string())
}

const MAIN_WINDOW_DEFAULT_WIDTH: f64 = 1280.0;
const MAIN_WINDOW_DEFAULT_HEIGHT: f64 = 800.0;
const MAIN_WINDOW_MIN_WIDTH: f64 = 960.0;
const MAIN_WINDOW_MIN_HEIGHT: f64 = 640.0;

static MAIN_DPI_CLAMP_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static POMODORO_DPI_SYNC_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Compute a work-area-safe physical `(x, y, w, h)` and effective logical `(min_w, min_h)` so the
/// main window never overflows smaller or higher-DPI displays (e.g. 1920x1080 @ 150%/175%).
fn fit_main_window_to_work_area(
    desired_w_log: f64,
    desired_h_log: f64,
    min_w_log: f64,
    min_h_log: f64,
    scale: f64,
    work_rect: (i32, i32, i32, i32),
) -> ((i32, i32, i32, i32), (f64, f64)) {
    let s = scale.max(0.5);
    let work_w = (work_rect.2 - work_rect.0).max(1);
    let work_h = (work_rect.3 - work_rect.1).max(1);
    let work_w_log = work_w as f64 / s;
    let work_h_log = work_h as f64 / s;

    let fit_w_log = if desired_w_log > work_w_log {
        (work_w_log - 24.0).max(work_w_log * 0.92).min(work_w_log)
    } else {
        desired_w_log
    };
    let fit_h_log = if desired_h_log > work_h_log {
        (work_h_log - 24.0).max(work_h_log * 0.92).min(work_h_log)
    } else {
        desired_h_log
    };
    let eff_min_w = min_w_log.min(fit_w_log).max(320.0_f64.min(work_w_log));
    let eff_min_h = min_h_log.min(fit_h_log).max(240.0_f64.min(work_h_log));

    let w_phys = (fit_w_log * s).round().clamp(1.0, work_w as f64) as i32;
    let h_phys = (fit_h_log * s).round().clamp(1.0, work_h as f64) as i32;
    let x = work_rect.0 + ((work_w - w_phys).max(0)) / 2;
    let y = work_rect.1 + ((work_h - h_phys).max(0)) / 2;
    ((x, y, w_phys, h_phys), (eff_min_w, eff_min_h))
}

/// Pure decision after the main window settles on a monitor following a DPI change:
/// always refreshes effective logical `(min_w, min_h)` for the settled `(work_rect, scale)`,
/// and additionally returns a clamped physical rect only when the non-maximized window overflows.
fn resolve_main_window_settled_action(
    pos_x: i32,
    pos_y: i32,
    cur_w: i32,
    cur_h: i32,
    scale: f64,
    work_rect: (i32, i32, i32, i32),
    maximized: bool,
) -> ((f64, f64), Option<(i32, i32, i32, i32)>) {
    let cur_scale = scale.max(0.5);
    let (_, (base_min_w, base_min_h)) = fit_main_window_to_work_area(
        MAIN_WINDOW_DEFAULT_WIDTH,
        MAIN_WINDOW_DEFAULT_HEIGHT,
        MAIN_WINDOW_MIN_WIDTH,
        MAIN_WINDOW_MIN_HEIGHT,
        cur_scale,
        work_rect,
    );
    let work_w = (work_rect.2 - work_rect.0).max(1);
    let work_h = (work_rect.3 - work_rect.1).max(1);
    if maximized || (cur_w <= work_w && cur_h <= work_h) {
        return ((base_min_w, base_min_h), None);
    }
    let ((_, _, fit_w, fit_h), (clamp_min_w, clamp_min_h)) = fit_main_window_to_work_area(
        cur_w as f64 / cur_scale,
        cur_h as f64 / cur_scale,
        MAIN_WINDOW_MIN_WIDTH,
        MAIN_WINDOW_MIN_HEIGHT,
        cur_scale,
        work_rect,
    );
    let next_w = cur_w.min(fit_w);
    let next_h = cur_h.min(fit_h);
    let next_x = pos_x.clamp(work_rect.0, (work_rect.2 - next_w).max(work_rect.0));
    let next_y = pos_y.clamp(work_rect.1, (work_rect.3 - next_h).max(work_rect.1));
    (
        (base_min_w.min(clamp_min_w), base_min_h.min(clamp_min_h)),
        Some((next_x, next_y, next_w, next_h)),
    )
}

fn main_window_dpi_target_work_rect(win: &tauri::WebviewWindow) -> Option<(i32, i32, i32, i32)> {
    #[cfg(windows)]
    if floating_window::win_is_primary_mouse_button_down() {
        if let Some((cx, cy)) = floating_window::win_get_cursor_pos() {
            return Some(floating_window::win_monitor_work_rect(cx, cy));
        }
    }
    main_window_work_and_scale(win).map(|(work, _)| work)
}

fn main_window_work_and_scale(win: &tauri::WebviewWindow) -> Option<((i32, i32, i32, i32), f64)> {
    if let (Ok(pos), Ok(size)) = (win.outer_position(), win.outer_size()) {
        let cx = pos.x + (size.width as i32) / 2;
        let cy = pos.y + (size.height as i32) / 2;
        #[cfg(windows)]
        {
            let work = floating_window::win_monitor_work_rect(cx, cy);
            let scale = floating_window::win_monitor_scale_factor(win, cx, cy);
            return Some((work, scale));
        }
        #[cfg(not(windows))]
        {
            let _ = (cx, cy);
        }
    }
    let monitor = win
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| win.primary_monitor().ok().flatten())?;
    let work = monitor.work_area();
    let work_rect = (
        work.position.x,
        work.position.y,
        work.position.x + work.size.width as i32,
        work.position.y + work.size.height as i32,
    );
    let scale = monitor.scale_factor().max(0.5);
    Some((work_rect, scale))
}

fn fit_main_window_on_startup(win: &tauri::WebviewWindow) {
    let Some((work_rect, scale)) = main_window_work_and_scale(win) else {
        return;
    };
    let ((x, y, w_phys, h_phys), (min_w, min_h)) = fit_main_window_to_work_area(
        MAIN_WINDOW_DEFAULT_WIDTH,
        MAIN_WINDOW_DEFAULT_HEIGHT,
        MAIN_WINDOW_MIN_WIDTH,
        MAIN_WINDOW_MIN_HEIGHT,
        scale,
        work_rect,
    );
    let _ = win.set_min_size(Some(tauri::LogicalSize::new(min_w, min_h)));
    let default_w_phys = (MAIN_WINDOW_DEFAULT_WIDTH * scale).round() as i32;
    let default_h_phys = (MAIN_WINDOW_DEFAULT_HEIGHT * scale).round() as i32;
    if w_phys < default_w_phys - 1 || h_phys < default_h_phys - 1 {
        let _ = floating_window::win_set_rect_sync(win, x, y, w_phys, h_phys);
    }
}

fn clamp_main_window_after_dpi_change(app: &AppHandle, new_scale: f64) {
    use std::sync::atomic::Ordering;

    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let my_gen = MAIN_DPI_CLAMP_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let scale = new_scale.max(0.5);
    // During WM_DPICHANGED the window rect may still sit on the source display; use the cursor's
    // monitor while dragging so min_size is relaxed for the destination monitor right away.
    if let Some(work_rect) = main_window_dpi_target_work_rect(&win) {
        let (_, (min_w, min_h)) = fit_main_window_to_work_area(
            MAIN_WINDOW_DEFAULT_WIDTH,
            MAIN_WINDOW_DEFAULT_HEIGHT,
            MAIN_WINDOW_MIN_WIDTH,
            MAIN_WINDOW_MIN_HEIGHT,
            scale,
            work_rect,
        );
        let _ = win.set_min_size(Some(tauri::LogicalSize::new(min_w, min_h)));
    }
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Wait for an active native title-bar drag to release (up to 30s) without ever calling
        // SetWindowPos while the user still holds the mouse button, and drop stale generations.
        let mut still_dragging = false;
        for _ in 0..250 {
            if MAIN_DPI_CLAMP_GEN.load(Ordering::SeqCst) != my_gen {
                return;
            }
            if !floating_window::win_is_primary_mouse_button_down() {
                still_dragging = false;
                break;
            }
            still_dragging = true;
            thread::sleep(Duration::from_millis(120));
        }
        if still_dragging || MAIN_DPI_CLAMP_GEN.load(Ordering::SeqCst) != my_gen {
            return;
        }
        thread::sleep(Duration::from_millis(120));
        if MAIN_DPI_CLAMP_GEN.load(Ordering::SeqCst) != my_gen
            || floating_window::win_is_primary_mouse_button_down()
        {
            return;
        }
        let Some(win) = app_clone.get_webview_window("main") else {
            return;
        };
        if !win.is_visible().unwrap_or(false) {
            return;
        }
        let maximized = win.is_maximized().unwrap_or(false);
        let (Ok(pos), Ok(size), Some((work_rect, cur_scale))) = (
            win.outer_position(),
            win.outer_size(),
            main_window_work_and_scale(&win),
        ) else {
            return;
        };
        let ((min_w, min_h), resize_rect) = resolve_main_window_settled_action(
            pos.x,
            pos.y,
            size.width as i32,
            size.height as i32,
            cur_scale,
            work_rect,
            maximized,
        );
        let _ = win.set_min_size(Some(tauri::LogicalSize::new(min_w, min_h)));
        if let Some((next_x, next_y, next_w, next_h)) = resize_rect {
            let _ = floating_window::win_set_rect_sync(&win, next_x, next_y, next_w, next_h);
        }
    });
}

pub fn run() {
    #[cfg(windows)]
    let autostart_name = legacy::AUTOSTART_NAME;
    #[cfg(not(windows))]
    let autostart_name = "com.dayweave.desktop";

    let app = tauri::Builder::default()
        .plugin(single_instance_plugin())
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .app_name(autostart_name)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|application| {
            let data_dir = application.path().app_data_dir()?;
            legacy::migrate_database(&data_dir)?;
            fs::create_dir_all(&data_dir)?;
            let mut database = Database::open(data_dir.join(legacy::DATABASE_NAME))?;
            let _ = database.purge_expired_trash();
            application.manage(pomodoro::PomodoroRuntime::new(&database)?);
            application.manage(AppState {
                database: Arc::new(Mutex::new(database)),
            });
            application.manage(database::backup::PendingBackup::default());
            application.manage(cloud::Runtime::default());
            application.manage(mcp::McpRuntime::new());
            reconcile_autostart_on_startup(application.handle());
            application.manage(floating_window::FloatingRuntime::new());
            application.manage(pomodoro_window::PomodoroWindowRuntime::new());
            application.manage(app_update::AppUpdateState::default());
            legacy::migrate_local_storage(&application.path().app_local_data_dir()?)?;
            let main_builder = tauri::WebviewWindowBuilder::from_config(
                application,
                &application.config().app.windows[0],
            )?
            .initialization_script(DISABLE_CONTEXT_MENU_SCRIPT);
            #[cfg(target_os = "macos")]
            let main_builder = main_builder
                .decorations(true)
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                .traffic_light_position(tauri::LogicalPosition::new(16.0, 18.0));
            let main_win = main_builder.build()?;
            fit_main_window_on_startup(&main_win);
            #[cfg(target_os = "macos")]
            setup_macos_app_menu(application)?;
            setup_tray(application)?;
            let app_handle = application.handle().clone();
            if let Ok(backend) = mcp::McpBackend::from_app(&app_handle) {
                let mcp_runtime = app_handle.state::<mcp::McpRuntime>();
                let _ = tauri::async_runtime::block_on(mcp_runtime.initialize_from_db(backend));
            }
            floating_window::initialize_main_window_theme(&app_handle);
            initialize_app_logo(app_handle.clone()).map_err(std::io::Error::other)?;
            floating_window::initialize_on_startup(&app_handle);
            #[cfg(any(windows, target_os = "macos"))]
            if let Err(error) = desktop_notifications::initialize(
                &app_handle,
                &application.path().app_local_data_dir()?.join("notifications"),
            ) {
                eprintln!("桌面通知初始化失败：{error}");
            }
            launch_holiday_worker(app_handle.clone());
            pomodoro::launch(app_handle.clone());
            cloud::launch(app_handle.clone());
            launch_reminder_worker(app_handle);
            Ok(())
        })
        .on_menu_event(|app, event| {
            #[cfg(target_os = "macos")]
            if event.id.as_ref() == "macos_open_settings" {
                show_main_window(app);
                let _ = app.emit_to("main", "open-settings", ());
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        })
        .on_window_event(|window: &Window, event: &WindowEvent| {
            if matches!(window.label(), "main" | floating_window::FLOATING_LABEL)
                && matches!(event, WindowEvent::Focused(true))
            {
                if let Some(state) = window.try_state::<cloud::Runtime>() {
                    state.foreground.store(true, std::sync::atomic::Ordering::Release);
                }
            }
            if window.label() == pomodoro_window::POMODORO_LABEL {
                match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        let app_clone = window.app_handle().clone();
                        tauri::async_runtime::spawn_blocking(move || {
                            let _ = pomodoro_window::close_window(&app_clone);
                        });
                    }
                    WindowEvent::ScaleFactorChanged { .. } => {
                        use std::sync::atomic::Ordering;
                        let my_gen = POMODORO_DPI_SYNC_GEN.fetch_add(1, Ordering::SeqCst) + 1;
                        let app_clone = window.app_handle().clone();
                        tauri::async_runtime::spawn_blocking(move || {
                            thread::sleep(Duration::from_millis(90));
                            if POMODORO_DPI_SYNC_GEN.load(Ordering::SeqCst) != my_gen {
                                return;
                            }
                            pomodoro_window::sync_sidebar_avoidance(&app_clone);
                        });
                    }
                    _ => {}
                }
                return;
            }
            if window.label() == floating_window::FLOATING_LABEL {
                match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        let app_clone = window.app_handle().clone();
                        tauri::async_runtime::spawn_blocking(move || {
                            let _ = floating_window::set_visible(&app_clone, false);
                        });
                    }
                    WindowEvent::Moved(pos) => {
                        #[cfg(target_os = "macos")]
                        let pos = pos.to_logical::<i32>(window.scale_factor().unwrap_or(1.0));
                        floating_window::save_window_position_debounced(
                            window.app_handle(),
                            pos.x,
                            pos.y,
                        );
                    }
                    WindowEvent::Focused(false) => {
                        floating_window::restore_desktop_layer_on_blur(window.app_handle());
                        floating_window::ensure_topmost_if_needed(window.app_handle());
                    }
                    _ => {}
                }
                return;
            }
            match event {
                WindowEvent::ScaleFactorChanged { scale_factor, .. } => {
                    clamp_main_window_after_dpi_change(window.app_handle(), *scale_factor);
                }
                WindowEvent::CloseRequested { api, .. } => {
                    let close_to_tray = if let Some(state) = window.app_handle().try_state::<AppState>() {
                        match state.database.lock() {
                            Ok(database) => database
                                .get_ui_setting("ui.desktop.close_to_tray")
                                .ok()
                                .flatten()
                                .map(|value| value != "false")
                                .unwrap_or(true),
                            Err(_) => true,
                        }
                    } else {
                        true
                    };
                    if close_to_tray {
                        api.prevent_close();
                        let _ = window.hide();
                    } else {
                        window.app_handle().exit(0);
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            app_update::get_app_update_info,
            app_update::check_app_update,
            app_update::download_app_update,
            app_update::install_app_update,
            get_holiday_calendar,
            check_holiday_updates,
            get_workspace_snapshot,
            database::backup::export_workspace_backup,
            database::backup::preview_workspace_backup,
            database::backup::cancel_workspace_restore,
            database::backup::restore_workspace_backup,
            cloud::sync_status,
            cloud::sync_refresh_access,
            cloud::sync_preview,
            cloud::sync_confirm,
            cloud::sync_control,
            cloud::sync_resolve,
            cloud::sync_choose_base,
            cloud::sync_choose_safe,
            cloud::sync_save_recovery_key,
            cloud::sync_open_safe,
            create_tag,
            create_tag_pair,
            update_tag,
            delete_tag,
            create_task,
            update_task,
            update_task_schedules,
            set_subtask_done,
            set_subtask_schedule,
            cancel_task,
            undo_cancel_task,
            restart_task,
            undo_restart_task,
            soft_delete_task,
            restore_task,
            purge_task,
            empty_trash,
            upsert_draft,
            delete_draft,
            create_note_group,
            update_note_group,
            delete_note_group,
            reorder_note_groups,
            create_note,
            update_note,
            append_note,
            move_note_to_group,
            soft_delete_note,
            restore_note,
            purge_note,
            open_external_url,
            create_recurring_rule,
            update_recurring_rule,
            toggle_recurring_rule,
            archive_recurring_rule,
            restore_recurring_rule,
            delete_recurring_rule,
            list_recurring_occurrences_range,
            set_recurring_occurrence_state,
            set_recurring_occurrence_subtask_done,
            reschedule_recurring_occurrence,
            postpone_recurring_occurrence,
            undo_postpone_recurring_occurrence,
            get_mcp_status,
            set_mcp_enabled,
            set_mcp_port,
            regenerate_mcp_token,
            get_ui_setting,
            set_ui_setting,
            sync_main_window_theme,
            get_autostart_enabled,
            set_autostart_enabled,
            get_notification_status,
            request_notification_permission,
            open_notification_settings,
            send_test_notification,
            set_app_window_title,
            export_text_to_downloads,
            reveal_exported_file,
            get_floating_state,
            set_floating_visible,
            toggle_floating_window,
            set_floating_view,
            set_floating_capsule_quick_open,
            set_floating_notes_open,
            animate_floating_notes_wing,
            pomodoro::get_pomodoro_state,
            pomodoro::pomodoro_start,
            pomodoro::play_pomodoro_chime,
            pomodoro::pomodoro_pause,
            pomodoro::pomodoro_toggle,
            pomodoro::pomodoro_resume,
            pomodoro::pomodoro_reset,
            pomodoro::pomodoro_skip,
            pomodoro::pomodoro_add_minutes,
            pomodoro::pomodoro_enter_flow,
            pomodoro::pomodoro_finish_flow,
            pomodoro::pomodoro_hold_grace,
            pomodoro::pomodoro_bind_task,
            pomodoro::update_pomodoro_settings,
            pomodoro::list_pomodoro_daily_stats,
            pomodoro::pomodoro_target_stats,
            pomodoro::pomodoro_history,
            pomodoro_window::get_pomodoro_window_state,
            pomodoro_window::open_pomodoro_window,
            pomodoro_window::close_pomodoro_window,
            pomodoro_window::toggle_pomodoro_window,
            pomodoro_window::set_pomodoro_window_mini,
            pomodoro_window::set_pomodoro_dock_collapsed,
            pomodoro_window::set_pomodoro_window_height,
            pomodoro_window::set_pomodoro_window_mini_width,
            pomodoro_window::begin_pomodoro_drag,
            pomodoro_window::update_pomodoro_drag,
            pomodoro_window::end_pomodoro_drag,
            pomodoro_window::begin_pomodoro_mini_resize,
            pomodoro_window::update_pomodoro_mini_resize,
            pomodoro_window::end_pomodoro_mini_resize,
            pomodoro_window::reset_pomodoro_mini_size,
            set_floating_layer,
            set_floating_locked,
            set_floating_edge_snap,
            set_floating_dock_hold,
            expand_floating_dock,
            undock_floating_window,
            set_floating_appearance,
            set_floating_theme,
            set_floating_launch_on_start,
            check_floating_shortcut,
            set_floating_shortcut,
            reset_floating_position,
            open_main_window_focus,
            begin_floating_drag,
            update_floating_drag,
            end_floating_drag,
            begin_floating_resize,
            update_floating_resize,
            end_floating_resize,
        ])
        .build(tauri::generate_context!())
        .expect("启动今序时发生无法恢复的错误");

    app.run(|app_handle, event| match event {
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { .. } => {
            show_main_window(app_handle);
        }
        tauri::RunEvent::Exit => {
            if let Some(mcp_runtime) = app_handle.try_state::<mcp::McpRuntime>() {
                tauri::async_runtime::block_on(mcp_runtime.shutdown());
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod autostart_tests {
    use std::{fs, path::Path};

    use super::{
        decide_autostart_on_startup, format_windows_run_command, is_cargo_target_executable,
        is_startup_approved_disabled, macos_launch_agent_needs_repair, parse_windows_run_exe_path,
        should_update_autostart_command, AutostartStartupAction::*,
    };

    #[test]
    fn macos_launch_agent_detects_moved_app_bundle() {
        let plist = r#"<plist><dict><key>ProgramArguments</key><array><string>/Users/demo/Downloads/Dayweave.app/Contents/MacOS/Dayweave</string></array></dict></plist>"#;
        assert!(!macos_launch_agent_needs_repair(
            plist,
            Path::new("/Users/demo/Downloads/Dayweave.app/Contents/MacOS/Dayweave"),
        ));
        assert!(macos_launch_agent_needs_repair(
            plist,
            Path::new("/Applications/Dayweave.app/Contents/MacOS/Dayweave"),
        ));
    }

    #[test]
    fn startup_approval_flag_distinguishes_enabled_and_disabled() {
        for flag in [0x02, 0x06] {
            assert!(!is_startup_approved_disabled(&[flag, 0, 0, 0]));
        }
        for flag in [0x03, 0x07] {
            assert!(is_startup_approved_disabled(&[flag, 0, 0, 0]));
        }
        assert!(!is_startup_approved_disabled(&[]));
    }

    #[test]
    fn startup_reconciliation_preserves_opt_in_and_respects_system_state() {
        let on = Some(true);
        let off = Some(false);
        for (db, installer, registered, system_disabled, expected) in [
            (None, None, off, off, NoOp),
            (None, on, on, off, PersistToDb(true)),
            (on, None, off, off, EnableAndPersist),
            (None, on, off, off, EnableAndPersist),
            (on, off, off, off, PersistToDb(false)),
            (off, off, off, off, NoOp),
            (on, on, on, off, NoOp),
            (on, on, on, on, NoOp),
            (on, on, off, on, NoOp),
            (on, on, None, off, NoOp),
            (on, on, off, None, NoOp),
        ] {
            assert_eq!(decide_autostart_on_startup(db, installer, registered, system_disabled), expected);
        }
    }

    #[test]
    fn cargo_target_detection_separates_dev_builds_from_installed_binaries() {
        let dir = tempfile::tempdir().expect("temp dir");
        let crate_root = dir.path().join("src-tauri");
        let debug_dir = crate_root.join("target").join("debug");
        let triple_release_dir = crate_root
            .join("target")
            .join("x86_64-pc-windows-msvc")
            .join("release");
        let custom_target_debug = dir.path().join("custom-out").join("debug");
        let install_dir = dir.path().join("Dayweave");
        let install_debug_like = dir.path().join("Apps").join("debug");

        fs::create_dir_all(&debug_dir).unwrap();
        fs::create_dir_all(&triple_release_dir).unwrap();
        fs::create_dir_all(&custom_target_debug).unwrap();
        fs::create_dir_all(&install_dir).unwrap();
        fs::create_dir_all(&install_debug_like).unwrap();
        fs::write(crate_root.join("Cargo.toml"), "[package]\nname = \"dayweave\"\n").unwrap();
        fs::write(dir.path().join("custom-out").join("CACHEDIR.TAG"), "Signature").unwrap();

        assert!(is_cargo_target_executable(&debug_dir.join("dayweave.exe")));
        assert!(is_cargo_target_executable(&triple_release_dir.join("dayweave.exe")));
        assert!(is_cargo_target_executable(&custom_target_debug.join("dayweave.exe")));
        assert!(!is_cargo_target_executable(&install_dir.join("dayweave.exe")));
        assert!(!is_cargo_target_executable(&install_debug_like.join("dayweave.exe")));
    }

    #[test]
    fn windows_run_command_parsing_and_repair_handles_quotes_spaces_and_dev_paths() {
        let installed = Path::new(r"D:\dayweave\dayweave.exe");
        let spaced = Path::new(r"C:\Users\Demo\AppData\Local\今序 · Dayweave\dayweave.exe");

        assert_eq!(format_windows_run_command(installed), r#""D:\dayweave\dayweave.exe""#);
        assert_eq!(
            parse_windows_run_exe_path(r#""D:\dayweave\dayweave.exe" "#),
            Some(r"D:\dayweave\dayweave.exe")
        );
        assert_eq!(
            parse_windows_run_exe_path(r"C:\Users\Demo\AppData\Local\今序 · Dayweave\dayweave.exe "),
            Some(r"C:\Users\Demo\AppData\Local\今序 · Dayweave\dayweave.exe")
        );

        assert!(!should_update_autostart_command(r#""D:\dayweave\dayweave.exe" "#, installed));
        assert!(!should_update_autostart_command(r"d:\dayweave\dayweave.exe ", installed));
        assert!(should_update_autostart_command(
            r"D:\codex\workspace\dayweave\src-tauri\target\debug\dayweave.exe ",
            installed
        ));
        assert!(should_update_autostart_command(
            r"C:\Users\Demo\AppData\Local\今序 · Dayweave\dayweave.exe ",
            spaced
        ));
        assert!(!should_update_autostart_command(
            r#""C:\Users\Demo\AppData\Local\今序 · Dayweave\dayweave.exe" "#,
            spaced
        ));
    }
}

#[cfg(test)]
mod reminder_toggle_tests {
    use super::reminders_enabled_for_settings;

    #[test]
    fn reminder_switch_controls_notification_delivery() {
        assert!(reminders_enabled_for_settings(None, 5));
        assert!(reminders_enabled_for_settings(Some("true"), 5));
        assert!(!reminders_enabled_for_settings(Some("false"), 5));
        assert!(!reminders_enabled_for_settings(Some("true"), 0));
        assert!(!reminders_enabled_for_settings(None, 0));
    }
}

#[cfg(test)]
mod export_text_tests {
    use super::{resolve_reveal_target, resolve_unique_export_path, sanitize_export_filename, RevealTarget};
    use std::fs;

    #[test]
    fn sanitize_export_filename_strips_paths_and_invalid_chars() {
        assert_eq!(
            sanitize_export_filename("../../secret:plan?.md"),
            "secret-plan-.md"
        );
        assert_eq!(
            sanitize_export_filename("dayweave-review-2026-12-01_2026-12-07.md"),
            "dayweave-review-2026-12-01_2026-12-07.md"
        );
        assert_eq!(sanitize_export_filename("   "), "dayweave-export.md");
        assert_eq!(sanitize_export_filename("summary"), "summary.md");
        assert_eq!(sanitize_export_filename("summary.txt"), "summary.txt");
    }

    #[test]
    fn resolve_unique_export_path_avoids_overwriting_existing_files() {
        let dir = tempfile::tempdir().expect("tempdir");
        let first = resolve_unique_export_path(dir.path(), "report.md");
        assert_eq!(first.file_name().and_then(|n| n.to_str()), Some("report.md"));
        fs::write(&first, b"a").expect("write first");
        let second = resolve_unique_export_path(dir.path(), "report.md");
        assert_eq!(
            second.file_name().and_then(|n| n.to_str()),
            Some("report (2).md")
        );
    }

    #[test]
    fn resolve_reveal_target_prefers_file_and_falls_back_to_parent_dir() {
        let dir = tempfile::tempdir().expect("tempdir");
        let file = dir.path().join("report.md");
        fs::write(&file, b"hello").expect("write file");
        assert_eq!(
            resolve_reveal_target(&file.to_string_lossy()).expect("existing file"),
            RevealTarget::Item(file.clone())
        );

        let missing_in_dir = dir.path().join("removed.md");
        assert_eq!(
            resolve_reveal_target(&missing_in_dir.to_string_lossy()).expect("parent fallback"),
            RevealTarget::Dir(dir.path().to_path_buf())
        );

        assert!(resolve_reveal_target("   ").is_err());
    }
}

#[cfg(test)]
mod main_window_fit_tests {
    use super::{
        fit_main_window_to_work_area, resolve_main_window_settled_action,
        MAIN_WINDOW_DEFAULT_HEIGHT, MAIN_WINDOW_DEFAULT_WIDTH, MAIN_WINDOW_MIN_HEIGHT,
        MAIN_WINDOW_MIN_WIDTH,
    };

    #[test]
    fn fit_main_window_preserves_default_size_on_standard_1080p() {
        let ((x, y, w, h), (min_w, min_h)) = fit_main_window_to_work_area(
            MAIN_WINDOW_DEFAULT_WIDTH,
            MAIN_WINDOW_DEFAULT_HEIGHT,
            MAIN_WINDOW_MIN_WIDTH,
            MAIN_WINDOW_MIN_HEIGHT,
            1.0,
            (0, 0, 1920, 1032),
        );
        assert_eq!((w, h), (1280, 800));
        assert_eq!((x, y), (320, 116));
        assert_eq!((min_w, min_h), (960.0, 640.0));
    }

    #[test]
    fn fit_main_window_clamps_height_on_1080p_150pct_and_relaxes_min_on_175pct() {
        // 14" 1920x1080 @ 150%: logical work area is 1280x688 -> height shrinks below 1032px.
        let ((x150, y150, w150, h150), (min_w150, min_h150)) = fit_main_window_to_work_area(
            MAIN_WINDOW_DEFAULT_WIDTH,
            MAIN_WINDOW_DEFAULT_HEIGHT,
            MAIN_WINDOW_MIN_WIDTH,
            MAIN_WINDOW_MIN_HEIGHT,
            1.5,
            (0, 0, 1920, 1032),
        );
        assert_eq!(w150, 1920);
        assert!(h150 <= 1032 && h150 >= 950);
        assert!(x150 >= 0 && y150 >= 0 && y150 + h150 <= 1032);
        assert_eq!((min_w150, min_h150), (960.0, 640.0));

        // 14" 1920x1080 @ 175%: logical work area is ~1097x576 -> shrinks both axes and lowers min_h.
        let ((x175, y175, w175, h175), (min_w175, min_h175)) = fit_main_window_to_work_area(
            MAIN_WINDOW_DEFAULT_WIDTH,
            MAIN_WINDOW_DEFAULT_HEIGHT,
            MAIN_WINDOW_MIN_WIDTH,
            MAIN_WINDOW_MIN_HEIGHT,
            1.75,
            (-1920, 0, 0, 1008),
        );
        assert!(w175 <= 1920 && h175 <= 1008);
        assert!(x175 >= -1920 && x175 + w175 <= 0);
        assert!(y175 >= 0 && y175 + h175 <= 1008);
        assert!(min_w175 <= 960.0);
        assert!(min_h175 < 640.0 && min_h175 >= 240.0);
    }

    #[test]
    fn settled_dpi_action_always_refreshes_min_size_even_when_window_fits() {
        // Settling on 1920x1080 @ 125% with a window that already fits must restore (960, 640)
        // instead of leaving behind a relaxed min_size computed from the old monitor's work_rect.
        let ((min_w, min_h), resize) = resolve_main_window_settled_action(
            120,
            80,
            1200,
            800,
            1.25,
            (0, 0, 1920, 1032),
            false,
        );
        assert_eq!((min_w, min_h), (960.0, 640.0));
        assert_eq!(resize, None);

        // Settling on 1920x1080 @ 175% with an oversized window both relaxes min_h and clamps rect.
        let ((min_w_small, min_h_small), resize_small) = resolve_main_window_settled_action(
            -1800,
            20,
            2100,
            1200,
            1.75,
            (-1920, 0, 0, 1008),
            false,
        );
        assert!(min_w_small <= 960.0);
        assert!(min_h_small < 640.0 && min_h_small >= 240.0);
        let (nx, ny, nw, nh) = resize_small.expect("oversized window should clamp");
        assert!(nx >= -1920 && nx + nw <= 0);
        assert!(ny >= 0 && ny + nh <= 1008);

        // Maximized windows still refresh min_size without resizing.
        let ((min_w_max, min_h_max), resize_max) = resolve_main_window_settled_action(
            0,
            0,
            2400,
            1400,
            1.75,
            (0, 0, 1920, 1008),
            true,
        );
        assert!(min_w_max <= 960.0 && min_h_max < 640.0);
        assert_eq!(resize_max, None);
    }
}
