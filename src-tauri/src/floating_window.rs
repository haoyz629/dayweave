use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Mutex,
};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindow,
};

use crate::AppState;

pub const FLOATING_LABEL: &str = "floating";
pub const DEFAULT_SHORTCUT: &str = "Alt+Shift+Space";

pub const KEY_VISIBLE: &str = "ui.floating.visible";
pub const KEY_VIEW: &str = "ui.floating.view";
pub const KEY_LAST_EXPANDED_VIEW: &str = "ui.floating.last_expanded_view";
pub const KEY_LAYER: &str = "ui.floating.layer";
pub const KEY_OPACITY: &str = "ui.floating.opacity_v4";
pub const KEY_HOVER_CLARIFY: &str = "ui.floating.hover_clarify";
pub const KEY_LOCKED: &str = "ui.floating.locked";
pub const KEY_SHORTCUT: &str = "ui.floating.shortcut";
pub const KEY_LAUNCH_ON_START: &str = "ui.floating.launch_on_start";
pub const KEY_POS_X: &str = "ui.floating.pos_x";
pub const KEY_POS_Y: &str = "ui.floating.pos_y";
pub const KEY_HEIGHT_TODAY: &str = "ui.floating.height_today";
pub const KEY_HEIGHT_MONTH_COMPACT: &str = "ui.floating.height_month_compact";
pub const KEY_HEIGHT_MONTH_BOARD: &str = "ui.floating.height_month_board";
pub const KEY_WIDTH_MONTH_BOARD: &str = "ui.floating.width_month_board";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FloatingStateDto {
    pub visible: bool,
    pub view: String,
    pub last_expanded_view: String,
    pub layer: String,
    pub opacity: u8,
    pub hover_clarify: bool,
    pub locked: bool,
    pub shortcut: String,
    pub launch_on_start: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MainFocusRequest {
    pub date: Option<String>,
    pub task_id: Option<String>,
    pub calendar_view: Option<String>,
}

#[derive(Debug, Clone, Copy)]
struct DragSession {
    start_cursor_x: i32,
    start_cursor_y: i32,
    start_win_x: i32,
    start_win_y: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ResizeEdges {
    left: bool,
    right: bool,
    top: bool,
    bottom: bool,
}

impl ResizeEdges {
    fn parse(raw: &str) -> Self {
        match raw {
            "left" => Self { left: true, right: false, top: false, bottom: false },
            "right" => Self { left: false, right: true, top: false, bottom: false },
            "top" => Self { left: false, right: false, top: true, bottom: false },
            "top-left" => Self { left: true, right: false, top: true, bottom: false },
            "top-right" => Self { left: false, right: true, top: true, bottom: false },
            "bottom-left" => Self { left: true, right: false, top: false, bottom: true },
            "bottom-right" => Self { left: false, right: true, top: false, bottom: true },
            _ => Self { left: false, right: false, top: false, bottom: true },
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct ResizeSession {
    edges: ResizeEdges,
    start_cursor_x: i32,
    start_cursor_y: i32,
    start_win_x: i32,
    start_win_y: i32,
    start_w_phys: i32,
    start_h_phys: i32,
    scale: f64,
    min_w_log: f64,
    max_w_log: f64,
    min_h_log: f64,
    max_h_log: f64,
    work_left: i32,
    work_top: i32,
    work_right: i32,
    work_bottom: i32,
}

pub struct FloatingRuntime {
    hotkey_manager: Mutex<Option<HotkeyController>>,
    window_create_lock: Mutex<()>,
    capsule_quick_open: AtomicBool,
    pos_save_gen: AtomicU64,
    drag_session: Mutex<Option<DragSession>>,
    resize_session: Mutex<Option<ResizeSession>>,
}

impl FloatingRuntime {
    pub fn new() -> Self {
        Self {
            hotkey_manager: Mutex::new(None),
            window_create_lock: Mutex::new(()),
            capsule_quick_open: AtomicBool::new(false),
            pos_save_gen: AtomicU64::new(0),
            drag_session: Mutex::new(None),
            resize_session: Mutex::new(None),
        }
    }
}

pub fn normalize_view(raw: &str) -> &'static str {
    match raw {
        "month-compact" => "month-compact",
        "month-board" => "month-board",
        "capsule" => "capsule",
        _ => "today",
    }
}

pub fn normalize_expanded_view(raw: &str) -> &'static str {
    match raw {
        "month-compact" => "month-compact",
        "month-board" => "month-board",
        _ => "today",
    }
}

pub fn normalize_layer(raw: &str) -> &'static str {
    match raw {
        "desktop" => "desktop",
        _ => "top",
    }
}

pub fn clamp_opacity(val: i32) -> u8 {
    val.clamp(0, 75) as u8
}

pub fn height_bounds_for_view(view: &str) -> (f64, f64, f64) {
    match normalize_view(view) {
        "month-compact" => (440.0, 540.0, 860.0),
        "month-board" => (380.0, 496.0, 900.0),
        _ => (340.0, 480.0, 860.0),
    }
}

pub fn width_bounds_for_view(view: &str) -> (f64, f64, f64) {
    match normalize_view(view) {
        "month-board" => (500.0, 668.0, 1280.0),
        _ => (332.0, 332.0, 332.0),
    }
}

pub fn clamp_height_for_view(view: &str, h: f64) -> f64 {
    let (min_h, _, max_h) = height_bounds_for_view(view);
    h.clamp(min_h, max_h).round()
}

pub fn clamp_width_for_view(view: &str, w: f64) -> f64 {
    let (min_w, _, max_w) = width_bounds_for_view(view);
    w.clamp(min_w, max_w).round()
}

fn height_key_for_view(view: &str) -> Option<&'static str> {
    match normalize_view(view) {
        "today" => Some(KEY_HEIGHT_TODAY),
        "month-compact" => Some(KEY_HEIGHT_MONTH_COMPACT),
        "month-board" => Some(KEY_HEIGHT_MONTH_BOARD),
        _ => None,
    }
}

fn read_saved_height(app: &AppHandle, view: &str) -> f64 {
    let (_, default_h, _) = height_bounds_for_view(view);
    let Some(key) = height_key_for_view(view) else {
        return default_h;
    };
    if let Some(state) = app.try_state::<AppState>() {
        if let Ok(db) = state.database.lock() {
            if let Ok(Some(v)) = db.get_ui_setting(key) {
                if let Ok(parsed) = v.parse::<f64>() {
                    return clamp_height_for_view(view, parsed);
                }
            }
        }
    }
    default_h
}

fn read_saved_board_width(app: &AppHandle) -> f64 {
    let (_, default_w, _) = width_bounds_for_view("month-board");
    if let Some(state) = app.try_state::<AppState>() {
        if let Ok(db) = state.database.lock() {
            if let Ok(Some(v)) = db.get_ui_setting(KEY_WIDTH_MONTH_BOARD) {
                if let Ok(parsed) = v.parse::<f64>() {
                    return clamp_width_for_view("month-board", parsed);
                }
            }
        }
    }
    default_w
}

/// Logical window dimensions (flush with native Win11 DWMWCP_ROUND Acrylic frame)
pub fn logical_size_for_view(app: &AppHandle, view: &str, capsule_quick_open: bool) -> (f64, f64) {
    match normalize_view(view) {
        "month-compact" => (332.0, read_saved_height(app, "month-compact")),
        "month-board" => (read_saved_board_width(app), read_saved_height(app, "month-board")),
        "capsule" => {
            if capsule_quick_open {
                (304.0, 148.0)
            } else {
                (304.0, 42.0)
            }
        }
        _ => (332.0, read_saved_height(app, "today")),
    }
}

pub fn read_state(app: &AppHandle) -> FloatingStateDto {
    let db_state = app.try_state::<AppState>();
    let mut visible = false;
    let mut view = "today".to_string();
    let mut last_expanded_view = "today".to_string();
    let mut layer = "top".to_string();
    let mut opacity: u8 = 16;
    let mut hover_clarify = true;
    let mut locked = false;
    let mut shortcut = DEFAULT_SHORTCUT.to_string();
    let mut launch_on_start = false;

    if let Some(state) = db_state {
        if let Ok(db) = state.database.lock() {
            if let Ok(Some(v)) = db.get_ui_setting(KEY_VISIBLE) {
                visible = v == "true";
            }
            if let Ok(Some(v)) = db.get_ui_setting(KEY_VIEW) {
                view = normalize_view(&v).to_string();
            }
            if let Ok(Some(v)) = db.get_ui_setting(KEY_LAST_EXPANDED_VIEW) {
                last_expanded_view = normalize_expanded_view(&v).to_string();
            } else if view != "capsule" {
                last_expanded_view = normalize_expanded_view(&view).to_string();
            }
            if let Ok(Some(v)) = db.get_ui_setting(KEY_LAYER) {
                layer = normalize_layer(&v).to_string();
            }
            if let Ok(Some(v)) = db.get_ui_setting(KEY_OPACITY) {
                if let Ok(n) = v.parse::<i32>() {
                    opacity = clamp_opacity(n);
                }
            }
            if let Ok(Some(v)) = db.get_ui_setting(KEY_HOVER_CLARIFY) {
                hover_clarify = v != "false";
            }
            if let Ok(Some(v)) = db.get_ui_setting(KEY_LOCKED) {
                locked = v == "true";
            }
            if let Ok(Some(v)) = db.get_ui_setting(KEY_SHORTCUT) {
                shortcut = v;
            }
            if let Ok(Some(v)) = db.get_ui_setting(KEY_LAUNCH_ON_START) {
                launch_on_start = v == "true";
            }
        }
    }

    if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
        if let Ok(is_vis) = win.is_visible() {
            visible = is_vis;
        }
    }

    FloatingStateDto {
        visible,
        view,
        last_expanded_view,
        layer,
        opacity,
        hover_clarify,
        locked,
        shortcut,
        launch_on_start,
    }
}

fn write_setting(app: &AppHandle, key: &str, value: &str) -> Result<(), String> {
    let state = app
        .try_state::<AppState>()
        .ok_or_else(|| "数据库尚未就绪".to_string())?;
    let mut db = state
        .database
        .lock()
        .map_err(|_| "数据库锁不可用，请重试".to_string())?;
    db.set_ui_setting(key, value).map_err(|e| e.to_string())
}

fn read_saved_position(app: &AppHandle) -> Option<(i32, i32)> {
    let state = app.try_state::<AppState>()?;
    let db = state.database.lock().ok()?;
    let x = db.get_ui_setting(KEY_POS_X).ok()??.parse::<i32>().ok()?;
    let y = db.get_ui_setting(KEY_POS_Y).ok()??.parse::<i32>().ok()?;
    Some((x, y))
}

pub fn save_window_position(app: &AppHandle, x: i32, y: i32) {
    // Ignore minimized sentinel coordinates on Windows (-32000, -32000)
    if x < -10000 || y < -10000 {
        return;
    }
    let _ = write_setting(app, KEY_POS_X, &x.to_string());
    let _ = write_setting(app, KEY_POS_Y, &y.to_string());
}

pub fn save_window_position_debounced(app: &AppHandle, x: i32, y: i32) {
    if x < -10000 || y < -10000 {
        return;
    }
    let Some(runtime) = app.try_state::<FloatingRuntime>() else {
        return;
    };
    let next_gen = runtime.pos_save_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        std::thread::sleep(Duration::from_millis(280));
        if let Some(rt) = app_clone.try_state::<FloatingRuntime>() {
            if rt.pos_save_gen.load(Ordering::SeqCst) == next_gen {
                save_window_position(&app_clone, x, y);
            }
        }
    });
}

pub fn emit_floating_state(app: &AppHandle) {
    let snapshot = read_state(app);
    let _ = app.emit("floating-state-updated", &snapshot);
}

pub fn ensure_floating_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window(FLOATING_LABEL) {
        return Ok(existing);
    }

    let runtime = app.state::<FloatingRuntime>();
    let _create_guard = runtime
        .window_create_lock
        .lock()
        .map_err(|_| "浮窗创建锁不可用".to_string())?;
    if let Some(existing) = app.get_webview_window(FLOATING_LABEL) {
        return Ok(existing);
    }

    let state = read_state(app);
    let (w, h) = logical_size_for_view(app, &state.view, false);

    let window = tauri::WebviewWindowBuilder::new(
        app,
        FLOATING_LABEL,
        WebviewUrl::App("index.html".into()),
    )
    .title("今序 · 桌面浮窗")
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .skip_taskbar(true)
    .resizable(false)
    .inner_size(w, h)
    .visible(false)
    .build()
    .map_err(|e| format!("创建桌面浮窗失败：{e}"))?;

    position_window_safely(app, &window, read_saved_position(app));
    apply_native_backdrop(&window, state.opacity);
    apply_layer_to_window(&window, &state.layer);
    Ok(window)
}

pub fn should_show_floating_on_startup(launch_on_start: bool) -> bool {
    launch_on_start
}

pub fn initialize_on_startup(app: &AppHandle) {
    let state = read_state(app);
    // Register configured global shortcut (best effort on startup)
    let _ = register_global_shortcut(app, &state.shortcut);

    if should_show_floating_on_startup(state.launch_on_start) {
        if let Ok(win) = ensure_floating_window(app) {
            let _ = win.show();
            apply_layer_to_window(&win, &state.layer);
            let _ = write_setting(app, KEY_VISIBLE, "true");
            emit_floating_state(app);
        }
    } else if state.visible {
        // Respect launch_on_start = false: clear stale visible flag from previous session
        let _ = write_setting(app, KEY_VISIBLE, "false");
        emit_floating_state(app);
    }
}

pub fn set_visible(app: &AppHandle, visible: bool) -> Result<FloatingStateDto, String> {
    if visible {
        let win = ensure_floating_window(app)?;
        let state = read_state(app);
        let runtime = app.state::<FloatingRuntime>();
        let cap_open = runtime.capsule_quick_open.load(Ordering::Relaxed);
        let (w, h) = logical_size_for_view(app, &state.view, cap_open);
        let _ = win.set_size(LogicalSize::new(w, h));
        position_window_safely(app, &win, read_saved_position(app));
        let _ = win.show();
        apply_native_backdrop(&win, state.opacity);
        apply_layer_to_window(&win, &state.layer);
        let _ = win.set_focus();
    } else if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
        let _ = win.hide();
    }
    write_setting(app, KEY_VISIBLE, if visible { "true" } else { "false" })?;
    let next = read_state(app);
    emit_floating_state(app);
    Ok(next)
}

pub fn toggle_visible(app: &AppHandle) -> Result<FloatingStateDto, String> {
    let current = read_state(app);
    set_visible(app, !current.visible)
}

pub fn set_view(app: &AppHandle, view: &str) -> Result<FloatingStateDto, String> {
    let normalized = normalize_view(view);
    if normalized == "capsule" {
        let prev = read_state(app);
        if prev.view != "capsule" {
            let _ = write_setting(app, KEY_LAST_EXPANDED_VIEW, normalize_expanded_view(&prev.view));
        }
    } else {
        write_setting(app, KEY_LAST_EXPANDED_VIEW, normalized)?;
    }
    write_setting(app, KEY_VIEW, normalized)?;
    let runtime = app.state::<FloatingRuntime>();
    if normalized != "capsule" {
        runtime.capsule_quick_open.store(false, Ordering::Relaxed);
    }
    if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
        resize_anchoring_top_right(app, &win, normalized, runtime.capsule_quick_open.load(Ordering::Relaxed));
    }
    let next = read_state(app);
    emit_floating_state(app);
    Ok(next)
}

pub fn set_capsule_quick_open(app: &AppHandle, open: bool) -> Result<(), String> {
    let runtime = app.state::<FloatingRuntime>();
    runtime.capsule_quick_open.store(open, Ordering::Relaxed);
    let state = read_state(app);
    if state.view == "capsule" {
        if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
            resize_anchoring_top_right(app, &win, "capsule", open);
        }
    }
    if !open && state.layer == "desktop" {
        if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
            restore_desktop_layer_after_quick(&win);
        }
    }
    Ok(())
}

pub fn set_layer(app: &AppHandle, layer: &str) -> Result<FloatingStateDto, String> {
    let normalized = normalize_layer(layer);
    write_setting(app, KEY_LAYER, normalized)?;
    if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
        apply_layer_to_window(&win, normalized);
    }
    let next = read_state(app);
    emit_floating_state(app);
    Ok(next)
}

pub fn set_locked(app: &AppHandle, locked: bool) -> Result<FloatingStateDto, String> {
    write_setting(app, KEY_LOCKED, if locked { "true" } else { "false" })?;
    let next = read_state(app);
    emit_floating_state(app);
    Ok(next)
}

pub fn set_appearance(
    app: &AppHandle,
    opacity: u8,
    hover_clarify: bool,
) -> Result<FloatingStateDto, String> {
    let clamped = clamp_opacity(i32::from(opacity));
    write_setting(app, KEY_OPACITY, &clamped.to_string())?;
    write_setting(app, KEY_HOVER_CLARIFY, if hover_clarify { "true" } else { "false" })?;
    if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
        apply_native_backdrop(&win, clamped);
    }
    let next = read_state(app);
    emit_floating_state(app);
    Ok(next)
}

pub fn set_launch_on_start(app: &AppHandle, enabled: bool) -> Result<FloatingStateDto, String> {
    write_setting(app, KEY_LAUNCH_ON_START, if enabled { "true" } else { "false" })?;
    let next = read_state(app);
    emit_floating_state(app);
    Ok(next)
}

pub fn reset_position(app: &AppHandle) -> Result<FloatingStateDto, String> {
    let win = ensure_floating_window(app)?;
    position_window_safely(app, &win, None);
    if !win.is_visible().unwrap_or(false) {
        let _ = win.show();
        let _ = write_setting(app, KEY_VISIBLE, "true");
    }
    let state = read_state(app);
    apply_layer_to_window(&win, &state.layer);
    emit_floating_state(app);
    Ok(state)
}

pub fn trigger_quick_capture(app: &AppHandle) {
    let state = read_state(app);
    let Ok(win) = ensure_floating_window(app) else {
        return;
    };
    let runtime = app.state::<FloatingRuntime>();
    if state.view == "capsule" {
        runtime.capsule_quick_open.store(true, Ordering::Relaxed);
        resize_anchoring_top_right(app, &win, "capsule", true);
    } else if state.view == "month-board" {
        let _ = write_setting(app, KEY_VIEW, "today");
        resize_anchoring_top_right(app, &win, "today", false);
    }
    if !win.is_visible().unwrap_or(false) {
        position_window_safely(app, &win, read_saved_position(app));
        let _ = win.show();
        let _ = write_setting(app, KEY_VISIBLE, "true");
    }
    // Temporarily lift above normal windows if pinned to desktop so user can type right away
    lift_for_quick_capture(&win, &state.layer);
    let _ = win.set_focus();
    emit_floating_state(app);
    let _ = app.emit_to(FLOATING_LABEL, "floating-quick-capture", ());
}

pub fn open_main_with_focus(
    app: &AppHandle,
    date: Option<String>,
    task_id: Option<String>,
    calendar_view: Option<String>,
) {
    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.unminimize();
        let _ = main_win.show();
        let _ = main_win.set_focus();
    }
    if date.is_some() || task_id.is_some() || calendar_view.is_some() {
        let _ = app.emit_to(
            "main",
            "main-focus-request",
            MainFocusRequest {
                date,
                task_id,
                calendar_view,
            },
        );
    }
}

pub fn set_shortcut(app: &AppHandle, shortcut: &str) -> Result<FloatingStateDto, String> {
    let trimmed = shortcut.trim();
    if !trimmed.is_empty() {
        parse_shortcut(trimmed)?;
    }
    register_global_shortcut(app, trimmed)?;
    write_setting(app, KEY_SHORTCUT, trimmed)?;
    let next = read_state(app);
    emit_floating_state(app);
    Ok(next)
}

pub fn begin_drag(app: &AppHandle) -> Result<(), String> {
    let state = read_state(app);
    if state.locked {
        return Ok(());
    }
    let Some(win) = app.get_webview_window(FLOATING_LABEL) else {
        return Ok(());
    };
    let Some((cx, cy)) = get_cursor_pos() else {
        return Ok(());
    };
    let pos = win.outer_position().map_err(|e| e.to_string())?;
    let runtime = app.state::<FloatingRuntime>();
    if let Ok(mut guard) = runtime.drag_session.lock() {
        *guard = Some(DragSession {
            start_cursor_x: cx,
            start_cursor_y: cy,
            start_win_x: pos.x,
            start_win_y: pos.y,
        });
    }
    Ok(())
}

pub fn update_drag(app: &AppHandle) -> Result<(), String> {
    let runtime = app.state::<FloatingRuntime>();
    let session = runtime.drag_session.lock().ok().and_then(|g| *g);
    let Some(session) = session else {
        return Ok(());
    };
    let Some(win) = app.get_webview_window(FLOATING_LABEL) else {
        return Ok(());
    };
    let Some((cx, cy)) = get_cursor_pos() else {
        return Ok(());
    };
    let next_x = session.start_win_x + (cx - session.start_cursor_x);
    let next_y = session.start_win_y + (cy - session.start_cursor_y);
    move_window_direct(&win, next_x, next_y);
    Ok(())
}

pub fn end_drag(app: &AppHandle) -> Result<(), String> {
    let runtime = app.state::<FloatingRuntime>();
    let had_session = runtime
        .drag_session
        .lock()
        .ok()
        .and_then(|mut g| g.take())
        .is_some();
    if !had_session {
        return Ok(());
    }
    if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
        if let (Ok(pos), Ok(size)) = (win.outer_position(), win.outer_size()) {
            let clamped = clamp_to_monitor_work_area(
                pos.x,
                pos.y,
                size.width as i32,
                size.height as i32,
            );
            if clamped.0 != pos.x || clamped.1 != pos.y {
                move_window_direct(&win, clamped.0, clamped.1);
            }
            save_window_position(app, clamped.0, clamped.1);
        }
    }
    Ok(())
}

pub fn begin_resize(app: &AppHandle, edge: &str) -> Result<(), String> {
    let state = read_state(app);
    if state.locked || state.view == "capsule" {
        return Ok(());
    }
    let mut edges = ResizeEdges::parse(edge);
    // Only Desktop Month Board supports horizontal resizing; Today & Compact Month stay vertical-only
    if state.view != "month-board" {
        edges.left = false;
        edges.right = false;
        edges.top = false;
        edges.bottom = true;
    }
    let Some(win) = app.get_webview_window(FLOATING_LABEL) else {
        return Ok(());
    };
    let Some((cx, cy)) = get_cursor_pos() else {
        return Ok(());
    };
    let pos = win.outer_position().map_err(|e| e.to_string())?;
    let size = win.outer_size().map_err(|e| e.to_string())?;
    let scale = win.scale_factor().unwrap_or(1.0);
    let (min_w_log, _, max_w_log) = width_bounds_for_view(&state.view);
    let (min_h_log, _, max_h_log) = height_bounds_for_view(&state.view);
    let (work_left, work_top, work_right, work_bottom) =
        monitor_work_rect(pos.x + size.width as i32 / 2, pos.y + size.height as i32 / 2);

    let runtime = app.state::<FloatingRuntime>();
    if let Ok(mut guard) = runtime.resize_session.lock() {
        *guard = Some(ResizeSession {
            edges,
            start_cursor_x: cx,
            start_cursor_y: cy,
            start_win_x: pos.x,
            start_win_y: pos.y,
            start_w_phys: size.width as i32,
            start_h_phys: size.height as i32,
            scale,
            min_w_log,
            max_w_log,
            min_h_log,
            max_h_log,
            work_left,
            work_top,
            work_right,
            work_bottom,
        });
    }
    Ok(())
}

pub fn update_resize(app: &AppHandle) -> Result<(), String> {
    let runtime = app.state::<FloatingRuntime>();
    let session = runtime.resize_session.lock().ok().and_then(|g| *g);
    let Some(session) = session else {
        return Ok(());
    };
    let Some(win) = app.get_webview_window(FLOATING_LABEL) else {
        return Ok(());
    };
    let Some((cx, cy)) = get_cursor_pos() else {
        return Ok(());
    };
    let dx = cx - session.start_cursor_x;
    let dy = cy - session.start_cursor_y;

    let min_w = (session.min_w_log * session.scale).round() as i32;
    let max_w = (session.max_w_log * session.scale).round() as i32;
    let min_h = (session.min_h_log * session.scale).round() as i32;
    let max_h = (session.max_h_log * session.scale).round() as i32;

    let (next_x, next_w) = if session.edges.right {
        let avail = (session.work_right - session.start_win_x - 4).max(min_w);
        let w = (session.start_w_phys + dx).clamp(min_w, max_w.min(avail));
        (session.start_win_x, w)
    } else if session.edges.left {
        let right_anchor = session.start_win_x + session.start_w_phys;
        let avail = (right_anchor - session.work_left - 4).max(min_w);
        let w = (session.start_w_phys - dx).clamp(min_w, max_w.min(avail));
        (right_anchor - w, w)
    } else {
        (session.start_win_x, session.start_w_phys)
    };

    let (next_y, next_h) = if session.edges.bottom {
        let avail = (session.work_bottom - session.start_win_y - 4).max(min_h);
        let h = (session.start_h_phys + dy).clamp(min_h, max_h.min(avail));
        (session.start_win_y, h)
    } else if session.edges.top {
        let bottom_anchor = session.start_win_y + session.start_h_phys;
        let avail = (bottom_anchor - session.work_top - 4).max(min_h);
        let h = (session.start_h_phys - dy).clamp(min_h, max_h.min(avail));
        (bottom_anchor - h, h)
    } else {
        (session.start_win_y, session.start_h_phys)
    };

    set_window_rect_direct(&win, next_x, next_y, next_w, next_h);
    Ok(())
}

pub fn end_resize(app: &AppHandle) -> Result<(), String> {
    let runtime = app.state::<FloatingRuntime>();
    let session = runtime.resize_session.lock().ok().and_then(|mut g| g.take());
    let Some(session) = session else {
        return Ok(());
    };
    let state = read_state(app);
    if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
        if let Ok(size) = win.outer_size() {
            if let Some(key) = height_key_for_view(&state.view) {
                let logical_h = clamp_height_for_view(&state.view, size.height as f64 / session.scale);
                let _ = write_setting(app, key, &(logical_h as i32).to_string());
            }
            if state.view == "month-board" {
                let logical_w = clamp_width_for_view("month-board", size.width as f64 / session.scale);
                let _ = write_setting(app, KEY_WIDTH_MONTH_BOARD, &(logical_w as i32).to_string());
            }
        }
        if let Ok(pos) = win.outer_position() {
            save_window_position(app, pos.x, pos.y);
        }
    }
    Ok(())
}

fn resize_anchoring_top_right(
    app: &AppHandle,
    win: &WebviewWindow,
    view: &str,
    capsule_quick_open: bool,
) {
    let scale = win.scale_factor().unwrap_or(1.0);
    let (next_w_log, next_h_log) = logical_size_for_view(app, view, capsule_quick_open);
    let old_pos = win.outer_position().ok();
    let old_size = win.outer_size().ok();

    let _ = win.set_size(LogicalSize::new(next_w_log, next_h_log));

    if let (Some(pos), Some(size)) = (old_pos, old_size) {
        let next_w_phys = (next_w_log * scale).round() as i32;
        let next_h_phys = (next_h_log * scale).round() as i32;
        let right_edge = pos.x + size.width as i32;
        let desired_x = right_edge - next_w_phys;
        let clamped = clamp_to_monitor_work_area(desired_x, pos.y, next_w_phys, next_h_phys);
        let _ = win.set_position(PhysicalPosition::new(clamped.0, clamped.1));
        save_window_position(app, clamped.0, clamped.1);
    }
}

fn position_window_safely(
    app: &AppHandle,
    win: &WebviewWindow,
    saved: Option<(i32, i32)>,
) {
    let scale = win.scale_factor().unwrap_or(1.0);
    let (w_phys, h_phys) = win
        .outer_size()
        .map(|s| (s.width as i32, s.height as i32))
        .unwrap_or(((324.0 * scale) as i32, (492.0 * scale) as i32));

    let (x, y) = if let Some((sx, sy)) = saved {
        if is_point_on_any_monitor(sx + w_phys / 2, sy + 24) {
            clamp_to_monitor_work_area(sx, sy, w_phys, h_phys)
        } else {
            default_top_right_position(win, w_phys, h_phys)
        }
    } else {
        default_top_right_position(win, w_phys, h_phys)
    };

    let _ = win.set_position(PhysicalPosition::new(x, y));
    save_window_position(app, x, y);
}

fn default_top_right_position(win: &WebviewWindow, w_phys: i32, h_phys: i32) -> (i32, i32) {
    let scale = win.scale_factor().unwrap_or(1.0);
    let margin = (24.0 * scale).round() as i32;
    if let Ok(Some(monitor)) = win.primary_monitor() {
        let work = monitor.work_area();
        let x = work.position.x + work.size.width as i32 - w_phys - margin;
        let y = work.position.y + margin;
        return (x.max(work.position.x + 8), y.max(work.position.y + 8));
    }
    let _ = h_phys;
    (900, 48)
}

// =========================================================================
// Global Shortcut Parsing (pure cross-platform helper, unit-tested)
// =========================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ParsedShortcut {
    pub alt: bool,
    pub ctrl: bool,
    pub shift: bool,
    pub win: bool,
    pub vk: u32,
}

pub fn parse_shortcut(raw: &str) -> Result<ParsedShortcut, String> {
    let parts: Vec<String> = raw
        .split('+')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if parts.len() < 2 {
        return Err("快捷键需包含至少一个修饰键（如 Alt、Ctrl）和一个主键".into());
    }

    let mut alt = false;
    let mut ctrl = false;
    let mut shift = false;
    let mut win = false;
    let mut vk: Option<u32> = None;

    for part in parts {
        match part.to_ascii_lowercase().as_str() {
            "alt" => alt = true,
            "ctrl" | "control" => ctrl = true,
            "shift" => shift = true,
            "win" | "super" | "meta" => win = true,
            other => {
                if vk.is_some() {
                    return Err(format!("快捷键格式不支持多个主键：{raw}"));
                }
                vk = Some(parse_vk(other)?);
            }
        }
    }

    if !(alt || ctrl || shift || win) {
        return Err("快捷键必须包含修饰键（Alt / Ctrl / Shift）".into());
    }
    let key = vk.ok_or_else(|| "快捷键缺少主键（例如 Space 或字母键）".to_string())?;
    Ok(ParsedShortcut {
        alt,
        ctrl,
        shift,
        win,
        vk: key,
    })
}

fn parse_vk(key: &str) -> Result<u32, String> {
    if key.len() == 1 {
        let ch = key.as_bytes()[0].to_ascii_uppercase();
        if ch.is_ascii_uppercase() || ch.is_ascii_digit() {
            return Ok(u32::from(ch));
        }
    }
    match key {
        "space" => Ok(0x20),
        "enter" | "return" => Ok(0x0D),
        "tab" => Ok(0x09),
        "f1" => Ok(0x70),
        "f2" => Ok(0x71),
        "f3" => Ok(0x72),
        "f4" => Ok(0x73),
        "f5" => Ok(0x74),
        "f6" => Ok(0x75),
        "f7" => Ok(0x76),
        "f8" => Ok(0x77),
        "f9" => Ok(0x78),
        "f10" => Ok(0x79),
        "f11" => Ok(0x7A),
        "f12" => Ok(0x7B),
        _ => Err(format!("不支持的主键：{key}")),
    }
}

// =========================================================================
// Windows Native Layer Pinning, Monitor Clamping & Global Hotkey Engine
// =========================================================================

#[cfg(windows)]
mod win_impl {
    use std::ffi::{c_void, OsStr};
    use std::os::windows::ffi::OsStrExt;
    use std::sync::{
        atomic::{AtomicBool, AtomicIsize, Ordering},
        mpsc,
    };
    use std::thread;

    use tauri::{AppHandle, WebviewWindow};
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM};
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMSBT_NONE, DWMWA_SYSTEMBACKDROP_TYPE,
        DWMWA_USE_IMMERSIVE_DARK_MODE, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
    };
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST,
        MONITOR_DEFAULTTONULL,
    };
    use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryA};
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        RegisterHotKey, UnregisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, MOD_SHIFT, MOD_WIN,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallWindowProcW, FindWindowW, GetCursorPos, GetMessageW, PostThreadMessageW,
        SetWindowLongPtrW, SetWindowPos, GWLP_HWNDPARENT, GWLP_WNDPROC, HWND_BOTTOM, HWND_NOTOPMOST,
        HWND_TOPMOST, MSG, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WINDOWPOS, WM_APP,
        WM_HOTKEY, WM_QUIT, WM_WINDOWPOSCHANGING,
    };

    use super::{parse_shortcut, trigger_quick_capture, ParsedShortcut};

    const HOTKEY_ID: i32 = 0x4457; // 'DW'
    const WM_APP_REBIND: u32 = WM_APP + 7;

    static SUBCLASSED_HWND: AtomicIsize = AtomicIsize::new(0);
    static ORIG_WNDPROC: AtomicIsize = AtomicIsize::new(0);
    static DESKTOP_LAYER_ACTIVE: AtomicBool = AtomicBool::new(false);
    static TEMP_FRONT_ACTIVE: AtomicBool = AtomicBool::new(false);

    unsafe extern "system" fn floating_wndproc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        if msg == WM_WINDOWPOSCHANGING
            && DESKTOP_LAYER_ACTIVE.load(Ordering::Relaxed)
            && !TEMP_FRONT_ACTIVE.load(Ordering::Relaxed)
            && lparam != 0
        {
            let pos = &mut *(lparam as *mut WINDOWPOS);
            pos.hwndInsertAfter = HWND_BOTTOM;
        }
        let orig = ORIG_WNDPROC.load(Ordering::Relaxed);
        if orig != 0 {
            let proc_fn: unsafe extern "system" fn(HWND, u32, WPARAM, LPARAM) -> LRESULT =
                std::mem::transmute(orig);
            CallWindowProcW(Some(proc_fn), hwnd, msg, wparam, lparam)
        } else {
            0
        }
    }

    fn ensure_subclass(hwnd: HWND) {
        let hwnd_val = hwnd as isize;
        if SUBCLASSED_HWND.load(Ordering::Relaxed) == hwnd_val {
            return;
        }
        unsafe {
            let prev = SetWindowLongPtrW(hwnd, GWLP_WNDPROC, floating_wndproc as *const () as isize);
            if prev != 0 {
                ORIG_WNDPROC.store(prev, Ordering::Relaxed);
                SUBCLASSED_HWND.store(hwnd_val, Ordering::Relaxed);
            }
        }
    }

    fn find_progman_hwnd() -> HWND {
        let wide: Vec<u16> = OsStr::new("Progman").encode_wide().chain(Some(0)).collect();
        unsafe { FindWindowW(wide.as_ptr(), std::ptr::null()) }
    }

    #[repr(C)]
    struct AccentPolicy {
        accent_state: u32,
        accent_flags: u32,
        gradient_color: u32,
        animation_id: u32,
    }

    #[repr(C)]
    struct WindowCompositionAttribData {
        attrib: u32,
        pv_data: *mut c_void,
        cb_data: usize,
    }

    const WCA_ACCENT_POLICY: u32 = 19;
    const ACCENT_ENABLE_ACRYLICBLURBEHIND: u32 = 4;

    unsafe fn apply_swca_acrylic(hwnd: HWND, r: u8, g: u8, b: u8, alpha: u8) {
        type SetWindowCompositionAttributeFn =
            unsafe extern "system" fn(HWND, *mut WindowCompositionAttribData) -> i32;

        let module = LoadLibraryA(b"user32.dll\0".as_ptr());
        if module.is_null() {
            return;
        }
        let Some(proc_fn) = GetProcAddress(module, b"SetWindowCompositionAttribute\0".as_ptr())
        else {
            return;
        };
        let set_wca: SetWindowCompositionAttributeFn = std::mem::transmute(proc_fn);
        // DWM Acrylic requires alpha >= 1 (0 disables acrylic blur)
        let safe_alpha = alpha.max(1);
        let mut policy = AccentPolicy {
            accent_state: ACCENT_ENABLE_ACRYLICBLURBEHIND,
            accent_flags: 0,
            gradient_color: u32::from(r)
                | (u32::from(g) << 8)
                | (u32::from(b) << 16)
                | (u32::from(safe_alpha) << 24),
            animation_id: 0,
        };
        let mut data = WindowCompositionAttribData {
            attrib: WCA_ACCENT_POLICY,
            pv_data: (&mut policy as *mut AccentPolicy).cast::<c_void>(),
            cb_data: std::mem::size_of::<AccentPolicy>(),
        };
        let _ = set_wca(hwnd, &mut data);
    }

    /// Apply true alpha-controlled native Windows Acrylic frosted glass + crisp 8px DWMWCP_ROUND corners.
    /// Uses SetWindowCompositionAttribute(ACCENT_ENABLE_ACRYLICBLURBEHIND) directly instead of Win11
    /// DWMSBT_TRANSIENTWINDOW so the frosted opacity can genuinely go ultra-clear (alpha 1..191).
    pub fn apply_native_backdrop(win: &WebviewWindow, opacity: u8) {
        let Ok(raw_hwnd) = win.hwnd() else {
            return;
        };
        let hwnd_raw = raw_hwnd.0 as isize;
        let alpha = ((f32::from(opacity) / 100.0) * 255.0)
            .round()
            .clamp(1.0, 200.0) as u8;
        let _ = win.run_on_main_thread(move || {
            let hwnd = hwnd_raw as HWND;
            unsafe {
                let dark_mode: i32 = 0; // Light mode
                let _ = DwmSetWindowAttribute(
                    hwnd,
                    DWMWA_USE_IMMERSIVE_DARK_MODE as u32,
                    &dark_mode as *const _ as *const _,
                    std::mem::size_of::<i32>() as u32,
                );

                // Ensure Win11 system backdrop doesn't override our customizable SWCA Acrylic alpha
                let backdrop = DWMSBT_NONE;
                let _ = DwmSetWindowAttribute(
                    hwnd,
                    DWMWA_SYSTEMBACKDROP_TYPE as u32,
                    &backdrop as *const _ as *const _,
                    std::mem::size_of_val(&backdrop) as u32,
                );

                let corner = DWMWCP_ROUND;
                let _ = DwmSetWindowAttribute(
                    hwnd,
                    DWMWA_WINDOW_CORNER_PREFERENCE as u32,
                    &corner as *const _ as *const _,
                    std::mem::size_of_val(&corner) as u32,
                );

                apply_swca_acrylic(hwnd, 248, 251, 255, alpha);
            }
        });
    }

    pub fn apply_layer_to_window(win: &WebviewWindow, layer: &str) {
        let Ok(raw_hwnd) = win.hwnd() else {
            return;
        };
        let hwnd_raw = raw_hwnd.0 as isize;
        let is_desktop = layer == "desktop";

        if is_desktop {
            let _ = win.set_always_on_top(false);
            let _ = win.run_on_main_thread(move || {
                let hwnd = hwnd_raw as HWND;
                ensure_subclass(hwnd);
                TEMP_FRONT_ACTIVE.store(false, Ordering::Relaxed);
                DESKTOP_LAYER_ACTIVE.store(true, Ordering::Relaxed);
                unsafe {
                    let progman = find_progman_hwnd();
                    if !progman.is_null() {
                        SetWindowLongPtrW(hwnd, GWLP_HWNDPARENT, progman as isize);
                    }
                    SetWindowPos(
                        hwnd,
                        HWND_BOTTOM,
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                    );
                }
            });
        } else {
            let was_desktop = DESKTOP_LAYER_ACTIVE.swap(false, Ordering::Relaxed);
            TEMP_FRONT_ACTIVE.store(false, Ordering::Relaxed);
            if was_desktop {
                let _ = win.run_on_main_thread(move || {
                    let hwnd = hwnd_raw as HWND;
                    unsafe {
                        SetWindowLongPtrW(hwnd, GWLP_HWNDPARENT, 0);
                        SetWindowPos(
                            hwnd,
                            HWND_TOPMOST,
                            0,
                            0,
                            0,
                            0,
                            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                        );
                    }
                });
            }
            let _ = win.set_always_on_top(true);
        }
    }

    pub fn lift_for_quick_capture(win: &WebviewWindow, layer: &str) {
        if layer != "desktop" {
            return;
        }
        let Ok(raw_hwnd) = win.hwnd() else {
            return;
        };
        let hwnd_raw = raw_hwnd.0 as isize;
        let _ = win.run_on_main_thread(move || {
            let hwnd = hwnd_raw as HWND;
            TEMP_FRONT_ACTIVE.store(true, Ordering::Relaxed);
            unsafe {
                SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
                SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
            }
        });
    }

    pub fn restore_desktop_layer_after_quick(win: &WebviewWindow) {
        if !DESKTOP_LAYER_ACTIVE.load(Ordering::Relaxed) {
            return;
        }
        let Ok(raw_hwnd) = win.hwnd() else {
            return;
        };
        let hwnd_raw = raw_hwnd.0 as isize;
        let _ = win.run_on_main_thread(move || {
            let hwnd = hwnd_raw as HWND;
            TEMP_FRONT_ACTIVE.store(false, Ordering::Relaxed);
            unsafe {
                SetWindowPos(
                    hwnd,
                    HWND_BOTTOM,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
            }
        });
    }

    pub fn get_cursor_pos() -> Option<(i32, i32)> {
        let mut pt = POINT { x: 0, y: 0 };
        if unsafe { GetCursorPos(&mut pt) } != 0 {
            Some((pt.x, pt.y))
        } else {
            None
        }
    }

    pub fn move_window_direct(win: &WebviewWindow, x: i32, y: i32) {
        let Ok(raw_hwnd) = win.hwnd() else {
            return;
        };
        let hwnd = raw_hwnd.0 as HWND;
        unsafe {
            SetWindowPos(
                hwnd,
                std::ptr::null_mut(),
                x,
                y,
                0,
                0,
                SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
            );
        }
    }

    pub fn set_window_rect_direct(win: &WebviewWindow, x: i32, y: i32, w: i32, h: i32) {
        let Ok(raw_hwnd) = win.hwnd() else {
            return;
        };
        let hwnd = raw_hwnd.0 as HWND;
        unsafe {
            SetWindowPos(
                hwnd,
                std::ptr::null_mut(),
                x,
                y,
                w,
                h,
                SWP_NOZORDER | SWP_NOACTIVATE,
            );
        }
    }

    pub fn monitor_work_rect(x: i32, y: i32) -> (i32, i32, i32, i32) {
        unsafe {
            let mon = MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONEAREST);
            if mon.is_null() {
                return (0, 0, 1920, 1080);
            }
            let mut info: MONITORINFO = std::mem::zeroed();
            info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
            if GetMonitorInfoW(mon, &mut info) == 0 {
                return (0, 0, 1920, 1080);
            }
            (
                info.rcWork.left,
                info.rcWork.top,
                info.rcWork.right,
                info.rcWork.bottom,
            )
        }
    }

    pub fn is_point_on_any_monitor(x: i32, y: i32) -> bool {
        unsafe {
            let mon = MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONULL);
            !mon.is_null()
        }
    }

    pub fn clamp_to_monitor_work_area(x: i32, y: i32, w: i32, h: i32) -> (i32, i32) {
        unsafe {
            let mon = MonitorFromPoint(POINT { x: x + w / 2, y: y + 24 }, MONITOR_DEFAULTTONEAREST);
            if mon.is_null() {
                return (x.max(0), y.max(0));
            }
            let mut info: MONITORINFO = std::mem::zeroed();
            info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
            if GetMonitorInfoW(mon, &mut info) == 0 {
                return (x.max(0), y.max(0));
            }
            let rc = info.rcWork;
            let min_x = rc.left + 4;
            let max_x = (rc.right - w - 4).max(min_x);
            let min_y = rc.top + 4;
            let max_y = (rc.bottom - h - 4).max(min_y);
            (x.clamp(min_x, max_x), y.clamp(min_y, max_y))
        }
    }

    struct RebindRequest {
        shortcut: Option<ParsedShortcut>,
        raw_label: String,
        reply: mpsc::SyncSender<Result<(), String>>,
    }

    pub struct HotkeyController {
        thread_id: u32,
        tx: mpsc::Sender<RebindRequest>,
    }

    impl HotkeyController {
        pub fn start(app: AppHandle) -> Self {
            let (tx, rx) = mpsc::channel::<RebindRequest>();
            let (tid_tx, tid_rx) = mpsc::sync_channel::<u32>(1);

            thread::spawn(move || {
                let tid = unsafe { GetCurrentThreadId() };
                let _ = tid_tx.send(tid);

                let mut active: Option<ParsedShortcut> = None;
                let mut msg: MSG = unsafe { std::mem::zeroed() };

                loop {
                    let res = unsafe { GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) };
                    if res <= 0 {
                        break;
                    }
                    if msg.message == WM_HOTKEY && msg.wParam as i32 == HOTKEY_ID {
                        trigger_quick_capture(&app);
                    } else if msg.message == WM_APP_REBIND {
                        while let Ok(req) = rx.try_recv() {
                            let prev = active;
                            if prev.is_some() {
                                unsafe {
                                    UnregisterHotKey(std::ptr::null_mut(), HOTKEY_ID);
                                }
                                active = None;
                            }
                            let outcome = if let Some(next) = req.shortcut {
                                let mut mods = MOD_NOREPEAT;
                                if next.alt { mods |= MOD_ALT; }
                                if next.ctrl { mods |= MOD_CONTROL; }
                                if next.shift { mods |= MOD_SHIFT; }
                                if next.win { mods |= MOD_WIN; }
                                let ok = unsafe {
                                    RegisterHotKey(std::ptr::null_mut(), HOTKEY_ID, mods, next.vk)
                                };
                                if ok != 0 {
                                    active = Some(next);
                                    Ok(())
                                } else {
                                    // Roll back previous shortcut if one existed
                                    if let Some(old) = prev {
                                        let mut old_mods = MOD_NOREPEAT;
                                        if old.alt { old_mods |= MOD_ALT; }
                                        if old.ctrl { old_mods |= MOD_CONTROL; }
                                        if old.shift { old_mods |= MOD_SHIFT; }
                                        if old.win { old_mods |= MOD_WIN; }
                                        let restored = unsafe {
                                            RegisterHotKey(std::ptr::null_mut(), HOTKEY_ID, old_mods, old.vk)
                                        };
                                        if restored != 0 {
                                            active = Some(old);
                                        }
                                    }
                                    Err(format!(
                                        "快捷键 {} 已被其他程序占用，请更换其他组合",
                                        req.raw_label
                                    ))
                                }
                            } else {
                                Ok(())
                            };
                            let _ = req.reply.send(outcome);
                        }
                    }
                }

                if active.is_some() {
                    unsafe {
                        UnregisterHotKey(std::ptr::null_mut(), HOTKEY_ID);
                    }
                }
            });

            let thread_id = tid_rx.recv().unwrap_or(0);
            Self { thread_id, tx }
        }

        pub fn bind(&self, raw: &str) -> Result<(), String> {
            let parsed = if raw.trim().is_empty() {
                None
            } else {
                Some(parse_shortcut(raw)?)
            };
            let (reply_tx, reply_rx) = mpsc::sync_channel(1);
            self.tx
                .send(RebindRequest {
                    shortcut: parsed,
                    raw_label: raw.trim().to_string(),
                    reply: reply_tx,
                })
                .map_err(|_| "全局快捷键服务未就绪".to_string())?;
            unsafe {
                PostThreadMessageW(self.thread_id, WM_APP_REBIND, 0, 0);
            }
            reply_rx
                .recv()
                .map_err(|_| "全局快捷键响应超时".to_string())?
        }
    }

    impl Drop for HotkeyController {
        fn drop(&mut self) {
            if self.thread_id != 0 {
                unsafe {
                    PostThreadMessageW(self.thread_id, WM_QUIT, 0, 0);
                }
            }
        }
    }
}

#[cfg(not(windows))]
mod win_impl {
    use tauri::{AppHandle, WebviewWindow};

    pub struct HotkeyController;
    impl HotkeyController {
        pub fn start(_app: AppHandle) -> Self {
            Self
        }
        pub fn bind(&self, _raw: &str) -> Result<(), String> {
            Ok(())
        }
    }

    pub fn apply_native_backdrop(_win: &WebviewWindow, _opacity: u8) {}
    pub fn apply_layer_to_window(win: &WebviewWindow, layer: &str) {
        let _ = win.set_always_on_top(layer != "desktop");
    }
    pub fn lift_for_quick_capture(_win: &WebviewWindow, _layer: &str) {}
    pub fn restore_desktop_layer_after_quick(_win: &WebviewWindow) {}
    pub fn get_cursor_pos() -> Option<(i32, i32)> {
        None
    }
    pub fn move_window_direct(_win: &WebviewWindow, _x: i32, _y: i32) {}
    pub fn set_window_rect_direct(_win: &WebviewWindow, _x: i32, _y: i32, _w: i32, _h: i32) {}
    pub fn monitor_work_rect(_x: i32, _y: i32) -> (i32, i32, i32, i32) {
        (0, 0, 1920, 1080)
    }
    pub fn is_point_on_any_monitor(_x: i32, _y: i32) -> bool {
        true
    }
    pub fn clamp_to_monitor_work_area(x: i32, y: i32, _w: i32, _h: i32) -> (i32, i32) {
        (x.max(0), y.max(0))
    }
}

use win_impl::{
    apply_layer_to_window, apply_native_backdrop, clamp_to_monitor_work_area, get_cursor_pos,
    is_point_on_any_monitor, lift_for_quick_capture, monitor_work_rect, move_window_direct,
    restore_desktop_layer_after_quick, set_window_rect_direct, HotkeyController,
};

pub fn restore_desktop_layer_on_blur(app: &AppHandle) {
    let state = read_state(app);
    if state.layer == "desktop" {
        if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
            restore_desktop_layer_after_quick(&win);
        }
    }
}

pub fn register_global_shortcut(app: &AppHandle, raw: &str) -> Result<(), String> {
    let runtime = app.state::<FloatingRuntime>();
    let mut guard = runtime
        .hotkey_manager
        .lock()
        .map_err(|_| "全局快捷键状态锁不可用".to_string())?;
    if guard.is_none() {
        *guard = Some(HotkeyController::start(app.clone()));
    }
    if let Some(controller) = guard.as_ref() {
        controller.bind(raw)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_standard_global_shortcuts() {
        let parsed = parse_shortcut("Alt+Shift+Space").unwrap();
        assert!(parsed.alt);
        assert!(parsed.shift);
        assert!(!parsed.ctrl);
        assert_eq!(parsed.vk, 0x20);

        let alt_k = parse_shortcut("Ctrl+Alt+D").unwrap();
        assert!(alt_k.ctrl);
        assert!(alt_k.alt);
        assert_eq!(alt_k.vk, u32::from(b'D'));
    }

    #[test]
    fn rejects_invalid_shortcuts() {
        assert!(parse_shortcut("Space").is_err());
        assert!(parse_shortcut("Alt+Shift").is_err());
        assert!(parse_shortcut("Alt+A+B").is_err());
    }

    #[test]
    fn normalizes_views_layers_and_opacity() {
        assert_eq!(normalize_view("month-board"), "month-board");
        assert_eq!(normalize_view("unknown"), "today");
        assert_eq!(normalize_expanded_view("month-board"), "month-board");
        assert_eq!(normalize_expanded_view("month-compact"), "month-compact");
        assert_eq!(normalize_expanded_view("capsule"), "today");
        assert_eq!(normalize_layer("desktop"), "desktop");
        assert_eq!(normalize_layer("weird"), "top");
        assert_eq!(clamp_opacity(-5), 0);
        assert_eq!(clamp_opacity(28), 28);
        assert_eq!(clamp_opacity(100), 75);
        assert_eq!(clamp_height_for_view("today", 200.0), 340.0);
        assert_eq!(clamp_height_for_view("today", 620.0), 620.0);
        assert_eq!(clamp_height_for_view("today", 1200.0), 860.0);
        assert_eq!(clamp_height_for_view("month-compact", 350.0), 440.0);
        assert_eq!(clamp_width_for_view("month-board", 300.0), 500.0);
        assert_eq!(clamp_width_for_view("month-board", 880.0), 880.0);
        assert_eq!(clamp_width_for_view("month-board", 2000.0), 1280.0);
    }

    #[test]
    fn startup_visibility_follows_launch_on_start_only() {
        assert!(!should_show_floating_on_startup(false));
        assert!(should_show_floating_on_startup(true));
    }
}
