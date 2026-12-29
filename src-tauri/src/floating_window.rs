use std::sync::{
    atomic::{AtomicBool, AtomicIsize, AtomicU64, AtomicU8, Ordering},
    Mutex,
};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, WebviewUrl, WebviewWindow,
};

use crate::AppState;

// Docking and dragging need one continuous desktop. AppKit and CoreGraphics
// share points, while Windows APIs use physical desktop pixels. Convert Tauri
// geometry at this boundary only, including the two auxiliary windows.
#[cfg(target_os = "macos")]
pub(crate) use tauri::{LogicalPosition as DesktopPosition, LogicalSize as DesktopSize};
#[cfg(not(target_os = "macos"))]
pub(crate) use tauri::{PhysicalPosition as DesktopPosition, PhysicalSize as DesktopSize};

pub(crate) trait DesktopGeometry {
    fn desktop_position(&self) -> tauri::Result<DesktopPosition<i32>>;
    fn desktop_size(&self) -> tauri::Result<DesktopSize<u32>>;
    fn desktop_scale(&self) -> f64;
}

impl DesktopGeometry for WebviewWindow {
    fn desktop_position(&self) -> tauri::Result<DesktopPosition<i32>> {
        let pos = self.outer_position()?;
        #[cfg(target_os = "macos")]
        let pos = pos.to_logical(self.scale_factor()?);
        Ok(pos)
    }

    fn desktop_size(&self) -> tauri::Result<DesktopSize<u32>> {
        let size = self.outer_size()?;
        #[cfg(target_os = "macos")]
        let size = size.to_logical(self.scale_factor()?);
        Ok(size)
    }

    fn desktop_scale(&self) -> f64 {
        if cfg!(target_os = "macos") { 1.0 } else { self.scale_factor().unwrap_or(1.0) }
    }
}

pub const FLOATING_LABEL: &str = "floating";
pub const DEFAULT_SHORTCUT: &str = "Ctrl+Alt+D";
pub const DEFAULT_FLOATING_VISIBLE: bool = true;
pub const DEFAULT_LAUNCH_ON_START: bool = true;

pub const KEY_VISIBLE: &str = "ui.floating.visible";
pub const KEY_VIEW: &str = "ui.floating.view";
pub const KEY_LAST_EXPANDED_VIEW: &str = "ui.floating.last_expanded_view";
pub const KEY_LAYER: &str = "ui.floating.layer";
pub const KEY_MAIN_THEME_MODE: &str = "ui.theme_mode";
pub const KEY_THEME: &str = "ui.floating.theme";
pub const KEY_OPACITY: &str = "ui.floating.opacity_v4";
pub const KEY_HOVER_CLARIFY: &str = "ui.floating.hover_clarify";
pub const KEY_LOCKED: &str = "ui.floating.locked";
pub const KEY_EDGE_SNAP: &str = "ui.floating.edge_snap";
pub const KEY_DOCKED_EDGE: &str = "ui.floating.docked_edge";
pub const KEY_SHORTCUT: &str = "ui.floating.shortcut";
pub const KEY_LAUNCH_ON_START: &str = "ui.floating.launch_on_start";
pub const KEY_POS_X: &str = "ui.floating.pos_x";
pub const KEY_POS_Y: &str = "ui.floating.pos_y";
pub const KEY_HEIGHT_TODAY: &str = "ui.floating.height_today";
pub const KEY_HEIGHT_WEEK_COMPACT: &str = "ui.floating.height_week_compact";
pub const KEY_HEIGHT_WEEK_BOARD: &str = "ui.floating.height_week_board";
pub const KEY_WIDTH_WEEK_BOARD: &str = "ui.floating.width_week_board";
pub const KEY_HEIGHT_MONTH_COMPACT: &str = "ui.floating.height_month_compact";
pub const KEY_HEIGHT_MONTH_BOARD: &str = "ui.floating.height_month_board";
pub const KEY_WIDTH_MONTH_BOARD: &str = "ui.floating.width_month_board";
pub const KEY_SHARED_COMPACT_HEIGHT: &str = "ui.floating.shared_compact_height";
pub const KEY_SHARED_BOARD_HEIGHT: &str = "ui.floating.shared_board_height";
pub const KEY_SHARED_BOARD_WIDTH: &str = "ui.floating.shared_board_width";

const COMPACT_WIDTH: f64 = 364.0;
const NOTES_WING_WIDTH: f64 = 340.0;
const SHARED_DEFAULT_COMPACT_HEIGHT: f64 = 540.0;
const SHARED_DEFAULT_BOARD_HEIGHT: f64 = 540.0;
const SHARED_MAX_HEIGHT: f64 = 900.0;
const SHARED_DEFAULT_BOARD_WIDTH: f64 = 760.0;
const SHARED_MAX_BOARD_WIDTH: f64 = 1280.0;
const LEGACY_COMPACT_HEIGHT_KEYS: [&str; 3] = [
    KEY_HEIGHT_TODAY,
    KEY_HEIGHT_WEEK_COMPACT,
    KEY_HEIGHT_MONTH_COMPACT,
];
const LEGACY_BOARD_HEIGHT_KEYS: [&str; 2] = [KEY_HEIGHT_WEEK_BOARD, KEY_HEIGHT_MONTH_BOARD];
const LEGACY_BOARD_WIDTH_KEYS: [&str; 2] = [KEY_WIDTH_WEEK_BOARD, KEY_WIDTH_MONTH_BOARD];
const DOCK_SNAP_THRESHOLD_LOGICAL: f64 = 24.0;
const DOCK_UNDOCK_OFFSET_LOGICAL: f64 = 32.0;
const DOCK_TAB_THICKNESS_LOGICAL: f64 = 10.0;
const DOCK_TAB_VERTICAL_HEIGHT_LOGICAL: f64 = 108.0;
const DOCK_TAB_TOP_WIDTH_LOGICAL: f64 = 132.0;
const DOCK_TAB_CAPSULE_SIDE_HEIGHT_LOGICAL: f64 = 46.0;
const DOCK_TAB_CAPSULE_TOP_WIDTH_LOGICAL: f64 = 132.0;
const DOCK_TAB_MIN_EXTENT_PX: i32 = 8;
const DOCK_COLLAPSE_DRIFT_TOLERANCE_PX: i32 = 4;
const DOCK_WAKE_SUPPRESS_MS: u64 = 350;
const DOCK_WAKE_CURSOR_MOVE_THRESHOLD_PX: i32 = 2;
const DISPLAY_RECOVERY_INITIAL_MS: u64 = 40;
const DISPLAY_RECOVERY_FOLLOWUP_MS: u64 = 350;
const DOCK_ANIM_DURATION_MS: u64 = 160;
const DOCK_TAB_ANIM_DURATION_MS: u64 = 64;
const DOCK_SWAP_SETTLE_MS: u64 = 24;
const DOCK_CLIP_PREP_SETTLE_MS: u64 = 24;
const DOCK_CLIP_COLLAPSE_CLOAK_MS: u64 = 36;
const DOCK_CLIP_EXPAND_CLOAK_MS: u64 = 44;
const DOCK_CLIP_FINISH_PAD_MS: u64 = 40;
const DOCK_ANIM_FRAME_MS: u64 = 12;
const NOTES_WING_OPEN_MS: u64 = 220;
const NOTES_WING_CLOSE_MS: u64 = 195;
const NOTES_WING_WATCHDOG_MS: u64 = 950;
const DOCK_HOVER_EXPAND_MS: u64 = 90;
const DOCK_LEAVE_COLLAPSE_MS: u64 = 420;
const DOCK_WATCH_TICK_MS: u64 = 45;
const DOCK_IDLE_TICK_MS: u64 = 240;
const TOPMOST_GUARD_INTERVAL_MS: u64 = 2000;
const WORK_AREA_WATCH_INTERVAL_MS: u64 = 350;
#[cfg(windows)]
const THIRD_PARTY_EDGE_BAR_CACHE_TTL_MS: u64 = 250;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FloatingStateDto {
    pub visible: bool,
    pub view: String,
    pub last_expanded_view: String,
    pub layer: String,
    pub theme: String,
    pub opacity: u8,
    pub hover_clarify: bool,
    pub locked: bool,
    pub edge_snap: bool,
    pub docked_edge: String,
    pub dock_collapsed: bool,
    pub notes_open: bool,
    pub notes_side: String,
    #[serde(default)]
    pub notes_bridged: bool,
    pub shortcut: String,
    pub launch_on_start: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MainFocusRequest {
    pub date: Option<String>,
    pub task_id: Option<String>,
    pub calendar_view: Option<String>,
    pub module: Option<String>,
    pub note_id: Option<String>,
}

#[derive(Debug, Clone, Copy)]
struct DragSession {
    start_cursor_x: i32,
    start_cursor_y: i32,
    start_win_x: i32,
    start_win_y: i32,
    w_log: f64,
    h_log: f64,
    edge_snap: bool,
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ViewHorizontalAnchor {
    Left,
    Right,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ViewResizeAnchor {
    pub horizontal: ViewHorizontalAnchor,
    /// Left edge X (when `Left`) or right edge X (when `Right`) in physical pixels.
    pub anchor_edge_x: i32,
    /// Pre-clamp top Y in physical pixels so expanding near the bottom edge and
    /// collapsing back restores the original vertical position.
    pub origin_y: i32,
}

#[derive(Debug, Clone, Copy)]
struct NotesGlideSpec {
    gen: u64,
    start_rect: (i32, i32, i32, i32),
    target_rect: (i32, i32, i32, i32),
    scale: f64,
    bridged: bool,
    can_glide: bool,
    wing_side: &'static str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WakeCursorGuard {
    Inactive,
    PendingAnchor,
    Anchored(i32, i32),
}

pub struct FloatingRuntime {
    #[cfg(any(windows, target_os = "macos"))]
    hotkey_manager: Mutex<Option<win_impl::HotkeyController>>,
    window_create_lock: Mutex<()>,
    capsule_quick_open: AtomicBool,
    notes_wing_open: AtomicBool,
    notes_wing_side: AtomicU8, // 0 = left, 1 = right
    notes_anim_gen: AtomicU64,
    notes_animating: AtomicBool,
    notes_cloaked: AtomicBool,
    notes_glide: Mutex<Option<NotesGlideSpec>>,
    pos_save_gen: AtomicU64,
    drag_session: Mutex<Option<DragSession>>,
    resize_session: Mutex<Option<ResizeSession>>,
    drag_active: AtomicBool,
    resize_active: AtomicBool,
    active_dock_edge: AtomicU8,
    active_view_capsule: AtomicBool,
    view_anchor: Mutex<Option<ViewResizeAnchor>>,
    dock_expanded_rect: Mutex<Option<(i32, i32, i32, i32)>>,
    dock_collapsed: AtomicBool,
    capsule_menu_open: AtomicBool,
    dock_hold: AtomicBool,
    dock_hold_seq: AtomicU64,
    dock_anim_gen: AtomicU64,
    dock_animating: AtomicBool,
    dock_cloaked: AtomicBool,
    dock_clip_gen: AtomicU64,
    dock_grace_until_ms: AtomicU64,
    dock_watcher_started: AtomicBool,
    display_off: AtomicBool,
    dock_wake_suppress_until_ms: AtomicU64,
    wake_cursor_guard: Mutex<WakeCursorGuard>,
    display_recovery_gen: AtomicU64,
    main_is_dark: AtomicBool,
    previous_foreground_hwnd: AtomicIsize,
}

impl FloatingRuntime {
    pub fn new() -> Self {
        Self {
            #[cfg(any(windows, target_os = "macos"))]
            hotkey_manager: Mutex::new(None),
            window_create_lock: Mutex::new(()),
            capsule_quick_open: AtomicBool::new(false),
            notes_wing_open: AtomicBool::new(false),
            notes_wing_side: AtomicU8::new(0),
            notes_anim_gen: AtomicU64::new(0),
            notes_animating: AtomicBool::new(false),
            notes_cloaked: AtomicBool::new(false),
            notes_glide: Mutex::new(None),
            pos_save_gen: AtomicU64::new(0),
            drag_session: Mutex::new(None),
            resize_session: Mutex::new(None),
            drag_active: AtomicBool::new(false),
            resize_active: AtomicBool::new(false),
            active_dock_edge: AtomicU8::new(0),
            active_view_capsule: AtomicBool::new(false),
            view_anchor: Mutex::new(None),
            dock_expanded_rect: Mutex::new(None),
            dock_collapsed: AtomicBool::new(false),
            capsule_menu_open: AtomicBool::new(false),
            dock_hold: AtomicBool::new(false),
            dock_hold_seq: AtomicU64::new(0),
            dock_anim_gen: AtomicU64::new(0),
            dock_animating: AtomicBool::new(false),
            dock_cloaked: AtomicBool::new(false),
            dock_clip_gen: AtomicU64::new(0),
            dock_grace_until_ms: AtomicU64::new(0),
            dock_watcher_started: AtomicBool::new(false),
            display_off: AtomicBool::new(false),
            dock_wake_suppress_until_ms: AtomicU64::new(0),
            wake_cursor_guard: Mutex::new(WakeCursorGuard::Inactive),
            display_recovery_gen: AtomicU64::new(0),
            main_is_dark: AtomicBool::new(false),
            previous_foreground_hwnd: AtomicIsize::new(0),
        }
    }

    fn panel_flag(&self, view: &str) -> Option<&AtomicBool> {
        match view {
            "capsule" => Some(&self.capsule_quick_open),
            _ => None,
        }
    }

    fn panel_open(&self, view: &str) -> bool {
        self.panel_flag(view).is_some_and(|flag| flag.load(Ordering::SeqCst))
    }

    fn close_panel(&self, view: &str) -> bool {
        if view == "capsule" { self.capsule_menu_open.store(false, Ordering::SeqCst); }
        self.panel_flag(view).is_some_and(|flag| flag.swap(false, Ordering::SeqCst))
    }
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
pub fn dock_tab_size_px(edge: &str, scale: f64) -> (i32, i32) {
    dock_tab_size_for_capsule_px(edge, false, scale)
}

pub fn dock_tab_size_for_view_px(edge: &str, view: &str, scale: f64) -> (i32, i32) {
    dock_tab_size_for_capsule_px(edge, normalize_view(view) == "capsule", scale)
}

pub fn dock_tab_size_for_capsule_px(edge: &str, is_capsule: bool, scale: f64) -> (i32, i32) {
    let s = scale.max(1.0);
    let thickness = (DOCK_TAB_THICKNESS_LOGICAL * s).round() as i32;
    match (normalize_docked_edge(edge), is_capsule) {
        ("top" | "bottom", true) => (
            (DOCK_TAB_CAPSULE_TOP_WIDTH_LOGICAL * s).round() as i32,
            thickness,
        ),
        ("top" | "bottom", false) => (
            (DOCK_TAB_TOP_WIDTH_LOGICAL * s).round() as i32,
            thickness,
        ),
        (_, true) => (
            thickness,
            (DOCK_TAB_CAPSULE_SIDE_HEIGHT_LOGICAL * s).round() as i32,
        ),
        (_, false) => (
            thickness,
            (DOCK_TAB_VERTICAL_HEIGHT_LOGICAL * s).round() as i32,
        ),
    }
}

fn remember_expanded_rect(app: &AppHandle, rect: (i32, i32, i32, i32)) {
    if let Some(rt) = app.try_state::<FloatingRuntime>() {
        if let Ok(mut guard) = rt.dock_expanded_rect.lock() {
            *guard = Some(rect);
        }
    }
}

fn read_remembered_expanded_rect(app: &AppHandle) -> Option<(i32, i32, i32, i32)> {
    app.try_state::<FloatingRuntime>()
        .and_then(|rt| rt.dock_expanded_rect.lock().ok().and_then(|g| *g))
}

fn clear_remembered_expanded_rect(app: &AppHandle) {
    if let Some(rt) = app.try_state::<FloatingRuntime>() {
        if let Ok(mut guard) = rt.dock_expanded_rect.lock() {
            *guard = None;
        }
    }
}

fn set_dock_grace(app: &AppHandle, duration_ms: u64) {
    if let Some(rt) = app.try_state::<FloatingRuntime>() {
        rt.dock_grace_until_ms
            .store(now_epoch_ms().saturating_add(duration_ms), Ordering::Relaxed);
    }
}

fn arm_wake_expand_suppression(app: &AppHandle) {
    if let Some(rt) = app.try_state::<FloatingRuntime>() {
        rt.dock_wake_suppress_until_ms.store(
            now_epoch_ms().saturating_add(DOCK_WAKE_SUPPRESS_MS),
            Ordering::SeqCst,
        );
        let anchor = get_cursor_pos()
            .map(|(x, y)| WakeCursorGuard::Anchored(x, y))
            .unwrap_or(WakeCursorGuard::PendingAnchor);
        if let Ok(mut guard) = rt.wake_cursor_guard.lock() {
            *guard = anchor;
        }
    }
}

fn clear_wake_expand_suppression(app: &AppHandle) {
    if let Some(rt) = app.try_state::<FloatingRuntime>() {
        rt.dock_wake_suppress_until_ms.store(0, Ordering::SeqCst);
        if let Ok(mut guard) = rt.wake_cursor_guard.lock() {
            *guard = WakeCursorGuard::Inactive;
        }
    }
}

pub fn should_suppress_expand_after_wake(
    guard: &mut WakeCursorGuard,
    cursor: (i32, i32),
    in_cooldown: bool,
) -> bool {
    if in_cooldown {
        if *guard == WakeCursorGuard::PendingAnchor {
            *guard = WakeCursorGuard::Anchored(cursor.0, cursor.1);
        }
        return true;
    }
    match *guard {
        WakeCursorGuard::Inactive => false,
        WakeCursorGuard::PendingAnchor => {
            *guard = WakeCursorGuard::Anchored(cursor.0, cursor.1);
            true
        }
        WakeCursorGuard::Anchored(ax, ay) => {
            if (cursor.0 - ax).abs() >= DOCK_WAKE_CURSOR_MOVE_THRESHOLD_PX
                || (cursor.1 - ay).abs() >= DOCK_WAKE_CURSOR_MOVE_THRESHOLD_PX
            {
                *guard = WakeCursorGuard::Inactive;
                false
            } else {
                true
            }
        }
    }
}

pub fn collapsed_dock_reposition_target(
    edge: &str,
    win_rect: (i32, i32, i32, i32),
    work_rect: (i32, i32, i32, i32),
    tab_size: (i32, i32),
) -> Option<(i32, i32, i32, i32)> {
    let (win_left, win_top, win_right, win_bottom) = win_rect;
    let cur_w = (win_right - win_left).max(1);
    let cur_h = (win_bottom - win_top).max(1);
    let (target_x, target_y, target_w, target_h) =
        docked_collapsed_rect(edge, win_rect, work_rect, tab_size)?;
    if (win_left - target_x).abs() > DOCK_COLLAPSE_DRIFT_TOLERANCE_PX
        || (win_top - target_y).abs() > DOCK_COLLAPSE_DRIFT_TOLERANCE_PX
        || (cur_w - target_w).abs() > DOCK_COLLAPSE_DRIFT_TOLERANCE_PX
        || (cur_h - target_h).abs() > DOCK_COLLAPSE_DRIFT_TOLERANCE_PX
    {
        Some((target_x, target_y, target_w, target_h))
    } else {
        None
    }
}

/// Compute a corrected `(x, y)` for an expanded docked window when the monitor work area shifts
/// (for example, when a top/side taskbar appears or `SPI_SETWORKAREA` changes) so the window
/// header and docked edge never stay hidden behind the taskbar.
pub fn expanded_dock_reposition_target(
    edge: &str,
    win_rect: (i32, i32, i32, i32),
    work_rect: (i32, i32, i32, i32),
) -> Option<(i32, i32)> {
    let (win_left, win_top, win_right, win_bottom) = win_rect;
    let (work_left, work_top, work_right, work_bottom) = work_rect;
    let w = (win_right - win_left).max(1);
    let h = (win_bottom - win_top).max(1);
    let (target_x, target_y) = docked_expanded_pos(edge, win_left, win_top, w, h, work_rect)?;
    let needs_move = match normalize_docked_edge(edge) {
        "top" => {
            (win_top - target_y).abs() > DOCK_COLLAPSE_DRIFT_TOLERANCE_PX
                || win_left < work_left
                || win_right > work_right
        }
        "bottom" => {
            (win_bottom - work_bottom).abs() > DOCK_COLLAPSE_DRIFT_TOLERANCE_PX
                || win_left < work_left
                || win_right > work_right
        }
        "left" => {
            (win_left - target_x).abs() > DOCK_COLLAPSE_DRIFT_TOLERANCE_PX
                || win_top < work_top
                || win_bottom > work_bottom
        }
        "right" => {
            (win_right - work_right).abs() > DOCK_COLLAPSE_DRIFT_TOLERANCE_PX
                || win_top < work_top
                || win_bottom > work_bottom
        }
        _ => false,
    };
    if needs_move
        && ((win_left - target_x).abs() > DOCK_COLLAPSE_DRIFT_TOLERANCE_PX
            || (win_top - target_y).abs() > DOCK_COLLAPSE_DRIFT_TOLERANCE_PX)
    {
        Some((target_x, target_y))
    } else {
        None
    }
}

/// Shrink `work_rect` so it never overlaps any visible taskbar strip anchored along an edge of
/// `mon_rect`. This protects docked/collapsed floating windows when Windows `rcWork` does not
/// exclude a top/side taskbar (e.g., revealed auto-hide taskbars, Windows 11 third-party top
/// taskbar tools, secondary-monitor taskbars, or delayed `SPI_SETWORKAREA` updates).
pub fn apply_taskbar_work_insets(
    mon_rect: (i32, i32, i32, i32),
    work_rect: (i32, i32, i32, i32),
    taskbar_rects: &[(i32, i32, i32, i32)],
) -> (i32, i32, i32, i32) {
    let (ml, mt, mr, mb) = mon_rect;
    let mw = (mr - ml).max(1);
    let mh = (mb - mt).max(1);
    let (mut wl, mut wt, mut wr, mut wb) = (
        work_rect.0.clamp(ml, mr),
        work_rect.1.clamp(mt, mb),
        work_rect.2.clamp(ml, mr),
        work_rect.3.clamp(mt, mb),
    );
    let edge_margin = 16;
    let min_span_w = (mw / 6).max(160).min(mw);
    let min_span_h = (mh / 6).max(160).min(mh);

    for &(tl, tt, tr, tb) in taskbar_rects {
        let il = tl.max(ml);
        let it = tt.max(mt);
        let ir = tr.min(mr);
        let ib = tb.min(mb);
        if ir <= il || ib <= it {
            continue;
        }
        let iw = ir - il;
        let ih = ib - it;
        let horizontal = iw > ih && ih <= mh / 3 && iw >= min_span_w;
        let vertical = ih > iw && iw <= mw / 3 && ih >= min_span_h;
        if horizontal {
            if it <= mt + edge_margin {
                let next_wt = wt.max(ib);
                if wb - next_wt >= mh / 2 {
                    wt = next_wt;
                }
            } else if ib >= mb - edge_margin {
                let next_wb = wb.min(it);
                if next_wb - wt >= mh / 2 {
                    wb = next_wb;
                }
            }
        } else if vertical {
            if il <= ml + edge_margin {
                let next_wl = wl.max(ir);
                if wr - next_wl >= mw / 2 {
                    wl = next_wl;
                }
            } else if ir >= mr - edge_margin {
                let next_wr = wr.min(il);
                if next_wr - wl >= mw / 2 {
                    wr = next_wr;
                }
            }
        }
    }

    (wl, wt, wr, wb)
}

/// Returns `true` when a top-level Win32 window's extended style matches a non-click-through
/// always-on-top desktop bar/tool window (`WS_EX_TOPMOST | WS_EX_TOOLWINDOW` without
/// `WS_EX_TRANSPARENT`), such as DeskGlaze's top bar surface.
pub fn is_third_party_edge_bar_window_style(ex_style: isize) -> bool {
    const WS_EX_TOPMOST_BIT: usize = 0x0000_0008;
    const WS_EX_TRANSPARENT_BIT: usize = 0x0000_0020;
    const WS_EX_TOOLWINDOW_BIT: usize = 0x0000_0080;
    let bits = ex_style as usize;
    (bits & WS_EX_TOPMOST_BIT) != 0
        && (bits & WS_EX_TOOLWINDOW_BIT) != 0
        && (bits & WS_EX_TRANSPARENT_BIT) == 0
}

/// Shrink `work_rect` for visible third-party full-span topmost edge bars (for example, DeskGlaze's
/// full-width top bar when it does not shrink Windows `rcWork`).
///
/// Stricter than `apply_taskbar_work_insets`: requires a substantial majority span (`>= 75%` of the
/// monitor edge) and thin bar thickness (`<= 12%` of the orthogonal monitor extent, min 48px) so
/// partial-width floating docks, IME status bars, and small topmost widgets never shrink `work_rect`.
pub fn apply_third_party_edge_bar_insets(
    mon_rect: (i32, i32, i32, i32),
    work_rect: (i32, i32, i32, i32),
    edge_bar_rects: &[(i32, i32, i32, i32)],
) -> (i32, i32, i32, i32) {
    let (ml, mt, mr, mb) = mon_rect;
    let mw = (mr - ml).max(1);
    let mh = (mb - mt).max(1);
    let (mut wl, mut wt, mut wr, mut wb) = (
        work_rect.0.clamp(ml, mr),
        work_rect.1.clamp(mt, mb),
        work_rect.2.clamp(ml, mr),
        work_rect.3.clamp(mt, mb),
    );
    let edge_margin = 16;
    let max_bar_h = ((mh * 3) / 25).max(48);
    let max_bar_w = ((mw * 3) / 25).max(48);

    for &(tl, tt, tr, tb) in edge_bar_rects {
        let il = tl.max(ml);
        let it = tt.max(mt);
        let ir = tr.min(mr);
        let ib = tb.min(mb);
        if ir <= il || ib <= it {
            continue;
        }
        let iw = ir - il;
        let ih = ib - it;
        let horizontal = iw > ih && iw.saturating_mul(4) >= mw.saturating_mul(3) && ih <= max_bar_h;
        let vertical = ih > iw && ih.saturating_mul(4) >= mh.saturating_mul(3) && iw <= max_bar_w;
        if horizontal {
            if it <= mt + edge_margin {
                let next_wt = wt.max(ib);
                if wb - next_wt >= mh / 2 {
                    wt = next_wt;
                }
            } else if ib >= mb - edge_margin {
                let next_wb = wb.min(it);
                if next_wb - wt >= mh / 2 {
                    wb = next_wb;
                }
            }
        } else if vertical {
            if il <= ml + edge_margin {
                let next_wl = wl.max(ir);
                if wr - next_wl >= mw / 2 {
                    wl = next_wl;
                }
            } else if ir >= mr - edge_margin {
                let next_wr = wr.min(il);
                if next_wr - wl >= mw / 2 {
                    wr = next_wr;
                }
            }
        }
    }

    (wl, wt, wr, wb)
}

/// Apply native Windows taskbar insets followed by third-party full-span topmost edge bar insets.
pub fn apply_effective_work_insets(
    mon_rect: (i32, i32, i32, i32),
    work_rect: (i32, i32, i32, i32),
    taskbar_rects: &[(i32, i32, i32, i32)],
    edge_bar_rects: &[(i32, i32, i32, i32)],
) -> (i32, i32, i32, i32) {
    let with_taskbars = apply_taskbar_work_insets(mon_rect, work_rect, taskbar_rects);
    apply_third_party_edge_bar_insets(mon_rect, with_taskbars, edge_bar_rects)
}

/// Returns `true` if two monitor `(mon_rect, work_rect)` snapshots differ in geometry or effective
/// work area, regardless of monitor enumeration order.
pub fn work_area_snapshot_changed(
    prev: &[((i32, i32, i32, i32), (i32, i32, i32, i32))],
    next: &[((i32, i32, i32, i32), (i32, i32, i32, i32))],
) -> bool {
    if prev.len() != next.len() {
        return true;
    }
    if prev == next {
        return false;
    }
    let mut a = prev.to_vec();
    let mut b = next.to_vec();
    a.sort_unstable();
    b.sort_unstable();
    a != b
}

/// Clamp an undocked window rect into `work_rect` ONLY when it actually overlaps outside
/// `work_rect` (e.g., when a third-party top bar appears), avoiding unnecessary nudges to windows
/// already clear of the bar.
pub fn clamp_undocked_rect_for_work_area(
    win_rect: (i32, i32, i32, i32),
    work_rect: (i32, i32, i32, i32),
) -> Option<(i32, i32)> {
    let (wl, wt, wr, wb) = win_rect;
    let (work_left, work_top, work_right, work_bottom) = work_rect;
    if wl >= work_left && wt >= work_top && wr <= work_right && wb <= work_bottom {
        return None;
    }
    let w = (wr - wl).max(1);
    let h = (wb - wt).max(1);
    let tx = wl.clamp(work_left, (work_right - w).max(work_left));
    let ty = wt.clamp(work_top, (work_bottom - h).max(work_top));
    if (tx - wl).abs() > 1 || (ty - wt).abs() > 1 {
        Some((tx, ty))
    } else {
        None
    }
}

/// Returns `(left_blocked, right_blocked, top_blocked, bottom_blocked)` indicating which outer
/// edges of `mon_rect` are occupied by a Windows taskbar or reserved AppBar (including auto-hide
/// taskbars tucked flush against an outer edge).
pub fn taskbar_occupied_edges(
    mon_rect: (i32, i32, i32, i32),
    work_rect: (i32, i32, i32, i32),
    taskbar_rects: &[(i32, i32, i32, i32)],
) -> (bool, bool, bool, bool) {
    let (ml, mt, mr, mb) = mon_rect;
    let mw = (mr - ml).max(1);
    let mh = (mb - mt).max(1);
    let mut left_blocked = work_rect.0 > ml;
    let mut right_blocked = work_rect.2 < mr;
    let mut top_blocked = work_rect.1 > mt;
    let mut bottom_blocked = work_rect.3 < mb;

    let edge_margin = 16;
    let min_span_w = (mw / 6).max(160).min(mw);
    let min_span_h = (mh / 6).max(160).min(mh);

    for &(tl, tt, tr, tb) in taskbar_rects {
        let tw = tr - tl;
        let th = tb - tt;
        if tw <= 0 || th <= 0 {
            continue;
        }
        let iw = tr.min(mr) - tl.max(ml);
        let ih = tb.min(mb) - tt.max(mt);
        if tw > th && th <= mh / 3 && iw >= min_span_w {
            if tt <= mt + edge_margin && tb >= mt - 4 && tb <= mt + mh / 3 {
                top_blocked = true;
            } else if tb >= mb - edge_margin && tt <= mb + 4 && tt >= mb - mh / 3 {
                bottom_blocked = true;
            }
        } else if th > tw && tw <= mw / 3 && ih >= min_span_h {
            if tl <= ml + edge_margin && tr >= ml - 4 && tr <= ml + mw / 3 {
                left_blocked = true;
            } else if tr >= mr - edge_margin && tl <= mr + 4 && tl >= mr - mw / 3 {
                right_blocked = true;
            }
        }
    }

    (left_blocked, right_blocked, top_blocked, bottom_blocked)
}

/// Clamp a neighbor-probe coordinate strictly inside `mon_rect` so dragging a window across a
/// monitor seam never probes top/bottom or left/right neighbors from the wrong display.
pub fn clamp_probe_to_monitor(
    mon_rect: (i32, i32, i32, i32),
    mid_x: i32,
    mid_y: i32,
) -> (i32, i32) {
    let (ml, mt, mr, mb) = mon_rect;
    (
        mid_x.clamp(ml, (mr - 1).max(ml)),
        mid_y.clamp(mt, (mb - 1).max(mt)),
    )
}

/// Pure multi-monitor outer-edge check mirroring `MonitorFromPoint(±8px)` against `monitors`.
/// Returns `(can_left, can_right, can_top, can_bottom)` for `mon_rect` at `(mid_x, mid_y)`.
#[cfg(test)]
pub fn outer_edges_in_monitors(
    mon_rect: (i32, i32, i32, i32),
    mid_x: i32,
    mid_y: i32,
    monitors: &[(i32, i32, i32, i32)],
) -> (bool, bool, bool, bool) {
    let (ml, mt, mr, mb) = mon_rect;
    let (px, py) = clamp_probe_to_monitor(mon_rect, mid_x, mid_y);
    let contains = |x: i32, y: i32| {
        monitors
            .iter()
            .any(|&(l, t, r, b)| x >= l && x < r && y >= t && y < b)
    };
    (
        !contains(ml - 8, py),
        !contains(mr + 8, py),
        !contains(px, mt - 8),
        !contains(px, mb + 8),
    )
}

/// Returns `(left_blocked, right_blocked, top_blocked, bottom_blocked)` for edges occupied by a
/// Windows **auto-hide** taskbar (`Shell_TrayWnd` / `Shell_SecondaryTrayWnd`) affecting `mon_rect`
/// at probe point `(mid_x, mid_y)`.
///
/// Fixed Windows taskbars and third-party AppBars / Docks stably shrink `work_rect` and remain
/// snap-enabled on their work-area boundary. By contrast, an auto-hide Windows taskbar shares the
/// physical outer trigger edge and dynamically resizes `work_rect` whenever it slides in and out,
/// so auto-hide taskbar edges remain excluded from edge docking.
///
/// Passing `autohide_edge` (from `SHAppBarMessage(ABM_GETTASKBARPOS)`) and `(mid_x, mid_y)` ensures
/// an auto-hide taskbar on an adjacent monitor in a stacked or staggered multi-monitor layout never
/// falsely blocks the opposite edge or an overhang on `mon_rect`.
pub fn autohide_taskbar_blocked_edges_at(
    mon_rect: (i32, i32, i32, i32),
    taskbar_rects: &[(i32, i32, i32, i32)],
    taskbar_autohide_enabled: bool,
    autohide_edge: Option<&str>,
    mid_x: i32,
    mid_y: i32,
) -> (bool, bool, bool, bool) {
    let (ml, mt, mr, mb) = mon_rect;
    let mw = (mr - ml).max(1);
    let mh = (mb - mt).max(1);
    let (probe_x, probe_y) = clamp_probe_to_monitor(mon_rect, mid_x, mid_y);
    let mut left_blocked = false;
    let mut right_blocked = false;
    let mut top_blocked = false;
    let mut bottom_blocked = false;

    let edge_margin = 16;
    let min_span_w = (mw / 6).max(160).min(mw);
    let min_span_h = (mh / 6).max(160).min(mh);
    let edge_matches = |target: &str| autohide_edge.is_none_or(|e| e == target);

    for &(tl, tt, tr, tb) in taskbar_rects {
        let tw = tr - tl;
        let th = tb - tt;
        if tw <= 0 || th <= 0 {
            continue;
        }
        let iw = tr.min(mr) - tl.max(ml);
        let ih = tb.min(mb) - tt.max(mt);
        if tw > th && th <= mh / 3 && iw >= min_span_w {
            let covers_full_width = tl <= ml + edge_margin && tr >= mr - edge_margin;
            if !covers_full_width && (probe_x < tl || probe_x >= tr) {
                continue;
            }
            let top_sliver = edge_matches("top") && tt < mt && tb > mt && tb <= mt + 4;
            let top_autohide = taskbar_autohide_enabled
                && edge_matches("top")
                && tt <= mt + edge_margin
                && tb >= mt - 4
                && tb <= mt + mh / 3;
            let bottom_sliver = edge_matches("bottom") && tb > mb && tt < mb && tt >= mb - 4;
            let bottom_autohide = taskbar_autohide_enabled
                && edge_matches("bottom")
                && tb >= mb - edge_margin
                && tt <= mb + 4
                && tt >= mb - mh / 3;
            if top_sliver || top_autohide {
                top_blocked = true;
            } else if bottom_sliver || bottom_autohide {
                bottom_blocked = true;
            }
        } else if th > tw && tw <= mw / 3 && ih >= min_span_h {
            let covers_full_height = tt <= mt + edge_margin && tb >= mb - edge_margin;
            if !covers_full_height && (probe_y < tt || probe_y >= tb) {
                continue;
            }
            let left_sliver = edge_matches("left") && tl < ml && tr > ml && tr <= ml + 4;
            let left_autohide = taskbar_autohide_enabled
                && edge_matches("left")
                && tl <= ml + edge_margin
                && tr >= ml - 4
                && tr <= ml + mw / 3;
            let right_sliver = edge_matches("right") && tr > mr && tl < mr && tl >= mr - 4;
            let right_autohide = taskbar_autohide_enabled
                && edge_matches("right")
                && tr >= mr - edge_margin
                && tl <= mr + 4
                && tl >= mr - mw / 3;
            if left_sliver || left_autohide {
                left_blocked = true;
            } else if right_sliver || right_autohide {
                right_blocked = true;
            }
        }
    }

    (left_blocked, right_blocked, top_blocked, bottom_blocked)
}

/// Returns `(can_left, can_right, can_top, can_bottom)` indicating which edges of `mon_rect`
/// are outer desktop edges (not bordered by another monitor). Outer edges adjacent to a taskbar
/// remain snap-enabled; their dock collapse/expand animation is clipped strictly inside `work_rect`.
#[cfg(test)]
pub fn outer_snap_edges_for_monitor(
    mon_rect: (i32, i32, i32, i32),
    monitors: &[((i32, i32, i32, i32), (i32, i32, i32, i32))],
) -> (bool, bool, bool, bool) {
    let (ml, mt, mr, mb) = mon_rect;
    let mut can_left = true;
    let mut can_right = true;
    let mut can_top = true;
    let mut can_bottom = true;
    for &((cl, ct, cr, cb), _) in monitors {
        if (cl, ct, cr, cb) == mon_rect {
            continue;
        }
        if cr <= ml + 4 && cr >= ml - 16 && cl < ml && ct < mb && cb > mt {
            can_left = false;
        }
        if cl >= mr - 4 && cl <= mr + 16 && cr > mr && ct < mb && cb > mt {
            can_right = false;
        }
        if cb <= mt + 4 && cb >= mt - 16 && ct < mt && cl < mr && cr > ml {
            can_top = false;
        }
        if ct >= mb - 4 && ct <= mb + 16 && cb > mb && cl < mr && cr > ml {
            can_bottom = false;
        }
    }
    (can_left, can_right, can_top, can_bottom)
}

/// Returns `true` when the docked edge meets a taskbar or reserved AppBar (including auto-hide
/// taskbars) so collapse/expand transitions must clip strictly inside `work_rect` rather than
/// sliding the HWND beyond `work_rect`.
pub fn should_clip_dock_animation(
    edge: &str,
    mon_rect: (i32, i32, i32, i32),
    work_rect: (i32, i32, i32, i32),
    taskbar_rects: &[(i32, i32, i32, i32)],
) -> bool {
    let occupied = taskbar_occupied_edges(mon_rect, work_rect, taskbar_rects);
    match normalize_docked_edge(edge) {
        "left" => occupied.0 || work_rect.0 > mon_rect.0,
        "right" => occupied.1 || work_rect.2 < mon_rect.2,
        "top" => occupied.2 || work_rect.1 > mon_rect.1,
        "bottom" => occupied.3 || work_rect.3 < mon_rect.3,
        _ => false,
    }
}

/// CSS animation phase driven on `document.documentElement[data-dock-anim]` during
/// work-area-clipped dock transitions so the panel and edge fin glide purely on the GPU
/// compositor inside a fixed-size HWND without rapid `SetWindowPos` resize white flashes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DockAnimCssPhase {
    CollapsePrep,
    Collapsing,
    FinEnterPrep,
    FinEnter,
    FinExit,
    ExpandPrep,
    Expanding,
    Clear,
}

impl DockAnimCssPhase {
    fn attr_value(self) -> Option<&'static str> {
        match self {
            Self::CollapsePrep => Some("collapse-prep"),
            Self::Collapsing => Some("collapsing"),
            Self::FinEnterPrep => Some("fin-enter-prep"),
            Self::FinEnter => Some("fin-enter"),
            Self::FinExit => Some("fin-exit"),
            Self::ExpandPrep => Some("expand-prep"),
            Self::Expanding => Some("expanding"),
            Self::Clear => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClippedDockStep {
    pub hwnd_rect: (i32, i32, i32, i32),
    pub cloaked: bool,
    pub native_acrylic: bool,
    pub css_phase: DockAnimCssPhase,
}

/// Clamp a physical `(x, y, w, h)` rect strictly inside `work_rect` without exceeding its bounds.
pub fn clamp_rect_inside_work_area(
    rect: (i32, i32, i32, i32),
    work_rect: (i32, i32, i32, i32),
) -> (i32, i32, i32, i32) {
    let (wl, wt, wr, wb) = work_rect;
    let work_w = (wr - wl).max(1);
    let work_h = (wb - wt).max(1);
    let w = rect.2.clamp(1, work_w);
    let h = rect.3.clamp(1, work_h);
    let x = rect.0.clamp(wl, (wr - w).max(wl));
    let y = rect.1.clamp(wt, (wb - h).max(wt));
    (x, y, w, h)
}

/// Build the flicker-free, work-area-clipped transition plan between `start_rect` and
/// `target_rect`. Every HWND rect stays strictly inside `work_rect`, and the single HWND
/// resize between the full panel and compact edge fin always runs while `cloaked == true`
/// with native SWCA Acrylic disabled.
pub fn build_clipped_dock_plan(
    start_rect: (i32, i32, i32, i32),
    target_rect: (i32, i32, i32, i32),
    work_rect: (i32, i32, i32, i32),
    next_collapsed: bool,
) -> Vec<ClippedDockStep> {
    let start = clamp_rect_inside_work_area(start_rect, work_rect);
    let target = clamp_rect_inside_work_area(target_rect, work_rect);
    if next_collapsed {
        vec![
            ClippedDockStep {
                hwnd_rect: start,
                cloaked: false,
                native_acrylic: true,
                css_phase: DockAnimCssPhase::CollapsePrep,
            },
            ClippedDockStep {
                hwnd_rect: start,
                cloaked: false,
                native_acrylic: false,
                css_phase: DockAnimCssPhase::Collapsing,
            },
            ClippedDockStep {
                hwnd_rect: target,
                cloaked: true,
                native_acrylic: false,
                css_phase: DockAnimCssPhase::FinEnterPrep,
            },
            ClippedDockStep {
                hwnd_rect: target,
                cloaked: false,
                native_acrylic: false,
                css_phase: DockAnimCssPhase::FinEnter,
            },
            ClippedDockStep {
                hwnd_rect: target,
                cloaked: false,
                native_acrylic: false,
                css_phase: DockAnimCssPhase::Clear,
            },
        ]
    } else {
        vec![
            ClippedDockStep {
                hwnd_rect: start,
                cloaked: false,
                native_acrylic: false,
                css_phase: DockAnimCssPhase::FinExit,
            },
            ClippedDockStep {
                hwnd_rect: target,
                cloaked: true,
                native_acrylic: false,
                css_phase: DockAnimCssPhase::ExpandPrep,
            },
            ClippedDockStep {
                hwnd_rect: target,
                cloaked: false,
                native_acrylic: false,
                css_phase: DockAnimCssPhase::Expanding,
            },
            ClippedDockStep {
                hwnd_rect: target,
                cloaked: false,
                native_acrylic: true,
                css_phase: DockAnimCssPhase::Clear,
            },
        ]
    }
}

#[cfg(test)]
pub fn autohide_taskbar_blocked_edges(
    mon_rect: (i32, i32, i32, i32),
    taskbar_rects: &[(i32, i32, i32, i32)],
    taskbar_autohide_enabled: bool,
) -> (bool, bool, bool, bool) {
    let mid_x = mon_rect.0 + (mon_rect.2 - mon_rect.0) / 2;
    let mid_y = mon_rect.1 + (mon_rect.3 - mon_rect.1) / 2;
    autohide_taskbar_blocked_edges_at(
        mon_rect,
        taskbar_rects,
        taskbar_autohide_enabled,
        None,
        mid_x,
        mid_y,
    )
}

pub fn filter_snap_edges(
    outer_edges: (bool, bool, bool, bool),
    blocked_edges: (bool, bool, bool, bool),
) -> (bool, bool, bool, bool) {
    (
        outer_edges.0 && !blocked_edges.0,
        outer_edges.1 && !blocked_edges.1,
        outer_edges.2 && !blocked_edges.2,
        outer_edges.3 && !blocked_edges.3,
    )
}

pub fn is_dock_edge_allowed(edge: &str, allowed: (bool, bool, bool, bool)) -> bool {
    match normalize_docked_edge(edge) {
        "left" => allowed.0,
        "right" => allowed.1,
        "top" => allowed.2,
        "bottom" => allowed.3,
        _ => false,
    }
}

/// Convert logical floating window dimensions `(w_log, h_log)` into physical pixels for a target
/// monitor with `scale` and `work_rect`, clamping width and height so the panel never overflows
/// smaller or higher-DPI displays (without mutating the user's saved database dimensions).
pub fn fit_floating_size_to_work_rect(
    w_log: f64,
    h_log: f64,
    scale: f64,
    work_rect: (i32, i32, i32, i32),
    edge: &str,
) -> (i32, i32) {
    let s = scale.max(0.5);
    let work_w = (work_rect.2 - work_rect.0).max(1);
    let work_h = (work_rect.3 - work_rect.1).max(1);
    let normalized = normalize_docked_edge(edge);
    let max_w = if matches!(normalized, "left" | "right") {
        (work_w - 4).max(1)
    } else {
        (work_w - 8).max(1)
    };
    let max_h = if matches!(normalized, "top" | "bottom") {
        (work_h - 4).max(1)
    } else {
        (work_h - 8).max(1)
    };
    let raw_w = (w_log * s).round().max(1.0) as i32;
    let raw_h = (h_log * s).round().max(1.0) as i32;
    (raw_w.min(max_w), raw_h.min(max_h))
}

fn monitor_scale_factor_at(win: &WebviewWindow, x: i32, y: i32) -> f64 {
    if let Some(scale) = monitor_scale_factor_for_point(x, y) {
        return scale;
    }
    if let Ok(monitors) = win.available_monitors() {
        let mut best: Option<(i64, f64)> = None;
        for m in monitors {
            let p = m.position();
            let s = m.size();
            let rect = (p.x, p.y, p.x + s.width as i32, p.y + s.height as i32);
            let dist = rect_distance_sq_to_point(rect, x, y);
            if best.map(|(d, _)| dist < d).unwrap_or(true) {
                best = Some((dist, m.scale_factor().max(0.5)));
                if dist == 0 {
                    break;
                }
            }
        }
        if let Some((_, scale)) = best {
            return scale;
        }
    }
    win.desktop_scale().max(0.5)
}

fn clamp_origin_in_work_rect(
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    work_rect: (i32, i32, i32, i32),
) -> (i32, i32) {
    let (work_left, work_top, work_right, work_bottom) = work_rect;
    let min_x = work_left + 4;
    let max_x = (work_right - w - 4).max(min_x);
    let min_y = work_top + 4;
    let max_y = (work_bottom - h - 4).max(min_y);
    (x.clamp(min_x, max_x), y.clamp(min_y, max_y))
}

fn encode_dock_edge(edge_snap: bool, docked_edge: &str) -> u8 {
    if !edge_snap {
        return 0;
    }
    match normalize_docked_edge(docked_edge) {
        "left" => 1,
        "right" => 2,
        "top" => 3,
        "bottom" => 4,
        _ => 0,
    }
}

fn decode_dock_edge(code: u8) -> &'static str {
    match code {
        1 => "left",
        2 => "right",
        3 => "top",
        4 => "bottom",
        _ => "none",
    }
}

fn sync_active_dock_edge(app: &AppHandle, edge_snap: bool, docked_edge: &str) {
    if let Some(rt) = app.try_state::<FloatingRuntime>() {
        rt.active_dock_edge
            .store(encode_dock_edge(edge_snap, docked_edge), Ordering::SeqCst);
    }
}

fn sync_active_view(app: &AppHandle, view: &str) {
    if let Some(rt) = app.try_state::<FloatingRuntime>() {
        rt.active_view_capsule
            .store(normalize_view(view) == "capsule", Ordering::SeqCst);
    }
}

#[cfg(any(windows, test))]
fn active_collapsed_guard_target(app: &AppHandle) -> Option<(&'static str, bool)> {
    let rt = app.try_state::<FloatingRuntime>()?;
    if !rt.dock_collapsed.load(Ordering::SeqCst)
        || rt.dock_animating.load(Ordering::SeqCst)
        || rt.drag_active.load(Ordering::SeqCst)
        || rt.resize_active.load(Ordering::SeqCst)
    {
        return None;
    }
    let edge = decode_dock_edge(rt.active_dock_edge.load(Ordering::SeqCst));
    if edge == "none" {
        None
    } else {
        Some((edge, rt.active_view_capsule.load(Ordering::SeqCst)))
    }
}

#[cfg(any(windows, test))]
fn active_expanded_dock_edge(app: &AppHandle) -> Option<&'static str> {
    let rt = app.try_state::<FloatingRuntime>()?;
    if rt.dock_collapsed.load(Ordering::SeqCst)
        || rt.dock_animating.load(Ordering::SeqCst)
        || rt.notes_animating.load(Ordering::SeqCst)
        || rt.drag_active.load(Ordering::SeqCst)
        || rt.resize_active.load(Ordering::SeqCst)
    {
        return None;
    }
    let edge = decode_dock_edge(rt.active_dock_edge.load(Ordering::SeqCst));
    if edge == "none" {
        None
    } else {
        Some(edge)
    }
}

fn rect_distance_sq_to_point(rect: (i32, i32, i32, i32), px: i32, py: i32) -> i64 {
    let (l, t, r, b) = rect;
    let dx = if px < l {
        i64::from(l - px)
    } else if px >= r {
        i64::from(px - r + 1)
    } else {
        0
    };
    let dy = if py < t {
        i64::from(t - py)
    } else if py >= b {
        i64::from(py - b + 1)
    } else {
        0
    };
    dx * dx + dy * dy
}

fn interval_distance_to_point(start: i32, end: i32, p: i32) -> i32 {
    if p < start {
        start - p
    } else if p > end {
        p - end
    } else {
        0
    }
}

/// Select the monitor `(mon_rect, work_rect)` for a docked edge, walking past any inner monitor
/// seam so collapsing to `left`/`right`/`top` always targets an outer desktop edge rather than
/// stranding the collapsed surface across a neighboring display.
pub fn select_outer_dock_monitor(
    edge: &str,
    win_rect: (i32, i32, i32, i32),
    monitors: &[((i32, i32, i32, i32), (i32, i32, i32, i32))],
) -> Option<((i32, i32, i32, i32), (i32, i32, i32, i32))> {
    if monitors.is_empty() {
        return None;
    }
    let (left, top, right, bottom) = win_rect;
    let w = (right - left).max(1);
    let h = (bottom - top).max(1);
    let normalized = normalize_docked_edge(edge);
    let (probe_x, probe_y) = match normalized {
        "left" => (right - 2, top + (h / 2).max(16)),
        "right" => (left + 2, top + (h / 2).max(16)),
        "top" => (left + w / 2, bottom - 2),
        "bottom" => (left + w / 2, top + 2),
        _ => (left + w / 2, top + (h / 2).max(16)),
    };

    let mut cur_idx = 0usize;
    let mut best_dist = i64::MAX;
    for (idx, (mon_rect, _)) in monitors.iter().enumerate() {
        let d = rect_distance_sq_to_point(*mon_rect, probe_x, probe_y);
        if d < best_dist {
            best_dist = d;
            cur_idx = idx;
            if d == 0 {
                break;
            }
        }
    }

    if normalized == "none" {
        return Some(monitors[cur_idx]);
    }

    let mut visited = vec![false; monitors.len()];
    visited[cur_idx] = true;
    for _ in 0..monitors.len() {
        let (ml, mt, mr, mb) = monitors[cur_idx].0;
        let (clamped_x, clamped_y) = clamp_probe_to_monitor((ml, mt, mr, mb), probe_x, probe_y);
        let mut next: Option<(usize, i32)> = None;
        for (idx, ((cl, ct, cr, cb), _)) in monitors.iter().enumerate() {
            if visited[idx] {
                continue;
            }
            // Only walk across a seam when the neighboring monitor actually borders this window's
            // probe line, matching `can_snap_outer_edges` so staggered / mixed-resolution overhangs
            // stay on their own monitor instead of teleporting across displays.
            let (is_neighbor, align_dist) = match normalized {
                "right" => (
                    *cl >= mr - 4 && *cl <= mr + 16 && *cr > mr && clamped_y >= *ct && clamped_y < *cb,
                    interval_distance_to_point(*ct, *cb, clamped_y),
                ),
                "left" => (
                    *cr <= ml + 4 && *cr >= ml - 16 && *cl < ml && clamped_y >= *ct && clamped_y < *cb,
                    interval_distance_to_point(*ct, *cb, clamped_y),
                ),
                "top" => (
                    *cb <= mt + 4 && *cb >= mt - 16 && *ct < mt && clamped_x >= *cl && clamped_x < *cr,
                    interval_distance_to_point(*cl, *cr, clamped_x),
                ),
                "bottom" => (
                    *ct >= mb - 4 && *ct <= mb + 16 && *cb > mb && clamped_x >= *cl && clamped_x < *cr,
                    interval_distance_to_point(*cl, *cr, clamped_x),
                ),
                _ => (false, i32::MAX),
            };
            if is_neighbor && next.map(|(_, d)| align_dist < d).unwrap_or(true) {
                next = Some((idx, align_dist));
            }
        }
        let Some((next_idx, _)) = next else {
            break;
        };
        visited[next_idx] = true;
        cur_idx = next_idx;
    }

    Some(monitors[cur_idx])
}

/// Select the monitor work rect for a docked edge, walking past any inner monitor seam so
/// collapsing to `left`/`right`/`top` always targets an outer desktop edge rather than stranding
/// the collapsed surface across a neighboring display.
pub fn select_outer_dock_work_rect(
    edge: &str,
    win_rect: (i32, i32, i32, i32),
    monitors: &[((i32, i32, i32, i32), (i32, i32, i32, i32))],
) -> Option<(i32, i32, i32, i32)> {
    select_outer_dock_monitor(edge, win_rect, monitors).map(|(_, work)| work)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CollapsedPosDecision {
    pub x: i32,
    pub y: i32,
    pub cx: i32,
    pub cy: i32,
    pub clear_nomove: bool,
    pub clear_nosize: bool,
}

/// Evaluate a synchronous `WM_WINDOWPOSCHANGING` update while the floating window is locked in
/// its collapsed docked tab state. Returns corrected `(x, y, cx, cy)` whenever Windows or DPI
/// scaling tries to move or resize the collapsed side tab away from its docked edge.
pub fn enforce_collapsed_window_pos(
    edge: &str,
    cur_rect: (i32, i32, i32, i32),
    pos_x: i32,
    pos_y: i32,
    pos_cx: i32,
    pos_cy: i32,
    nomove: bool,
    nosize: bool,
    monitors: &[((i32, i32, i32, i32), (i32, i32, i32, i32))],
    tab_size: (i32, i32),
) -> Option<CollapsedPosDecision> {
    let normalized = normalize_docked_edge(edge);
    if normalized == "none" {
        return None;
    }
    let cur_w = cur_rect.2 - cur_rect.0;
    let cur_h = cur_rect.3 - cur_rect.1;
    let eff_w = if nosize { cur_w } else { pos_cx };
    let eff_h = if nosize { cur_h } else { pos_cy };
    if eff_w <= 0 || eff_h <= 0 {
        return None;
    }
    let eff_x = if nomove { cur_rect.0 } else { pos_x };
    let eff_y = if nomove { cur_rect.1 } else { pos_y };
    if eff_x < -10000 || eff_y < -10000 {
        return None;
    }
    let proposed_rect = (eff_x, eff_y, eff_x + eff_w, eff_y + eff_h);
    let work_rect = select_outer_dock_work_rect(normalized, proposed_rect, monitors)?;
    let (tx, ty, tw, th) =
        collapsed_dock_reposition_target(normalized, proposed_rect, work_rect, tab_size)?;
    Some(CollapsedPosDecision {
        x: tx,
        y: ty,
        cx: tw,
        cy: th,
        clear_nomove: nomove,
        clear_nosize: nosize,
    })
}

fn set_dock_anim_css(
    win: &WebviewWindow,
    edge: &str,
    phase: DockAnimCssPhase,
    duration_ms: u64,
    defer_from_phase: Option<DockAnimCssPhase>,
) {
    let edge = normalize_docked_edge(edge);
    let Some(phase_val) = phase.attr_value() else {
        let _ = win.eval(
            "(function(){var r=document.documentElement;delete r.dataset.dockAnim;delete r.dataset.dockAnimEdge;r.style.removeProperty('--fl-dock-anim-dur');})();",
        );
        return;
    };
    if edge == "none" {
        return;
    }
    let js = if let Some(expected_prev) = defer_from_phase.and_then(DockAnimCssPhase::attr_value) {
        if phase == DockAnimCssPhase::Collapsing {
            format!(
                "(function(){{var r=document.documentElement;r.dataset.dockAnimEdge='{edge}';r.style.setProperty('--fl-dock-anim-dur','{duration_ms}ms');void r.offsetWidth;requestAnimationFrame(function(){{if(r.dataset.dockAnim==='{expected_prev}'){{r.dataset.dockAnim='{phase_val}';}}}});}})();"
            )
        } else {
            format!(
                "(function(){{var r=document.documentElement;r.dataset.dockAnimEdge='{edge}';r.style.setProperty('--fl-dock-anim-dur','{duration_ms}ms');requestAnimationFrame(function(){{requestAnimationFrame(function(){{if(r.dataset.dockAnim==='{expected_prev}'){{r.dataset.dockAnim='{phase_val}';}}}});}});}})();"
            )
        }
    } else {
        format!(
            "(function(){{var r=document.documentElement;r.dataset.dockAnimEdge='{edge}';r.style.setProperty('--fl-dock-anim-dur','{duration_ms}ms');r.dataset.dockAnim='{phase_val}';}})();"
        )
    };
    let _ = win.eval(&js);
}

fn clear_dock_anim_css(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
        set_dock_anim_css(&win, "none", DockAnimCssPhase::Clear, 0, None);
    }
}

fn ensure_floating_uncloaked(app: &AppHandle) {
    let was_cloaked = app
        .try_state::<FloatingRuntime>()
        .is_some_and(|rt| {
            let dock = rt.dock_cloaked.swap(false, Ordering::SeqCst);
            let notes = rt.notes_cloaked.swap(false, Ordering::SeqCst);
            dock || notes
        });
    if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
        reveal_window_and_hide_notes_bridge_sync(&win, was_cloaked);
    }
}

fn cancel_notes_animation(app: &AppHandle) -> u64 {
    let next_gen = if let Some(rt) = app.try_state::<FloatingRuntime>() {
        let next = rt.notes_anim_gen.fetch_add(1, Ordering::SeqCst) + 1;
        rt.notes_animating.store(false, Ordering::SeqCst);
        if let Ok(mut guard) = rt.notes_glide.lock() {
            *guard = None;
        }
        let was_cloaked = rt.notes_cloaked.swap(false, Ordering::SeqCst);
        if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
            apply_notes_wing_clip_sync(
                &win,
                None,
                None,
                !rt.dock_collapsed.load(Ordering::SeqCst),
            );
            reveal_window_and_hide_notes_bridge_sync(&win, was_cloaked);
        }
        next
    } else {
        0
    };
    next_gen
}

fn cloak_floating_for_anim_gen(app: &AppHandle, win: &WebviewWindow, my_gen: u64) -> bool {
    let Some(rt) = app.try_state::<FloatingRuntime>() else {
        return false;
    };
    if rt.dock_anim_gen.load(Ordering::SeqCst) != my_gen {
        return false;
    }
    let app_check = app.clone();
    if set_window_cloaked_if(win, true, move || {
        app_check
            .try_state::<FloatingRuntime>()
            .is_some_and(|r| r.dock_anim_gen.load(Ordering::SeqCst) == my_gen)
    }) {
        rt.dock_cloaked.store(true, Ordering::SeqCst);
        if rt.dock_anim_gen.load(Ordering::SeqCst) != my_gen {
            ensure_floating_uncloaked(app);
            return false;
        }
        true
    } else {
        false
    }
}

/// Pure guard: clear an active `SetWindowRgn` clip only while `dock_anim_gen` still equals
/// `expected_gen`, preventing a finishing or superseded animation from clearing a newer one's clip.
pub fn should_clear_dock_clip(clip_gen: u64, anim_gen: u64, expected_gen: u64) -> bool {
    clip_gen != 0 && anim_gen == expected_gen
}

fn clear_floating_clip_if_gen(app: &AppHandle, expected_gen: u64) {
    let Some(rt) = app.try_state::<FloatingRuntime>() else {
        return;
    };
    if !should_clear_dock_clip(
        rt.dock_clip_gen.load(Ordering::SeqCst),
        rt.dock_anim_gen.load(Ordering::SeqCst),
        expected_gen,
    ) {
        return;
    }
    let Some(win) = app.get_webview_window(FLOATING_LABEL) else {
        if rt.dock_anim_gen.load(Ordering::SeqCst) == expected_gen {
            rt.dock_clip_gen.store(0, Ordering::SeqCst);
        }
        return;
    };
    let redraw = win.is_visible().unwrap_or(false);
    let app_chk = app.clone();
    let cleared = clear_window_clip_rgn_guarded_sync(&win, redraw, move || {
        let Some(rt) = app_chk.try_state::<FloatingRuntime>() else {
            return false;
        };
        if !should_clear_dock_clip(
            rt.dock_clip_gen.load(Ordering::SeqCst),
            rt.dock_anim_gen.load(Ordering::SeqCst),
            expected_gen,
        ) {
            return false;
        }
        rt.dock_clip_gen.store(0, Ordering::SeqCst);
        true
    });
    if cleared && redraw {
        sync_floating_native_backdrop(app, &win);
    }
}

fn cancel_dock_animation_keep_clip(app: &AppHandle) -> u64 {
    let _ = cancel_notes_animation(app);
    let next_gen = if let Some(rt) = app.try_state::<FloatingRuntime>() {
        let next = rt.dock_anim_gen.fetch_add(1, Ordering::SeqCst) + 1;
        rt.dock_animating.store(false, Ordering::SeqCst);
        next
    } else {
        0
    };
    ensure_floating_uncloaked(app);
    clear_dock_anim_css(app);
    next_gen
}

fn cancel_dock_animation(app: &AppHandle) -> u64 {
    let next = cancel_dock_animation_keep_clip(app);
    clear_floating_clip_if_gen(app, next);
    next
}

pub fn normalize_docked_edge(raw: &str) -> &'static str {
    match raw {
        "left" => "left",
        "right" => "right",
        "top" => "top",
        "bottom" => "bottom",
        _ => "none",
    }
}

pub fn should_auto_hide_dock(edge_snap: bool, docked_edge: &str, _layer: &str) -> bool {
    edge_snap && normalize_docked_edge(docked_edge) != "none"
}

fn auto_hide_dock_for(_app: &AppHandle, edge_snap: bool, docked_edge: &str, layer: &str) -> bool {
    should_auto_hide_dock(edge_snap, docked_edge, layer)
}

pub fn detect_snap_edge(
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    work_rect: (i32, i32, i32, i32),
    can_snap: (bool, bool, bool, bool),
    threshold: i32,
) -> &'static str {
    let (work_left, work_top, work_right, work_bottom) = work_rect;
    let (can_left, can_right, can_top, can_bottom) = can_snap;
    let candidates = [
        ("left", can_left, x - work_left),
        ("right", can_right, work_right - (x + w)),
        ("top", can_top, y - work_top),
        ("bottom", can_bottom, work_bottom - (y + h)),
    ];
    let mut best: Option<(&'static str, i32)> = None;
    for (edge, allowed, dist) in candidates {
        if allowed && dist <= threshold {
            // Clamp negative overshoot to 0 for tie-breaking so an intentional side edge at dist 0
            // is never beaten by a tall panel's bottom overflow.
            let rank = dist.max(0);
            if best.map(|(_, d)| rank < d).unwrap_or(true) {
                best = Some((edge, rank));
            }
        }
    }
    best.map(|(edge, _)| edge).unwrap_or("none")
}

/// Evaluate drag snap edge against the destination monitor's fitted physical size `(fit_w, fit_h)`
/// so dragging across mixed-DPI or smaller displays never false-snaps with stale source-DPI sizes
/// or forced full-height/full-width clamping overflow.
pub fn detect_drag_snap_edge(
    x: i32,
    y: i32,
    w_log: f64,
    h_log: f64,
    target_scale: f64,
    work_rect: (i32, i32, i32, i32),
    can_snap: (bool, bool, bool, bool),
    threshold: i32,
) -> &'static str {
    let s = target_scale.max(0.5);
    let raw_w = (w_log * s).round().max(1.0) as i32;
    let raw_h = (h_log * s).round().max(1.0) as i32;
    let (fit_w, fit_h) = fit_floating_size_to_work_rect(w_log, h_log, s, work_rect, "none");
    let (work_left, work_top, work_right, work_bottom) = work_rect;
    let work_w = (work_right - work_left).max(1);
    let work_h = (work_bottom - work_top).max(1);

    let mut eff_can_snap = can_snap;
    if raw_w > fit_w && x < work_left + work_w / 3 {
        eff_can_snap.1 = false;
    }
    if raw_h > fit_h && y < work_top + work_h / 3 {
        eff_can_snap.3 = false;
    }
    detect_snap_edge(x, y, fit_w, fit_h, work_rect, eff_can_snap, threshold)
}

pub fn docked_expanded_pos(
    edge: &str,
    cur_x: i32,
    cur_y: i32,
    w: i32,
    h: i32,
    work_rect: (i32, i32, i32, i32),
) -> Option<(i32, i32)> {
    let (work_left, work_top, work_right, work_bottom) = work_rect;
    let max_x = (work_right - w - 4).max(work_left + 4);
    let max_y = (work_bottom - h - 4).max(work_top + 4);
    match normalize_docked_edge(edge) {
        "left" => Some((work_left, cur_y.clamp(work_top + 4, max_y))),
        "right" => Some(((work_right - w).max(work_left), cur_y.clamp(work_top + 4, max_y))),
        "top" => Some((cur_x.clamp(work_left + 4, max_x), work_top)),
        "bottom" => Some((cur_x.clamp(work_left + 4, max_x), (work_bottom - h).max(work_top))),
        _ => None,
    }
}

/// Compute the physical `(x, y, w, h)` of the compact edge dock tab centered along the
/// orthogonal axis of `anchor_rect` and kept flush against the outer edge inside `work_rect`.
pub fn docked_collapsed_rect(
    edge: &str,
    anchor_rect: (i32, i32, i32, i32),
    work_rect: (i32, i32, i32, i32),
    tab_size: (i32, i32),
) -> Option<(i32, i32, i32, i32)> {
    let (work_left, work_top, work_right, work_bottom) = work_rect;
    let work_w = (work_right - work_left).max(1);
    let work_h = (work_bottom - work_top).max(1);
    let tab_w = tab_size.0.clamp(DOCK_TAB_MIN_EXTENT_PX, work_w);
    let tab_h = tab_size.1.clamp(DOCK_TAB_MIN_EXTENT_PX, work_h);
    let (al, at, ar, ab) = anchor_rect;
    let anchor_w = (ar - al).max(1);
    let anchor_h = (ab - at).max(1);
    let edge_pad = 8;
    let min_x = (work_left + edge_pad).min(work_right - tab_w);
    let max_x = (work_right - tab_w - edge_pad).max(min_x);
    let min_y = (work_top + edge_pad).min(work_bottom - tab_h);
    let max_y = (work_bottom - tab_h - edge_pad).max(min_y);
    match normalize_docked_edge(edge) {
        "left" => {
            let y = (at + (anchor_h - tab_h) / 2).clamp(min_y, max_y);
            Some((work_left, y, tab_w, tab_h))
        }
        "right" => {
            let y = (at + (anchor_h - tab_h) / 2).clamp(min_y, max_y);
            Some(((work_right - tab_w).max(work_left), y, tab_w, tab_h))
        }
        "top" => {
            let x = (al + (anchor_w - tab_w) / 2).clamp(min_x, max_x);
            Some((x, work_top, tab_w, tab_h))
        }
        "bottom" => {
            let x = (al + (anchor_w - tab_w) / 2).clamp(min_x, max_x);
            Some((x, (work_bottom - tab_h).max(work_top), tab_w, tab_h))
        }
        _ => None,
    }
}

/// Position a window with 1px intersecting the docked work edge during the brief off-edge
/// resize swap between the full panel and the compact side tab so WebView2 paints immediately
/// without occlusion culling or a visible mid-resize flash.
fn docked_hidden_edge_pos(
    edge: &str,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    work_rect: (i32, i32, i32, i32),
) -> (i32, i32) {
    let (work_left, work_top, work_right, work_bottom) = work_rect;
    match normalize_docked_edge(edge) {
        "left" => (work_left - w + 1, y),
        "right" => (work_right - 1, y),
        "top" => (x, work_top - h + 1),
        "bottom" => (x, work_bottom - 1),
        _ => (x, y),
    }
}

pub fn undocked_pos(
    edge: &str,
    cur_x: i32,
    cur_y: i32,
    w: i32,
    h: i32,
    work_rect: (i32, i32, i32, i32),
    offset_px: i32,
) -> Option<(i32, i32)> {
    let (work_left, work_top, work_right, work_bottom) = work_rect;
    let min_x = work_left + 4;
    let max_x = (work_right - w - 4).max(min_x);
    let min_y = work_top + 4;
    let max_y = (work_bottom - h - 4).max(min_y);
    let gap = offset_px.max(4);
    match normalize_docked_edge(edge) {
        "left" => Some(((work_left + gap).clamp(min_x, max_x), cur_y.clamp(min_y, max_y))),
        "right" => Some(((work_right - w - gap).clamp(min_x, max_x), cur_y.clamp(min_y, max_y))),
        "top" => Some((cur_x.clamp(min_x, max_x), (work_top + gap).clamp(min_y, max_y))),
        "bottom" => Some((cur_x.clamp(min_x, max_x), (work_bottom - h - gap).clamp(min_y, max_y))),
        _ => None,
    }
}

/// Choose or preserve the horizontal anchor edge and pre-clamp Y across view switches so
/// switching between narrow (`today` / `month-compact` / `capsule` / `focus`) and wide (`month-board`)
/// views keeps the widget pinned to whichever screen side it occupies without drifting.
pub fn resolve_view_anchor(
    existing: Option<ViewResizeAnchor>,
    cur_rect: (i32, i32, i32, i32),
    work_rect: (i32, i32, i32, i32),
    edge_snap: bool,
    docked_edge: &str,
) -> ViewResizeAnchor {
    let (cur_x, cur_y, cur_w, cur_h) = cur_rect;
    let (work_left, work_top, work_right, work_bottom) = work_rect;
    let edge = if edge_snap {
        normalize_docked_edge(docked_edge)
    } else {
        "none"
    };

    match edge {
        "left" => ViewResizeAnchor {
            horizontal: ViewHorizontalAnchor::Left,
            anchor_edge_x: work_left,
            origin_y: existing.map(|a| a.origin_y).unwrap_or(cur_y),
        },
        "right" => ViewResizeAnchor {
            horizontal: ViewHorizontalAnchor::Right,
            anchor_edge_x: work_right,
            origin_y: existing.map(|a| a.origin_y).unwrap_or(cur_y),
        },
        "top" | "bottom" => {
            let origin_y = if edge == "top" {
                work_top
            } else {
                (work_bottom - cur_h).max(work_top)
            };
            if let Some(prev) = existing {
                ViewResizeAnchor {
                    horizontal: prev.horizontal,
                    anchor_edge_x: prev.anchor_edge_x,
                    origin_y,
                }
            } else {
                let win_center_2 = cur_x.saturating_mul(2).saturating_add(cur_w);
                let work_mid_2 = work_left.saturating_add(work_right);
                if win_center_2 >= work_mid_2 {
                    ViewResizeAnchor {
                        horizontal: ViewHorizontalAnchor::Right,
                        anchor_edge_x: cur_x + cur_w,
                        origin_y,
                    }
                } else {
                    ViewResizeAnchor {
                        horizontal: ViewHorizontalAnchor::Left,
                        anchor_edge_x: cur_x,
                        origin_y,
                    }
                }
            }
        }
        _ => {
            if let Some(prev) = existing {
                prev
            } else {
                let win_center_2 = cur_x.saturating_mul(2).saturating_add(cur_w);
                let work_mid_2 = work_left.saturating_add(work_right);
                if win_center_2 >= work_mid_2 {
                    ViewResizeAnchor {
                        horizontal: ViewHorizontalAnchor::Right,
                        anchor_edge_x: cur_x + cur_w,
                        origin_y: cur_y,
                    }
                } else {
                    ViewResizeAnchor {
                        horizontal: ViewHorizontalAnchor::Left,
                        anchor_edge_x: cur_x,
                        origin_y: cur_y,
                    }
                }
            }
        }
    }
}

/// Compute the target physical `(x, y)` for a view of size `(next_w, next_h)` given `anchor`,
/// clamped strictly within `work_rect` so expanding never pushes the window onto a neighbor monitor.
pub fn compute_view_resize_pos(
    anchor: ViewResizeAnchor,
    next_w: i32,
    next_h: i32,
    work_rect: (i32, i32, i32, i32),
    edge_snap: bool,
    docked_edge: &str,
) -> (i32, i32) {
    let (work_left, work_top, work_right, work_bottom) = work_rect;
    let edge = if edge_snap {
        normalize_docked_edge(docked_edge)
    } else {
        "none"
    };
    let desired_x = match anchor.horizontal {
        ViewHorizontalAnchor::Left => anchor.anchor_edge_x,
        ViewHorizontalAnchor::Right => anchor.anchor_edge_x - next_w,
    };
    match edge {
        "left" => {
            let max_y = (work_bottom - next_h - 4).max(work_top + 4);
            (work_left, anchor.origin_y.clamp(work_top + 4, max_y))
        }
        "right" => {
            let max_y = (work_bottom - next_h - 4).max(work_top + 4);
            (
                (work_right - next_w).max(work_left),
                anchor.origin_y.clamp(work_top + 4, max_y),
            )
        }
        "top" => {
            let min_x = work_left + 4;
            let max_x = (work_right - next_w - 4).max(min_x);
            (desired_x.clamp(min_x, max_x), work_top)
        }
        "bottom" => {
            let min_x = work_left + 4;
            let max_x = (work_right - next_w - 4).max(min_x);
            (desired_x.clamp(min_x, max_x), (work_bottom - next_h).max(work_top))
        }
        _ => {
            let min_x = work_left + 4;
            let max_x = (work_right - next_w - 4).max(min_x);
            let min_y = work_top + 4;
            let max_y = (work_bottom - next_h - 4).max(min_y);
            (desired_x.clamp(min_x, max_x), anchor.origin_y.clamp(min_y, max_y))
        }
    }
}

fn clear_view_anchor(app: &AppHandle) {
    if let Some(rt) = app.try_state::<FloatingRuntime>() {
        if let Ok(mut guard) = rt.view_anchor.lock() {
            *guard = None;
        }
    }
}

pub fn cursor_in_dock_trigger(
    edge: &str,
    cx: i32,
    cy: i32,
    win_rect: (i32, i32, i32, i32),
    work_rect: (i32, i32, i32, i32),
    tab_size: (i32, i32),
) -> bool {
    let (win_left, win_top, win_right, win_bottom) = win_rect;
    let (work_left, work_top, work_right, work_bottom) = work_rect;
    let tab_w = tab_size.0.max(DOCK_TAB_MIN_EXTENT_PX);
    let tab_h = tab_size.1.max(DOCK_TAB_MIN_EXTENT_PX);
    match normalize_docked_edge(edge) {
        "left" => {
            cy >= win_top - 2
                && cy <= win_bottom + 2
                && cx >= work_left - 2
                && cx <= work_left + tab_w + 2
        }
        "right" => {
            cy >= win_top - 2
                && cy <= win_bottom + 2
                && cx >= work_right - tab_w - 2
                && cx <= work_right + 2
        }
        "top" => {
            cx >= win_left - 2
                && cx <= win_right + 2
                && cy >= work_top - 2
                && cy <= work_top + tab_h + 2
        }
        "bottom" => {
            cx >= win_left - 2
                && cx <= win_right + 2
                && cy >= work_bottom - tab_h - 2
                && cy <= work_bottom + 2
        }
        _ => false,
    }
}

/// True when `work_rect` is inset from `mon_rect` on `edge`, i.e. a taskbar, third-party top bar,
/// bottom bar or side Dock occupies the strip between the monitor outer edge and the work area.
pub fn edge_has_work_inset(
    edge: &str,
    mon_rect: (i32, i32, i32, i32),
    work_rect: (i32, i32, i32, i32),
) -> bool {
    match normalize_docked_edge(edge) {
        "left" => work_rect.0 > mon_rect.0,
        "right" => work_rect.2 < mon_rect.2,
        "top" => work_rect.1 > mon_rect.1,
        "bottom" => work_rect.3 < mon_rect.3,
        _ => false,
    }
}

/// Monitor-aware hover trigger check: when the docked edge sits flush against a taskbar or
/// third-party edge bar (`edge_has_work_inset`), avoid spilling the 2px trigger margin across
/// the work-area boundary onto the bar/taskbar itself.
pub fn cursor_in_dock_trigger_in_monitor(
    edge: &str,
    cx: i32,
    cy: i32,
    win_rect: (i32, i32, i32, i32),
    mon_rect: (i32, i32, i32, i32),
    work_rect: (i32, i32, i32, i32),
    tab_size: (i32, i32),
) -> bool {
    if !edge_has_work_inset(edge, mon_rect, work_rect) {
        return cursor_in_dock_trigger(edge, cx, cy, win_rect, work_rect, tab_size);
    }
    let (win_left, win_top, win_right, win_bottom) = win_rect;
    let (work_left, work_top, work_right, work_bottom) = work_rect;
    let tab_w = tab_size.0.max(DOCK_TAB_MIN_EXTENT_PX);
    let tab_h = tab_size.1.max(DOCK_TAB_MIN_EXTENT_PX);
    match normalize_docked_edge(edge) {
        "left" => {
            cy >= win_top - 2
                && cy <= win_bottom + 2
                && cx >= work_left
                && cx <= work_left + tab_w + 2
        }
        "right" => {
            cy >= win_top - 2
                && cy <= win_bottom + 2
                && cx >= work_right - tab_w - 2
                && cx < work_right
        }
        "top" => {
            cx >= win_left - 2
                && cx <= win_right + 2
                && cy >= work_top
                && cy <= work_top + tab_h + 2
        }
        "bottom" => {
            cx >= win_left - 2
                && cx <= win_right + 2
                && cy >= work_bottom - tab_h - 2
                && cy < work_bottom
        }
        _ => false,
    }
}

/// Window-relative clip region for the dock slide animation so a window sliding across the work
/// area boundary never paints over an adjacent taskbar / top bar / Dock strip.
pub fn dock_slide_clip_rect(
    edge: &str,
    win_x: i32,
    win_y: i32,
    win_w: i32,
    win_h: i32,
    work_rect: (i32, i32, i32, i32),
) -> Option<(i32, i32, i32, i32)> {
    let (work_left, work_top, work_right, work_bottom) = work_rect;
    match normalize_docked_edge(edge) {
        "top" if win_y < work_top => {
            Some((0, (work_top - win_y).clamp(0, win_h), win_w, win_h))
        }
        "bottom" if win_y + win_h > work_bottom => {
            Some((0, 0, win_w, (work_bottom - win_y).clamp(0, win_h)))
        }
        "left" if win_x < work_left => {
            Some(((work_left - win_x).clamp(0, win_w), 0, win_w, win_h))
        }
        "right" if win_x + win_w > work_right => {
            Some((0, 0, (work_right - win_x).clamp(0, win_w), win_h))
        }
        _ => None,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DockWatchAction {
    None,
    Collapse,
    Expand,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct DockWatchTimers {
    pub hover_ms: u64,
    pub leave_ms: u64,
}

#[derive(Debug, Clone, Copy)]
pub struct DockWatchInput {
    pub animating: bool,
    pub collapsed: bool,
    pub held: bool,
    pub in_grace: bool,
    pub in_safe_zone: bool,
    pub in_trigger: bool,
    pub expand_suppressed: bool,
}

/// Pure decision step for the side-dock watcher. Returns the action to perform and a short
/// reason tag (used for diagnostics so "why it did not collapse" is always explainable).
pub fn dock_watch_step(
    input: DockWatchInput,
    timers: &mut DockWatchTimers,
    tick_ms: u64,
    leave_delay_ms: u64,
) -> (DockWatchAction, &'static str) {
    if input.animating {
        timers.hover_ms = 0;
        timers.leave_ms = 0;
        return (DockWatchAction::None, "animating");
    }

    if input.collapsed {
        timers.leave_ms = 0;
        if input.expand_suppressed {
            timers.hover_ms = 0;
            return (DockWatchAction::None, "collapsed-wake-suppressed");
        }
        if input.in_trigger {
            timers.hover_ms = timers.hover_ms.saturating_add(tick_ms);
            if timers.hover_ms >= DOCK_HOVER_EXPAND_MS {
                timers.hover_ms = 0;
                return (DockWatchAction::Expand, "hover-expand");
            }
            return (DockWatchAction::None, "hovering-edge");
        }
        timers.hover_ms = 0;
        return (DockWatchAction::None, "collapsed-idle");
    }

    timers.hover_ms = 0;
    if input.held {
        timers.leave_ms = 0;
        return (DockWatchAction::None, "held-open");
    }
    if input.in_grace {
        timers.leave_ms = 0;
        return (DockWatchAction::None, "grace-period");
    }
    if input.in_safe_zone {
        timers.leave_ms = 0;
        return (DockWatchAction::None, "cursor-inside");
    }
    timers.leave_ms = timers.leave_ms.saturating_add(tick_ms);
    if timers.leave_ms >= leave_delay_ms {
        timers.leave_ms = 0;
        return (DockWatchAction::Collapse, "leave-collapse");
    }
    (DockWatchAction::None, "leaving")
}

/// Apply an async `dock_hold` update only if `seq` is at least as new as the last applied seq.
pub fn update_dock_hold_sequenced(rt: &FloatingRuntime, hold: bool, seq: u64) -> bool {
    let mut prev = rt.dock_hold_seq.load(Ordering::SeqCst);
    loop {
        if seq != 0 && seq < prev {
            return false;
        }
        match rt.dock_hold_seq.compare_exchange_weak(
            prev,
            seq.max(prev),
            Ordering::SeqCst,
            Ordering::SeqCst,
        ) {
            Ok(_) => {
                rt.dock_hold.store(hold, Ordering::SeqCst);
                return true;
            }
            Err(actual) => prev = actual,
        }
    }
}

/// Append a diagnostic line to `<app_local_data>/floating-dock.log` (size capped, best effort).
fn dock_debug_log(app: &AppHandle, msg: &str) {
    use std::io::Write;
    let Ok(dir) = app.path().app_local_data_dir() else {
        return;
    };
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("floating-dock.log");
    if let Ok(meta) = std::fs::metadata(&path) {
        if meta.len() > 200_000 {
            let _ = std::fs::remove_file(&path);
        }
    }
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(file, "{} {}", now_epoch_ms(), msg);
    }
}

pub fn cursor_in_expanded_safe_zone(
    cx: i32,
    cy: i32,
    win_rect: (i32, i32, i32, i32),
    pad: i32,
) -> bool {
    let (win_left, win_top, win_right, win_bottom) = win_rect;
    cx >= win_left - pad
        && cx <= win_right + pad
        && cy >= win_top - pad
        && cy <= win_bottom + pad
}

pub fn normalize_view(raw: &str) -> &'static str {
    match raw {
        "capsule" => "capsule",
        _ => normalize_expanded_view(raw),
    }
}

pub fn normalize_expanded_view(raw: &str) -> &'static str {
    match raw {
        "week-compact" => "week-compact",
        "week-board" => "week-board",
        "month-compact" => "month-compact",
        "month-board" => "month-board",
        _ => "today",
    }
}

pub fn is_wide_board_view(view: &str) -> bool {
    matches!(normalize_view(view), "week-board" | "month-board")
}

pub fn normalize_layer(raw: &str) -> &'static str {
    match raw {
        "desktop" => "desktop",
        _ => "top",
    }
}

#[cfg(any(windows, test))]
fn has_topmost_ex_style(ex_style: isize) -> bool {
    (ex_style & 0x0000_0008) != 0
}

fn should_run_topmost_guard(visible: bool, layer: &str, elapsed_ms: u64, interval_ms: u64) -> bool {
    visible && normalize_layer(layer) == "top" && elapsed_ms >= interval_ms
}

pub fn normalize_theme(raw: &str) -> &'static str {
    match raw {
        "dark" => "dark",
        "follow_main" => "follow_main",
        _ => "light",
    }
}

pub fn normalize_resolved_theme(raw: &str) -> &'static str {
    match raw {
        "dark" => "dark",
        _ => "light",
    }
}

pub fn resolve_effective_floating_theme(floating_theme: &str, main_is_dark: bool) -> &'static str {
    match normalize_theme(floating_theme) {
        "dark" => "dark",
        "follow_main" => {
            if main_is_dark {
                "dark"
            } else {
                "light"
            }
        }
        _ => "light",
    }
}

pub fn clamp_opacity(val: i32) -> u8 {
    val.clamp(0, 75) as u8
}

pub fn acrylic_tint_and_alpha(opacity: u8, theme: &str) -> (u8, u8, u8, u8) {
    let clamped = clamp_opacity(i32::from(opacity));
    if normalize_resolved_theme(theme) == "dark" {
        let alpha = (72.0 + (f32::from(clamped) / 75.0) * 148.0)
            .round()
            .clamp(72.0, 220.0) as u8;
        (22, 22, 24, alpha)
    } else {
        let alpha = ((f32::from(clamped) / 100.0) * 255.0)
            .round()
            .clamp(1.0, 200.0) as u8;
        (248, 251, 255, alpha)
    }
}

fn fixed_view_size(view: &str, panel_open: bool) -> Option<(f64, f64)> {
    match view {
        "capsule" => Some((COMPACT_WIDTH, if panel_open { 152.0 } else { 46.0 })),
        _ => None,
    }
}

pub fn height_bounds_for_view(view: &str) -> (f64, f64, f64) {
    if let Some((_, h)) = fixed_view_size(view, false) {
        return (h, h, h);
    }
    match normalize_view(view) {
        "week-compact" => (400.0, SHARED_DEFAULT_COMPACT_HEIGHT, SHARED_MAX_HEIGHT),
        "week-board" => (380.0, SHARED_DEFAULT_BOARD_HEIGHT, SHARED_MAX_HEIGHT),
        "month-compact" => (440.0, SHARED_DEFAULT_COMPACT_HEIGHT, SHARED_MAX_HEIGHT),
        "month-board" => (380.0, SHARED_DEFAULT_BOARD_HEIGHT, SHARED_MAX_HEIGHT),
        _ => (340.0, SHARED_DEFAULT_COMPACT_HEIGHT, SHARED_MAX_HEIGHT),
    }
}

pub fn width_bounds_for_view(view: &str) -> (f64, f64, f64) {
    match normalize_view(view) {
        "week-board" => (560.0, SHARED_DEFAULT_BOARD_WIDTH, SHARED_MAX_BOARD_WIDTH),
        "month-board" => (500.0, SHARED_DEFAULT_BOARD_WIDTH, SHARED_MAX_BOARD_WIDTH),
        _ => (COMPACT_WIDTH, COMPACT_WIDTH, COMPACT_WIDTH),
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
        "week-compact" => Some(KEY_HEIGHT_WEEK_COMPACT),
        "week-board" => Some(KEY_HEIGHT_WEEK_BOARD),
        "month-compact" => Some(KEY_HEIGHT_MONTH_COMPACT),
        "month-board" => Some(KEY_HEIGHT_MONTH_BOARD),
        _ => None,
    }
}

fn shared_height_key_for_view(view: &str) -> Option<&'static str> {
    match normalize_view(view) {
        "today" | "week-compact" | "month-compact" => Some(KEY_SHARED_COMPACT_HEIGHT),
        "week-board" | "month-board" => Some(KEY_SHARED_BOARD_HEIGHT),
        _ => None,
    }
}

fn legacy_height_keys_for_view(view: &str) -> &'static [&'static str] {
    match normalize_view(view) {
        "today" | "week-compact" | "month-compact" => &LEGACY_COMPACT_HEIGHT_KEYS,
        "week-board" | "month-board" => &LEGACY_BOARD_HEIGHT_KEYS,
        _ => &[],
    }
}

fn width_key_for_view(view: &str) -> Option<&'static str> {
    match normalize_view(view) {
        "week-board" => Some(KEY_WIDTH_WEEK_BOARD),
        "month-board" => Some(KEY_WIDTH_MONTH_BOARD),
        _ => None,
    }
}

fn read_setting_f64(db: &crate::database::Database, key: &str) -> Option<f64> {
    db.get_ui_setting(key)
        .ok()
        .flatten()
        .and_then(|v| v.parse::<f64>().ok())
        .filter(|v| v.is_finite())
}

fn resolve_height_for_view(
    view: &str,
    shared_height: Option<f64>,
    legacy_view_height: Option<f64>,
    fallback_legacy_height: Option<f64>,
) -> f64 {
    let (_, default_h, _) = height_bounds_for_view(view);
    if height_key_for_view(view).is_none() {
        return default_h;
    }
    let raw = shared_height
        .or(legacy_view_height)
        .or(fallback_legacy_height)
        .unwrap_or(default_h);
    clamp_height_for_view(view, raw)
}

fn resolve_width_for_view(
    view: &str,
    shared_board_width: Option<f64>,
    legacy_view_width: Option<f64>,
    fallback_legacy_width: Option<f64>,
) -> f64 {
    let (_, default_w, _) = width_bounds_for_view(view);
    if width_key_for_view(view).is_none() {
        return default_w;
    }
    let raw = shared_board_width
        .or(legacy_view_width)
        .or(fallback_legacy_width)
        .unwrap_or(default_w);
    clamp_width_for_view(view, raw)
}

fn read_saved_height_from_db(db: &crate::database::Database, view: &str) -> f64 {
    let (_, default_h, _) = height_bounds_for_view(view);
    let (Some(shared_key), Some(view_key)) = (shared_height_key_for_view(view), height_key_for_view(view))
    else {
        return default_h;
    };
    let shared = read_setting_f64(db, shared_key);
    let legacy_view = read_setting_f64(db, view_key);
    let fallback = if shared.is_none() && legacy_view.is_none() {
        legacy_height_keys_for_view(view)
            .iter()
            .find_map(|k| read_setting_f64(db, k))
    } else {
        None
    };
    resolve_height_for_view(view, shared, legacy_view, fallback)
}

fn read_saved_width_from_db(db: &crate::database::Database, view: &str) -> f64 {
    let (_, default_w, _) = width_bounds_for_view(view);
    let Some(view_key) = width_key_for_view(view) else {
        return default_w;
    };
    let shared = read_setting_f64(db, KEY_SHARED_BOARD_WIDTH);
    let legacy_view = read_setting_f64(db, view_key);
    let fallback = if shared.is_none() && legacy_view.is_none() {
        LEGACY_BOARD_WIDTH_KEYS
            .iter()
            .find_map(|k| read_setting_f64(db, k))
    } else {
        None
    };
    resolve_width_for_view(view, shared, legacy_view, fallback)
}

fn seed_shared_size_from_view_in_db(db: &mut crate::database::Database, prev_view: &str) {
    if let Some(shared_hkey) = shared_height_key_for_view(prev_view) {
        let group_legacy_keys = legacy_height_keys_for_view(prev_view);
        if read_setting_f64(db, shared_hkey).is_none()
            && group_legacy_keys.iter().any(|k| read_setting_f64(db, k).is_some())
        {
            let resolved = read_saved_height_from_db(db, prev_view) as i32;
            let _ = db.set_ui_setting(shared_hkey, &resolved.to_string());
        }
    }
    if read_setting_f64(db, KEY_SHARED_BOARD_WIDTH).is_none()
        && width_key_for_view(prev_view).is_some()
        && LEGACY_BOARD_WIDTH_KEYS.iter().any(|k| read_setting_f64(db, k).is_some())
    {
        let resolved = read_saved_width_from_db(db, prev_view) as i32;
        let _ = db.set_ui_setting(KEY_SHARED_BOARD_WIDTH, &resolved.to_string());
    }
}

fn persist_resized_size_in_db(
    db: &mut crate::database::Database,
    view: &str,
    edges: ResizeEdges,
    logical_w: f64,
    logical_h: f64,
) {
    if edges.top || edges.bottom {
        if let (Some(shared_hkey), Some(key)) = (shared_height_key_for_view(view), height_key_for_view(view)) {
            let clamped_h = clamp_height_for_view(view, logical_h) as i32;
            let h_str = clamped_h.to_string();
            let _ = db.set_ui_setting(shared_hkey, &h_str);
            let _ = db.set_ui_setting(key, &h_str);
        }
    }
    if edges.left || edges.right {
        if let Some(wkey) = width_key_for_view(view) {
            let clamped_w = clamp_width_for_view(view, logical_w) as i32;
            let w_str = clamped_w.to_string();
            let _ = db.set_ui_setting(KEY_SHARED_BOARD_WIDTH, &w_str);
            let _ = db.set_ui_setting(wkey, &w_str);
        }
    }
}

fn seed_shared_size_from_view(app: &AppHandle, prev_view: &str) {
    if let Some(state) = app.try_state::<AppState>() {
        if let Ok(mut db) = state.database.lock() {
            seed_shared_size_from_view_in_db(&mut db, prev_view);
        }
    }
}

fn read_saved_height(app: &AppHandle, view: &str) -> f64 {
    let (_, default_h, _) = height_bounds_for_view(view);
    if height_key_for_view(view).is_none() {
        return default_h;
    }
    if let Some(state) = app.try_state::<AppState>() {
        if let Ok(db) = state.database.lock() {
            return read_saved_height_from_db(&db, view);
        }
    }
    default_h
}

fn read_saved_width_for_view(app: &AppHandle, view: &str) -> f64 {
    let (_, default_w, _) = width_bounds_for_view(view);
    if width_key_for_view(view).is_none() {
        return default_w;
    }
    if let Some(state) = app.try_state::<AppState>() {
        if let Ok(db) = state.database.lock() {
            return read_saved_width_from_db(&db, view);
        }
    }
    default_w
}

pub fn is_compact_notes_host_view(view: &str) -> bool {
    matches!(normalize_view(view), "today" | "week-compact" | "month-compact")
}

pub fn resolve_notes_wing_side(anchor: ViewHorizontalAnchor) -> &'static str {
    match anchor {
        ViewHorizontalAnchor::Left => "right",
        ViewHorizontalAnchor::Right => "left",
    }
}

pub fn notes_wing_width_for_view(view: &str, notes_open: bool) -> f64 {
    if notes_open && is_compact_notes_host_view(view) {
        COMPACT_WIDTH + NOTES_WING_WIDTH
    } else {
        COMPACT_WIDTH
    }
}

/// Only when the window's left origin shifts during a compact <-> notes-wing resize (e.g., right-anchored
/// left-expanding wing or clamped work-area origin) does WebView2's top-left DirectComposition surface
/// temporarily misalign during `SetWindowPos`, requiring a 1-frame native freeze bridge.
pub fn should_bridge_notes_wing_resize(cur_x: i32, target_x: i32) -> bool {
    cur_x != target_x
}

/// Exact physical screen rect of the stationary compact schedule pane to snapshot while swapping
/// between `364px` and `704px` window bounds.
pub fn compute_notes_wing_bridge_rect(
    open: bool,
    cur_rect: (i32, i32, i32, i32),
    target_rect: (i32, i32, i32, i32),
) -> (i32, i32, i32, i32) {
    if open {
        cur_rect
    } else {
        target_rect
    }
}

pub fn ease_out_cubic(t: f64) -> f64 {
    let c = t.clamp(0.0, 1.0);
    1.0 - (1.0 - c).powi(3)
}

/// Interpolate `(x, y, w, h)` linearly with `eased` progress in `[0.0, 1.0]` while preserving the
/// stationary opposite edge (right edge for left-expanding wing, left edge for right-expanding).
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn interpolate_notes_glide_rect(
    start: (i32, i32, i32, i32),
    target: (i32, i32, i32, i32),
    eased: f64,
) -> (i32, i32, i32, i32) {
    let p = eased.clamp(0.0, 1.0);
    let w = (f64::from(start.2) + f64::from(target.2 - start.2) * p).round() as i32;
    let h = (f64::from(start.3) + f64::from(target.3 - start.3) * p).round() as i32;
    let x = if start.0 == target.0 {
        start.0
    } else if start.0 + start.2 == target.0 + target.2 {
        (start.0 + start.2) - w
    } else {
        (f64::from(start.0) + f64::from(target.0 - start.0) * p).round() as i32
    };
    let y = (f64::from(start.1) + f64::from(target.1 - start.1) * p).round() as i32;
    (x, y, w.max(1), h.max(1))
}

/// Compute the visible local clip rectangle `(left, top, right, bottom)` inside a fixed `total_w`
/// window at reveal progress `p` (`0.0` = stationary main pane only, `1.0` = full panel + wing).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn compute_notes_clip_rect_local(
    wing_side: &str,
    main_w: f64,
    total_w: f64,
    total_h: f64,
    progress: f64,
) -> (f64, f64, f64, f64) {
    let p = progress.clamp(0.0, 1.0);
    let clamped_main = main_w.clamp(1.0, total_w.max(1.0));
    let wing_w = (total_w - clamped_main).max(0.0);
    let vis_w = clamped_main + wing_w * p;
    if wing_side == "right" {
        (0.0, 0.0, vis_w.min(total_w), total_h.max(1.0))
    } else {
        ((total_w - vis_w).max(0.0), 0.0, total_w, total_h.max(1.0))
    }
}

/// Expand the docked side of a rounded `CALayer` mask outward by `corner_radius` so `masksToBounds`
/// keeps docked edges crisp square while free gliding corners stay rounded.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn compute_notes_mask_layer_rect(
    vis_rect: (f64, f64, f64, f64),
    corner_radius: f64,
    docked_edge: &str,
) -> (f64, f64, f64, f64) {
    let (mut l, mut t, mut r, mut b) = vis_rect;
    let rad = corner_radius.max(0.0);
    if rad > 0.0 {
        match normalize_docked_edge(docked_edge) {
            "left" => l -= rad,
            "right" => r += rad,
            "top" => t -= rad,
            "bottom" => b += rad,
            _ => {}
        }
    }
    (l, t, r, b)
}

/// Logical window dimensions (flush with native Win11 DWMWCP_ROUND Acrylic frame)
pub fn logical_size_for_view(app: &AppHandle, view: &str, panel_open: bool) -> (f64, f64) {
    let view = normalize_view(view);
    if view == "capsule" && panel_open && app.state::<FloatingRuntime>().capsule_menu_open.load(Ordering::SeqCst) {
        return (COMPACT_WIDTH, 308.0);
    }
    if let Some(size) = fixed_view_size(view, panel_open) {
        return size;
    }
    let notes_open = app
        .try_state::<FloatingRuntime>()
        .is_some_and(|rt| rt.notes_wing_open.load(Ordering::SeqCst));
    let width = if is_wide_board_view(view) {
        read_saved_width_for_view(app, view)
    } else {
        notes_wing_width_for_view(view, notes_open)
    };
    (width, read_saved_height(app, view))
}

fn parse_bool_setting(raw: Option<&str>, default: bool) -> bool {
    match raw {
        Some(v) if default => v != "false",
        Some(v) => v == "true",
        None => default,
    }
}

fn resolve_saved_shortcut(raw: Option<String>) -> String {
    raw.unwrap_or_else(|| DEFAULT_SHORTCUT.to_string())
}

pub fn read_state(app: &AppHandle) -> FloatingStateDto {
    let db_state = app.try_state::<AppState>();
    let mut visible = DEFAULT_FLOATING_VISIBLE;
    let mut view = "today".to_string();
    let mut last_expanded_view = "today".to_string();
    let mut layer = "top".to_string();
    let mut theme = "follow_main".to_string();
    let mut opacity: u8 = 16;
    let mut hover_clarify = true;
    let mut locked = false;
    let mut edge_snap = true;
    let mut docked_edge = "none".to_string();
    let mut saved_shortcut = None;
    let mut launch_on_start = DEFAULT_LAUNCH_ON_START;

    if let Some(state) = db_state {
        if let Ok(db) = state.database.lock() {
            if let Ok(raw) = db.get_ui_setting(KEY_VISIBLE) {
                visible = parse_bool_setting(raw.as_deref(), DEFAULT_FLOATING_VISIBLE);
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
            if let Ok(Some(v)) = db.get_ui_setting(KEY_THEME) {
                theme = normalize_theme(&v).to_string();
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
            if let Ok(Some(v)) = db.get_ui_setting(KEY_EDGE_SNAP) {
                edge_snap = v != "false";
            }
            if let Ok(Some(v)) = db.get_ui_setting(KEY_DOCKED_EDGE) {
                docked_edge = normalize_docked_edge(&v).to_string();
            }
            saved_shortcut = db.get_ui_setting(KEY_SHORTCUT).ok().flatten();
            if let Ok(raw) = db.get_ui_setting(KEY_LAUNCH_ON_START) {
                launch_on_start = parse_bool_setting(raw.as_deref(), DEFAULT_LAUNCH_ON_START);
            }
        }
    }

    if !edge_snap {
        docked_edge = "none".to_string();
    }
    sync_active_dock_edge(app, edge_snap, &docked_edge);
    sync_active_view(app, &view);

    if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
        if let Ok(is_vis) = win.is_visible() {
            visible = is_vis;
        }
    }

    let dock_collapsed = if auto_hide_dock_for(app, edge_snap, &docked_edge, &layer) && visible {
        app.try_state::<FloatingRuntime>()
            .map(|rt| rt.dock_collapsed.load(Ordering::Relaxed))
            .unwrap_or(false)
    } else {
        false
    };

    let notes_open = is_compact_notes_host_view(&view)
        && app
            .try_state::<FloatingRuntime>()
            .is_some_and(|rt| rt.notes_wing_open.load(Ordering::Relaxed));
    let notes_side = if edge_snap && docked_edge == "left" {
        "right".to_string()
    } else if edge_snap && docked_edge == "right" {
        "left".to_string()
    } else if app
        .try_state::<FloatingRuntime>()
        .is_some_and(|rt| rt.notes_wing_side.load(Ordering::Relaxed) == 1)
    {
        "right".to_string()
    } else {
        "left".to_string()
    };

    let notes_bridged = cfg!(windows)
        && app.try_state::<FloatingRuntime>().is_some_and(|rt| {
            rt.notes_glide
                .lock()
                .ok()
                .and_then(|g| *g)
                .is_some_and(|spec| spec.bridged && spec.can_glide && spec.wing_side == "left")
        });

    FloatingStateDto {
        visible,
        view,
        last_expanded_view,
        layer,
        theme,
        opacity,
        hover_clarify,
        locked,
        edge_snap,
        docked_edge,
        dock_collapsed,
        notes_open,
        notes_side,
        notes_bridged,
        shortcut: resolve_saved_shortcut(saved_shortcut),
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
    if let Some(runtime) = app.try_state::<FloatingRuntime>() {
        runtime.pos_save_gen.fetch_add(1, Ordering::SeqCst);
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
    if runtime.dock_collapsed.load(Ordering::Relaxed)
        || runtime.dock_animating.load(Ordering::Relaxed)
        || runtime.drag_session.lock().ok().map(|g| g.is_some()).unwrap_or(false)
        || runtime.resize_session.lock().ok().map(|g| g.is_some()).unwrap_or(false)
    {
        return;
    }
    let next_gen = runtime.pos_save_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        std::thread::sleep(Duration::from_millis(280));
        if let Some(rt) = app_clone.try_state::<FloatingRuntime>() {
            if rt.pos_save_gen.load(Ordering::SeqCst) == next_gen
                && !rt.dock_collapsed.load(Ordering::Relaxed)
                && !rt.dock_animating.load(Ordering::Relaxed)
            {
                save_window_position(&app_clone, x, y);
            }
        }
    });
}

pub fn emit_floating_state(app: &AppHandle) {
    let snapshot = read_state(app);
    let _ = app.emit("floating-state-updated", &snapshot);
}

fn can_snap_dock_edges(
    mon_rect: (i32, i32, i32, i32),
    mid_x: i32,
    mid_y: i32,
) -> (bool, bool, bool, bool) {
    let outer = can_snap_outer_edges(mon_rect, mid_x, mid_y);
    let taskbars = visible_taskbar_rects();
    let (autohide_enabled, autohide_edge) = taskbar_autohide_state();
    let autohide_blocked = autohide_taskbar_blocked_edges_at(
        mon_rect,
        &taskbars,
        autohide_enabled,
        autohide_edge,
        mid_x,
        mid_y,
    );
    filter_snap_edges(outer, autohide_blocked)
}

fn monitor_for_window_dock(
    win: &WebviewWindow,
    docked_edge: &str,
) -> Option<((i32, i32, i32, i32), (i32, i32, i32, i32))> {
    let rect = get_window_rect(win).or_else(|| {
        let pos = win.desktop_position().ok()?;
        let size = win.desktop_size().ok()?;
        Some((pos.x, pos.y, pos.x + size.width as i32, pos.y + size.height as i32))
    })?;
    #[cfg(any(windows, target_os = "macos"))]
    let monitors = enum_monitors();
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let monitors: Vec<((i32, i32, i32, i32), (i32, i32, i32, i32))> = win
        .available_monitors()
        .ok()
        .filter(|list| !list.is_empty())
        .map(|list| {
            list.into_iter()
                .map(|m| {
                    let p = m.position();
                    let s = m.size();
                    let w = m.work_area();
                    (
                        (p.x, p.y, p.x + s.width as i32, p.y + s.height as i32),
                        (
                            w.position.x,
                            w.position.y,
                            w.position.x + w.size.width as i32,
                            w.position.y + w.size.height as i32,
                        ),
                    )
                })
                .collect()
        })
        .unwrap_or_else(enum_monitors);
    if let Some(mon) = select_outer_dock_monitor(docked_edge, rect, &monitors) {
        return Some(mon);
    }
    let (left, top, right, bottom) = rect;
    let w = (right - left).max(1);
    let h = (bottom - top).max(1);
    let (probe_x, probe_y) = match normalize_docked_edge(docked_edge) {
        "left" => (right - 2, top + (h / 2).max(16)),
        "right" => (left + 2, top + (h / 2).max(16)),
        "top" => (left + w / 2, bottom - 2),
        "bottom" => (left + w / 2, top + 2),
        _ => (left + w / 2, top + (h / 2).max(16)),
    };
    Some(monitor_rect_and_work(probe_x, probe_y))
}

fn monitor_work_rect_for_window(win: &WebviewWindow, docked_edge: &str) -> Option<(i32, i32, i32, i32)> {
    monitor_for_window_dock(win, docked_edge).map(|(_, work)| work)
}

/// Safely undock and expand the floating window inside `work_rect` when its docked edge is no
/// longer allowed (for example, a multi-monitor layout change turns the former outer edge into an
/// inner seam, or the user enables a Windows auto-hide taskbar on that edge).
fn release_dock_for_blocked_edge(
    app: &AppHandle,
    win: &WebviewWindow,
    state: &FloatingStateDto,
    cur_rect: (i32, i32, i32, i32),
    work_rect: (i32, i32, i32, i32),
    reason: &'static str,
) {
    let edge = normalize_docked_edge(&state.docked_edge);
    cancel_dock_animation(app);
    clear_view_anchor(app);
    clear_wake_expand_suppression(app);
    sync_active_dock_edge(app, false, "none");
    let _ = write_setting(app, KEY_DOCKED_EDGE, "");
    let was_collapsed = app
        .try_state::<FloatingRuntime>()
        .map(|rt| {
            rt.dock_hold.store(false, Ordering::SeqCst);
            rt.dock_collapsed.swap(false, Ordering::SeqCst)
        })
        .unwrap_or(false);
    let (base_x, base_y, w, h) = if was_collapsed {
        resolve_expanded_bounds_for_dock(app, win, state, edge, cur_rect, work_rect)
    } else {
        (
            cur_rect.0,
            cur_rect.1,
            (cur_rect.2 - cur_rect.0).max(1),
            (cur_rect.3 - cur_rect.1).max(1),
        )
    };
    let (tx, ty) = clamp_origin_in_work_rect(base_x, base_y, w, h, work_rect);
    clear_remembered_expanded_rect(app);
    sync_floating_native_backdrop(app, win);
    let _ = set_window_rect_sync(win, tx, ty, w, h);
    save_window_position(app, tx, ty);
    refresh_floating_window_surface(app, win);
    emit_floating_state(app);
    crate::pomodoro_window::sync_sidebar_avoidance(app);
    dock_debug_log(
        app,
        &format!(
            "dock-released-blocked-edge reason={reason} edge={edge} was_collapsed={was_collapsed} win={cur_rect:?} work={work_rect:?} target=({tx},{ty},{w}x{h})"
        ),
    );
}

struct DockAnimGuard {
    app: AppHandle,
    my_gen: u64,
}

impl Drop for DockAnimGuard {
    fn drop(&mut self) {
        if let Some(rt) = self.app.try_state::<FloatingRuntime>() {
            if rt.dock_anim_gen.load(Ordering::SeqCst) == self.my_gen {
                // Clear SetWindowRgn and CSS dock cloak BEFORE releasing dock_animating so a newly
                // triggered animation can never have its state stolen by this guard's teardown.
                clear_floating_clip_if_gen(&self.app, self.my_gen);
                if rt.dock_anim_gen.load(Ordering::SeqCst) == self.my_gen {
                    ensure_floating_uncloaked(&self.app);
                    clear_dock_anim_css(&self.app);
                    rt.dock_animating.store(false, Ordering::SeqCst);
                }
            }
        }
    }
}

fn sync_floating_native_backdrop(app: &AppHandle, win: &WebviewWindow) {
    let state = read_state(app);
    let collapsed = app
        .try_state::<FloatingRuntime>()
        .is_some_and(|rt| rt.dock_collapsed.load(Ordering::SeqCst));
    let effective_theme = effective_floating_theme(app, &state.theme);
    apply_native_backdrop(win, state.opacity, effective_theme, collapsed);
}

fn sync_floating_native_backdrop_sync(app: &AppHandle, win: &WebviewWindow, collapsed: bool) {
    let state = read_state(app);
    let effective_theme = effective_floating_theme(app, &state.theme);
    apply_native_backdrop_sync(win, state.opacity, effective_theme, collapsed);
}

#[cfg(target_os = "macos")]
pub fn sync_native_backdrop_if_open(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
        sync_floating_native_backdrop(app, &win);
    }
}

fn refresh_floating_window_surface(app: &AppHandle, win: &WebviewWindow) {
    force_window_repaint(win);
    let _ = app.emit_to(FLOATING_LABEL, "floating-surface-refresh", ());
}

/// Re-fit and realign an expanded docked floating window against `work_rect` and `target_scale`,
/// ensuring work-area shrinkage (e.g. taskbar / AppBar / Dock height changes) or DPI shifts never
/// leave the expanded panel overflowing outside `work_rect`.
fn realign_expanded_docked_floating(
    app: &AppHandle,
    win: &WebviewWindow,
    state: &FloatingStateDto,
    win_rect: (i32, i32, i32, i32),
    work_rect: (i32, i32, i32, i32),
    target_scale: f64,
    reason: &'static str,
) -> bool {
    let Some(rt) = app.try_state::<FloatingRuntime>() else {
        return false;
    };
    let cur_w = (win_rect.2 - win_rect.0).max(1);
    let cur_h = (win_rect.3 - win_rect.1).max(1);
    let panel_open = rt.panel_open(&state.view);
    let (w_log, h_log) = logical_size_for_view(app, &state.view, panel_open);
    let (fit_w, fit_h) = fit_floating_size_to_work_rect(
        w_log,
        h_log,
        target_scale,
        work_rect,
        &state.docked_edge,
    );
    let size_changed = (cur_w - fit_w).abs() > 2 || (cur_h - fit_h).abs() > 2;
    let reposition = expanded_dock_reposition_target(
        &state.docked_edge,
        (win_rect.0, win_rect.1, win_rect.0 + fit_w, win_rect.1 + fit_h),
        work_rect,
    );
    if !size_changed && reposition.is_none() {
        return false;
    }
    let (tx, ty) = reposition
        .or_else(|| {
            docked_expanded_pos(
                &state.docked_edge,
                win_rect.0,
                win_rect.1,
                fit_w,
                fit_h,
                work_rect,
            )
        })
        .unwrap_or((win_rect.0, win_rect.1));
    let _ = set_window_rect_sync(win, tx, ty, fit_w, fit_h);
    remember_expanded_rect(app, (tx, ty, tx + fit_w, ty + fit_h));
    save_window_position(app, tx, ty);
    dock_debug_log(
        app,
        &format!(
            "expanded-dock-realign reason={reason} edge={} win={win_rect:?} work={work_rect:?} target=({tx},{ty},{fit_w}x{fit_h})",
            state.docked_edge
        ),
    );
    true
}

fn sync_windows_after_work_area_change(app: &AppHandle, reason: &'static str) {
    let Some(rt) = app.try_state::<FloatingRuntime>() else {
        crate::pomodoro_window::sync_work_area_change(app);
        return;
    };
    if rt.display_off.load(Ordering::SeqCst) {
        return;
    }
    let state = read_state(app);
    if state.visible {
        if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
            let busy = rt.drag_session.lock().ok().map(|g| g.is_some()).unwrap_or(false)
                || rt.resize_session.lock().ok().map(|g| g.is_some()).unwrap_or(false)
                || rt.dock_animating.load(Ordering::Relaxed);
            if !busy {
                if auto_hide_dock_for(app, state.edge_snap, &state.docked_edge, &state.layer) {
                    if let (Some(win_rect), Some((mon_rect, work_rect))) = (
                        get_window_rect(&win),
                        monitor_for_window_dock(&win, &state.docked_edge),
                    ) {
                        let mid_x = (win_rect.0 + win_rect.2) / 2;
                        let mid_y = (win_rect.1 + win_rect.3) / 2;
                        let work_cx = work_rect.0 + (work_rect.2 - work_rect.0) / 2;
                        let work_cy = work_rect.1 + (work_rect.3 - work_rect.1) / 2;
                        let target_scale = monitor_scale_factor_at(&win, work_cx, work_cy);
                        if !is_dock_edge_allowed(
                            &state.docked_edge,
                            can_snap_dock_edges(mon_rect, mid_x, mid_y),
                        ) {
                            release_dock_for_blocked_edge(app, &win, &state, win_rect, work_rect, reason);
                        } else if rt.dock_collapsed.load(Ordering::SeqCst) {
                            let tab_size = dock_tab_size_for_view_px(
                                &state.docked_edge,
                                &state.view,
                                target_scale,
                            );
                            if let Some((tx, ty, tw, th)) = collapsed_dock_reposition_target(
                                &state.docked_edge,
                                win_rect,
                                work_rect,
                                tab_size,
                            ) {
                                let _ = set_window_rect_sync(&win, tx, ty, tw, th);
                                if state.layer == "top" {
                                    raise_visible_window_no_activate(&win, true);
                                }
                                refresh_floating_window_surface(app, &win);
                                dock_debug_log(
                                    app,
                                    &format!(
                                        "workarea-collapsed-realign reason={reason} edge={} win={win_rect:?} work={work_rect:?} target=({tx},{ty},{tw}x{th})",
                                        state.docked_edge
                                    ),
                                );
                            }
                        } else if realign_expanded_docked_floating(
                            app,
                            &win,
                            &state,
                            win_rect,
                            work_rect,
                            target_scale,
                            reason,
                        ) {
                            if state.layer == "top" {
                                raise_visible_window_no_activate(&win, true);
                            }
                            refresh_floating_window_surface(app, &win);
                        }
                    }
                } else if let Some(win_rect) = get_window_rect(&win) {
                    let cur_w = (win_rect.2 - win_rect.0).max(1);
                    let cur_h = (win_rect.3 - win_rect.1).max(1);
                    let mid_x = win_rect.0 + cur_w / 2;
                    let mid_y = win_rect.1 + cur_h / 2;
                    let (_, work_rect) = monitor_rect_and_work(mid_x, mid_y);
                    let target_scale = monitor_scale_factor_at(&win, mid_x, mid_y);
                    let panel_open = rt.panel_open(&state.view);
                    let (w_log, h_log) = logical_size_for_view(app, &state.view, panel_open);
                    let (fit_w, fit_h) = fit_floating_size_to_work_rect(
                        w_log,
                        h_log,
                        target_scale,
                        work_rect,
                        "none",
                    );
                    let size_changed = (cur_w - fit_w).abs() > 2 || (cur_h - fit_h).abs() > 2;
                    let clamped_pos = clamp_undocked_rect_for_work_area(
                        (win_rect.0, win_rect.1, win_rect.0 + fit_w, win_rect.1 + fit_h),
                        work_rect,
                    );
                    if size_changed || clamped_pos.is_some() {
                        let (tx, ty) = clamped_pos.unwrap_or((win_rect.0, win_rect.1));
                        let _ = set_window_rect_sync(&win, tx, ty, fit_w, fit_h);
                        remember_expanded_rect(app, (tx, ty, tx + fit_w, ty + fit_h));
                        save_window_position(app, tx, ty);
                        if state.layer == "top" {
                            raise_visible_window_no_activate(&win, true);
                        }
                        refresh_floating_window_surface(app, &win);
                        dock_debug_log(
                            app,
                            &format!(
                                "workarea-undocked-realign reason={reason} win={win_rect:?} work={work_rect:?} target=({tx},{ty},{fit_w}x{fit_h})"
                            ),
                        );
                    }
                }
            }
        }
    }
    crate::pomodoro_window::sync_work_area_change(app);
}

fn recover_floating_surface_and_dock(app: &AppHandle, reason: &'static str) {
    invalidate_third_party_edge_bar_cache();
    let Some(rt) = app.try_state::<FloatingRuntime>() else {
        crate::pomodoro_window::sync_work_area_change(app);
        return;
    };
    if rt.display_off.load(Ordering::SeqCst) {
        return;
    }
    let state = read_state(app);
    if !state.visible {
        crate::pomodoro_window::sync_work_area_change(app);
        return;
    }
    let Some(win) = app.get_webview_window(FLOATING_LABEL) else {
        crate::pomodoro_window::sync_work_area_change(app);
        return;
    };
    let busy = rt.drag_session.lock().ok().map(|g| g.is_some()).unwrap_or(false)
        || rt.resize_session.lock().ok().map(|g| g.is_some()).unwrap_or(false)
        || rt.dock_animating.load(Ordering::Relaxed);
    if !busy && auto_hide_dock_for(app, state.edge_snap, &state.docked_edge, &state.layer) {
        if let (Some(win_rect), Some((mon_rect, work_rect))) = (
            get_window_rect(&win),
            monitor_for_window_dock(&win, &state.docked_edge),
        ) {
            let mid_x = (win_rect.0 + win_rect.2) / 2;
            let mid_y = (win_rect.1 + win_rect.3) / 2;
            let work_cx = work_rect.0 + (work_rect.2 - work_rect.0) / 2;
            let work_cy = work_rect.1 + (work_rect.3 - work_rect.1) / 2;
            let target_scale = monitor_scale_factor_at(&win, work_cx, work_cy);
            if !is_dock_edge_allowed(
                &state.docked_edge,
                can_snap_dock_edges(mon_rect, mid_x, mid_y),
            ) {
                release_dock_for_blocked_edge(app, &win, &state, win_rect, work_rect, reason);
            } else if rt.dock_collapsed.load(Ordering::SeqCst) {
                let tab_size =
                    dock_tab_size_for_view_px(&state.docked_edge, &state.view, target_scale);
                if let Some((tx, ty, tw, th)) =
                    collapsed_dock_reposition_target(&state.docked_edge, win_rect, work_rect, tab_size)
                {
                    let _ = set_window_rect_sync(&win, tx, ty, tw, th);
                    dock_debug_log(
                        app,
                        &format!(
                            "display-recover-realign reason={reason} edge={} win={win_rect:?} work={work_rect:?} target=({tx},{ty},{tw}x{th})",
                            state.docked_edge
                        ),
                    );
                }
            } else {
                realign_expanded_docked_floating(
                    app,
                    &win,
                    &state,
                    win_rect,
                    work_rect,
                    target_scale,
                    reason,
                );
            }
        }
    } else if !busy {
        if let Some(win_rect) = get_window_rect(&win) {
            let cur_w = (win_rect.2 - win_rect.0).max(1);
            let cur_h = (win_rect.3 - win_rect.1).max(1);
            let mid_x = win_rect.0 + cur_w / 2;
            let mid_y = win_rect.1 + cur_h / 2;
            let (_, work_rect) = monitor_rect_and_work(mid_x, mid_y);
            let target_scale = monitor_scale_factor_at(&win, mid_x, mid_y);
            let panel_open = rt.panel_open(&state.view);
            let (w_log, h_log) = logical_size_for_view(app, &state.view, panel_open);
            let (fit_w, fit_h) =
                fit_floating_size_to_work_rect(w_log, h_log, target_scale, work_rect, "none");
            let (tx, ty) =
                clamp_origin_in_work_rect(win_rect.0, win_rect.1, fit_w, fit_h, work_rect);
            if (cur_w - fit_w).abs() > 2
                || (cur_h - fit_h).abs() > 2
                || (tx - win_rect.0).abs() > 2
                || (ty - win_rect.1).abs() > 2
            {
                let _ = set_window_rect_sync(&win, tx, ty, fit_w, fit_h);
                remember_expanded_rect(app, (tx, ty, tx + fit_w, ty + fit_h));
                save_window_position(app, tx, ty);
                dock_debug_log(
                    app,
                    &format!(
                        "display-recover-undocked-fit reason={reason} win={win_rect:?} work={work_rect:?} target=({tx},{ty},{fit_w}x{fit_h})"
                    ),
                );
            }
        }
    }
    sync_floating_native_backdrop(app, &win);
    if state.layer == "top" {
        verify_and_restore_topmost(&win);
    } else if state.layer == "desktop" {
        apply_layer_to_window(&win, "desktop");
    }
    refresh_floating_window_surface(app, &win);
    crate::pomodoro_window::sync_work_area_change(app);
}

#[cfg(any(windows, target_os = "macos"))]
fn handle_display_power_off(app: &AppHandle, source: &'static str) {
    let Some(rt) = app.try_state::<FloatingRuntime>() else {
        return;
    };
    if !rt.display_off.swap(true, Ordering::SeqCst) {
        dock_debug_log(app, &format!("display-off source={source}"));
    }
}

#[cfg(any(windows, target_os = "macos"))]
fn schedule_display_recovery(app: &AppHandle, reason: &'static str, require_prior_off: bool) -> bool {
    let Some(rt) = app.try_state::<FloatingRuntime>() else {
        return false;
    };
    let was_off = rt.display_off.swap(false, Ordering::SeqCst);
    if require_prior_off && !was_off {
        return false;
    }
    arm_wake_expand_suppression(app);
    let my_gen = rt.display_recovery_gen.fetch_add(1, Ordering::SeqCst) + 1;
    dock_debug_log(app, &format!("display-recover-scheduled reason={reason} was_off={was_off}"));

    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        for delay_ms in [DISPLAY_RECOVERY_INITIAL_MS, DISPLAY_RECOVERY_FOLLOWUP_MS] {
            std::thread::sleep(Duration::from_millis(delay_ms));
            let Some(rt) = app_clone.try_state::<FloatingRuntime>() else {
                return;
            };
            if rt.display_recovery_gen.load(Ordering::SeqCst) != my_gen
                || rt.display_off.load(Ordering::SeqCst)
            {
                return;
            }
            recover_floating_surface_and_dock(&app_clone, reason);
        }
    });
    true
}

#[derive(Clone, Copy)]
struct SlideClip {
    edge: &'static str,
    work_rect: (i32, i32, i32, i32),
    win_w: i32,
    win_h: i32,
}

fn slide_hwnd_frames(
    app: &AppHandle,
    my_gen: u64,
    hwnd_raw: isize,
    start_x: i32,
    start_y: i32,
    target_x: i32,
    target_y: i32,
    duration_ms: u64,
    clip: Option<SlideClip>,
) -> bool {
    let apply_clipped_frame = |x: i32, y: i32, c: SlideClip, moving_inward: bool| {
        if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
            let clip_rect = dock_slide_clip_rect(c.edge, x, y, c.win_w, c.win_h, c.work_rect);
            let app_chk = app.clone();
            move_and_clip_window_sync(&win, x, y, clip_rect, moving_inward, move || {
                app_chk
                    .try_state::<FloatingRuntime>()
                    .is_some_and(|rt| rt.dock_anim_gen.load(Ordering::SeqCst) == my_gen)
            });
        }
    };
    if (start_x - target_x).abs() <= 1 && (start_y - target_y).abs() <= 1 {
        if let Some(c) = clip {
            apply_clipped_frame(target_x, target_y, c, false);
        } else {
            move_window_hwnd_async(hwnd_raw, target_x, target_y);
        }
        return app
            .try_state::<FloatingRuntime>()
            .is_some_and(|rt| rt.dock_anim_gen.load(Ordering::SeqCst) == my_gen);
    }
    // Moving back into the work area must move before clipping, while moving out past the work
    // edge must clip before moving, so no intermediate frame paints over an adjacent bar.
    let moving_inward = clip.is_some_and(|c| match c.edge {
        "left" => target_x > start_x,
        "right" => target_x < start_x,
        "top" => target_y > start_y,
        "bottom" => target_y < start_y,
        _ => false,
    });
    let steps = (duration_ms / DOCK_ANIM_FRAME_MS).max(1);
    for step in 1..=steps {
        std::thread::sleep(Duration::from_millis(DOCK_ANIM_FRAME_MS));
        let Some(rt) = app.try_state::<FloatingRuntime>() else {
            return false;
        };
        if rt.dock_anim_gen.load(Ordering::SeqCst) != my_gen {
            return false;
        }
        let t = (step as f64 / steps as f64).clamp(0.0, 1.0);
        let eased = 1.0 - (1.0 - t).powi(3);
        let cur_x = start_x + ((target_x - start_x) as f64 * eased).round() as i32;
        let cur_y = start_y + ((target_y - start_y) as f64 * eased).round() as i32;
        match clip {
            Some(c) => apply_clipped_frame(cur_x, cur_y, c, moving_inward),
            None => move_window_hwnd_async(hwnd_raw, cur_x, cur_y),
        }
    }
    app.try_state::<FloatingRuntime>()
        .is_some_and(|rt| rt.dock_anim_gen.load(Ordering::SeqCst) == my_gen)
}

fn animate_window_pos_to(
    app: &AppHandle,
    win: &WebviewWindow,
    target_x: i32,
    target_y: i32,
    next_collapsed: bool,
    duration_ms: u64,
    clip: Option<SlideClip>,
) {
    let Some(runtime) = app.try_state::<FloatingRuntime>() else {
        return;
    };
    let my_gen = if clip.is_some() {
        cancel_dock_animation_keep_clip(app)
    } else {
        cancel_dock_animation(app)
    };
    // Mark animating BEFORE toggling dock_collapsed so neither dock_watch_tick nor the
    // synchronous WM_WINDOWPOSCHANGING collapsed guard snaps the in-flight transition.
    runtime.dock_animating.store(true, Ordering::SeqCst);
    if clip.is_some() {
        runtime.dock_clip_gen.store(my_gen, Ordering::SeqCst);
    }
    let mut anim_guard = Some(DockAnimGuard {
        app: app.clone(),
        my_gen,
    });
    if !next_collapsed {
        clear_wake_expand_suppression(app);
    }
    runtime.dock_collapsed.store(next_collapsed, Ordering::SeqCst);
    sync_floating_native_backdrop(app, win);
    emit_floating_state(app);

    let start_pos = get_window_rect(win)
        .map(|(l, t, _, _)| (l, t))
        .or_else(|| win.desktop_position().ok().map(|p| (p.x, p.y)));
    let Some((start_x, start_y)) = start_pos else {
        move_window_direct(win, target_x, target_y);
        if !next_collapsed {
            refresh_floating_window_surface(app, win);
        }
        return;
    };
    if (start_x - target_x).abs() <= 1 && (start_y - target_y).abs() <= 1 {
        move_window_direct(win, target_x, target_y);
        if !next_collapsed {
            refresh_floating_window_surface(app, win);
        }
        return;
    }

    let Some(hwnd_raw) = window_hwnd_raw(win) else {
        move_window_direct(win, target_x, target_y);
        if !next_collapsed {
            refresh_floating_window_surface(app, win);
        }
        return;
    };

    let guard = anim_guard.take();
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        if slide_hwnd_frames(
            &app_clone,
            my_gen,
            hwnd_raw,
            start_x,
            start_y,
            target_x,
            target_y,
            duration_ms,
            clip,
        ) {
            if clip.is_none() {
                if next_collapsed {
                    move_window_hwnd_sync(hwnd_raw, target_x, target_y);
                } else {
                    move_window_hwnd_async(hwnd_raw, target_x, target_y);
                }
            }
            if !next_collapsed {
                set_dock_grace(&app_clone, 360);
                if let Some(w) = app_clone.get_webview_window(FLOATING_LABEL) {
                    refresh_floating_window_surface(&app_clone, &w);
                }
            }
        }
    });
}

fn sleep_dock_anim_interruptible(app: &AppHandle, my_gen: u64, duration_ms: u64) -> bool {
    let deadline = std::time::Instant::now() + Duration::from_millis(duration_ms);
    loop {
        let Some(rt) = app.try_state::<FloatingRuntime>() else {
            return false;
        };
        if rt.dock_anim_gen.load(Ordering::SeqCst) != my_gen {
            return false;
        }
        let now = std::time::Instant::now();
        if now >= deadline {
            return true;
        }
        let remain = deadline.saturating_duration_since(now);
        std::thread::sleep(remain.min(Duration::from_millis(DOCK_ANIM_FRAME_MS)));
    }
}

fn animate_dock_transition(
    app: &AppHandle,
    win: &WebviewWindow,
    edge: &str,
    mon_rect: (i32, i32, i32, i32),
    work_rect: (i32, i32, i32, i32),
    target_rect: (i32, i32, i32, i32),
    next_collapsed: bool,
    duration_ms: u64,
) {
    let Some(runtime) = app.try_state::<FloatingRuntime>() else {
        return;
    };
    let (target_x, target_y, target_w, target_h) = target_rect;
    let cur_rect = get_window_rect(win).or_else(|| {
        let p = win.desktop_position().ok()?;
        let s = win.desktop_size().ok()?;
        Some((p.x, p.y, p.x + s.width as i32, p.y + s.height as i32))
    });
    let Some((start_x, start_y, start_r, start_b)) = cur_rect else {
        cancel_dock_animation(app);
        if !next_collapsed {
            clear_wake_expand_suppression(app);
        }
        runtime.dock_collapsed.store(next_collapsed, Ordering::SeqCst);
        sync_floating_native_backdrop_sync(app, win, next_collapsed);
        emit_floating_state(app);
        let _ = set_window_rect_sync(win, target_x, target_y, target_w, target_h);
        refresh_floating_window_surface(app, win);
        crate::pomodoro_window::sync_sidebar_avoidance(app);
        return;
    };
    let start_w = (start_r - start_x).max(1);
    let start_h = (start_b - start_y).max(1);
    let edge_static = normalize_docked_edge(edge);
    let edge_owned = edge_static.to_string();
    // Only clip the slide animation when a taskbar / third-party bar / Dock occupies the edge
    // (or on macOS top dock where AppKit constrains windows below the top screen/menu bar).
    let clip_enabled = edge_has_work_inset(&edge_owned, mon_rect, work_rect)
        || (cfg!(target_os = "macos") && edge_owned == "top");
    let size_changes = (start_w - target_w).abs() > 1 || (start_h - target_h).abs() > 1;
    if !size_changes {
        let reverse_clip = clip_enabled.then_some(SlideClip {
            edge: edge_static,
            work_rect,
            win_w: start_w,
            win_h: start_h,
        });
        animate_window_pos_to(
            app,
            win,
            target_x,
            target_y,
            next_collapsed,
            duration_ms,
            reverse_clip,
        );
        crate::pomodoro_window::sync_sidebar_avoidance(app);
        return;
    }

    let Some(hwnd_raw) = window_hwnd_raw(win) else {
        cancel_dock_animation(app);
        if !next_collapsed {
            clear_wake_expand_suppression(app);
        }
        runtime.dock_collapsed.store(next_collapsed, Ordering::SeqCst);
        sync_floating_native_backdrop_sync(app, win, next_collapsed);
        emit_floating_state(app);
        let _ = set_window_rect_sync(win, target_x, target_y, target_w, target_h);
        refresh_floating_window_surface(app, win);
        crate::pomodoro_window::sync_sidebar_avoidance(app);
        return;
    };
    if duration_ms == 0 {
        cancel_dock_animation(app);
        if !next_collapsed {
            clear_wake_expand_suppression(app);
        }
        runtime.dock_collapsed.store(next_collapsed, Ordering::SeqCst);
        sync_floating_native_backdrop_sync(app, win, next_collapsed);
        emit_floating_state(app);
        let _ = set_window_rect_sync(win, target_x, target_y, target_w, target_h);
        if !next_collapsed {
            set_dock_grace(app, 360);
        }
        refresh_floating_window_surface(app, win);
        crate::pomodoro_window::sync_sidebar_avoidance(app);
        return;
    }

    // Windows uses DWM Cloak + GPU CSS slide on inset edges to eliminate WebView2 resize flash;
    // macOS uses its native CoreAnimation CALayer clamped-slide path (`use_rgn_clip`).
    let clip_to_work = cfg!(windows)
        && should_clip_dock_animation(&edge_owned, mon_rect, work_rect, &clip_taskbar_rects());
    let use_rgn_clip = clip_enabled && !clip_to_work;
    let my_gen = if use_rgn_clip {
        cancel_dock_animation_keep_clip(app)
    } else {
        cancel_dock_animation(app)
    };
    runtime.dock_animating.store(true, Ordering::SeqCst);
    if use_rgn_clip {
        runtime.dock_clip_gen.store(my_gen, Ordering::SeqCst);
    }
    let mut anim_guard = Some(DockAnimGuard {
        app: app.clone(),
        my_gen,
    });
    if !next_collapsed {
        clear_wake_expand_suppression(app);
    }
    let guard = anim_guard.take();
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        if clip_to_work {
            let plan = build_clipped_dock_plan(
                (start_x, start_y, start_w, start_h),
                (target_x, target_y, target_w, target_h),
                work_rect,
                next_collapsed,
            );
            let final_rect = plan
                .last()
                .map(|s| s.hwnd_rect)
                .unwrap_or((target_x, target_y, target_w, target_h));

            if next_collapsed {
                // Phase 1: Keep HWND fixed inside work_rect, paint theme-matched solid surface,
                // disable native SWCA Acrylic, then glide `.dw-fl-surface` into the docked edge on GPU.
                if let Some(w) = app_clone.get_webview_window(FLOATING_LABEL) {
                    set_dock_anim_css(&w, &edge_owned, DockAnimCssPhase::CollapsePrep, 0, None);
                }
                if !sleep_dock_anim_interruptible(&app_clone, my_gen, DOCK_CLIP_PREP_SETTLE_MS) {
                    return;
                }
                if let Some(w) = app_clone.get_webview_window(FLOATING_LABEL) {
                    sync_floating_native_backdrop_sync(&app_clone, &w, true);
                    set_dock_anim_css(
                        &w,
                        &edge_owned,
                        DockAnimCssPhase::Collapsing,
                        duration_ms,
                        Some(DockAnimCssPhase::CollapsePrep),
                    );
                }
                if !sleep_dock_anim_interruptible(
                    &app_clone,
                    my_gen,
                    duration_ms + DOCK_CLIP_FINISH_PAD_MS,
                ) {
                    return;
                }

                // Single cloaked resize while the fixed HWND is 100% transparent: zero white flash.
                let Some(rt) = app_clone.try_state::<FloatingRuntime>() else {
                    return;
                };
                if rt.dock_anim_gen.load(Ordering::SeqCst) != my_gen {
                    return;
                }
                if let Some(w) = app_clone.get_webview_window(FLOATING_LABEL) {
                    if !cloak_floating_for_anim_gen(&app_clone, &w, my_gen) {
                        return;
                    }
                    set_dock_anim_css(&w, &edge_owned, DockAnimCssPhase::FinEnterPrep, 0, None);
                    rt.dock_collapsed.store(true, Ordering::SeqCst);
                    emit_floating_state(&app_clone);
                    let (fx, fy, fw, fh) = final_rect;
                    let _ = set_window_rect_sync(&w, fx, fy, fw, fh);
                    crate::pomodoro_window::sync_sidebar_avoidance(&app_clone);
                    force_window_repaint(&w);
                }
                if !sleep_dock_anim_interruptible(&app_clone, my_gen, DOCK_CLIP_COLLAPSE_CLOAK_MS) {
                    return;
                }

                // Phase 2: Uncloak at exact fin bounds and glide the sculpted fin in on GPU.
                ensure_floating_uncloaked(&app_clone);
                if let Some(w) = app_clone.get_webview_window(FLOATING_LABEL) {
                    set_dock_anim_css(
                        &w,
                        &edge_owned,
                        DockAnimCssPhase::FinEnter,
                        DOCK_TAB_ANIM_DURATION_MS,
                        Some(DockAnimCssPhase::FinEnterPrep),
                    );
                }
                if !sleep_dock_anim_interruptible(
                    &app_clone,
                    my_gen,
                    DOCK_TAB_ANIM_DURATION_MS + DOCK_CLIP_FINISH_PAD_MS,
                ) {
                    return;
                }
                clear_dock_anim_css(&app_clone);
                if let Some(w) = app_clone.get_webview_window(FLOATING_LABEL) {
                    refresh_floating_window_surface(&app_clone, &w);
                }
                return;
            }

            // Expand / Undock on clipped taskbar edge:
            // Phase 1: Tuck the compact fin into the docked edge inside its fixed HWND.
            if let Some(w) = app_clone.get_webview_window(FLOATING_LABEL) {
                sync_floating_native_backdrop_sync(&app_clone, &w, true);
                set_dock_anim_css(
                    &w,
                    &edge_owned,
                    DockAnimCssPhase::FinExit,
                    DOCK_TAB_ANIM_DURATION_MS,
                    None,
                );
            }
            if !sleep_dock_anim_interruptible(
                &app_clone,
                my_gen,
                DOCK_TAB_ANIM_DURATION_MS + DOCK_ANIM_FRAME_MS,
            ) {
                return;
            }

            // Single cloaked resize directly to expanded target bounds with Acrylic off.
            let Some(rt) = app_clone.try_state::<FloatingRuntime>() else {
                return;
            };
            if rt.dock_anim_gen.load(Ordering::SeqCst) != my_gen {
                return;
            }
            if let Some(w) = app_clone.get_webview_window(FLOATING_LABEL) {
                if !cloak_floating_for_anim_gen(&app_clone, &w, my_gen) {
                    return;
                }
                set_dock_anim_css(&w, &edge_owned, DockAnimCssPhase::ExpandPrep, 0, None);
                rt.dock_collapsed.store(false, Ordering::SeqCst);
                emit_floating_state(&app_clone);
                let (fx, fy, fw, fh) = final_rect;
                let _ = set_window_rect_sync(&w, fx, fy, fw, fh);
                crate::pomodoro_window::sync_sidebar_avoidance(&app_clone);
                force_window_repaint(&w);
            }
            if !sleep_dock_anim_interruptible(&app_clone, my_gen, DOCK_CLIP_EXPAND_CLOAK_MS) {
                return;
            }

            // Phase 2: Uncloak while `.dw-fl-surface` is clipped off-edge (100% transparent),
            // glide the panel in on GPU, then restore native SWCA Acrylic seamlessly underneath.
            ensure_floating_uncloaked(&app_clone);
            if let Some(w) = app_clone.get_webview_window(FLOATING_LABEL) {
                set_dock_anim_css(
                    &w,
                    &edge_owned,
                    DockAnimCssPhase::Expanding,
                    duration_ms,
                    Some(DockAnimCssPhase::ExpandPrep),
                );
            }
            if !sleep_dock_anim_interruptible(
                &app_clone,
                my_gen,
                duration_ms + DOCK_CLIP_FINISH_PAD_MS,
            ) {
                return;
            }
            if let Some(w) = app_clone.get_webview_window(FLOATING_LABEL) {
                sync_floating_native_backdrop_sync(&app_clone, &w, false);
                clear_dock_anim_css(&app_clone);
                set_dock_grace(&app_clone, 360);
                refresh_floating_window_surface(&app_clone, &w);
            }
            return;
        }

        let hide_cur = docked_hidden_edge_pos(&edge_owned, start_x, start_y, start_w, start_h, work_rect);
        let phase1_ms = if next_collapsed { duration_ms } else { DOCK_TAB_ANIM_DURATION_MS };
        let phase1_clip = use_rgn_clip.then_some(SlideClip {
            edge: edge_static,
            work_rect,
            win_w: start_w,
            win_h: start_h,
        });
        if !slide_hwnd_frames(
            &app_clone,
            my_gen,
            hwnd_raw,
            start_x,
            start_y,
            hide_cur.0,
            hide_cur.1,
            phase1_ms,
            phase1_clip,
        ) {
            return;
        }

        let Some(rt) = app_clone.try_state::<FloatingRuntime>() else {
            return;
        };
        if rt.dock_anim_gen.load(Ordering::SeqCst) != my_gen {
            return;
        }
        let swap_pos =
            docked_hidden_edge_pos(&edge_owned, target_x, target_y, target_w, target_h, work_rect);
        rt.dock_collapsed.store(next_collapsed, Ordering::SeqCst);
        emit_floating_state(&app_clone);
        if let Some(w) = app_clone.get_webview_window(FLOATING_LABEL) {
            sync_floating_native_backdrop_sync(&app_clone, &w, next_collapsed);
            if use_rgn_clip {
                let swap_clip = dock_slide_clip_rect(
                    &edge_owned,
                    swap_pos.0,
                    swap_pos.1,
                    target_w,
                    target_h,
                    work_rect,
                );
                let app_chk = app_clone.clone();
                let _ = swap_window_rect_and_clip_sync(
                    &w,
                    swap_pos.0,
                    swap_pos.1,
                    target_w,
                    target_h,
                    swap_clip,
                    move || {
                        app_chk
                            .try_state::<FloatingRuntime>()
                            .is_some_and(|rt| rt.dock_anim_gen.load(Ordering::SeqCst) == my_gen)
                    },
                );
            } else {
                let _ = set_window_rect_sync(&w, swap_pos.0, swap_pos.1, target_w, target_h);
            }
        }
        crate::pomodoro_window::sync_sidebar_avoidance(&app_clone);
        std::thread::sleep(Duration::from_millis(DOCK_SWAP_SETTLE_MS));

        if rt.dock_anim_gen.load(Ordering::SeqCst) != my_gen {
            return;
        }
        let phase2_ms = if next_collapsed { DOCK_TAB_ANIM_DURATION_MS } else { duration_ms };
        let phase2_clip = use_rgn_clip.then_some(SlideClip {
            edge: edge_static,
            work_rect,
            win_w: target_w,
            win_h: target_h,
        });
        if !slide_hwnd_frames(
            &app_clone,
            my_gen,
            hwnd_raw,
            swap_pos.0,
            swap_pos.1,
            target_x,
            target_y,
            phase2_ms,
            phase2_clip,
        ) {
            return;
        }
        if !use_rgn_clip {
            move_window_hwnd_sync(hwnd_raw, target_x, target_y);
        }
        if !next_collapsed {
            set_dock_grace(&app_clone, 360);
        }
        if let Some(w) = app_clone.get_webview_window(FLOATING_LABEL) {
            refresh_floating_window_surface(&app_clone, &w);
        }
    });
}

fn resolve_expanded_bounds_for_dock(
    app: &AppHandle,
    win: &WebviewWindow,
    state: &FloatingStateDto,
    edge: &str,
    cur_rect: (i32, i32, i32, i32),
    work_rect: (i32, i32, i32, i32),
) -> (i32, i32, i32, i32) {
    let work_cx = work_rect.0 + (work_rect.2 - work_rect.0) / 2;
    let work_cy = work_rect.1 + (work_rect.3 - work_rect.1) / 2;
    let scale = monitor_scale_factor_at(win, work_cx, work_cy);
    let panel_open = app
        .try_state::<FloatingRuntime>()
        .is_some_and(|rt| rt.panel_open(&state.view));
    let (w_log, h_log) = logical_size_for_view(app, &state.view, panel_open);
    let (exp_w, exp_h) = fit_floating_size_to_work_rect(w_log, h_log, scale, work_rect, edge);
    let (cur_l, cur_t, cur_r, cur_b) = cur_rect;
    let cur_w = (cur_r - cur_l).max(1);
    let cur_h = (cur_b - cur_t).max(1);
    let (anchor_x, anchor_y) = read_remembered_expanded_rect(app)
        .map(|(l, t, _, _)| (l, t))
        .or_else(|| read_saved_position(app))
        .unwrap_or_else(|| (cur_l + (cur_w - exp_w) / 2, cur_t + (cur_h - exp_h) / 2));
    let (target_x, target_y) = docked_expanded_pos(edge, anchor_x, anchor_y, exp_w, exp_h, work_rect)
        .unwrap_or_else(|| clamp_origin_in_work_rect(anchor_x, anchor_y, exp_w, exp_h, work_rect));
    (target_x, target_y, exp_w, exp_h)
}

fn trigger_dock_collapse(app: &AppHandle, collapse: bool, duration_ms: u64) {
    let state = read_state(app);
    if !state.visible {
        return;
    }
    let Some(win) = app.get_webview_window(FLOATING_LABEL) else {
        return;
    };
    let edge = normalize_docked_edge(&state.docked_edge);
    if collapse && !auto_hide_dock_for(app, state.edge_snap, edge, &state.layer) {
        return;
    }
    // Compute the collapsed tab position from the closed height, even on automatic retraction.
    if collapse && app.state::<FloatingRuntime>().close_panel(&state.view) {
        resize_preserving_anchor(app, &win, &state.view, false);
    }
    let Some(cur_rect) = get_window_rect(&win).or_else(|| {
        let p = win.desktop_position().ok()?;
        let s = win.desktop_size().ok()?;
        Some((p.x, p.y, p.x + s.width as i32, p.y + s.height as i32))
    }) else {
        return;
    };
    let Some((mon_rect, work_rect)) = monitor_for_window_dock(&win, edge) else {
        return;
    };
    if collapse {
        let mid_x = (cur_rect.0 + cur_rect.2) / 2;
        let mid_y = (cur_rect.1 + cur_rect.3) / 2;
        if !is_dock_edge_allowed(edge, can_snap_dock_edges(mon_rect, mid_x, mid_y)) {
            release_dock_for_blocked_edge(app, &win, &state, cur_rect, work_rect, "collapse-guard");
            return;
        }
    }
    let work_cx = work_rect.0 + (work_rect.2 - work_rect.0) / 2;
    let work_cy = work_rect.1 + (work_rect.3 - work_rect.1) / 2;
    let scale = monitor_scale_factor_at(&win, work_cx, work_cy);
    let tab_size = dock_tab_size_for_view_px(edge, &state.view, scale);

    let target_rect = if collapse {
        if !state.dock_collapsed {
            remember_expanded_rect(app, cur_rect);
        }
        let anchor_rect = read_remembered_expanded_rect(app).unwrap_or(cur_rect);
        let Some(rect) = docked_collapsed_rect(edge, anchor_rect, work_rect, tab_size) else {
            return;
        };
        rect
    } else {
        let (tx, ty, tw, th) =
            resolve_expanded_bounds_for_dock(app, &win, &state, edge, cur_rect, work_rect);
        remember_expanded_rect(app, (tx, ty, tx + tw, ty + th));
        save_window_position(app, tx, ty);
        (tx, ty, tw, th)
    };

    if !collapse && state.layer == "top" {
        verify_and_restore_topmost(&win);
    }
    animate_dock_transition(app, &win, edge, mon_rect, work_rect, target_rect, collapse, duration_ms);
}

/// One watcher iteration. Returns how long to sleep before the next one, or `None` to stop.
fn dock_watch_tick(
    app: &AppHandle,
    timers: &mut DockWatchTimers,
    last_reason: &mut &'static str,
    last_topmost_check_ms: &mut u64,
    last_work_area_check_ms: &mut u64,
    last_work_area_snapshot: &mut Vec<((i32, i32, i32, i32), (i32, i32, i32, i32))>,
) -> Option<u64> {
    let mut note = |reason: &'static str, detail: String| {
        if *last_reason != reason {
            *last_reason = reason;
            dock_debug_log(app, &format!("{reason} {detail}"));
        }
    };

    let rt = app.try_state::<FloatingRuntime>()?;
    if rt.display_off.load(Ordering::Relaxed) {
        *timers = DockWatchTimers::default();
        note("display-off", "display powered off; pausing dock watcher".to_string());
        return Some(DOCK_IDLE_TICK_MS);
    }

    let state = read_state(app);
    let now = now_epoch_ms();
    if now.saturating_sub(*last_work_area_check_ms) >= WORK_AREA_WATCH_INTERVAL_MS {
        *last_work_area_check_ms = now;
        let snapshot = enum_monitors_fresh();
        if work_area_snapshot_changed(last_work_area_snapshot, &snapshot) {
            *last_work_area_snapshot = snapshot;
            dock_debug_log(
                app,
                &format!("workarea-snapshot-changed monitors={last_work_area_snapshot:?}"),
            );
            sync_windows_after_work_area_change(app, "workarea-watch");
        }
    }
    if now.saturating_sub(*last_topmost_check_ms) >= TOPMOST_GUARD_INTERVAL_MS {
        *last_topmost_check_ms = now;
        if should_run_topmost_guard(state.visible, &state.layer, TOPMOST_GUARD_INTERVAL_MS, TOPMOST_GUARD_INTERVAL_MS) {
            if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
                verify_and_restore_topmost(&win);
            }
        }
        crate::pomodoro_window::verify_topmost_if_needed(app);
    }
    if !state.visible || !should_auto_hide_dock(state.edge_snap, &state.docked_edge, &state.layer) {
        *timers = DockWatchTimers::default();
        note(
            "inactive",
            format!(
                "visible={} edge_snap={} edge={} layer={}",
                state.visible, state.edge_snap, state.docked_edge, state.layer
            ),
        );
        return Some(DOCK_IDLE_TICK_MS);
    }

    let busy = rt.drag_session.lock().ok().map(|g| g.is_some()).unwrap_or(false)
        || rt.resize_session.lock().ok().map(|g| g.is_some()).unwrap_or(false);
    if busy {
        *timers = DockWatchTimers::default();
        note("busy", "drag/resize session active".to_string());
        return Some(DOCK_WATCH_TICK_MS);
    }

    let Some(win) = app.get_webview_window(FLOATING_LABEL) else {
        return Some(DOCK_IDLE_TICK_MS);
    };
    let (Some((cx, cy)), Some(win_rect), Some((mon_rect, work_rect))) = (
        get_cursor_pos(),
        get_window_rect(&win),
        monitor_for_window_dock(&win, &state.docked_edge),
    ) else {
        note("no-geometry", "cursor/window geometry unavailable".to_string());
        return Some(DOCK_WATCH_TICK_MS);
    };

    let work_cx = work_rect.0 + (work_rect.2 - work_rect.0) / 2;
    let work_cy = work_rect.1 + (work_rect.3 - work_rect.1) / 2;
    let scale = monitor_scale_factor_at(&win, work_cx, work_cy);
    let tab_size = dock_tab_size_for_view_px(&state.docked_edge, &state.view, scale);
    let animating = rt.dock_animating.load(Ordering::Relaxed)
        || rt.notes_animating.load(Ordering::Relaxed);
    let collapsed = rt.dock_collapsed.load(Ordering::Relaxed);

    if !animating {
        let mid_x = (win_rect.0 + win_rect.2) / 2;
        let mid_y = (win_rect.1 + win_rect.3) / 2;
        if !is_dock_edge_allowed(
            &state.docked_edge,
            can_snap_dock_edges(mon_rect, mid_x, mid_y),
        ) {
            *timers = DockWatchTimers::default();
            release_dock_for_blocked_edge(app, &win, &state, win_rect, work_rect, "watcher");
            note(
                "blocked-edge-undocked",
                format!(
                    "edge={} win={win_rect:?} work={work_rect:?}",
                    state.docked_edge
                ),
            );
            return Some(DOCK_IDLE_TICK_MS);
        }
    }

    // Keep the collapsed side tab locked to its docked edge and compact dimensions after
    // monitor wake, DPI changes, taskbar changes, or OS work-area clamping.
    if !animating && collapsed {
        if let Some((tx, ty, tw, th)) =
            collapsed_dock_reposition_target(&state.docked_edge, win_rect, work_rect, tab_size)
        {
            *timers = DockWatchTimers::default();
            let _ = set_window_rect_sync(&win, tx, ty, tw, th);
            refresh_floating_window_surface(app, &win);
            note(
                "collapsed-realigned",
                format!(
                    "edge={} win={win_rect:?} work={work_rect:?} target=({tx},{ty},{tw}x{th})",
                    state.docked_edge
                ),
            );
            return Some(DOCK_WATCH_TICK_MS);
        }
    } else if !animating {
        if realign_expanded_docked_floating(
            app,
            &win,
            &state,
            win_rect,
            work_rect,
            scale,
            "watcher",
        ) {
            *timers = DockWatchTimers::default();
            refresh_floating_window_surface(app, &win);
            note(
                "expanded-realigned",
                format!(
                    "edge={} win={win_rect:?} work={work_rect:?}",
                    state.docked_edge
                ),
            );
            return Some(DOCK_WATCH_TICK_MS);
        }
    }

    let safe_pad = (10.0 * scale).round() as i32;
    let in_trigger = cursor_in_dock_trigger_in_monitor(
        &state.docked_edge,
        cx,
        cy,
        win_rect,
        mon_rect,
        work_rect,
        tab_size,
    );
    let expand_suppressed = if collapsed {
        let in_cooldown = now < rt.dock_wake_suppress_until_ms.load(Ordering::Relaxed);
        let wake_suppressed = rt
            .wake_cursor_guard
            .lock()
            .ok()
            .map(|mut g| should_suppress_expand_after_wake(&mut g, (cx, cy), in_cooldown))
            .unwrap_or(false);
        wake_suppressed || (in_trigger && is_primary_mouse_button_down())
    } else {
        false
    };
    let input = DockWatchInput {
        animating,
        collapsed,
        held: rt.dock_hold.load(Ordering::Relaxed) || rt.notes_animating.load(Ordering::Relaxed),
        in_grace: now < rt.dock_grace_until_ms.load(Ordering::Relaxed),
        in_safe_zone: cursor_in_expanded_safe_zone(cx, cy, win_rect, safe_pad),
        in_trigger,
        expand_suppressed,
    };
    let (action, reason) = dock_watch_step(input, timers, DOCK_WATCH_TICK_MS, DOCK_LEAVE_COLLAPSE_MS);
    note(
        reason,
        format!(
            "collapsed={} held={} grace={} safe={} trigger={} suppressed={} cursor=({cx},{cy}) win={win_rect:?} work={work_rect:?}",
            input.collapsed, input.held, input.in_grace, input.in_safe_zone, input.in_trigger, input.expand_suppressed
        ),
    );
    match action {
        DockWatchAction::Collapse => trigger_dock_collapse(app, true, DOCK_ANIM_DURATION_MS),
        DockWatchAction::Expand => {
            set_dock_grace(app, 360);
            trigger_dock_collapse(app, false, DOCK_ANIM_DURATION_MS);
        }
        DockWatchAction::None => {}
    }
    Some(DOCK_WATCH_TICK_MS)
}

fn ensure_dock_watcher(app: &AppHandle) {
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        let _ = app;
        return;
    }

    #[cfg(any(windows, target_os = "macos"))]
    {
        let Some(runtime) = app.try_state::<FloatingRuntime>() else {
            return;
        };
        if runtime.dock_watcher_started.swap(true, Ordering::SeqCst) {
            return;
        }
        let app_clone = app.clone();
        std::thread::spawn(move || {
            let mut timers = DockWatchTimers::default();
            let mut last_reason: &'static str = "";
            let mut last_topmost_check_ms = now_epoch_ms();
            let mut last_work_area_check_ms = last_topmost_check_ms;
            let mut last_work_area_snapshot = enum_monitors_fresh();
            dock_debug_log(&app_clone, "watcher started");

            loop {
                // A panic in one iteration must never silently kill auto-collapse for the session.
                let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    dock_watch_tick(
                        &app_clone,
                        &mut timers,
                        &mut last_reason,
                        &mut last_topmost_check_ms,
                        &mut last_work_area_check_ms,
                        &mut last_work_area_snapshot,
                    )
                }));
                match outcome {
                    Ok(Some(sleep_ms)) => std::thread::sleep(Duration::from_millis(sleep_ms)),
                    Ok(None) => break,
                    Err(_) => {
                        dock_debug_log(&app_clone, "watcher iteration panicked; continuing");
                        timers = DockWatchTimers::default();
                        std::thread::sleep(Duration::from_millis(500));
                    }
                }
            }
            dock_debug_log(&app_clone, "watcher stopped");
            if let Some(rt) = app_clone.try_state::<FloatingRuntime>() {
                rt.dock_watcher_started.store(false, Ordering::SeqCst);
            }
        });
    }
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
    runtime.close_panel(&state.view);
    let (w, h) = logical_size_for_view(app, &state.view, false);

    let window = tauri::WebviewWindowBuilder::new(
        app,
        FLOATING_LABEL,
        WebviewUrl::App("index.html?window=floating".into()),
    )
    .title("今序 · 桌面浮窗")
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .skip_taskbar(true)
    .resizable(false)
    .inner_size(w, h)
    .always_on_top(state.layer != "desktop")
    .visible(false)
    .focused(false)
    .accept_first_mouse(true)
    .initialization_script(concat!(
        "window.__DAYWEAVE_FLOATING_WINDOW__ = true;\n",
        "window.addEventListener('contextmenu', function (e) { e.preventDefault(); }, true);"
    ))
    .build()
    .map_err(|e| format!("创建桌面浮窗失败：{e}"))?;

    let _ = window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
    position_window_safely(app, &window, read_saved_position(app), Some((w, h)));
    let effective_theme = effective_floating_theme(app, &state.theme);
    install_floating_window_hooks(&window);
    apply_native_backdrop(&window, state.opacity, effective_theme, false);
    apply_layer_to_window(&window, &state.layer);
    Ok(window)
}

fn effective_floating_theme(app: &AppHandle, floating_theme: &str) -> &'static str {
    let main_is_dark = app
        .try_state::<FloatingRuntime>()
        .map(|rt| rt.main_is_dark.load(Ordering::Relaxed))
        .unwrap_or(false);
    resolve_effective_floating_theme(floating_theme, main_is_dark)
}

pub fn initialize_main_window_theme(app: &AppHandle) {
    let mode = app
        .try_state::<AppState>()
        .and_then(|s| s.database.lock().ok()?.get_ui_setting(KEY_MAIN_THEME_MODE).ok().flatten())
        .unwrap_or_else(|| "light".to_string());
    let is_dark = match mode.as_str() {
        "dark" => true,
        "system" => read_system_prefers_dark(),
        _ => false,
    };
    if let Some(rt) = app.try_state::<FloatingRuntime>() {
        rt.main_is_dark.store(is_dark, Ordering::Relaxed);
    }
    if let Some(main_win) = app.get_webview_window("main") {
        apply_main_window_chrome(&main_win, is_dark);
    }
}

pub fn sync_main_window_theme(app: &AppHandle, resolved_theme: &str) {
    let is_dark = normalize_resolved_theme(resolved_theme) == "dark";
    if let Some(rt) = app.try_state::<FloatingRuntime>() {
        rt.main_is_dark.store(is_dark, Ordering::Relaxed);
    }
    if let Some(main_win) = app.get_webview_window("main") {
        apply_main_window_chrome(&main_win, is_dark);
    }
    let state = read_state(app);
    if state.theme == "follow_main" {
        if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
            let collapsed = app
                .try_state::<FloatingRuntime>()
                .is_some_and(|rt| rt.dock_collapsed.load(Ordering::SeqCst));
            apply_native_backdrop(
                &win,
                state.opacity,
                if is_dark { "dark" } else { "light" },
                collapsed,
            );
        }
    }
    let _ = app.emit("main-theme-synced", is_dark);
}

pub fn should_show_floating_on_startup(launch_on_start: bool) -> bool {
    launch_on_start
}

pub fn initialize_on_startup(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    win_impl::refresh_screens(app);
    let state = read_state(app);
    // Register configured global shortcut (best effort on startup)
    #[cfg(any(windows, target_os = "macos"))]
    let _ = register_global_shortcut(app, &state.shortcut);
    ensure_dock_watcher(app);

    if should_show_floating_on_startup(state.launch_on_start) {
        if let Ok(win) = ensure_floating_window(app) {
            if let Some(rt) = app.try_state::<FloatingRuntime>() {
                rt.dock_collapsed.store(false, Ordering::SeqCst);
            }
            set_dock_grace(app, 1800);
            let _ = win.show();
            apply_layer_to_window(&win, &state.layer);
            #[cfg(any(windows, target_os = "macos"))]
            if state.layer == "top" {
                let app_clone = app.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(450));
                    ensure_topmost_if_needed(&app_clone);
                });
            }
            let _ = write_setting(app, KEY_VISIBLE, "true");
            emit_floating_state(app);
        } else {
            let _ = write_setting(app, KEY_VISIBLE, "false");
            emit_floating_state(app);
        }
    } else if state.visible {
        // Respect launch_on_start = false: clear stale visible flag from previous session
        let _ = write_setting(app, KEY_VISIBLE, "false");
        emit_floating_state(app);
    }
}

pub fn set_visible(app: &AppHandle, visible: bool) -> Result<FloatingStateDto, String> {
    cancel_dock_animation(app);
    if visible {
        invalidate_third_party_edge_bar_cache();
        ensure_dock_watcher(app);
        let win = ensure_floating_window(app)?;
    sync_floating_native_backdrop(app, &win);
        let state = read_state(app);
        let runtime = app.state::<FloatingRuntime>();
        clear_wake_expand_suppression(app);
        runtime.dock_collapsed.store(false, Ordering::SeqCst);
        let (w, h) = logical_size_for_view(app, &state.view, runtime.panel_open(&state.view));
        position_window_safely(app, &win, read_saved_position(app), Some((w, h)));
        set_dock_grace(app, 1500);
        let _ = win.show();
        apply_native_backdrop(&win, state.opacity, effective_floating_theme(app, &state.theme), false);
        apply_layer_to_window(&win, &state.layer);
        let _ = win.set_focus();
    } else if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
        if let Some(runtime) = app.try_state::<FloatingRuntime>() {
            runtime.dock_collapsed.store(false, Ordering::SeqCst);
            runtime.dock_hold.store(false, Ordering::SeqCst);
            runtime.previous_foreground_hwnd.store(0, Ordering::SeqCst);
        }
        restore_desktop_layer_after_quick(&win);
        let _ = win.hide();
        // Restore the pre-clamp position before a tray or hotkey wake reuses it.
        let view = read_state(app).view;
        let runtime = app.state::<FloatingRuntime>();
        let closed_panel = runtime.close_panel(&view);
        let closed_notes = runtime.notes_wing_open.swap(false, Ordering::SeqCst);
        if closed_panel || closed_notes {
            resize_preserving_anchor(app, &win, &view, false);
        }
    }
    write_setting(app, KEY_VISIBLE, if visible { "true" } else { "false" })?;
    let next = read_state(app);
    emit_floating_state(app);
    crate::pomodoro_window::sync_sidebar_avoidance(app);
    Ok(next)
}

pub fn toggle_visible(app: &AppHandle) -> Result<FloatingStateDto, String> {
    let current = read_state(app);
    set_visible(app, !current.visible)
}

pub fn set_view(app: &AppHandle, view: &str) -> Result<FloatingStateDto, String> {
    let normalized = normalize_view(view);
    let prev = read_state(app);
    seed_shared_size_from_view(app, &prev.view);
    if normalized == "capsule" {
        if prev.view != "capsule" {
            let _ = write_setting(app, KEY_LAST_EXPANDED_VIEW, normalize_expanded_view(&prev.view));
        }
    } else {
        write_setting(app, KEY_LAST_EXPANDED_VIEW, normalized)?;
    }
    write_setting(app, KEY_VIEW, normalized)?;
    sync_active_view(app, normalized);
    let _ = cancel_notes_animation(app);
    let runtime = app.state::<FloatingRuntime>();
    let closed_panel = prev.view != normalized && runtime.close_panel(&prev.view);
    if !is_compact_notes_host_view(normalized) {
        runtime.notes_wing_open.store(false, Ordering::SeqCst);
    }
    if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
        resize_preserving_anchor(app, &win, normalized, runtime.panel_open(normalized));
        if closed_panel && prev.layer == "desktop" {
            restore_desktop_layer_after_quick(&win);
        }
    }
    let next = read_state(app);
    emit_floating_state(app);
    crate::pomodoro_window::sync_sidebar_avoidance(app);
    Ok(next)
}

pub fn set_capsule_quick_open(app: &AppHandle, open: bool, menu: bool) -> Result<(), String> {
    set_temporary_panel_open(app, "capsule", open, menu)
}

fn compute_notes_wing_target_rect(
    app: &AppHandle,
    win: &WebviewWindow,
    state: &FloatingStateDto,
    next_open: bool,
) -> Option<((i32, i32, i32, i32), (i32, i32, i32, i32), f64, ViewResizeAnchor)> {
    let (cur_x, cur_y, cur_w, cur_h) = get_window_rect(win)
        .map(|(l, t, r, b)| (l, t, (r - l).max(1), (b - t).max(1)))
        .or_else(|| {
            let pos = win.desktop_position().ok()?;
            let size = win.desktop_size().ok()?;
            Some((pos.x, pos.y, size.width as i32, size.height as i32))
        })?;
    let work_rect = monitor_work_rect_for_window(win, &state.docked_edge)?;
    let work_cx = work_rect.0 + (work_rect.2 - work_rect.0) / 2;
    let work_cy = work_rect.1 + (work_rect.3 - work_rect.1) / 2;
    let scale = monitor_scale_factor_at(win, work_cx, work_cy);
    let effective_edge = if state.edge_snap {
        state.docked_edge.as_str()
    } else {
        "none"
    };
    let next_w_log = notes_wing_width_for_view(&state.view, next_open);
    let next_h_log = read_saved_height(app, &state.view);
    let (next_w_phys, next_h_phys) = fit_floating_size_to_work_rect(
        next_w_log,
        next_h_log,
        scale,
        work_rect,
        effective_edge,
    );
    let runtime = app.state::<FloatingRuntime>();
    let prev_anchor = runtime.view_anchor.lock().ok().and_then(|g| *g);
    let anchor = resolve_view_anchor(
        prev_anchor,
        (cur_x, cur_y, cur_w, cur_h),
        work_rect,
        state.edge_snap,
        &state.docked_edge,
    );
    let (target_x, target_y) = compute_view_resize_pos(
        anchor,
        next_w_phys,
        next_h_phys,
        work_rect,
        state.edge_snap,
        &state.docked_edge,
    );
    Some((
        (cur_x, cur_y, cur_w, cur_h),
        (target_x, target_y, next_w_phys, next_h_phys),
        scale,
        anchor,
    ))
}

fn spawn_notes_bridge_watchdog(app: &AppHandle, my_gen: u64) {
    let app_clone = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(NOTES_WING_WATCHDOG_MS));
        let Some(rt) = app_clone.try_state::<FloatingRuntime>() else {
            return;
        };
        if rt.notes_anim_gen.load(Ordering::SeqCst) != my_gen {
            return;
        }
        let was_cloaked = rt.notes_cloaked.swap(false, Ordering::SeqCst);
        rt.notes_animating.store(false, Ordering::SeqCst);
        if let Ok(mut guard) = rt.notes_glide.lock() {
            *guard = None;
        }
        if let Some(win) = app_clone.get_webview_window(FLOATING_LABEL) {
            apply_notes_wing_clip_sync(
                &win,
                None,
                None,
                !rt.dock_collapsed.load(Ordering::SeqCst),
            );
            reveal_window_and_hide_notes_bridge_sync(&win, was_cloaked);
        }
    });
}

pub fn set_notes_open(app: &AppHandle, open: bool) -> Result<FloatingStateDto, String> {
    let _ = cancel_notes_animation(app);
    let state = read_state(app);
    if open && (!is_compact_notes_host_view(&state.view) || !state.visible || state.dock_collapsed) {
        return Ok(state);
    }
    let runtime = app.state::<FloatingRuntime>();
    if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
        if open {
            if let Some((_, _, _, anchor)) = compute_notes_wing_target_rect(app, &win, &state, true) {
                let side_code = if resolve_notes_wing_side(anchor.horizontal) == "right" {
                    1
                } else {
                    0
                };
                runtime.notes_wing_side.store(side_code, Ordering::SeqCst);
            }
        }
        let changed = runtime.notes_wing_open.swap(open, Ordering::SeqCst) != open;
        if changed {
            resize_preserving_anchor(app, &win, &state.view, runtime.panel_open(&state.view));
        }
    } else {
        runtime.notes_wing_open.store(open, Ordering::SeqCst);
    }
    let next = read_state(app);
    emit_floating_state(app);
    crate::pomodoro_window::sync_sidebar_avoidance(app);
    Ok(next)
}

/// Phase-synchronized dual-platform choreography for silky, zero-flicker Notes Wing glide:
/// Native frosted backdrop (Windows SWCA Acrylic / macOS `NSVisualEffectView`) stays continuously ON.
/// - `prep`: snapshots stationary schedule pane into freeze bridge when `x` shifts (cloaking on open,
///   non-cloaking on Windows close so wing stays live); on macOS resizes once behind initial `364pt`
///   vibrancy+layer clip; on Windows keeps start bounds so `slide` smoothly steps `SetWindowPos`.
/// - `slide`: runs 60fps cubic ease-out glide (`220ms` open / `195ms` close) — `SetWindowPos` width
///   glide on Windows (pre-painted wing behind opaque bridge for right-anchor), or zero-resize
///   `NSVisualEffectView.frame` + rounded `CALayer.mask` glide on macOS.
/// - `snap`: reduced-motion zero-flicker single-step bridged resize.
/// - `finish`: cancels watchdog, clears clip & glide spec, flushes compositor and removes bridge.
pub fn animate_notes_wing(app: &AppHandle, phase: &str, open: bool) -> Result<FloatingStateDto, String> {
    let state = read_state(app);
    if open
        && (phase == "prep" || phase == "snap")
        && (!is_compact_notes_host_view(&state.view) || !state.visible || state.dock_collapsed)
    {
        return Ok(state);
    }
    let Some(win) = app.get_webview_window(FLOATING_LABEL) else {
        return set_notes_open(app, open);
    };
    let runtime = app.state::<FloatingRuntime>();

    match phase {
        "prep" => {
            cancel_dock_animation(app);
            let my_gen = runtime.notes_anim_gen.fetch_add(1, Ordering::SeqCst) + 1;
            runtime.notes_animating.store(true, Ordering::SeqCst);
            if state.layer == "top" {
                verify_and_restore_topmost(&win);
            }

            let Some((cur_rect, target_rect, scale, anchor)) =
                compute_notes_wing_target_rect(app, &win, &state, open)
            else {
                runtime.notes_wing_open.store(open, Ordering::SeqCst);
                resize_preserving_anchor(app, &win, &state.view, runtime.panel_open(&state.view));
                return Ok(read_state(app));
            };

            let wing_side = if open {
                let side = resolve_notes_wing_side(anchor.horizontal);
                runtime
                    .notes_wing_side
                    .store(if side == "right" { 1 } else { 0 }, Ordering::SeqCst);
                side
            } else if state.notes_side == "right" {
                "right"
            } else {
                "left"
            };
            if let Ok(mut guard) = runtime.view_anchor.lock() {
                *guard = Some(anchor);
            }

            let x_shifts = should_bridge_notes_wing_resize(cur_rect.0, target_rect.0);
            let can_glide = cur_rect.1 == target_rect.1
                && cur_rect.3 == target_rect.3
                && (target_rect.2 - cur_rect.2).abs() > 8;

            #[cfg(target_os = "macos")]
            {
                if open {
                    if x_shifts {
                        let (bx, by, bw, bh) =
                            compute_notes_wing_bridge_rect(true, cur_rect, target_rect);
                        if place_notes_freeze_bridge_sync(&win, bx, by, bw, bh, true) {
                            runtime.notes_cloaked.store(true, Ordering::SeqCst);
                            spawn_notes_bridge_watchdog(app, my_gen);
                        }
                    }
                    let initial_clip = can_glide.then(|| {
                        compute_notes_clip_rect_local(
                            wing_side,
                            f64::from(cur_rect.2),
                            f64::from(target_rect.2),
                            f64::from(target_rect.3),
                            0.0,
                        )
                    });
                    apply_notes_wing_clip_sync(&win, initial_clip, Some(target_rect), !can_glide);
                    runtime.notes_wing_open.store(true, Ordering::SeqCst);
                    let (tx, ty, tw, th) = target_rect;
                    remember_expanded_rect(app, (tx, ty, tx + tw, ty + th));
                    save_window_position(app, tx, ty);
                    if state.edge_snap && normalize_docked_edge(&state.docked_edge) != "none" {
                        set_dock_grace(app, 900);
                    }
                }
                if let Ok(mut guard) = runtime.notes_glide.lock() {
                    *guard = Some(NotesGlideSpec {
                        gen: my_gen,
                        start_rect: cur_rect,
                        target_rect,
                        scale,
                        bridged: false,
                        can_glide,
                        wing_side,
                    });
                }
            }

            #[cfg(not(target_os = "macos"))]
            {
                let use_bridged_glide = x_shifts && wing_side == "left" && can_glide;
                if open {
                    let (bridged, effective_glide) = if use_bridged_glide {
                        let (bx, by, bw, bh) =
                            compute_notes_wing_bridge_rect(true, cur_rect, target_rect);
                        if place_notes_freeze_bridge_sync(&win, bx, by, bw, bh, true) {
                            runtime.notes_cloaked.store(true, Ordering::SeqCst);
                            spawn_notes_bridge_watchdog(app, my_gen);
                            (true, true)
                        } else {
                            let (tx, ty, tw, th) = target_rect;
                            apply_window_bounds(
                                &win,
                                tx,
                                ty,
                                tw,
                                th,
                                tw as f64 / scale,
                                th as f64 / scale,
                            );
                            (false, false)
                        }
                    } else if !x_shifts && can_glide {
                        (false, true)
                    } else {
                        if x_shifts {
                            let (bx, by, bw, bh) =
                                compute_notes_wing_bridge_rect(true, cur_rect, target_rect);
                            if place_notes_freeze_bridge_sync(&win, bx, by, bw, bh, true) {
                                runtime.notes_cloaked.store(true, Ordering::SeqCst);
                                spawn_notes_bridge_watchdog(app, my_gen);
                            }
                        }
                        let (tx, ty, tw, th) = target_rect;
                        apply_window_bounds(
                            &win,
                            tx,
                            ty,
                            tw,
                            th,
                            tw as f64 / scale,
                            th as f64 / scale,
                        );
                        remember_expanded_rect(app, (tx, ty, tx + tw, ty + th));
                        save_window_position(app, tx, ty);
                        (false, false)
                    };
                    runtime.notes_wing_open.store(true, Ordering::SeqCst);
                    if let Ok(mut guard) = runtime.notes_glide.lock() {
                        *guard = Some(NotesGlideSpec {
                            gen: my_gen,
                            start_rect: cur_rect,
                            target_rect,
                            scale,
                            bridged,
                            can_glide: effective_glide,
                            wing_side,
                        });
                    }
                } else {
                    let (bridged, effective_glide) = if use_bridged_glide {
                        let (bx, by, bw, bh) =
                            compute_notes_wing_bridge_rect(false, cur_rect, target_rect);
                        if place_notes_freeze_bridge_sync(&win, bx, by, bw, bh, false) {
                            spawn_notes_bridge_watchdog(app, my_gen);
                            (true, true)
                        } else {
                            let (tx, ty, tw, th) = target_rect;
                            runtime.notes_wing_open.store(false, Ordering::SeqCst);
                            apply_window_bounds(
                                &win,
                                tx,
                                ty,
                                tw,
                                th,
                                tw as f64 / scale,
                                th as f64 / scale,
                            );
                            (false, false)
                        }
                    } else if !x_shifts && can_glide {
                        (false, true)
                    } else {
                        if x_shifts {
                            let (bx, by, bw, bh) =
                                compute_notes_wing_bridge_rect(false, cur_rect, target_rect);
                            if place_notes_freeze_bridge_sync(&win, bx, by, bw, bh, true) {
                                runtime.notes_cloaked.store(true, Ordering::SeqCst);
                                spawn_notes_bridge_watchdog(app, my_gen);
                            }
                        }
                        runtime.notes_wing_open.store(false, Ordering::SeqCst);
                        let (tx, ty, tw, th) = target_rect;
                        apply_window_bounds(
                            &win,
                            tx,
                            ty,
                            tw,
                            th,
                            tw as f64 / scale,
                            th as f64 / scale,
                        );
                        remember_expanded_rect(app, (tx, ty, tx + tw, ty + th));
                        save_window_position(app, tx, ty);
                        (false, false)
                    };
                    if let Ok(mut guard) = runtime.notes_glide.lock() {
                        *guard = Some(NotesGlideSpec {
                            gen: my_gen,
                            start_rect: cur_rect,
                            target_rect,
                            scale,
                            bridged,
                            can_glide: effective_glide,
                            wing_side,
                        });
                    }
                }
            }
            Ok(read_state(app))
        }
        "slide" => {
            let spec_opt = runtime.notes_glide.lock().ok().and_then(|g| *g);
            let Some(spec) = spec_opt else {
                return Ok(read_state(app));
            };
            if runtime.notes_anim_gen.load(Ordering::SeqCst) != spec.gen {
                return Ok(read_state(app));
            }
            let dur = Duration::from_millis(if open {
                NOTES_WING_OPEN_MS
            } else {
                NOTES_WING_CLOSE_MS
            });

            #[cfg(target_os = "macos")]
            {
                if open {
                    let was_cloaked = runtime.notes_cloaked.swap(false, Ordering::SeqCst);
                    reveal_window_and_hide_notes_bridge_sync(&win, was_cloaked);
                    if spec.can_glide {
                        let t0 = std::time::Instant::now();
                        loop {
                            if runtime.notes_anim_gen.load(Ordering::SeqCst) != spec.gen {
                                return Ok(read_state(app));
                            }
                            let raw = (t0.elapsed().as_secs_f64() / dur.as_secs_f64()).min(1.0);
                            let eased = ease_out_cubic(raw);
                            let vis = compute_notes_clip_rect_local(
                                spec.wing_side,
                                f64::from(spec.start_rect.2),
                                f64::from(spec.target_rect.2),
                                f64::from(spec.target_rect.3),
                                eased,
                            );
                            apply_notes_wing_clip_sync(&win, Some(vis), None, false);
                            if raw >= 1.0 {
                                break;
                            }
                            std::thread::sleep(Duration::from_millis(DOCK_ANIM_FRAME_MS));
                        }
                        if runtime.notes_anim_gen.load(Ordering::SeqCst) == spec.gen {
                            apply_notes_wing_clip_sync(&win, None, None, true);
                        }
                    }
                } else {
                    if spec.can_glide {
                        let t0 = std::time::Instant::now();
                        loop {
                            if runtime.notes_anim_gen.load(Ordering::SeqCst) != spec.gen {
                                return Ok(read_state(app));
                            }
                            let raw = (t0.elapsed().as_secs_f64() / dur.as_secs_f64()).min(1.0);
                            let eased = ease_out_cubic(raw);
                            let vis = compute_notes_clip_rect_local(
                                spec.wing_side,
                                f64::from(spec.target_rect.2),
                                f64::from(spec.start_rect.2),
                                f64::from(spec.start_rect.3),
                                1.0 - eased,
                            );
                            apply_notes_wing_clip_sync(&win, Some(vis), None, false);
                            if raw >= 1.0 {
                                break;
                            }
                            std::thread::sleep(Duration::from_millis(DOCK_ANIM_FRAME_MS));
                        }
                    }
                    if runtime.notes_anim_gen.load(Ordering::SeqCst) != spec.gen {
                        return Ok(read_state(app));
                    }
                    let mut cloaked_close = false;
                    if should_bridge_notes_wing_resize(spec.start_rect.0, spec.target_rect.0) {
                        let (bx, by, bw, bh) = compute_notes_wing_bridge_rect(
                            false,
                            spec.start_rect,
                            spec.target_rect,
                        );
                        if place_notes_freeze_bridge_sync(&win, bx, by, bw, bh, true) {
                            runtime.notes_cloaked.store(true, Ordering::SeqCst);
                            spawn_notes_bridge_watchdog(app, spec.gen);
                            cloaked_close = true;
                        }
                    }
                    apply_notes_wing_clip_sync(
                        &win,
                        None,
                        Some(spec.target_rect),
                        !cloaked_close,
                    );
                    runtime.notes_wing_open.store(false, Ordering::SeqCst);
                    let (tx, ty, tw, th) = spec.target_rect;
                    remember_expanded_rect(app, (tx, ty, tx + tw, ty + th));
                    save_window_position(app, tx, ty);
                    if state.edge_snap && normalize_docked_edge(&state.docked_edge) != "none" {
                        set_dock_grace(app, 900);
                    }
                }
            }

            #[cfg(not(target_os = "macos"))]
            {
                if spec.can_glide {
                    if open && runtime.notes_cloaked.swap(false, Ordering::SeqCst) {
                        let app_chk = app.clone();
                        let expected_gen = spec.gen;
                        let _ = set_window_cloaked_if(&win, false, move || {
                            app_chk
                                .try_state::<FloatingRuntime>()
                                .is_some_and(|r| r.notes_anim_gen.load(Ordering::SeqCst) == expected_gen)
                        });
                    }
                    let t0 = std::time::Instant::now();
                    loop {
                        if runtime.notes_anim_gen.load(Ordering::SeqCst) != spec.gen {
                            return Ok(read_state(app));
                        }
                        let raw = (t0.elapsed().as_secs_f64() / dur.as_secs_f64()).min(1.0);
                        let eased = ease_out_cubic(raw);
                        let (cx, cy, cw, ch) =
                            interpolate_notes_glide_rect(spec.start_rect, spec.target_rect, eased);
                        let _ = set_window_rect_sync(&win, cx, cy, cw, ch);
                        if raw >= 1.0 {
                            break;
                        }
                        std::thread::sleep(Duration::from_millis(4));
                    }
                    if runtime.notes_anim_gen.load(Ordering::SeqCst) != spec.gen {
                        return Ok(read_state(app));
                    }
                    let (tx, ty, tw, th) = spec.target_rect;
                    apply_window_bounds(
                        &win,
                        tx,
                        ty,
                        tw,
                        th,
                        tw as f64 / spec.scale,
                        th as f64 / spec.scale,
                    );
                    if !open {
                        runtime.notes_wing_open.store(false, Ordering::SeqCst);
                    }
                    remember_expanded_rect(app, (tx, ty, tx + tw, ty + th));
                    save_window_position(app, tx, ty);
                    if state.edge_snap && normalize_docked_edge(&state.docked_edge) != "none" {
                        set_dock_grace(app, 900);
                    }
                }
            }
            Ok(read_state(app))
        }
        "snap" | "shrink" => {
            cancel_dock_animation(app);
            let my_gen = runtime.notes_anim_gen.fetch_add(1, Ordering::SeqCst) + 1;
            runtime.notes_animating.store(true, Ordering::SeqCst);
            if state.layer == "top" {
                verify_and_restore_topmost(&win);
            }
            if let Some((cur_rect, target_rect, scale, anchor)) =
                compute_notes_wing_target_rect(app, &win, &state, open)
            {
                if open {
                    let side_code = if resolve_notes_wing_side(anchor.horizontal) == "right" {
                        1
                    } else {
                        0
                    };
                    runtime.notes_wing_side.store(side_code, Ordering::SeqCst);
                }
                if let Ok(mut guard) = runtime.view_anchor.lock() {
                    *guard = Some(anchor);
                }
                if should_bridge_notes_wing_resize(cur_rect.0, target_rect.0) {
                    let (bx, by, bw, bh) =
                        compute_notes_wing_bridge_rect(open, cur_rect, target_rect);
                    if place_notes_freeze_bridge_sync(&win, bx, by, bw, bh, true) {
                        runtime.notes_cloaked.store(true, Ordering::SeqCst);
                        spawn_notes_bridge_watchdog(app, my_gen);
                    }
                }
                runtime.notes_wing_open.store(open, Ordering::SeqCst);
                let (tx, ty, tw, th) = target_rect;
                apply_window_bounds(
                    &win,
                    tx,
                    ty,
                    tw,
                    th,
                    tw as f64 / scale,
                    th as f64 / scale,
                );
                remember_expanded_rect(app, (tx, ty, tx + tw, ty + th));
                save_window_position(app, tx, ty);
                if state.edge_snap && normalize_docked_edge(&state.docked_edge) != "none" {
                    set_dock_grace(app, 900);
                }
            } else {
                runtime.notes_wing_open.store(open, Ordering::SeqCst);
                resize_preserving_anchor(app, &win, &state.view, runtime.panel_open(&state.view));
            }
            Ok(read_state(app))
        }
        "reveal" => {
            let was_cloaked = runtime.notes_cloaked.swap(false, Ordering::SeqCst);
            reveal_window_and_hide_notes_bridge_sync(&win, was_cloaked);
            Ok(read_state(app))
        }
        "finish" => {
            runtime.notes_anim_gen.fetch_add(1, Ordering::SeqCst);
            if let Ok(mut guard) = runtime.notes_glide.lock() {
                *guard = None;
            }
            let was_cloaked = runtime.notes_cloaked.swap(false, Ordering::SeqCst);
            apply_notes_wing_clip_sync(
                &win,
                None,
                None,
                !runtime.dock_collapsed.load(Ordering::SeqCst),
            );
            reveal_window_and_hide_notes_bridge_sync(&win, was_cloaked);
            runtime.notes_animating.store(false, Ordering::SeqCst);
            let next = read_state(app);
            emit_floating_state(app);
            crate::pomodoro_window::sync_sidebar_avoidance(app);
            Ok(next)
        }
        _ => set_notes_open(app, open),
    }
}

fn set_temporary_panel_open(app: &AppHandle, view: &str, open: bool, menu: bool) -> Result<(), String> {
    let state = read_state(app);
    // Ignore delayed WebView requests after switching, hiding or retracting to an edge.
    if state.view != view || !state.visible || state.dock_collapsed {
        return Ok(());
    }
    let Some(win) = app.get_webview_window(FLOATING_LABEL) else {
        return Ok(());
    };
    let runtime = app.state::<FloatingRuntime>();
    let Some(flag) = runtime.panel_flag(view) else {
        return Ok(());
    };
    let size_changed = view == "capsule"
        && runtime.capsule_menu_open.swap(open && menu, Ordering::SeqCst) != (open && menu);
    if flag.swap(open, Ordering::SeqCst) == open && !size_changed {
        return Ok(());
    }
    resize_preserving_anchor(app, &win, view, open);
    if !open && state.layer == "desktop" {
        restore_desktop_layer_after_quick(&win);
    }
    Ok(())
}

pub fn set_layer(app: &AppHandle, layer: &str) -> Result<FloatingStateDto, String> {
    let normalized = normalize_layer(layer);
    write_setting(app, KEY_LAYER, normalized)?;
    if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
        apply_layer_to_window(&win, normalized);
    }
    set_dock_grace(app, 900);
    ensure_dock_watcher(app);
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

pub fn set_edge_snap(app: &AppHandle, enabled: bool) -> Result<FloatingStateDto, String> {
    write_setting(app, KEY_EDGE_SNAP, if enabled { "true" } else { "false" })?;
    clear_view_anchor(app);
    if !enabled {
        sync_active_dock_edge(app, false, "none");
        let was_collapsed = app
            .try_state::<FloatingRuntime>()
            .map(|rt| rt.dock_collapsed.load(Ordering::Relaxed))
            .unwrap_or(false);
        let prev_edge = app
            .try_state::<AppState>()
            .and_then(|s| s.database.lock().ok()?.get_ui_setting(KEY_DOCKED_EDGE).ok().flatten())
            .unwrap_or_default();
        let _ = write_setting(app, KEY_DOCKED_EDGE, "");
        if was_collapsed {
            if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
                let state = read_state(app);
                if let (Some(cur_rect), Some((mon_rect, work_rect))) = (
                    get_window_rect(&win).or_else(|| {
                        let p = win.desktop_position().ok()?;
                        let s = win.desktop_size().ok()?;
                        Some((p.x, p.y, p.x + s.width as i32, p.y + s.height as i32))
                    }),
                    monitor_for_window_dock(&win, &prev_edge),
                ) {
                    let (work_left, work_top, work_right, work_bottom) = work_rect;
                    let (anchor_x, anchor_y, w, h) = resolve_expanded_bounds_for_dock(
                        app, &win, &state, &prev_edge, cur_rect, work_rect,
                    );
                    let (safe_x, safe_y) = match normalize_docked_edge(&prev_edge) {
                        "left" => (
                            work_left + 4,
                            anchor_y.clamp(work_top + 4, (work_bottom - h - 4).max(work_top + 4)),
                        ),
                        "right" => (
                            (work_right - w - 4).max(work_left + 4),
                            anchor_y.clamp(work_top + 4, (work_bottom - h - 4).max(work_top + 4)),
                        ),
                        "top" => (
                            anchor_x.clamp(work_left + 4, (work_right - w - 4).max(work_left + 4)),
                            work_top + 4,
                        ),
                        "bottom" => (
                            anchor_x.clamp(work_left + 4, (work_right - w - 4).max(work_left + 4)),
                            (work_bottom - h - 4).max(work_top + 4),
                        ),
                        _ => clamp_to_monitor_work_area(anchor_x, anchor_y, w, h),
                    };
                    remember_expanded_rect(app, (safe_x, safe_y, safe_x + w, safe_y + h));
                    save_window_position(app, safe_x, safe_y);
                    animate_dock_transition(
                        app,
                        &win,
                        &prev_edge,
                        mon_rect,
                        work_rect,
                        (safe_x, safe_y, w, h),
                        false,
                        DOCK_ANIM_DURATION_MS,
                    );
                }
            }
        } else if let Some(rt) = app.try_state::<FloatingRuntime>() {
            cancel_dock_animation(app);
            rt.dock_collapsed.store(false, Ordering::SeqCst);
            #[cfg(target_os = "macos")]
            if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
                sync_floating_native_backdrop(app, &win);
            }
        }
        clear_remembered_expanded_rect(app);
    } else {
        ensure_dock_watcher(app);
    }
    let next = read_state(app);
    emit_floating_state(app);
    Ok(next)
}

pub fn set_dock_hold(app: &AppHandle, hold: bool, seq: u64) -> Result<(), String> {
    if let Some(rt) = app.try_state::<FloatingRuntime>() {
        if update_dock_hold_sequenced(&rt, hold, seq) && hold {
            set_dock_grace(app, 420);
        }
    }
    Ok(())
}

pub fn expand_dock(app: &AppHandle) -> Result<FloatingStateDto, String> {
    clear_wake_expand_suppression(app);
    let state = read_state(app);
    if state.dock_collapsed {
        set_dock_grace(app, 900);
        trigger_dock_collapse(app, false, DOCK_ANIM_DURATION_MS);
    }
    Ok(read_state(app))
}

pub fn undock(app: &AppHandle) -> Result<FloatingStateDto, String> {
    let prev_edge = app
        .try_state::<AppState>()
        .and_then(|s| s.database.lock().ok()?.get_ui_setting(KEY_DOCKED_EDGE).ok().flatten())
        .unwrap_or_default();
    let normalized = normalize_docked_edge(&prev_edge);
    clear_view_anchor(app);
    sync_active_dock_edge(app, false, "none");
    let _ = write_setting(app, KEY_DOCKED_EDGE, "");
    if let Some(rt) = app.try_state::<FloatingRuntime>() {
        rt.dock_hold.store(false, Ordering::SeqCst);
    }
    if normalized != "none" {
        if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
            let state = read_state(app);
            let was_collapsed = app
                .try_state::<FloatingRuntime>()
                .is_some_and(|rt| rt.dock_collapsed.load(Ordering::Relaxed));
            if let (Some(cur_rect), Some((mon_rect, work_rect))) = (
                get_window_rect(&win).or_else(|| {
                    let p = win.desktop_position().ok()?;
                    let s = win.desktop_size().ok()?;
                    Some((p.x, p.y, p.x + s.width as i32, p.y + s.height as i32))
                }),
                monitor_for_window_dock(&win, normalized),
            ) {
                let (base_x, base_y, w, h) = if was_collapsed {
                    resolve_expanded_bounds_for_dock(app, &win, &state, normalized, cur_rect, work_rect)
                } else {
                    (
                        cur_rect.0,
                        cur_rect.1,
                        (cur_rect.2 - cur_rect.0).max(1),
                        (cur_rect.3 - cur_rect.1).max(1),
                    )
                };
                let work_cx = work_rect.0 + (work_rect.2 - work_rect.0) / 2;
                let work_cy = work_rect.1 + (work_rect.3 - work_rect.1) / 2;
                let scale = monitor_scale_factor_at(&win, work_cx, work_cy);
                let offset_px = (DOCK_UNDOCK_OFFSET_LOGICAL * scale).round() as i32;
                let (target_x, target_y) =
                    undocked_pos(normalized, base_x, base_y, w, h, work_rect, offset_px)
                        .unwrap_or_else(|| clamp_to_monitor_work_area(base_x, base_y, w, h));
                remember_expanded_rect(app, (target_x, target_y, target_x + w, target_y + h));
                save_window_position(app, target_x, target_y);
                animate_dock_transition(
                    app,
                    &win,
                    normalized,
                    mon_rect,
                    work_rect,
                    (target_x, target_y, w, h),
                    false,
                    DOCK_ANIM_DURATION_MS,
                );
                return Ok(read_state(app));
            }
        }
    }
    clear_remembered_expanded_rect(app);
    if let Some(rt) = app.try_state::<FloatingRuntime>() {
        cancel_dock_animation(app);
        rt.dock_collapsed.store(false, Ordering::SeqCst);
    }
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
    let next = read_state(app);
    if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
        let collapsed = app
            .try_state::<FloatingRuntime>()
            .is_some_and(|rt| rt.dock_collapsed.load(Ordering::SeqCst));
        apply_native_backdrop(
            &win,
            clamped,
            effective_floating_theme(app, &next.theme),
            collapsed,
        );
    }
    emit_floating_state(app);
    Ok(next)
}

pub fn set_theme(app: &AppHandle, theme: &str) -> Result<FloatingStateDto, String> {
    let normalized = normalize_theme(theme);
    write_setting(app, KEY_THEME, normalized)?;
    let next = read_state(app);
    if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
        let collapsed = app
            .try_state::<FloatingRuntime>()
            .is_some_and(|rt| rt.dock_collapsed.load(Ordering::SeqCst));
        apply_native_backdrop(
            &win,
            next.opacity,
            effective_floating_theme(app, normalized),
            collapsed,
        );
    }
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
    cancel_dock_animation(app);
    clear_view_anchor(app);
    clear_remembered_expanded_rect(app);
    sync_active_dock_edge(app, false, "none");
    let _ = write_setting(app, KEY_DOCKED_EDGE, "");
    if let Some(rt) = app.try_state::<FloatingRuntime>() {
        rt.dock_collapsed.store(false, Ordering::SeqCst);
        rt.dock_hold.store(false, Ordering::SeqCst);
    }
    let win = ensure_floating_window(app)?;
    sync_floating_native_backdrop(app, &win);
    let state = read_state(app);
    let panel_open = app
        .try_state::<FloatingRuntime>()
        .is_some_and(|rt| rt.panel_open(&state.view));
    let (w_log, h_log) = logical_size_for_view(app, &state.view, panel_open);
    position_window_safely(app, &win, None, Some((w_log, h_log)));
    if !win.is_visible().unwrap_or(false) {
        let _ = win.show();
        let _ = write_setting(app, KEY_VISIBLE, "true");
    }
    let state = read_state(app);
    apply_layer_to_window(&win, &state.layer);
    emit_floating_state(app);
    Ok(state)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuickCaptureHotkeyAction {
    OpenQuickCapture,
    CollapseDock,
    HideWindow,
}

pub fn resolve_quick_capture_hotkey_action(
    visible: bool,
    auto_hide_dock: bool,
    dock_collapsed: bool,
) -> QuickCaptureHotkeyAction {
    if !visible {
        return QuickCaptureHotkeyAction::OpenQuickCapture;
    }
    if auto_hide_dock {
        if dock_collapsed {
            QuickCaptureHotkeyAction::OpenQuickCapture
        } else {
            QuickCaptureHotkeyAction::CollapseDock
        }
    } else {
        QuickCaptureHotkeyAction::HideWindow
    }
}

fn open_from_shortcut(app: &AppHandle, state: &FloatingStateDto) {
    let Ok(win) = ensure_floating_window(app) else {
        return;
    };
    let runtime = app.state::<FloatingRuntime>();
    let prev_fg = capture_previous_foreground(&win);
    if prev_fg != 0 {
        runtime
            .previous_foreground_hwnd
            .store(prev_fg, Ordering::SeqCst);
    }
    clear_wake_expand_suppression(app);
    let was_collapsed = runtime.dock_collapsed.load(Ordering::SeqCst);
    runtime.capsule_menu_open.store(false, Ordering::SeqCst);
    if state.view == "capsule" {
        runtime.capsule_quick_open.store(true, Ordering::SeqCst);
        resize_preserving_anchor(app, &win, &state.view, true);
    } else if is_wide_board_view(&state.view) {
        seed_shared_size_from_view(app, &state.view);
        let _ = write_setting(app, KEY_VIEW, "today");
        sync_active_view(app, "today");
        resize_preserving_anchor(app, &win, "today", false);
    } else if was_collapsed {
        set_dock_grace(app, 1200);
        trigger_dock_collapse(app, false, DOCK_ANIM_DURATION_MS);
    }
    if !win.is_visible().unwrap_or(false) {
        runtime.dock_collapsed.store(false, Ordering::SeqCst);
        let cur_state = read_state(app);
        let (w_log, h_log) =
            logical_size_for_view(app, &cur_state.view, runtime.panel_open(&cur_state.view));
        position_window_safely(app, &win, read_saved_position(app), Some((w_log, h_log)));
        let _ = win.show();
        let _ = write_setting(app, KEY_VISIBLE, "true");
    }
    set_dock_grace(app, 1200);
    lift_for_quick_capture(&win, &state.layer);
    let _ = win.set_focus();
    emit_floating_state(app);
    crate::pomodoro_window::sync_sidebar_avoidance(app);
    let _ = app.emit_to(FLOATING_LABEL, "floating-quick-capture", ());
}

fn retract_docked_floating(app: &AppHandle, win: &WebviewWindow, state: &FloatingStateDto) {
    let runtime = app.state::<FloatingRuntime>();
    let prev_fg = runtime.previous_foreground_hwnd.swap(0, Ordering::SeqCst);
    runtime.dock_hold.store(false, Ordering::SeqCst);
    arm_wake_expand_suppression(app);
    trigger_dock_collapse(app, true, DOCK_ANIM_DURATION_MS);
    runtime.dock_grace_until_ms.store(0, Ordering::SeqCst);
    let _ = app.emit_to(FLOATING_LABEL, "floating-quick-capture-dismiss", ());
    if state.layer == "desktop" {
        restore_desktop_layer_after_quick(win);
    }
    release_floating_focus(win, prev_fg);
}

pub fn trigger_quick_capture(app: &AppHandle) {
    invalidate_third_party_edge_bar_cache();
    let state = read_state(app);
    let existing_win = app.get_webview_window(FLOATING_LABEL);
    let visible = existing_win
        .as_ref()
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    let auto_hide_dock = auto_hide_dock_for(app, state.edge_snap, &state.docked_edge, &state.layer);
    let runtime = app.state::<FloatingRuntime>();
    let dock_collapsed = runtime.dock_collapsed.load(Ordering::SeqCst);

    let action = resolve_quick_capture_hotkey_action(visible, auto_hide_dock, dock_collapsed);
    match action {
        QuickCaptureHotkeyAction::CollapseDock => {
            if let Some(win) = existing_win {
                retract_docked_floating(app, &win, &state);
            }
        }
        QuickCaptureHotkeyAction::HideWindow => {
            let _ = app.emit_to(FLOATING_LABEL, "floating-quick-capture-dismiss", ());
            let _ = set_visible(app, false);
        }
        QuickCaptureHotkeyAction::OpenQuickCapture => {
            open_from_shortcut(app, &state);
        }
    }
}

pub fn open_main_with_focus(
    app: &AppHandle,
    date: Option<String>,
    task_id: Option<String>,
    calendar_view: Option<String>,
    module: Option<String>,
    note_id: Option<String>,
) {
    crate::show_main_window(app);
    if date.is_some()
        || task_id.is_some()
        || calendar_view.is_some()
        || module.is_some()
        || note_id.is_some()
    {
        let _ = app.emit_to(
            "main",
            "main-focus-request",
            MainFocusRequest {
                date,
                task_id,
                calendar_view,
                module,
                note_id,
            },
        );
    }
}

pub fn set_shortcut(app: &AppHandle, shortcut: &str) -> Result<FloatingStateDto, String> {
    let trimmed = shortcut.trim();
    let parsed = parse_optional_shortcut(trimmed)?;
    if cfg!(windows) && parsed.is_some_and(ParsedShortcut::is_reserved) {
        return Err("F12 是 Windows 为调试保留的按键，请更换组合".into());
    }
    #[cfg(target_os = "macos")]
    if parsed.is_some_and(win_impl::is_macos_reserved_shortcut) {
        return Err("该快捷键为 macOS 系统保留，请更换组合".into());
    }
    let persist = || write_setting(app, KEY_SHORTCUT, trimmed);
    #[cfg(any(windows, target_os = "macos"))]
    with_hotkey_controller(app, |controller| controller.bind_and_persist(parsed, persist))?;
    #[cfg(all(not(windows), not(target_os = "macos")))]
    persist()?;
    let next = read_state(app);
    emit_floating_state(app);
    Ok(next)
}

pub fn check_shortcut(app: &AppHandle, raw: &str) -> Result<&'static str, String> {
    #[cfg(any(windows, target_os = "macos"))]
    {
        let shortcut = parse_shortcut(raw)?;
        with_hotkey_controller(app, |controller| controller.probe(shortcut))
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        let _ = (app, raw);
        Ok("unsupported")
    }
}

pub fn begin_drag(app: &AppHandle) -> Result<(), String> {
    let state = read_state(app);
    if state.locked {
        return Ok(());
    }
    let runtime = app.state::<FloatingRuntime>();
    if runtime.dock_collapsed.load(Ordering::SeqCst) {
        return Ok(());
    }
    let Some(win) = app.get_webview_window(FLOATING_LABEL) else {
        return Ok(());
    };
    let Some((cx, cy)) = get_cursor_pos() else {
        return Ok(());
    };
    let was_animating = runtime.dock_animating.load(Ordering::SeqCst);
    cancel_dock_animation(app);
    clear_view_anchor(app);
    clear_wake_expand_suppression(app);
    runtime.dock_collapsed.store(false, Ordering::SeqCst);

    let scale = win.desktop_scale();
    if was_animating {
        sync_floating_native_backdrop(app, &win);
    }
    if was_animating {
        let (exp_w_log, exp_h_log) =
            logical_size_for_view(app, &state.view, runtime.panel_open(&state.view));
        let exp_w = (exp_w_log * scale).round() as i32;
        let exp_h = (exp_h_log * scale).round() as i32;
        if let (Ok(cur_pos), Ok(cur_size)) = (win.desktop_position(), win.desktop_size()) {
            if (cur_size.width as i32 - exp_w).abs() > 2
                || (cur_size.height as i32 - exp_h).abs() > 2
            {
                let (rx, ry) = clamp_to_monitor_work_area(cur_pos.x, cur_pos.y, exp_w, exp_h);
                let _ = set_window_rect_sync(&win, rx, ry, exp_w, exp_h);
            }
        }
    }

    let pos = win.desktop_position().map_err(|e| e.to_string())?;
    let (w_log, h_log) = logical_size_for_view(app, &state.view, runtime.panel_open(&state.view));
    if let Ok(mut guard) = runtime.drag_session.lock() {
        *guard = Some(DragSession {
            start_cursor_x: cx,
            start_cursor_y: cy,
            start_win_x: pos.x,
            start_win_y: pos.y,
            w_log,
            h_log,
            edge_snap: state.edge_snap,
        });
        runtime.drag_active.store(true, Ordering::SeqCst);
    }
    Ok(())
}

pub fn update_drag(app: &AppHandle) -> Result<String, String> {
    let runtime = app.state::<FloatingRuntime>();
    let session = runtime.drag_session.lock().ok().and_then(|g| *g);
    let Some(session) = session else {
        return Ok("none".to_string());
    };
    let Some(win) = app.get_webview_window(FLOATING_LABEL) else {
        return Ok("none".to_string());
    };
    let Some((cx, cy)) = get_cursor_pos() else {
        return Ok("none".to_string());
    };
    let dx = cx - session.start_cursor_x;
    let dy = cy - session.start_cursor_y;

    let next_x = session.start_win_x + dx;
    let next_y = session.start_win_y + dy;
    move_window_direct(&win, next_x, next_y);

    if !session.edge_snap {
        return Ok("none".to_string());
    }
    let (mon_rect, work_rect) = monitor_rect_and_work(cx, cy);
    let target_scale = monitor_scale_factor_at(&win, cx, cy);
    let (fit_w, fit_h) = fit_floating_size_to_work_rect(
        session.w_log,
        session.h_log,
        target_scale,
        work_rect,
        "none",
    );
    let mid_x = next_x + fit_w / 2;
    let mid_y = next_y + fit_h / 2;
    let can_snap = can_snap_dock_edges(mon_rect, mid_x, mid_y);
    let threshold = (DOCK_SNAP_THRESHOLD_LOGICAL * target_scale).round() as i32;
    let preview = detect_drag_snap_edge(
        next_x,
        next_y,
        session.w_log,
        session.h_log,
        target_scale,
        work_rect,
        can_snap,
        threshold,
    );
    Ok(preview.to_string())
}

pub fn end_drag(app: &AppHandle) -> Result<(), String> {
    clear_view_anchor(app);
    let runtime = app.state::<FloatingRuntime>();
    let session = runtime
        .drag_session
        .lock()
        .ok()
        .and_then(|mut g| g.take());
    runtime.drag_active.store(false, Ordering::SeqCst);
    let Some(session) = session else {
        return Ok(());
    };
    if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
        let state = read_state(app);
        if state.layer == "top" {
            verify_and_restore_topmost(&win);
        }

        if let (Ok(pos), Ok(size)) = (win.desktop_position(), win.desktop_size()) {
            let w = size.width as i32;
            let h = size.height as i32;
            let (probe_x, probe_y) = get_cursor_pos().unwrap_or((pos.x + w / 2, pos.y + 24));
            let (mon_rect, work_rect) = monitor_rect_and_work(probe_x, probe_y);
            let target_scale = monitor_scale_factor_at(&win, probe_x, probe_y);

            let panel_open = runtime.panel_open(&state.view);
            let (w_log, h_log) = logical_size_for_view(app, &state.view, panel_open);
            let (eval_w, eval_h) =
                fit_floating_size_to_work_rect(w_log, h_log, target_scale, work_rect, "none");

            let snap_edge = if session.edge_snap {
                let can_snap =
                    can_snap_dock_edges(mon_rect, pos.x + eval_w / 2, pos.y + eval_h / 2);
                let threshold = (DOCK_SNAP_THRESHOLD_LOGICAL * target_scale).round() as i32;
                detect_drag_snap_edge(
                    pos.x,
                    pos.y,
                    w_log,
                    h_log,
                    target_scale,
                    work_rect,
                    can_snap,
                    threshold,
                )
            } else {
                "none"
            };

            let (target_w, target_h) = fit_floating_size_to_work_rect(
                w_log,
                h_log,
                target_scale,
                work_rect,
                snap_edge,
            );
            let size_changed = (target_w - w).abs() > 2 || (target_h - h).abs() > 2;

            if snap_edge != "none" {
                let (target_x, target_y) =
                    docked_expanded_pos(snap_edge, pos.x, pos.y, target_w, target_h, work_rect)
                        .unwrap_or((work_rect.0, work_rect.1));
                let next_side_code = match snap_edge {
                    "left" => 1,
                    "right" => 0,
                    _ => {
                        let win_center_2 = target_x.saturating_mul(2).saturating_add(target_w);
                        let work_mid_2 = work_rect.0.saturating_add(work_rect.2);
                        if win_center_2 >= work_mid_2 { 0 } else { 1 }
                    }
                };
                runtime.notes_wing_side.store(next_side_code, Ordering::SeqCst);
                let _ = write_setting(app, KEY_DOCKED_EDGE, snap_edge);
                sync_active_dock_edge(app, true, snap_edge);
                remember_expanded_rect(
                    app,
                    (target_x, target_y, target_x + target_w, target_y + target_h),
                );
                save_window_position(app, target_x, target_y);
                set_dock_grace(app, 700);
                ensure_dock_watcher(app);
                if size_changed {
                    cancel_dock_animation(app);
                    runtime.dock_collapsed.store(false, Ordering::SeqCst);
                    sync_floating_native_backdrop(app, &win);
                    apply_window_bounds(
                        &win,
                        target_x,
                        target_y,
                        target_w,
                        target_h,
                        target_w as f64 / target_scale,
                        target_h as f64 / target_scale,
                    );
                    refresh_floating_window_surface(app, &win);
                    emit_floating_state(app);
                } else {
                    animate_window_pos_to(app, &win, target_x, target_y, false, 120, None);
                }
            } else {
                let _ = write_setting(app, KEY_DOCKED_EDGE, "");
                sync_active_dock_edge(app, false, "none");
                clear_remembered_expanded_rect(app);
                runtime.dock_collapsed.store(false, Ordering::SeqCst);
                let clamped =
                    clamp_origin_in_work_rect(pos.x, pos.y, target_w, target_h, work_rect);
                let win_center_2 = clamped.0.saturating_mul(2).saturating_add(target_w);
                let work_mid_2 = work_rect.0.saturating_add(work_rect.2);
                runtime.notes_wing_side.store(
                    if win_center_2 >= work_mid_2 { 0 } else { 1 },
                    Ordering::SeqCst,
                );
                if size_changed {
                    apply_window_bounds(
                        &win,
                        clamped.0,
                        clamped.1,
                        target_w,
                        target_h,
                        target_w as f64 / target_scale,
                        target_h as f64 / target_scale,
                    );
                    refresh_floating_window_surface(app, &win);
                } else if clamped.0 != pos.x || clamped.1 != pos.y {
                    move_window_direct(&win, clamped.0, clamped.1);
                }
                save_window_position(app, clamped.0, clamped.1);
                #[cfg(target_os = "macos")]
                sync_floating_native_backdrop(app, &win);
                emit_floating_state(app);
            }
        }
    }
    crate::pomodoro_window::sync_sidebar_avoidance(app);
    Ok(())
}

pub fn begin_resize(app: &AppHandle, edge: &str) -> Result<(), String> {
    let state = read_state(app);
    if state.locked || height_key_for_view(&state.view).is_none() {
        return Ok(());
    }
    let mut edges = ResizeEdges::parse(edge);
    // Only wide board views (Week Board & Month Board) support horizontal resizing; compact views stay vertical-only
    if !is_wide_board_view(&state.view) {
        edges.left = false;
        edges.right = false;
        if !edges.top {
            edges.bottom = true;
        } else {
            edges.bottom = false;
        }
    }
    let Some(win) = app.get_webview_window(FLOATING_LABEL) else {
        return Ok(());
    };
    let Some((cx, cy)) = get_cursor_pos() else {
        return Ok(());
    };
    cancel_dock_animation(app);
    let pos = win.desktop_position().map_err(|e| e.to_string())?;
    let size = win.desktop_size().map_err(|e| e.to_string())?;
    let mid_x = pos.x + size.width as i32 / 2;
    let mid_y = pos.y + size.height as i32 / 2;
    let scale = monitor_scale_factor_at(&win, mid_x, mid_y);
    let (min_w_log, _, max_w_log) = width_bounds_for_view(&state.view);
    let (min_h_log, _, max_h_log) = height_bounds_for_view(&state.view);
    let (work_left, work_top, work_right, work_bottom) = monitor_work_rect(mid_x, mid_y);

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
        runtime.resize_active.store(true, Ordering::SeqCst);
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
        let avail = (session.work_right - session.start_win_x).max(min_w);
        let w = (session.start_w_phys + dx).clamp(min_w, max_w.min(avail));
        (session.start_win_x, w)
    } else if session.edges.left {
        let right_anchor = session.start_win_x + session.start_w_phys;
        let avail = (right_anchor - session.work_left).max(min_w);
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
    runtime.resize_active.store(false, Ordering::SeqCst);
    let Some(session) = session else {
        return Ok(());
    };
    let state = read_state(app);
    if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
        if let Ok(size) = win.desktop_size() {
            if let Some(db_state) = app.try_state::<AppState>() {
                if let Ok(mut db) = db_state.database.lock() {
                    seed_shared_size_from_view_in_db(&mut db, &state.view);
                    persist_resized_size_in_db(
                        &mut db,
                        &state.view,
                        session.edges,
                        size.width as f64 / session.scale,
                        size.height as f64 / session.scale,
                    );
                }
            }
            if let Ok(pos) = win.desktop_position() {
                let w = size.width as i32;
                let h = size.height as i32;
                let threshold = (DOCK_SNAP_THRESHOLD_LOGICAL * session.scale).round() as i32;
                let work_rect = (
                    session.work_left,
                    session.work_top,
                    session.work_right,
                    session.work_bottom,
                );
                let (cur_mon_rect, _) = monitor_rect_and_work(pos.x + w / 2, pos.y + h / 2);
                let allowed_edges = can_snap_dock_edges(cur_mon_rect, pos.x + w / 2, pos.y + h / 2);
                let still_docked = match normalize_docked_edge(&state.docked_edge) {
                    "left"
                        if state.edge_snap
                            && allowed_edges.0
                            && (pos.x - session.work_left).abs() <= threshold =>
                    {
                        "left"
                    }
                    "right"
                        if state.edge_snap
                            && allowed_edges.1
                            && (session.work_right - (pos.x + w)).abs() <= threshold =>
                    {
                        "right"
                    }
                    "top"
                        if state.edge_snap
                            && allowed_edges.2
                            && (pos.y - session.work_top).abs() <= threshold =>
                    {
                        "top"
                    }
                    "bottom"
                        if state.edge_snap
                            && allowed_edges.3
                            && (session.work_bottom - (pos.y + h)).abs() <= threshold =>
                    {
                        "bottom"
                    }
                    _ => "none",
                };
                let (final_x, final_y) = if still_docked != "none" {
                    let (aligned_x, aligned_y) =
                        docked_expanded_pos(still_docked, pos.x, pos.y, w, h, work_rect)
                            .unwrap_or((pos.x, pos.y));
                    if aligned_x != pos.x || aligned_y != pos.y {
                        move_window_direct(&win, aligned_x, aligned_y);
                    }
                    remember_expanded_rect(app, (aligned_x, aligned_y, aligned_x + w, aligned_y + h));
                    save_window_position(app, aligned_x, aligned_y);
                    set_dock_grace(app, 600);
                    (aligned_x, aligned_y)
                } else {
                    if state.docked_edge != "none" {
                        let _ = write_setting(app, KEY_DOCKED_EDGE, "");
                        sync_active_dock_edge(app, false, "none");
                        clear_remembered_expanded_rect(app);
                        emit_floating_state(app);
                    }
                    save_window_position(app, pos.x, pos.y);
                    (pos.x, pos.y)
                };

                if let Ok(mut guard) = runtime.view_anchor.lock() {
                    let next_origin_y = if still_docked == "top" {
                        work_rect.1
                    } else {
                        final_y
                    };
                    *guard = match *guard {
                        Some(prev) if !session.edges.left && !session.edges.right => {
                            Some(ViewResizeAnchor {
                                origin_y: next_origin_y,
                                ..prev
                            })
                        }
                        Some(prev)
                            if session.edges.left
                                && !session.edges.right
                                && prev.horizontal == ViewHorizontalAnchor::Right =>
                        {
                            Some(ViewResizeAnchor {
                                horizontal: ViewHorizontalAnchor::Right,
                                anchor_edge_x: final_x + w,
                                origin_y: next_origin_y,
                            })
                        }
                        Some(prev)
                            if session.edges.right
                                && !session.edges.left
                                && prev.horizontal == ViewHorizontalAnchor::Left =>
                        {
                            Some(ViewResizeAnchor {
                                horizontal: ViewHorizontalAnchor::Left,
                                anchor_edge_x: final_x,
                                origin_y: next_origin_y,
                            })
                        }
                        _ => None,
                    };
                }
            }
        }
    }
    Ok(())
}

fn apply_window_bounds(
    win: &WebviewWindow,
    x: i32,
    y: i32,
    w_phys: i32,
    h_phys: i32,
    w_log: f64,
    h_log: f64,
) {
    if set_window_rect_sync(win, x, y, w_phys, h_phys) {
        return;
    }
    let _ = win.set_position(DesktopPosition::new(x, y));
    let _ = win.set_size(LogicalSize::new(w_log, h_log));
}

fn resize_preserving_anchor(
    app: &AppHandle,
    win: &WebviewWindow,
    view: &str,
    panel_open: bool,
) {
    let was_animating = app
        .try_state::<FloatingRuntime>()
        .is_some_and(|rt| rt.dock_animating.load(Ordering::SeqCst));
    cancel_dock_animation(app);
    let was_collapsed = app
        .try_state::<FloatingRuntime>()
        .map(|rt| rt.dock_collapsed.swap(false, Ordering::SeqCst))
        .unwrap_or(false);
    if was_animating || was_collapsed {
        sync_floating_native_backdrop(app, win);
    }
    let state = read_state(app);
    if state.layer == "top" {
        verify_and_restore_topmost(win);
    }
    let (next_w_log, next_h_log) = logical_size_for_view(app, view, panel_open);
    let old_pos = win.desktop_position().ok();
    let old_size = win.desktop_size().ok();
    let work_rect = monitor_work_rect_for_window(win, &state.docked_edge);

    if let (Some(pos), Some(size), Some(work_rect)) = (old_pos, old_size, work_rect) {
        let work_cx = work_rect.0 + (work_rect.2 - work_rect.0) / 2;
        let work_cy = work_rect.1 + (work_rect.3 - work_rect.1) / 2;
        let scale = monitor_scale_factor_at(win, work_cx, work_cy);
        let effective_edge = if state.edge_snap {
            state.docked_edge.as_str()
        } else {
            "none"
        };
        let (next_w_phys, next_h_phys) = fit_floating_size_to_work_rect(
            next_w_log,
            next_h_log,
            scale,
            work_rect,
            effective_edge,
        );
        let base_rect = if was_collapsed {
            read_remembered_expanded_rect(app)
                .map(|(l, t, r, b)| (l, t, (r - l).max(1), (b - t).max(1)))
                .or_else(|| read_saved_position(app).map(|(sx, sy)| (sx, sy, next_w_phys, next_h_phys)))
                .unwrap_or((pos.x, pos.y, size.width as i32, size.height as i32))
        } else {
            (pos.x, pos.y, size.width as i32, size.height as i32)
        };
        let runtime = app.state::<FloatingRuntime>();
        let prev_anchor = runtime.view_anchor.lock().ok().and_then(|g| *g);
        let anchor = resolve_view_anchor(
            prev_anchor,
            base_rect,
            work_rect,
            state.edge_snap,
            &state.docked_edge,
        );
        let (target_x, target_y) = compute_view_resize_pos(
            anchor,
            next_w_phys,
            next_h_phys,
            work_rect,
            state.edge_snap,
            &state.docked_edge,
        );
        if let Ok(mut guard) = runtime.view_anchor.lock() {
            *guard = Some(anchor);
        }
        apply_window_bounds(
            win,
            target_x,
            target_y,
            next_w_phys,
            next_h_phys,
            next_w_phys as f64 / scale,
            next_h_phys as f64 / scale,
        );
        remember_expanded_rect(app, (target_x, target_y, target_x + next_w_phys, target_y + next_h_phys));
        save_window_position(app, target_x, target_y);
        if state.edge_snap && normalize_docked_edge(&state.docked_edge) != "none" {
            set_dock_grace(app, 900);
        }
        return;
    }

    let _ = win.set_size(LogicalSize::new(next_w_log, next_h_log));
}

fn primary_monitor_work_and_scale(win: &WebviewWindow) -> ((i32, i32, i32, i32), f64) {
    if cfg!(target_os = "macos") {
        return (monitor_work_rect(0, 0), 1.0);
    }
    if let Ok(Some(monitor)) = win.primary_monitor() {
        let pos = monitor.position();
        let size = monitor.size();
        let cx = pos.x + (size.width as i32) / 2;
        let cy = pos.y + (size.height as i32) / 2;
        #[cfg(any(windows, target_os = "macos"))]
        let work = monitor_work_rect(cx, cy);
        #[cfg(all(not(windows), not(target_os = "macos")))]
        let work = {
            let w = monitor.work_area();
            (
                w.position.x,
                w.position.y,
                w.position.x + w.size.width as i32,
                w.position.y + w.size.height as i32,
            )
        };
        let scale = monitor_scale_factor_at(win, cx, cy);
        return (work, scale);
    }
    ((0, 0, 1920, 1080), win.desktop_scale().max(0.5))
}

fn position_window_safely(
    app: &AppHandle,
    win: &WebviewWindow,
    saved: Option<(i32, i32)>,
    logical_size: Option<(f64, f64)>,
) {
    let state = read_state(app);
    let panel_open = app
        .try_state::<FloatingRuntime>()
        .is_some_and(|rt| rt.panel_open(&state.view));
    let (w_log, h_log) =
        logical_size.unwrap_or_else(|| logical_size_for_view(app, &state.view, panel_open));

    let saved_probe = saved.and_then(|(sx, sy)| {
        if is_point_on_any_monitor(sx + 24, sy + 24) {
            let (_, est_work) = monitor_rect_and_work(sx + 24, sy + 24);
            let est_scale = monitor_scale_factor_at(win, sx + 24, sy + 24);
            let (est_w, _) =
                fit_floating_size_to_work_rect(w_log, h_log, est_scale, est_work, "none");
            let mid_x = sx + est_w / 2;
            if is_point_on_any_monitor(mid_x, sy + 24) {
                return Some((sx, sy, mid_x, sy + 24));
            }
            return Some((sx, sy, sx + 24, sy + 24));
        }
        let approx_mid_x = sx + (w_log / 2.0).round() as i32;
        if is_point_on_any_monitor(approx_mid_x, sy + 24) {
            Some((sx, sy, approx_mid_x, sy + 24))
        } else {
            None
        }
    });

    let (x, y, w_phys, h_phys, target_scale) = if let Some((sx, sy, px, py)) = saved_probe {
        let (mon_rect, work_rect) = monitor_rect_and_work(px, py);
        let target_scale = monitor_scale_factor_at(win, px, py);
        let dock_allowed = if state.edge_snap && state.docked_edge != "none" {
            let (approx_w, approx_h) = fit_floating_size_to_work_rect(
                w_log,
                h_log,
                target_scale,
                work_rect,
                &state.docked_edge,
            );
            let can_snap = can_snap_dock_edges(mon_rect, sx + approx_w / 2, sy + approx_h / 2);
            is_dock_edge_allowed(&state.docked_edge, can_snap)
        } else {
            false
        };
        let effective_edge = if dock_allowed {
            state.docked_edge.as_str()
        } else {
            if state.edge_snap && state.docked_edge != "none" {
                let _ = write_setting(app, KEY_DOCKED_EDGE, "");
                sync_active_dock_edge(app, false, "none");
                clear_view_anchor(app);
            }
            "none"
        };
        let (w_phys, h_phys) = fit_floating_size_to_work_rect(
            w_log,
            h_log,
            target_scale,
            work_rect,
            effective_edge,
        );
        let (x, y) = if dock_allowed {
            docked_expanded_pos(&state.docked_edge, sx, sy, w_phys, h_phys, work_rect)
                .unwrap_or_else(|| clamp_origin_in_work_rect(sx, sy, w_phys, h_phys, work_rect))
        } else {
            clamp_origin_in_work_rect(sx, sy, w_phys, h_phys, work_rect)
        };
        (x, y, w_phys, h_phys, target_scale)
    } else {
        if saved.is_some() {
            let _ = write_setting(app, KEY_DOCKED_EDGE, "");
            sync_active_dock_edge(app, false, "none");
        }
        clear_view_anchor(app);
        let (work_rect, target_scale) = primary_monitor_work_and_scale(win);
        let (w_phys, h_phys) =
            fit_floating_size_to_work_rect(w_log, h_log, target_scale, work_rect, "none");
        let (x, y) = default_top_right_in_work_rect(work_rect, target_scale, w_phys, h_phys);
        (x, y, w_phys, h_phys, target_scale)
    };

    apply_window_bounds(
        win,
        x,
        y,
        w_phys,
        h_phys,
        w_phys as f64 / target_scale,
        h_phys as f64 / target_scale,
    );
    remember_expanded_rect(app, (x, y, x + w_phys, y + h_phys));
    save_window_position(app, x, y);
}

fn default_top_right_in_work_rect(
    work_rect: (i32, i32, i32, i32),
    scale: f64,
    w_phys: i32,
    h_phys: i32,
) -> (i32, i32) {
    let (work_left, work_top, work_right, work_bottom) = work_rect;
    let margin = (24.0 * scale.max(0.5)).round() as i32;
    let max_x = (work_right - w_phys - 4).max(work_left + 4);
    let max_y = (work_bottom - h_phys - 4).max(work_top + 4);
    let x = (work_right - w_phys - margin).clamp(work_left + 4, max_x);
    let y = (work_top + margin).clamp(work_top + 4, max_y);
    (x, y)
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

impl ParsedShortcut {
    fn is_reserved(self) -> bool {
        self.vk == 0x7B // F12 is reserved for Windows debuggers.
    }
}

fn parse_optional_shortcut(raw: &str) -> Result<Option<ParsedShortcut>, String> {
    if raw.trim().is_empty() {
        Ok(None)
    } else {
        parse_shortcut(raw).map(Some)
    }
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
            "alt" | "opt" | "option" => alt = true,
            "ctrl" | "control" => ctrl = true,
            "shift" => shift = true,
            "win" | "super" | "meta" | "cmd" | "command" => win = true,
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
        atomic::{AtomicBool, AtomicIsize, AtomicU32, AtomicU64, Ordering},
        mpsc, Arc, Mutex, Once,
    };
    use std::thread;
    use std::time::Duration;

    use tauri::{AppHandle, Manager, WebviewWindow};
    use windows_sys::core::GUID;
    use windows_sys::Win32::Foundation::{
        ERROR_HOTKEY_ALREADY_REGISTERED, ERROR_HOTKEY_NOT_REGISTERED, HANDLE, HWND, LPARAM,
        LRESULT, POINT, RECT, SIZE, WPARAM,
    };
    use windows_sys::Win32::Graphics::Dwm::{
        DwmFlush, DwmGetWindowAttribute, DwmSetWindowAttribute, DWMSBT_NONE, DWMWA_BORDER_COLOR,
        DWMWA_CLOAK, DWMWA_CLOAKED, DWMWA_COLOR_DEFAULT, DWMWA_COLOR_NONE,
        DWMWA_EXTENDED_FRAME_BOUNDS, DWMWA_SYSTEMBACKDROP_TYPE, DWMWA_TRANSITIONS_FORCEDISABLED,
        DWMWA_USE_IMMERSIVE_DARK_MODE, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND,
        DWMWCP_ROUND,
    };
    use windows_sys::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, CreateRectRgn, DeleteDC, DeleteObject,
        EnumDisplayMonitors, GetDC, GetMonitorInfoW, MonitorFromPoint, RedrawWindow, ReleaseDC,
        SelectObject, SetWindowRgn, AC_SRC_OVER, BLENDFUNCTION, HDC, HMONITOR, MONITORINFO,
        MONITOR_DEFAULTTONEAREST, MONITOR_DEFAULTTONULL, RDW_ALLCHILDREN, RDW_FRAME,
        RDW_INVALIDATE, RDW_UPDATENOW, SRCCOPY,
    };
    use windows_sys::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress, LoadLibraryA};
    use windows_sys::Win32::System::Power::{
        RegisterPowerSettingNotification, UnregisterPowerSettingNotification, HPOWERNOTIFY,
        POWERBROADCAST_SETTING,
    };
    use windows_sys::Win32::System::SystemServices::{
        GUID_CONSOLE_DISPLAY_STATE, GUID_MONITOR_POWER_ON,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcessId, GetCurrentThreadId};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, RegisterHotKey, UnregisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT,
        MOD_SHIFT, MOD_WIN, VK_LBUTTON, VK_RBUTTON,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallWindowProcW, CreateWindowExW, DefWindowProcW, DestroyWindow, EnumWindows,
        FindWindowExW, FindWindowW, FlashWindowEx, GetCursorPos, GetForegroundWindow,
        GetLayeredWindowAttributes, GetMessageW, GetShellWindow, GetSystemMetrics, GetWindow,
        GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId, IsChild, IsIconic, IsWindow,
        IsWindowVisible, PeekMessageW, PostQuitMessage, PostThreadMessageW, RegisterClassW,
        SetForegroundWindow, SetWindowLongPtrW, SetWindowPos, UpdateLayeredWindow,
        DEVICE_NOTIFY_WINDOW_HANDLE, FLASHWINFO, FLASHW_TRAY, GWL_EXSTYLE, GWLP_HWNDPARENT,
        GWLP_WNDPROC, GW_HWNDPREV, GW_OWNER, HTTRANSPARENT, HWND_BOTTOM, HWND_NOTOPMOST, HWND_TOP,
        HWND_TOPMOST, LWA_ALPHA, MA_NOACTIVATE, MSG, PBT_APMRESUMEAUTOMATIC, PBT_APMRESUMESUSPEND,
        PBT_POWERSETTINGCHANGE, PM_NOREMOVE, PM_REMOVE, SM_SWAPBUTTON, SPI_SETWORKAREA,
        SWP_ASYNCWINDOWPOS, SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
        SWP_SHOWWINDOW, ULW_ALPHA, WINDOWPOS, WM_APP, WM_DISPLAYCHANGE, WM_DPICHANGED,
        WM_ERASEBKGND, WM_HOTKEY, WM_MOUSEACTIVATE, WM_NCDESTROY, WM_NCHITTEST, WM_POWERBROADCAST,
        WM_QUIT, WM_SETTINGCHANGE, WM_USER, WM_WINDOWPOSCHANGED, WM_WINDOWPOSCHANGING, WNDCLASSW,
        WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT,
        WS_POPUP,
    };

    use super::{
        acrylic_tint_and_alpha, active_collapsed_guard_target, active_expanded_dock_edge,
        apply_effective_work_insets, clamp_probe_to_monitor, collapsed_dock_reposition_target,
        dock_debug_log, dock_tab_size_for_capsule_px, enforce_collapsed_window_pos,
        expanded_dock_reposition_target, handle_display_power_off, has_topmost_ex_style,
        is_third_party_edge_bar_window_style, normalize_resolved_theme, schedule_display_recovery,
        select_outer_dock_work_rect, trigger_quick_capture, ParsedShortcut,
        THIRD_PARTY_EDGE_BAR_CACHE_TTL_MS,
    };

    const BINDING_IDS: [i32; 2] = [0x4457, 0x4458];
    const PROBE_ID: i32 = 0x4459;
    const WM_APP_HOTKEY_REQUEST: u32 = WM_APP + 7;
    const WM_WTSSESSION_CHANGE: u32 = 0x02B1;
    const WTS_SESSION_UNLOCK: u32 = 0x8;
    const NOTIFY_FOR_THIS_SESSION: u32 = 0;

    static SUBCLASSED_HWND: AtomicIsize = AtomicIsize::new(0);
    static ORIG_WNDPROC: AtomicIsize = AtomicIsize::new(0);
    static POWER_NOTIFY_CONSOLE: AtomicIsize = AtomicIsize::new(0);
    static POWER_NOTIFY_MONITOR: AtomicIsize = AtomicIsize::new(0);
    static SESSION_NOTIFY_REGISTERED: AtomicBool = AtomicBool::new(false);
    static PENDING_DPI: AtomicU32 = AtomicU32::new(0);
    static REENTRANT_REALIGN: AtomicBool = AtomicBool::new(false);
    static SUBCLASSED_APP: Mutex<Option<AppHandle>> = Mutex::new(None);
    static DESKTOP_LAYER_ACTIVE: AtomicBool = AtomicBool::new(false);
    static TEMP_FRONT_ACTIVE: AtomicBool = AtomicBool::new(false);
    static LAYER_APPLY_SEQ: AtomicU64 = AtomicU64::new(0);
    static THIRD_PARTY_EDGE_BAR_CACHE: Mutex<
        Option<(std::time::Instant, Vec<(i32, i32, i32, i32)>)>,
    > = Mutex::new(None);

    fn guid_eq(a: GUID, b: GUID) -> bool {
        a.data1 == b.data1 && a.data2 == b.data2 && a.data3 == b.data3 && a.data4 == b.data4
    }

    fn current_subclassed_app() -> Option<AppHandle> {
        SUBCLASSED_APP.try_lock().ok().and_then(|g| g.clone())
    }

    unsafe fn parse_display_power_setting(lparam: LPARAM) -> Option<(&'static str, u32)> {
        if lparam == 0 {
            return None;
        }
        let setting = &*(lparam as *const POWERBROADCAST_SETTING);
        let source = if guid_eq(setting.PowerSetting, GUID_CONSOLE_DISPLAY_STATE) {
            "console-display"
        } else if guid_eq(setting.PowerSetting, GUID_MONITOR_POWER_ON) {
            "monitor-power"
        } else {
            return None;
        };
        if setting.DataLength < std::mem::size_of::<u32>() as u32 {
            return None;
        }
        let value = std::ptr::read_unaligned(setting.Data.as_ptr().cast::<u32>());
        Some((source, value))
    }

    unsafe fn unregister_power_notifications(hwnd: HWND) {
        let console = POWER_NOTIFY_CONSOLE.swap(0, Ordering::SeqCst);
        if console != 0 {
            let _ = UnregisterPowerSettingNotification(console as HPOWERNOTIFY);
        }
        let monitor = POWER_NOTIFY_MONITOR.swap(0, Ordering::SeqCst);
        if monitor != 0 {
            let _ = UnregisterPowerSettingNotification(monitor as HPOWERNOTIFY);
        }
        if SESSION_NOTIFY_REGISTERED.swap(false, Ordering::SeqCst) && !hwnd.is_null() {
            unregister_session_notification(hwnd);
        }
    }

    unsafe fn register_session_notification(hwnd: HWND) -> bool {
        type WtsRegisterFn = unsafe extern "system" fn(HWND, u32) -> i32;
        let module = LoadLibraryA(b"wtsapi32.dll\0".as_ptr());
        if module.is_null() {
            return false;
        }
        let Some(proc_fn) = GetProcAddress(module, b"WTSRegisterSessionNotification\0".as_ptr())
        else {
            return false;
        };
        let register_fn: WtsRegisterFn = std::mem::transmute(proc_fn);
        register_fn(hwnd, NOTIFY_FOR_THIS_SESSION) != 0
    }

    unsafe fn unregister_session_notification(hwnd: HWND) {
        type WtsUnregisterFn = unsafe extern "system" fn(HWND) -> i32;
        let module = LoadLibraryA(b"wtsapi32.dll\0".as_ptr());
        if module.is_null() {
            return;
        }
        let Some(proc_fn) = GetProcAddress(module, b"WTSUnRegisterSessionNotification\0".as_ptr())
        else {
            return;
        };
        let unregister_fn: WtsUnregisterFn = std::mem::transmute(proc_fn);
        let _ = unregister_fn(hwnd);
    }

    unsafe fn get_window_dpi_scale(hwnd: HWND, dpi_override: Option<u32>) -> f64 {
        if let Some(dpi) = dpi_override.filter(|&d| d >= 96) {
            return (f64::from(dpi) / 96.0).max(1.0);
        }
        let pending = PENDING_DPI.load(Ordering::Relaxed);
        if pending >= 96 {
            return (f64::from(pending) / 96.0).max(1.0);
        }
        type GetDpiForWindowFn = unsafe extern "system" fn(HWND) -> u32;
        let module = LoadLibraryA(b"user32.dll\0".as_ptr());
        if !module.is_null() {
            if let Some(proc_fn) = GetProcAddress(module, b"GetDpiForWindow\0".as_ptr()) {
                let get_dpi: GetDpiForWindowFn = std::mem::transmute(proc_fn);
                let dpi = get_dpi(hwnd);
                if dpi >= 96 {
                    return (f64::from(dpi) / 96.0).max(1.0);
                }
            }
        }
        1.0
    }

    unsafe fn get_hwnd_rect(hwnd: HWND) -> Option<(i32, i32, i32, i32)> {
        let mut rc = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        if GetWindowRect(hwnd, &mut rc) != 0 {
            Some((rc.left, rc.top, rc.right, rc.bottom))
        } else {
            None
        }
    }

    struct RealignReentryGuard;

    impl Drop for RealignReentryGuard {
        fn drop(&mut self) {
            REENTRANT_REALIGN.store(false, Ordering::SeqCst);
        }
    }

    unsafe fn realign_collapsed_window_sync(
        hwnd: HWND,
        app: &AppHandle,
        reason: &'static str,
        dpi_override: Option<u32>,
    ) {
        if IsWindowVisible(hwnd) == 0 {
            return;
        }
        let Some((edge, is_capsule)) = active_collapsed_guard_target(app) else {
            return;
        };
        if REENTRANT_REALIGN.swap(true, Ordering::SeqCst) {
            return;
        }
        let _reentry = RealignReentryGuard;
        let Some(cur_rect) = get_hwnd_rect(hwnd) else {
            return;
        };
        if cur_rect.0 < -10000 || cur_rect.1 < -10000 {
            return;
        }
        let monitors = enum_monitors();
        let Some(work_rect) = select_outer_dock_work_rect(edge, cur_rect, &monitors) else {
            return;
        };
        let scale = get_window_dpi_scale(hwnd, dpi_override);
        let tab_size = dock_tab_size_for_capsule_px(edge, is_capsule, scale);
        if let Some((tx, ty, tw, th)) =
            collapsed_dock_reposition_target(edge, cur_rect, work_rect, tab_size)
        {
            SetWindowPos(
                hwnd,
                std::ptr::null_mut(),
                tx,
                ty,
                tw,
                th,
                SWP_NOZORDER | SWP_NOACTIVATE,
            );
            dock_debug_log(
                app,
                &format!(
                    "sync-realign reason={reason} edge={edge} win={cur_rect:?} work={work_rect:?} target=({tx},{ty},{tw}x{th})"
                ),
            );
        }
    }

    unsafe fn realign_expanded_docked_window_sync(
        hwnd: HWND,
        app: &AppHandle,
        reason: &'static str,
    ) {
        if IsWindowVisible(hwnd) == 0 {
            return;
        }
        let Some(edge) = active_expanded_dock_edge(app) else {
            return;
        };
        if REENTRANT_REALIGN.swap(true, Ordering::SeqCst) {
            return;
        }
        let _reentry = RealignReentryGuard;
        let Some(cur_rect) = get_hwnd_rect(hwnd) else {
            return;
        };
        if cur_rect.0 < -10000 || cur_rect.1 < -10000 {
            return;
        }
        let monitors = enum_monitors();
        let Some(work_rect) = select_outer_dock_work_rect(edge, cur_rect, &monitors) else {
            return;
        };
        if let Some((tx, ty)) = expanded_dock_reposition_target(edge, cur_rect, work_rect) {
            SetWindowPos(
                hwnd,
                std::ptr::null_mut(),
                tx,
                ty,
                0,
                0,
                SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
            );
            dock_debug_log(
                app,
                &format!(
                    "sync-expanded-realign reason={reason} edge={edge} win={cur_rect:?} work={work_rect:?} target=({tx},{ty})"
                ),
            );
        }
    }

    unsafe fn call_orig_wndproc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        let orig = ORIG_WNDPROC.load(Ordering::Relaxed);
        if orig != 0 {
            let proc_fn: unsafe extern "system" fn(HWND, u32, WPARAM, LPARAM) -> LRESULT =
                std::mem::transmute(orig);
            CallWindowProcW(Some(proc_fn), hwnd, msg, wparam, lparam)
        } else {
            0
        }
    }

    unsafe extern "system" fn floating_wndproc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_ERASEBKGND => {
                // Prevent Win32 default white background erase from flashing behind the transparent
                // WebView2 surface during window resizes or dock transitions.
                return 1;
            }
            WM_WINDOWPOSCHANGING if lparam != 0 => {
                let pos = &mut *(lparam as *mut WINDOWPOS);
                if DESKTOP_LAYER_ACTIVE.load(Ordering::Relaxed)
                    && !TEMP_FRONT_ACTIVE.load(Ordering::Relaxed)
                {
                    pos.hwndInsertAfter = HWND_BOTTOM;
                }
                if (pos.flags & SWP_HIDEWINDOW) == 0
                    && (IsWindowVisible(hwnd) != 0 || (pos.flags & SWP_SHOWWINDOW) != 0)
                {
                    if let Some(app) = current_subclassed_app() {
                        if let Some((edge, is_capsule)) = active_collapsed_guard_target(&app) {
                            if let Some(cur_rect) = get_hwnd_rect(hwnd) {
                                let monitors = enum_monitors();
                                let tab_size = dock_tab_size_for_capsule_px(
                                    edge,
                                    is_capsule,
                                    get_window_dpi_scale(hwnd, None),
                                );
                                if let Some(decision) = enforce_collapsed_window_pos(
                                    edge,
                                    cur_rect,
                                    pos.x,
                                    pos.y,
                                    pos.cx,
                                    pos.cy,
                                    (pos.flags & SWP_NOMOVE) != 0,
                                    (pos.flags & SWP_NOSIZE) != 0,
                                    &monitors,
                                    tab_size,
                                ) {
                                    if decision.clear_nomove {
                                        pos.flags &= !SWP_NOMOVE;
                                    }
                                    if decision.clear_nosize {
                                        pos.flags &= !SWP_NOSIZE;
                                    }
                                    pos.x = decision.x;
                                    pos.y = decision.y;
                                    pos.cx = decision.cx;
                                    pos.cy = decision.cy;
                                }
                            }
                        }
                    }
                }
            }
            WM_WINDOWPOSCHANGED => {
                let result = call_orig_wndproc(hwnd, msg, wparam, lparam);
                if let Some(app) = current_subclassed_app() {
                    realign_collapsed_window_sync(hwnd, &app, "windowpos-changed", None);
                }
                return result;
            }
            WM_POWERBROADCAST => {
                if let Some(app) = current_subclassed_app() {
                    let event = wparam as u32;
                    if event == PBT_POWERSETTINGCHANGE {
                        if let Some((source, value)) = parse_display_power_setting(lparam) {
                            if value == 0 {
                                handle_display_power_off(&app, source);
                            } else if schedule_display_recovery(&app, source, true) {
                                realign_collapsed_window_sync(hwnd, &app, source, None);
                            }
                        }
                    } else if event == PBT_APMRESUMEAUTOMATIC || event == PBT_APMRESUMESUSPEND {
                        realign_collapsed_window_sync(hwnd, &app, "power-resume", None);
                        schedule_display_recovery(&app, "power-resume", false);
                    }
                }
            }
            WM_WTSSESSION_CHANGE if wparam as u32 == WTS_SESSION_UNLOCK => {
                if let Some(app) = current_subclassed_app() {
                    realign_collapsed_window_sync(hwnd, &app, "session-unlock", None);
                    schedule_display_recovery(&app, "session-unlock", false);
                }
            }
            WM_SETTINGCHANGE if wparam as u32 == SPI_SETWORKAREA => {
                invalidate_third_party_edge_bar_cache();
                if let Some(app) = current_subclassed_app() {
                    realign_collapsed_window_sync(hwnd, &app, "workarea-changed", None);
                    realign_expanded_docked_window_sync(hwnd, &app, "workarea-changed");
                    let app_bg = app.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        super::sync_windows_after_work_area_change(&app_bg, "wm-settingchange");
                    });
                }
            }
            WM_DISPLAYCHANGE => {
                invalidate_third_party_edge_bar_cache();
                if let Some(app) = current_subclassed_app() {
                    realign_collapsed_window_sync(hwnd, &app, "display-change", None);
                    schedule_display_recovery(&app, "display-change", false);
                }
            }
            WM_DPICHANGED => {
                let new_dpi = (wparam & 0xFFFF) as u32;
                let prev_dpi = PENDING_DPI.swap(new_dpi, Ordering::SeqCst);
                let result = call_orig_wndproc(hwnd, msg, wparam, lparam);
                PENDING_DPI.store(prev_dpi, Ordering::SeqCst);
                if let Some(app) = current_subclassed_app() {
                    let dpi_opt = if new_dpi >= 96 { Some(new_dpi) } else { None };
                    realign_collapsed_window_sync(hwnd, &app, "dpi-changed", dpi_opt);
                    schedule_display_recovery(&app, "dpi-changed", false);
                }
                return result;
            }
            WM_NCDESTROY => {
                unregister_power_notifications(hwnd);
                SUBCLASSED_HWND.store(0, Ordering::SeqCst);
                let orig = ORIG_WNDPROC.swap(0, Ordering::SeqCst);
                if orig != 0 {
                    let proc_fn: unsafe extern "system" fn(HWND, u32, WPARAM, LPARAM) -> LRESULT =
                        std::mem::transmute(orig);
                    return CallWindowProcW(Some(proc_fn), hwnd, msg, wparam, lparam);
                }
                return 0;
            }
            _ => {}
        }
        call_orig_wndproc(hwnd, msg, wparam, lparam)
    }

    fn ensure_subclass(hwnd: HWND, app: &AppHandle) {
        if let Ok(mut guard) = SUBCLASSED_APP.lock() {
            *guard = Some(app.clone());
        }
        let hwnd_val = hwnd as isize;
        let prev_hwnd = SUBCLASSED_HWND.load(Ordering::Relaxed);
        if prev_hwnd == hwnd_val {
            return;
        }
        unsafe {
            unregister_power_notifications(prev_hwnd as HWND);
            let prev = SetWindowLongPtrW(hwnd, GWLP_WNDPROC, floating_wndproc as *const () as isize);
            if prev != 0 {
                ORIG_WNDPROC.store(prev, Ordering::SeqCst);
                SUBCLASSED_HWND.store(hwnd_val, Ordering::SeqCst);
                let console = RegisterPowerSettingNotification(
                    hwnd as HANDLE,
                    &GUID_CONSOLE_DISPLAY_STATE,
                    DEVICE_NOTIFY_WINDOW_HANDLE,
                );
                if console != 0 {
                    POWER_NOTIFY_CONSOLE.store(console, Ordering::SeqCst);
                }
                let monitor = RegisterPowerSettingNotification(
                    hwnd as HANDLE,
                    &GUID_MONITOR_POWER_ON,
                    DEVICE_NOTIFY_WINDOW_HANDLE,
                );
                if monitor != 0 {
                    POWER_NOTIFY_MONITOR.store(monitor, Ordering::SeqCst);
                }
                if register_session_notification(hwnd) {
                    SESSION_NOTIFY_REGISTERED.store(true, Ordering::SeqCst);
                }
            }
        }
    }

    pub fn install_floating_window_hooks(win: &WebviewWindow) {
        let Ok(raw_hwnd) = win.hwnd() else {
            return;
        };
        let hwnd_raw = raw_hwnd.0 as isize;
        let app = win.app_handle().clone();
        let _ = win.run_on_main_thread(move || {
            ensure_subclass(hwnd_raw as HWND, &app);
        });
    }

    pub fn force_window_repaint(win: &WebviewWindow) {
        let _ = win.with_webview(|webview| {
            let controller = webview.controller();
            unsafe {
                let _ = controller.SetIsVisible(true);
                let _ = controller.NotifyParentWindowPositionChanged();
            }
        });
        let Ok(raw_hwnd) = win.hwnd() else {
            return;
        };
        let hwnd_raw = raw_hwnd.0 as isize;
        let _ = win.run_on_main_thread(move || unsafe {
            let _ = RedrawWindow(
                hwnd_raw as HWND,
                std::ptr::null(),
                std::ptr::null_mut(),
                RDW_INVALIDATE | RDW_ALLCHILDREN | RDW_UPDATENOW | RDW_FRAME,
            );
        });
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
    const ACCENT_DISABLED: u32 = 0;
    const ACCENT_ENABLE_ACRYLICBLURBEHIND: u32 = 4;

    unsafe fn apply_swca_policy(hwnd: HWND, mut policy: AccentPolicy) {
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
        let mut data = WindowCompositionAttribData {
            attrib: WCA_ACCENT_POLICY,
            pv_data: (&mut policy as *mut AccentPolicy).cast::<c_void>(),
            cb_data: std::mem::size_of::<AccentPolicy>(),
        };
        let _ = set_wca(hwnd, &mut data);
    }

    unsafe fn apply_swca_acrylic(hwnd: HWND, r: u8, g: u8, b: u8, alpha: u8) {
        // DWM Acrylic requires alpha >= 1 (0 disables acrylic blur)
        let safe_alpha = alpha.max(1);
        apply_swca_policy(
            hwnd,
            AccentPolicy {
                accent_state: ACCENT_ENABLE_ACRYLICBLURBEHIND,
                accent_flags: 0,
                gradient_color: u32::from(r)
                    | (u32::from(g) << 8)
                    | (u32::from(b) << 16)
                    | (u32::from(safe_alpha) << 24),
                animation_id: 0,
            },
        );
    }

    unsafe fn disable_swca_acrylic(hwnd: HWND) {
        apply_swca_policy(
            hwnd,
            AccentPolicy {
                accent_state: ACCENT_DISABLED,
                accent_flags: 0,
                gradient_color: 0,
                animation_id: 0,
            },
        );
    }

    pub fn read_system_prefers_dark() -> bool {
        use winreg::{enums::HKEY_CURRENT_USER, RegKey};
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        hkcu.open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize")
            .and_then(|key| key.get_value::<u32, _>("AppsUseLightTheme"))
            .map(|val| val == 0)
            .unwrap_or(false)
    }

    pub fn apply_main_window_chrome(win: &WebviewWindow, is_dark: bool) {
        let bg = if is_dark {
            tauri::window::Color(17, 17, 19, 255)
        } else {
            tauri::window::Color(243, 246, 251, 255)
        };
        let _ = win.set_background_color(Some(bg));
        let Ok(raw_hwnd) = win.hwnd() else {
            return;
        };
        let hwnd_raw = raw_hwnd.0 as isize;
        let _ = win.run_on_main_thread(move || {
            let hwnd = hwnd_raw as HWND;
            unsafe {
                let dark_mode: i32 = if is_dark { 1 } else { 0 };
                let _ = DwmSetWindowAttribute(
                    hwnd,
                    DWMWA_USE_IMMERSIVE_DARK_MODE as u32,
                    &dark_mode as *const _ as *const _,
                    std::mem::size_of::<i32>() as u32,
                );
            }
        });
    }

    unsafe fn apply_native_backdrop_hwnd(hwnd: HWND, is_dark: bool, r: u8, g: u8, b: u8, alpha: u8, collapsed: bool) {
        let dark_mode: i32 = if is_dark { 1 } else { 0 };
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

        if collapsed {
            let corner = DWMWCP_DONOTROUND;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE as u32,
                &corner as *const _ as *const _,
                std::mem::size_of_val(&corner) as u32,
            );
            let border_color: u32 = DWMWA_COLOR_NONE;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_BORDER_COLOR as u32,
                &border_color as *const _ as *const _,
                std::mem::size_of_val(&border_color) as u32,
            );
            disable_swca_acrylic(hwnd);
        } else {
            let corner = DWMWCP_ROUND;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE as u32,
                &corner as *const _ as *const _,
                std::mem::size_of_val(&corner) as u32,
            );
            let border_color: u32 = DWMWA_COLOR_DEFAULT;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_BORDER_COLOR as u32,
                &border_color as *const _ as *const _,
                std::mem::size_of_val(&border_color) as u32,
            );
            apply_swca_acrylic(hwnd, r, g, b, alpha);
        }
    }

    /// Apply true alpha-controlled native Windows Acrylic frosted glass + crisp 8px DWMWCP_ROUND corners
    /// when expanded, or switch to a borderless pure-transparent canvas (no OS corner rounding, no DWM
    /// border, no rectangular Acrylic) while collapsed so the sculpted edge fin renders cleanly.
    pub fn apply_native_backdrop(win: &WebviewWindow, opacity: u8, theme: &str, collapsed: bool) {
        let Ok(raw_hwnd) = win.hwnd() else {
            return;
        };
        let hwnd_raw = raw_hwnd.0 as isize;
        let is_dark = normalize_resolved_theme(theme) == "dark";
        let (r, g, b, alpha) = acrylic_tint_and_alpha(opacity, theme);
        let _ = win.run_on_main_thread(move || {
            unsafe {
                apply_native_backdrop_hwnd(hwnd_raw as HWND, is_dark, r, g, b, alpha, collapsed);
            }
        });
    }

    /// Synchronous variant of `apply_native_backdrop` used around dock transitions so DWM backdrop
    /// toggles complete deterministically before the next visual step or window resize.
    pub fn apply_native_backdrop_sync(win: &WebviewWindow, opacity: u8, theme: &str, collapsed: bool) {
        let Ok(raw_hwnd) = win.hwnd() else {
            return;
        };
        let hwnd_raw = raw_hwnd.0 as isize;
        let is_dark = normalize_resolved_theme(theme) == "dark";
        let (r, g, b, alpha) = acrylic_tint_and_alpha(opacity, theme);
        let win_tid = unsafe { GetWindowThreadProcessId(hwnd_raw as HWND, std::ptr::null_mut()) };
        let cur_tid = unsafe { GetCurrentThreadId() };
        if win_tid != 0 && win_tid == cur_tid {
            unsafe {
                apply_native_backdrop_hwnd(hwnd_raw as HWND, is_dark, r, g, b, alpha, collapsed);
            }
            return;
        }
        let (tx, rx) = mpsc::sync_channel::<()>(1);
        if win
            .run_on_main_thread(move || {
                unsafe {
                    apply_native_backdrop_hwnd(hwnd_raw as HWND, is_dark, r, g, b, alpha, collapsed);
                }
                let _ = tx.send(());
            })
            .is_ok()
        {
            let _ = rx.recv_timeout(std::time::Duration::from_millis(300));
        }
    }

    unsafe fn set_hwnd_cloaked(hwnd: HWND, cloaked: bool) -> bool {
        let value: i32 = if cloaked { 1 } else { 0 };
        DwmSetWindowAttribute(
            hwnd,
            DWMWA_CLOAK as u32,
            (&value as *const i32).cast::<c_void>(),
            std::mem::size_of::<i32>() as u32,
        ) == 0
    }

    /// Cloak or uncloak `win` via `DWMWA_CLOAK` on the window's UI thread only if `should_apply()`
    /// still holds on that thread, eliminating stale-cloak races on cancelled animations.
    pub fn set_window_cloaked_if<F>(win: &WebviewWindow, cloaked: bool, should_apply: F) -> bool
    where
        F: FnOnce() -> bool + Send + 'static,
    {
        let Ok(raw_hwnd) = win.hwnd() else {
            return false;
        };
        let hwnd_raw = raw_hwnd.0 as isize;
        let win_tid = unsafe { GetWindowThreadProcessId(hwnd_raw as HWND, std::ptr::null_mut()) };
        let cur_tid = unsafe { GetCurrentThreadId() };
        if win_tid != 0 && win_tid == cur_tid {
            if !should_apply() {
                return false;
            }
            return unsafe { set_hwnd_cloaked(hwnd_raw as HWND, cloaked) };
        }
        let (tx, rx) = mpsc::sync_channel::<bool>(1);
        if win
            .run_on_main_thread(move || {
                let applied = if should_apply() {
                    unsafe { set_hwnd_cloaked(hwnd_raw as HWND, cloaked) }
                } else {
                    false
                };
                let _ = tx.send(applied);
            })
            .is_ok()
        {
            return rx
                .recv_timeout(std::time::Duration::from_millis(300))
                .unwrap_or(false);
        }
        false
    }

    const LAYER_FLAGS: u32 = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;

    pub fn apply_layer_to_window(win: &WebviewWindow, layer: &str) {
        let Ok(raw_hwnd) = win.hwnd() else {
            return;
        };
        let hwnd_raw = raw_hwnd.0 as isize;
        let is_desktop = layer == "desktop";
        let seq = LAYER_APPLY_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
        let window = win.clone();

        let _ = win.run_on_main_thread(move || {
            if LAYER_APPLY_SEQ.load(Ordering::SeqCst) != seq {
                return;
            }
            let hwnd = hwnd_raw as HWND;
            let app = window.app_handle().clone();
            ensure_subclass(hwnd, &app);
            TEMP_FRONT_ACTIVE.store(false, Ordering::SeqCst);
            if is_desktop {
                let _ = window.set_always_on_top(false);
                DESKTOP_LAYER_ACTIVE.store(true, Ordering::SeqCst);
                unsafe {
                    let progman = find_progman_hwnd();
                    if !progman.is_null() {
                        SetWindowLongPtrW(hwnd, GWLP_HWNDPARENT, progman as isize);
                    }
                    SetWindowPos(hwnd, HWND_BOTTOM, 0, 0, 0, 0, LAYER_FLAGS);
                }
            } else {
                DESKTOP_LAYER_ACTIVE.store(false, Ordering::SeqCst);
                unsafe { clear_desktop_owner(hwnd) };
                let _ = window.set_always_on_top(true);
                unsafe { SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, LAYER_FLAGS) };
            }
        });
    }

    unsafe fn clear_desktop_owner(hwnd: HWND) {
        if !GetWindow(hwnd, GW_OWNER).is_null() {
            SetWindowLongPtrW(hwnd, GWLP_HWNDPARENT, 0);
        }
    }

    unsafe fn needs_topmost_repair(hwnd: HWND) -> bool {
        IsWindowVisible(hwnd) != 0
            && (!has_topmost_ex_style(GetWindowLongPtrW(hwnd, GWL_EXSTYLE))
                || !GetWindow(hwnd, GW_OWNER).is_null())
    }

    pub fn verify_and_restore_topmost(win: &WebviewWindow) -> bool {
        let seq = LAYER_APPLY_SEQ.load(Ordering::SeqCst);
        let Ok(raw_hwnd) = win.hwnd() else {
            return false;
        };
        let hwnd_raw = raw_hwnd.0 as isize;
        if !unsafe { needs_topmost_repair(hwnd_raw as HWND) } {
            return false;
        }
        let app = win.app_handle().clone();
        win.run_on_main_thread(move || {
            let hwnd = hwnd_raw as HWND;
            if LAYER_APPLY_SEQ.load(Ordering::SeqCst) != seq
                || DESKTOP_LAYER_ACTIVE.load(Ordering::SeqCst)
                || !unsafe { needs_topmost_repair(hwnd) }
            {
                return;
            }
            unsafe {
                clear_desktop_owner(hwnd);
                if SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, LAYER_FLAGS) != 0
                    && !needs_topmost_repair(hwnd)
                {
                    dock_debug_log(&app, "topmost-restored");
                }
            }
        }).is_ok()
    }

    #[allow(dead_code)]
    pub fn show_window_no_activate(win: &WebviewWindow) {
        let Ok(raw_hwnd) = win.hwnd() else { return };
        let hwnd = raw_hwnd.0 as HWND;
        unsafe {
            SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        }
    }

    pub fn verify_and_restore_window_topmost(win: &WebviewWindow) -> bool {
        let Ok(raw_hwnd) = win.hwnd() else {
            return false;
        };
        let hwnd_raw = raw_hwnd.0 as isize;
        let needs_repair = unsafe {
            let hwnd = hwnd_raw as HWND;
            IsWindowVisible(hwnd) != 0
                && !has_topmost_ex_style(GetWindowLongPtrW(hwnd, GWL_EXSTYLE))
        };
        if !needs_repair {
            return false;
        }
        win.run_on_main_thread(move || {
            let hwnd = hwnd_raw as HWND;
            unsafe {
                if IsWindowVisible(hwnd) != 0
                    && !has_topmost_ex_style(GetWindowLongPtrW(hwnd, GWL_EXSTYLE))
                {
                    SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, LAYER_FLAGS);
                }
            }
        })
        .is_ok()
    }

    pub fn raise_visible_window_no_activate(win: &WebviewWindow, always_on_top: bool) {
        let Ok(raw_hwnd) = win.hwnd() else { return };
        let hwnd_raw = raw_hwnd.0 as isize;
        let do_raise = move || unsafe {
            let hwnd = hwnd_raw as HWND;
            if IsWindowVisible(hwnd) == 0 {
                return;
            }
            let insert_after = if always_on_top { HWND_TOPMOST } else { HWND_TOP };
            SetWindowPos(
                hwnd,
                insert_after,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        };
        let win_tid = unsafe { GetWindowThreadProcessId(hwnd_raw as HWND, std::ptr::null_mut()) };
        let cur_tid = unsafe { GetCurrentThreadId() };
        if win_tid != 0 && win_tid == cur_tid {
            do_raise();
            return;
        }
        let _ = win.run_on_main_thread(do_raise);
    }

    pub fn raise_window_no_activate(win: &WebviewWindow, always_on_top: bool) {
        let Ok(raw_hwnd) = win.hwnd() else { return };
        let hwnd_raw = raw_hwnd.0 as isize;
        let do_raise = move || unsafe {
            let insert_after = if always_on_top { HWND_TOPMOST } else { HWND_TOP };
            SetWindowPos(
                hwnd_raw as HWND,
                insert_after,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        };
        let win_tid = unsafe { GetWindowThreadProcessId(hwnd_raw as HWND, std::ptr::null_mut()) };
        let cur_tid = unsafe { GetCurrentThreadId() };
        if win_tid != 0 && win_tid == cur_tid {
            do_raise();
            return;
        }
        let (tx, rx) = mpsc::sync_channel::<()>(1);
        if win
            .run_on_main_thread(move || {
                do_raise();
                let _ = tx.send(());
            })
            .is_ok()
        {
            let _ = rx.recv_timeout(std::time::Duration::from_millis(300));
        }
    }

    pub fn flash_window_taskbar(win: &WebviewWindow, count: u32) {
        let Ok(raw_hwnd) = win.hwnd() else { return };
        let hwnd = raw_hwnd.0 as HWND;
        unsafe {
            if GetForegroundWindow() == hwnd {
                return;
            }
            let mut info = FLASHWINFO {
                cbSize: std::mem::size_of::<FLASHWINFO>() as u32,
                hwnd,
                dwFlags: FLASHW_TRAY,
                uCount: count,
                dwTimeout: 0,
            };
            let _ = FlashWindowEx(&mut info);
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
                    HWND_NOTOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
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

    pub fn is_window_foreground(win: &WebviewWindow) -> bool {
        let Ok(raw_hwnd) = win.hwnd() else {
            return false;
        };
        let hwnd = raw_hwnd.0 as HWND;
        let fg = unsafe { GetForegroundWindow() };
        !fg.is_null() && (fg == hwnd || unsafe { IsChild(hwnd, fg) } != 0)
    }

    pub fn capture_previous_foreground(win: &WebviewWindow) -> isize {
        let Ok(raw_hwnd) = win.hwnd() else {
            return 0;
        };
        let hwnd = raw_hwnd.0 as HWND;
        let fg = unsafe { GetForegroundWindow() };
        if !fg.is_null() && fg != hwnd && unsafe { IsChild(hwnd, fg) } == 0 {
            fg as isize
        } else {
            0
        }
    }

    pub fn release_floating_focus(win: &WebviewWindow, prev_fg_raw: isize) {
        if !is_window_foreground(win) {
            return;
        }
        unsafe {
            if prev_fg_raw != 0 {
                let prev = prev_fg_raw as HWND;
                if IsWindow(prev) != 0 && IsWindowVisible(prev) != 0 && IsIconic(prev) == 0 {
                    let _ = SetForegroundWindow(prev);
                    return;
                }
            }
            let shell = GetShellWindow();
            if !shell.is_null() {
                let _ = SetForegroundWindow(shell);
            }
        }
    }

    pub fn get_cursor_pos() -> Option<(i32, i32)> {
        let mut pt = POINT { x: 0, y: 0 };
        if unsafe { GetCursorPos(&mut pt) } != 0 {
            Some((pt.x, pt.y))
        } else {
            None
        }
    }

    pub fn is_primary_mouse_button_down() -> bool {
        unsafe {
            let vk = if GetSystemMetrics(SM_SWAPBUTTON) != 0 {
                VK_RBUTTON
            } else {
                VK_LBUTTON
            };
            (GetAsyncKeyState(i32::from(vk)) as u16 & 0x8000) != 0
        }
    }

    pub fn get_window_rect(win: &WebviewWindow) -> Option<(i32, i32, i32, i32)> {
        let raw_hwnd = win.hwnd().ok()?;
        let hwnd = raw_hwnd.0 as HWND;
        let mut rc = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        if unsafe { GetWindowRect(hwnd, &mut rc) } != 0 {
            Some((rc.left, rc.top, rc.right, rc.bottom))
        } else {
            None
        }
    }

    pub fn can_snap_outer_edges(
        mon_rect: (i32, i32, i32, i32),
        mid_x: i32,
        mid_y: i32,
    ) -> (bool, bool, bool, bool) {
        let (mon_left, mon_top, mon_right, mon_bottom) = mon_rect;
        let (probe_x, probe_y) = clamp_probe_to_monitor(mon_rect, mid_x, mid_y);
        unsafe {
            let left_neighbor = MonitorFromPoint(
                POINT {
                    x: mon_left - 8,
                    y: probe_y,
                },
                MONITOR_DEFAULTTONULL,
            );
            let right_neighbor = MonitorFromPoint(
                POINT {
                    x: mon_right + 8,
                    y: probe_y,
                },
                MONITOR_DEFAULTTONULL,
            );
            let top_neighbor = MonitorFromPoint(
                POINT {
                    x: probe_x,
                    y: mon_top - 8,
                },
                MONITOR_DEFAULTTONULL,
            );
            let bottom_neighbor = MonitorFromPoint(
                POINT {
                    x: probe_x,
                    y: mon_bottom + 8,
                },
                MONITOR_DEFAULTTONULL,
            );
            (
                left_neighbor.is_null(),
                right_neighbor.is_null(),
                top_neighbor.is_null(),
                bottom_neighbor.is_null(),
            )
        }
    }

    pub fn taskbar_autohide_state() -> (bool, Option<&'static str>) {
        #[repr(C)]
        struct AppBarData {
            cb_size: u32,
            hwnd: HWND,
            callback_message: u32,
            edge: u32,
            rc: RECT,
            lparam: LPARAM,
        }
        const ABM_GETSTATE: u32 = 0x0000_0004;
        const ABM_GETTASKBARPOS: u32 = 0x0000_0005;
        const ABS_AUTOHIDE: usize = 0x0000_0001;
        const ABE_LEFT: u32 = 0;
        const ABE_TOP: u32 = 1;
        const ABE_RIGHT: u32 = 2;
        const ABE_BOTTOM: u32 = 3;
        type ShAppBarMessageFn = unsafe extern "system" fn(u32, *mut AppBarData) -> usize;

        static SH_APPBAR_FN: std::sync::OnceLock<Option<ShAppBarMessageFn>> =
            std::sync::OnceLock::new();
        let Some(&sh_appbar) = SH_APPBAR_FN
            .get_or_init(|| unsafe {
                let module = LoadLibraryA(b"shell32.dll\0".as_ptr());
                if module.is_null() {
                    return None;
                }
                let proc_fn = GetProcAddress(module, b"SHAppBarMessage\0".as_ptr())?;
                Some(std::mem::transmute(proc_fn))
            })
            .as_ref()
        else {
            return (false, None);
        };
        unsafe {
            let mut abd: AppBarData = std::mem::zeroed();
            abd.cb_size = std::mem::size_of::<AppBarData>() as u32;
            let autohide = (sh_appbar(ABM_GETSTATE, &mut abd) & ABS_AUTOHIDE) != 0;
            let mut pos_abd: AppBarData = std::mem::zeroed();
            pos_abd.cb_size = std::mem::size_of::<AppBarData>() as u32;
            let edge = if sh_appbar(ABM_GETTASKBARPOS, &mut pos_abd) != 0 {
                match pos_abd.edge {
                    ABE_LEFT => Some("left"),
                    ABE_TOP => Some("top"),
                    ABE_RIGHT => Some("right"),
                    ABE_BOTTOM => Some("bottom"),
                    _ => None,
                }
            } else {
                None
            };
            (autohide, edge)
        }
    }

    pub fn window_hwnd_raw(win: &WebviewWindow) -> Option<isize> {
        win.hwnd().ok().map(|h| h.0 as isize)
    }

    pub fn move_window_hwnd_async(hwnd_raw: isize, x: i32, y: i32) {
        if hwnd_raw == 0 {
            return;
        }
        let hwnd = hwnd_raw as HWND;
        unsafe {
            SetWindowPos(
                hwnd,
                std::ptr::null_mut(),
                x,
                y,
                0,
                0,
                SWP_ASYNCWINDOWPOS | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
            );
        }
    }

    pub fn move_window_hwnd_sync(hwnd_raw: isize, x: i32, y: i32) {
        if hwnd_raw == 0 {
            return;
        }
        let hwnd = hwnd_raw as HWND;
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

    /// Apply or clear a window-relative clip region on `hwnd`.
    /// On success Windows takes ownership of the GDI region; on failure we free it ourselves.
    unsafe fn apply_window_clip_rgn_raw(
        hwnd: HWND,
        clip: Option<(i32, i32, i32, i32)>,
        redraw: bool,
    ) {
        let redraw_flag = if redraw { 1 } else { 0 };
        match clip {
            Some((left, top, right, bottom)) => {
                let hrgn = CreateRectRgn(left, top, right, bottom);
                if hrgn.is_null() {
                    return;
                }
                if SetWindowRgn(hwnd, hrgn, redraw_flag) == 0 {
                    DeleteObject(hrgn);
                }
            }
            None => {
                SetWindowRgn(hwnd, std::ptr::null_mut(), redraw_flag);
            }
        }
    }

    fn run_hwnd_on_ui_thread_sync(
        win: &WebviewWindow,
        hwnd_raw: isize,
        timeout_ms: u64,
        f: impl FnOnce(HWND) + Send + 'static,
    ) -> bool {
        if hwnd_raw == 0 {
            return false;
        }
        let win_tid = unsafe { GetWindowThreadProcessId(hwnd_raw as HWND, std::ptr::null_mut()) };
        let cur_tid = unsafe { GetCurrentThreadId() };
        if win_tid != 0 && win_tid == cur_tid {
            f(hwnd_raw as HWND);
            return true;
        }
        let (tx, rx) = mpsc::sync_channel::<()>(1);
        if win
            .run_on_main_thread(move || {
                f(hwnd_raw as HWND);
                let _ = tx.send(());
            })
            .is_ok()
        {
            let _ = rx.recv_timeout(Duration::from_millis(timeout_ms));
            return true;
        }
        false
    }

    static NOTES_BRIDGE_CLASS_ONCE: Once = Once::new();
    static NOTES_BRIDGE_HWND: AtomicIsize = AtomicIsize::new(0);

    fn notes_bridge_class_name() -> Vec<u16> {
        OsStr::new("DayweaveNotesAnimBridge")
            .encode_wide()
            .chain(Some(0))
            .collect()
    }

    unsafe extern "system" fn notes_bridge_wndproc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_ERASEBKGND => 1,
            WM_NCHITTEST => HTTRANSPARENT as isize,
            WM_MOUSEACTIVATE => MA_NOACTIVATE as isize,
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    unsafe fn destroy_notes_bridge_on_ui_thread() {
        let old_hwnd = NOTES_BRIDGE_HWND.swap(0, Ordering::SeqCst) as HWND;
        if !old_hwnd.is_null() && IsWindow(old_hwnd) != 0 {
            let _ = DestroyWindow(old_hwnd);
        }
    }

    /// Snapshot live Acrylic screen pixels into an offscreen `WS_EX_LAYERED` bitmap via
    /// `UpdateLayeredWindow` BEFORE showing, flush DWM so the bridge is composited on screen,
    /// and optionally cloak `win` via `DWMWA_CLOAK` with zero intermediate blackout frame.
    pub fn place_notes_freeze_bridge_sync(
        win: &WebviewWindow,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        cloak_floating: bool,
    ) -> bool {
        if w <= 0 || h <= 0 {
            return false;
        }
        let Ok(raw_hwnd) = win.hwnd() else {
            return false;
        };
        let placed = Arc::new(AtomicBool::new(false));
        let placed_flag = Arc::clone(&placed);
        let dispatched = run_hwnd_on_ui_thread_sync(win, raw_hwnd.0 as isize, 250, move |floating_hwnd| {
            unsafe {
                destroy_notes_bridge_on_ui_thread();

                let screen_dc = GetDC(std::ptr::null_mut());
                if screen_dc.is_null() {
                    return;
                }
                let mem_dc = CreateCompatibleDC(screen_dc);
                if mem_dc.is_null() {
                    ReleaseDC(std::ptr::null_mut(), screen_dc);
                    return;
                }
                let bmp = CreateCompatibleBitmap(screen_dc, w, h);
                if bmp.is_null() {
                    DeleteDC(mem_dc);
                    ReleaseDC(std::ptr::null_mut(), screen_dc);
                    return;
                }
                let old = SelectObject(mem_dc, bmp);
                let copied = BitBlt(mem_dc, 0, 0, w, h, screen_dc, x, y, SRCCOPY) != 0;
                if !copied {
                    SelectObject(mem_dc, old);
                    DeleteDC(mem_dc);
                    DeleteObject(bmp);
                    ReleaseDC(std::ptr::null_mut(), screen_dc);
                    return;
                }

                let hinstance = GetModuleHandleW(std::ptr::null());
                let class_name = notes_bridge_class_name();
                NOTES_BRIDGE_CLASS_ONCE.call_once(|| {
                    let wc = WNDCLASSW {
                        style: 0,
                        lpfnWndProc: Some(notes_bridge_wndproc),
                        cbClsExtra: 0,
                        cbWndExtra: 0,
                        hInstance: hinstance,
                        hIcon: std::ptr::null_mut(),
                        hCursor: std::ptr::null_mut(),
                        hbrBackground: std::ptr::null_mut(),
                        lpszMenuName: std::ptr::null(),
                        lpszClassName: class_name.as_ptr(),
                    };
                    let _ = RegisterClassW(&wc);
                });

                let floating_ex = GetWindowLongPtrW(floating_hwnd, GWL_EXSTYLE);
                let is_topmost = has_topmost_ex_style(floating_ex);
                let mut ex_style =
                    WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT;
                if is_topmost {
                    ex_style |= WS_EX_TOPMOST;
                }

                let bridge = CreateWindowExW(
                    ex_style,
                    class_name.as_ptr(),
                    std::ptr::null(),
                    WS_POPUP,
                    x,
                    y,
                    w,
                    h,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    hinstance,
                    std::ptr::null(),
                );
                if bridge.is_null() {
                    SelectObject(mem_dc, old);
                    DeleteDC(mem_dc);
                    DeleteObject(bmp);
                    ReleaseDC(std::ptr::null_mut(), screen_dc);
                    return;
                }

                let disable_anim: i32 = 1;
                let _ = DwmSetWindowAttribute(
                    bridge,
                    DWMWA_TRANSITIONS_FORCEDISABLED as u32,
                    (&disable_anim as *const i32).cast::<c_void>(),
                    std::mem::size_of::<i32>() as u32,
                );
                let corner: i32 = DWMWCP_DONOTROUND;
                let _ = DwmSetWindowAttribute(
                    bridge,
                    DWMWA_WINDOW_CORNER_PREFERENCE as u32,
                    (&corner as *const i32).cast::<c_void>(),
                    std::mem::size_of::<i32>() as u32,
                );
                let border_none: u32 = DWMWA_COLOR_NONE;
                let _ = DwmSetWindowAttribute(
                    bridge,
                    DWMWA_BORDER_COLOR as u32,
                    (&border_none as *const u32).cast::<c_void>(),
                    std::mem::size_of::<u32>() as u32,
                );

                let pt_dst = POINT { x, y };
                let size = SIZE { cx: w, cy: h };
                let pt_src = POINT { x: 0, y: 0 };
                let blend = BLENDFUNCTION {
                    BlendOp: AC_SRC_OVER as u8,
                    BlendFlags: 0,
                    SourceConstantAlpha: 255,
                    AlphaFormat: 0,
                };
                let updated = UpdateLayeredWindow(
                    bridge,
                    screen_dc,
                    &pt_dst,
                    &size,
                    mem_dc,
                    &pt_src,
                    0,
                    &blend,
                    ULW_ALPHA,
                ) != 0;

                SelectObject(mem_dc, old);
                DeleteDC(mem_dc);
                DeleteObject(bmp);
                ReleaseDC(std::ptr::null_mut(), screen_dc);

                if !updated {
                    let _ = DestroyWindow(bridge);
                    return;
                }

                NOTES_BRIDGE_HWND.store(bridge as isize, Ordering::SeqCst);

                let insert_after = if is_topmost {
                    HWND_TOPMOST
                } else {
                    let prev = GetWindow(floating_hwnd, GW_HWNDPREV);
                    if prev.is_null() {
                        HWND_TOP
                    } else {
                        prev
                    }
                };
                SetWindowPos(
                    bridge,
                    insert_after,
                    x,
                    y,
                    w,
                    h,
                    SWP_NOACTIVATE | SWP_SHOWWINDOW,
                );
                let _ = DwmFlush();
                if cloak_floating {
                    if set_hwnd_cloaked(floating_hwnd, true) {
                        placed_flag.store(true, Ordering::SeqCst);
                    } else {
                        destroy_notes_bridge_on_ui_thread();
                    }
                } else {
                    placed_flag.store(true, Ordering::SeqCst);
                }
            }
        });
        dispatched && placed.load(Ordering::SeqCst)
    }

    /// Windows uses direct `SetWindowPos` width glide because `SetWindowRgn` does not clip SWCA Acrylic.
    pub fn apply_notes_wing_clip_sync(
        win: &WebviewWindow,
        _clip_local: Option<(f64, f64, f64, f64)>,
        resize_rect: Option<(i32, i32, i32, i32)>,
        _restore_shadow: bool,
    ) {
        if let Some((x, y, w, h)) = resize_rect {
            let _ = set_window_rect_sync(win, x, y, w, h);
        }
    }

    /// Uncloak `win` if cloaked, wait two DWM composition frames so the live WebView2 surface
    /// underneath the freeze bridge is scanned out, then destroy the bridge cleanly.
    pub fn reveal_window_and_hide_notes_bridge_sync(win: &WebviewWindow, was_cloaked: bool) {
        let has_bridge = NOTES_BRIDGE_HWND.load(Ordering::SeqCst) != 0;
        if was_cloaked {
            let _ = set_window_cloaked_if(win, false, || true);
        }
        if was_cloaked || has_bridge {
            unsafe {
                let _ = DwmFlush();
                let _ = DwmFlush();
            }
        }
        if !has_bridge {
            return;
        }
        let Ok(raw_hwnd) = win.hwnd() else {
            return;
        };
        let _ = run_hwnd_on_ui_thread_sync(win, raw_hwnd.0 as isize, 250, move |_| unsafe {
            destroy_notes_bridge_on_ui_thread();
        });
    }

    pub fn clear_window_clip_rgn_guarded_sync(
        win: &WebviewWindow,
        redraw: bool,
        should_apply: impl FnOnce() -> bool + Send + 'static,
    ) -> bool {
        let Ok(raw_hwnd) = win.hwnd() else {
            return false;
        };
        let cleared = Arc::new(AtomicBool::new(false));
        let cleared_flag = Arc::clone(&cleared);
        let dispatched = run_hwnd_on_ui_thread_sync(win, raw_hwnd.0 as isize, 300, move |hwnd| {
            if !should_apply() {
                return;
            }
            unsafe {
                apply_window_clip_rgn_raw(hwnd, None, redraw);
            }
            cleared_flag.store(true, Ordering::SeqCst);
        });
        dispatched && cleared.load(Ordering::SeqCst)
    }

    pub fn move_and_clip_window_sync(
        win: &WebviewWindow,
        x: i32,
        y: i32,
        clip: Option<(i32, i32, i32, i32)>,
        moving_inward: bool,
        should_apply: impl FnOnce() -> bool + Send + 'static,
    ) -> bool {
        let Ok(raw_hwnd) = win.hwnd() else {
            return false;
        };
        run_hwnd_on_ui_thread_sync(win, raw_hwnd.0 as isize, 120, move |hwnd| {
            if !should_apply() {
                return;
            }
            unsafe {
                if moving_inward {
                    SetWindowPos(
                        hwnd,
                        std::ptr::null_mut(),
                        x,
                        y,
                        0,
                        0,
                        SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
                    );
                    apply_window_clip_rgn_raw(hwnd, clip, true);
                } else {
                    apply_window_clip_rgn_raw(hwnd, clip, true);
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
        })
    }

    pub fn swap_window_rect_and_clip_sync(
        win: &WebviewWindow,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        clip: Option<(i32, i32, i32, i32)>,
        should_apply: impl FnOnce() -> bool + Send + 'static,
    ) -> bool {
        let Ok(raw_hwnd) = win.hwnd() else {
            return false;
        };
        run_hwnd_on_ui_thread_sync(win, raw_hwnd.0 as isize, 300, move |hwnd| {
            if !should_apply() {
                return;
            }
            unsafe {
                // Hide behind an empty region across resize+reposition so the old size can never
                // briefly paint over an adjacent top bar / taskbar / Dock during the swap.
                apply_window_clip_rgn_raw(hwnd, Some((0, 0, 0, 0)), false);
                SetWindowPos(
                    hwnd,
                    std::ptr::null_mut(),
                    x,
                    y,
                    w,
                    h,
                    SWP_NOZORDER | SWP_NOACTIVATE,
                );
                apply_window_clip_rgn_raw(hwnd, clip, true);
            }
        })
    }

    unsafe extern "system" fn enum_monitors_proc(
        hmon: HMONITOR,
        _hdc: HDC,
        _rect: *mut RECT,
        lparam: LPARAM,
    ) -> i32 {
        let list = &mut *(lparam as *mut Vec<((i32, i32, i32, i32), (i32, i32, i32, i32))>);
        let mut info: MONITORINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(hmon, &mut info) != 0 {
            list.push((
                (
                    info.rcMonitor.left,
                    info.rcMonitor.top,
                    info.rcMonitor.right,
                    info.rcMonitor.bottom,
                ),
                (
                    info.rcWork.left,
                    info.rcWork.top,
                    info.rcWork.right,
                    info.rcWork.bottom,
                ),
            ));
        }
        1
    }

    fn collect_taskbar_class_rects(
        class_name: &str,
        include_hidden: bool,
        out: &mut Vec<(i32, i32, i32, i32)>,
    ) {
        let wide: Vec<u16> = OsStr::new(class_name).encode_wide().chain(Some(0)).collect();
        let mut hwnd: HWND = std::ptr::null_mut();
        loop {
            hwnd = unsafe {
                FindWindowExW(
                    std::ptr::null_mut(),
                    hwnd,
                    wide.as_ptr(),
                    std::ptr::null(),
                )
            };
            if hwnd.is_null() {
                break;
            }
            if !include_hidden {
                if unsafe { IsWindowVisible(hwnd) } == 0 || unsafe { IsIconic(hwnd) } != 0 {
                    continue;
                }
                let mut cloaked: u32 = 0;
                let hr_cloak = unsafe {
                    DwmGetWindowAttribute(
                        hwnd,
                        DWMWA_CLOAKED as u32,
                        (&mut cloaked as *mut u32).cast::<c_void>(),
                        std::mem::size_of::<u32>() as u32,
                    )
                };
                if hr_cloak == 0 && cloaked != 0 {
                    continue;
                }
            }
            let mut rc = RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            };
            let hr_bounds = unsafe {
                DwmGetWindowAttribute(
                    hwnd,
                    DWMWA_EXTENDED_FRAME_BOUNDS as u32,
                    (&mut rc as *mut RECT).cast::<c_void>(),
                    std::mem::size_of::<RECT>() as u32,
                )
            };
            let has_rect = if hr_bounds == 0 && rc.right > rc.left && rc.bottom > rc.top {
                true
            } else {
                unsafe {
                    GetWindowRect(hwnd, &mut rc) != 0 && rc.right > rc.left && rc.bottom > rc.top
                }
            };
            if has_rect {
                out.push((rc.left, rc.top, rc.right, rc.bottom));
            }
        }
    }

    #[repr(C)]
    struct AppBarData {
        cb_size: u32,
        hwnd: HWND,
        callback_message: u32,
        edge: u32,
        rc: RECT,
        lparam: LPARAM,
    }

    const ABM_GETTASKBARPOS: u32 = 0x0000_0005;

    fn query_appbar_taskbar_rect() -> Option<(i32, i32, i32, i32)> {
        unsafe {
            type ShAppBarMessageFn = unsafe extern "system" fn(u32, *mut AppBarData) -> usize;
            let module = LoadLibraryA(b"shell32.dll\0".as_ptr());
            if module.is_null() {
                return None;
            }
            let proc_fn = GetProcAddress(module, b"SHAppBarMessage\0".as_ptr())?;
            let sh_appbar: ShAppBarMessageFn = std::mem::transmute(proc_fn);
            let mut abd = AppBarData {
                cb_size: std::mem::size_of::<AppBarData>() as u32,
                hwnd: std::ptr::null_mut(),
                callback_message: 0,
                edge: 0,
                rc: RECT {
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                },
                lparam: 0,
            };
            if sh_appbar(ABM_GETTASKBARPOS, &mut abd) != 0
                && abd.rc.right > abd.rc.left
                && abd.rc.bottom > abd.rc.top
            {
                Some((abd.rc.left, abd.rc.top, abd.rc.right, abd.rc.bottom))
            } else {
                None
            }
        }
    }

    pub fn visible_taskbar_rects() -> Vec<(i32, i32, i32, i32)> {
        let mut rects = Vec::new();
        collect_taskbar_class_rects("Shell_TrayWnd", false, &mut rects);
        collect_taskbar_class_rects("Shell_SecondaryTrayWnd", false, &mut rects);
        rects
    }

    /// Collect all taskbar rects (including temporarily hidden/cloaked auto-hide taskbars and
    /// `SHAppBarMessage(ABM_GETTASKBARPOS)`) so dock animations always clip inside `work_rect`
    /// along any edge that hosts a taskbar.
    pub fn clip_taskbar_rects() -> Vec<(i32, i32, i32, i32)> {
        let mut rects = Vec::new();
        collect_taskbar_class_rects("Shell_TrayWnd", true, &mut rects);
        collect_taskbar_class_rects("Shell_SecondaryTrayWnd", true, &mut rects);
        if let Some(rc) = query_appbar_taskbar_rect() {
            if !rects.contains(&rc) {
                rects.push(rc);
            }
        }
        rects
    }

    struct EdgeBarEnumContext {
        current_pid: u32,
        rects: Vec<(i32, i32, i32, i32)>,
    }

    unsafe extern "system" fn enum_edge_bar_windows_proc(hwnd: HWND, lparam: LPARAM) -> i32 {
        if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
            return 1;
        }
        let ctx = &mut *(lparam as *mut EdgeBarEnumContext);
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == 0 || pid == ctx.current_pid {
            return 1;
        }
        let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        if !is_third_party_edge_bar_window_style(ex_style) {
            return 1;
        }
        if (ex_style as u32 & WS_EX_LAYERED) != 0 {
            let mut alpha: u8 = 255;
            let mut flags: u32 = 0;
            if GetLayeredWindowAttributes(hwnd, std::ptr::null_mut(), &mut alpha, &mut flags) != 0
                && (flags & LWA_ALPHA) != 0
                && alpha == 0
            {
                return 1;
            }
        }
        let mut cloaked: u32 = 0;
        let hr_cloak = DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED as u32,
            (&mut cloaked as *mut u32).cast::<c_void>(),
            std::mem::size_of::<u32>() as u32,
        );
        if hr_cloak == 0 && cloaked != 0 {
            return 1;
        }
        let mut rc = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        let hr_bounds = DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS as u32,
            (&mut rc as *mut RECT).cast::<c_void>(),
            std::mem::size_of::<RECT>() as u32,
        );
        let has_rect = if hr_bounds == 0 && rc.right > rc.left && rc.bottom > rc.top {
            true
        } else {
            GetWindowRect(hwnd, &mut rc) != 0 && rc.right > rc.left && rc.bottom > rc.top
        };
        if has_rect {
            let rect = (rc.left, rc.top, rc.right, rc.bottom);
            if !ctx.rects.contains(&rect) {
                ctx.rects.push(rect);
            }
        }
        1
    }

    pub fn invalidate_third_party_edge_bar_cache() {
        if let Ok(mut guard) = THIRD_PARTY_EDGE_BAR_CACHE.lock() {
            *guard = None;
        }
    }

    fn visible_third_party_edge_bar_rects(force_refresh: bool) -> Vec<(i32, i32, i32, i32)> {
        let ttl = std::time::Duration::from_millis(THIRD_PARTY_EDGE_BAR_CACHE_TTL_MS);
        if !force_refresh {
            if let Ok(guard) = THIRD_PARTY_EDGE_BAR_CACHE.lock() {
                if let Some((captured_at, rects)) = guard.as_ref() {
                    if captured_at.elapsed() < ttl {
                        return rects.clone();
                    }
                }
            }
        }
        let mut ctx = EdgeBarEnumContext {
            current_pid: unsafe { GetCurrentProcessId() },
            rects: Vec::new(),
        };
        unsafe {
            let _ = EnumWindows(
                Some(enum_edge_bar_windows_proc),
                (&mut ctx as *mut EdgeBarEnumContext) as LPARAM,
            );
        }
        if let Ok(mut guard) = THIRD_PARTY_EDGE_BAR_CACHE.lock() {
            *guard = Some((std::time::Instant::now(), ctx.rects.clone()));
        }
        ctx.rects
    }

    fn enum_monitors_with_refresh(
        force_refresh: bool,
    ) -> Vec<((i32, i32, i32, i32), (i32, i32, i32, i32))> {
        let mut list: Vec<((i32, i32, i32, i32), (i32, i32, i32, i32))> = Vec::new();
        unsafe {
            let _ = EnumDisplayMonitors(
                std::ptr::null_mut(),
                std::ptr::null(),
                Some(enum_monitors_proc),
                (&mut list as *mut Vec<_>) as LPARAM,
            );
        }
        let taskbars = visible_taskbar_rects();
        let edge_bars = visible_third_party_edge_bar_rects(force_refresh);
        if !taskbars.is_empty() || !edge_bars.is_empty() {
            for (mon_rect, work_rect) in &mut list {
                *work_rect = apply_effective_work_insets(*mon_rect, *work_rect, &taskbars, &edge_bars);
            }
        }
        list
    }

    pub fn enum_monitors() -> Vec<((i32, i32, i32, i32), (i32, i32, i32, i32))> {
        enum_monitors_with_refresh(false)
    }

    pub fn enum_monitors_fresh() -> Vec<((i32, i32, i32, i32), (i32, i32, i32, i32))> {
        enum_monitors_with_refresh(true)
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

    pub fn set_window_rect_sync(win: &WebviewWindow, x: i32, y: i32, w: i32, h: i32) -> bool {
        let Ok(raw_hwnd) = win.hwnd() else {
            return false;
        };
        run_hwnd_on_ui_thread_sync(win, raw_hwnd.0 as isize, 300, move |hwnd| unsafe {
            SetWindowPos(
                hwnd,
                std::ptr::null_mut(),
                x,
                y,
                w,
                h,
                SWP_NOZORDER | SWP_NOACTIVATE,
            );
            // Moving across mixed-DPI monitors can trigger a synchronous WM_DPICHANGED whose
            // handler overwrites the rect with a stale suggested size; re-apply once if needed.
            if let Some((rl, rt, rr, rb)) = get_hwnd_rect(hwnd) {
                if (rl - x).abs() > 1
                    || (rt - y).abs() > 1
                    || ((rr - rl) - w).abs() > 1
                    || ((rb - rt) - h).abs() > 1
                {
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
        })
    }

    pub fn monitor_scale_factor_for_point(x: i32, y: i32) -> Option<f64> {
        const MDT_EFFECTIVE_DPI: u32 = 0;
        type GetDpiForMonitorFn =
            unsafe extern "system" fn(HMONITOR, u32, *mut u32, *mut u32) -> i32;

        static GET_DPI_FOR_MONITOR: std::sync::OnceLock<Option<GetDpiForMonitorFn>> =
            std::sync::OnceLock::new();
        let &get_dpi = GET_DPI_FOR_MONITOR
            .get_or_init(|| unsafe {
                let module = LoadLibraryA(b"shcore.dll\0".as_ptr());
                if module.is_null() {
                    return None;
                }
                let proc_fn = GetProcAddress(module, b"GetDpiForMonitor\0".as_ptr())?;
                Some(std::mem::transmute(proc_fn))
            })
            .as_ref()?;
        unsafe {
            let hmon = MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONEAREST);
            if hmon.is_null() {
                return None;
            }
            let mut dpi_x: u32 = 0;
            let mut dpi_y: u32 = 0;
            if get_dpi(hmon, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y) == 0 && dpi_x >= 96 {
                return Some((f64::from(dpi_x) / 96.0).max(0.5));
            }
        }
        None
    }

    pub fn monitor_rect_and_work(x: i32, y: i32) -> ((i32, i32, i32, i32), (i32, i32, i32, i32)) {
        unsafe {
            let mon = MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONEAREST);
            if mon.is_null() {
                return ((0, 0, 1920, 1080), (0, 0, 1920, 1080));
            }
            let mut info: MONITORINFO = std::mem::zeroed();
            info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
            if GetMonitorInfoW(mon, &mut info) == 0 {
                return ((0, 0, 1920, 1080), (0, 0, 1920, 1080));
            }
            let mon_rect = (
                info.rcMonitor.left,
                info.rcMonitor.top,
                info.rcMonitor.right,
                info.rcMonitor.bottom,
            );
            let raw_work = (
                info.rcWork.left,
                info.rcWork.top,
                info.rcWork.right,
                info.rcWork.bottom,
            );
            let taskbars = visible_taskbar_rects();
            let edge_bars = visible_third_party_edge_bar_rects(false);
            let work_rect = apply_effective_work_insets(mon_rect, raw_work, &taskbars, &edge_bars);
            (mon_rect, work_rect)
        }
    }

    pub fn monitor_work_rect(x: i32, y: i32) -> (i32, i32, i32, i32) {
        monitor_rect_and_work(x, y).1
    }

    pub fn is_point_on_any_monitor(x: i32, y: i32) -> bool {
        unsafe {
            let mon = MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONULL);
            !mon.is_null()
        }
    }

    pub fn clamp_to_monitor_work_area(x: i32, y: i32, w: i32, h: i32) -> (i32, i32) {
        let (work_left, work_top, work_right, work_bottom) = monitor_work_rect(x + w / 2, y + 24);
        let min_x = work_left + 4;
        let max_x = (work_right - w - 4).max(min_x);
        let min_y = work_top + 4;
        let max_y = (work_bottom - h - 4).max(min_y);
        (x.clamp(min_x, max_x), y.clamp(min_y, max_y))
    }

    fn shortcut_modifiers(shortcut: ParsedShortcut) -> u32 {
        let mut mods = 0;
        if shortcut.alt {
            mods |= MOD_ALT;
        }
        if shortcut.ctrl {
            mods |= MOD_CONTROL;
        }
        if shortcut.shift {
            mods |= MOD_SHIFT;
        }
        if shortcut.win {
            mods |= MOD_WIN;
        }
        mods
    }

    fn register_hotkey(id: i32, shortcut: ParsedShortcut) -> std::io::Result<()> {
        let mods = shortcut_modifiers(shortcut) | MOD_NOREPEAT;
        if unsafe { RegisterHotKey(std::ptr::null_mut(), id, mods, shortcut.vk) } != 0 {
            Ok(())
        } else {
            Err(std::io::Error::last_os_error())
        }
    }

    fn is_hotkey_occupied(error: &std::io::Error) -> bool {
        error.raw_os_error() == Some(ERROR_HOTKEY_ALREADY_REGISTERED as i32)
    }

    fn unregister_hotkey(id: i32) -> std::io::Result<()> {
        if unsafe { UnregisterHotKey(std::ptr::null_mut(), id) } != 0 {
            return Ok(());
        }
        let error = std::io::Error::last_os_error();
        if error.raw_os_error() == Some(ERROR_HOTKEY_NOT_REGISTERED as i32) {
            return Ok(());
        }
        Err(error)
    }

    #[derive(Clone, Copy)]
    struct HotkeyBinding {
        id: i32,
        shortcut: ParsedShortcut,
    }

    #[derive(Default)]
    struct HotkeyState {
        active: Option<HotkeyBinding>,
        next_slot: usize,
        pending_cleanup: Option<i32>,
        generation: Arc<AtomicU64>,
    }

    impl HotkeyState {
        fn cleanup_inactive(&mut self) -> Result<(), String> {
            if let Some(id) = self.pending_cleanup {
                unregister_hotkey(id).map_err(|err| format!("无法释放临时快捷键：{err}"))?;
                self.pending_cleanup = None;
            }
            Ok(())
        }

        fn release_inactive(&mut self, id: i32) -> Result<(), String> {
            unregister_hotkey(id).map_err(|err| {
                self.pending_cleanup = Some(id);
                format!("无法释放临时快捷键：{err}")
            })
        }

        fn probe(&mut self, shortcut: ParsedShortcut) -> Result<&'static str, String> {
            if self.active.is_some_and(|binding| binding.shortcut == shortcut) {
                return Ok("active");
            }
            if shortcut.is_reserved() {
                return Ok("reserved");
            }
            self.cleanup_inactive()?;
            match register_hotkey(PROBE_ID, shortcut) {
                Ok(()) => {
                    self.release_inactive(PROBE_ID)?;
                    Ok("available")
                }
                Err(err) if is_hotkey_occupied(&err) => Ok("occupied"),
                Err(err) => Err(format!("无法检测全局快捷键：{err}")),
            }
        }

        fn bind(
            &mut self,
            shortcut: Option<ParsedShortcut>,
        ) -> Result<Option<ParsedShortcut>, String> {
            let previous = self.active.map(|binding| binding.shortcut);
            if previous == shortcut {
                return Ok(previous);
            }
            self.cleanup_inactive()?;
            let candidate = if let Some(shortcut) = shortcut {
                let id = BINDING_IDS[self.next_slot];
                register_hotkey(id, shortcut).map_err(|err| {
                    if is_hotkey_occupied(&err) {
                        "快捷键已被占用或由 Windows 保留，请更换组合".to_string()
                    } else {
                        format!("无法注册全局快捷键：{err}")
                    }
                })?;
                Some(HotkeyBinding { id, shortcut })
            } else {
                None
            };

            if let Some(old) = self.active {
                if let Err(err) = unregister_hotkey(old.id) {
                    let error = format!("无法解除原全局快捷键：{err}");
                    if let Some(candidate) = candidate {
                        if let Err(cleanup) = self.release_inactive(candidate.id) {
                            return Err(format!("{error}；{cleanup}"));
                        }
                    }
                    return Err(error);
                }
            }
            self.generation.fetch_add(1, Ordering::SeqCst);
            // Clear queued messages at the transition, including any for a reused binding ID.
            // The private thread has no windows and receives no other WM_HOTKEY traffic.
            let mut msg: MSG = unsafe { std::mem::zeroed() };
            while unsafe {
                PeekMessageW(&mut msg, std::ptr::null_mut(), WM_HOTKEY, WM_HOTKEY, PM_REMOVE)
            } != 0
            {
                if msg.message == WM_QUIT {
                    unsafe { PostQuitMessage(msg.wParam as i32) };
                    break;
                }
            }
            self.active = candidate;
            if candidate.is_some() {
                self.next_slot ^= 1;
            }
            Ok(previous)
        }

        fn accepts(&self, msg: &MSG) -> bool {
            self.active.is_some_and(|binding| {
                let key_data = msg.lParam as u32;
                msg.wParam == binding.id as WPARAM
                    && key_data >> 16 == binding.shortcut.vk
                    && key_data & (MOD_ALT | MOD_CONTROL | MOD_SHIFT | MOD_WIN)
                        == shortcut_modifiers(binding.shortcut)
            })
        }
    }

    impl Drop for HotkeyState {
        fn drop(&mut self) {
            self.generation.fetch_add(1, Ordering::SeqCst);
            if let Some(binding) = self.active {
                let _ = unregister_hotkey(binding.id);
            }
            let _ = self.cleanup_inactive();
        }
    }

    type HotkeyRequest = Box<dyn FnOnce(&mut HotkeyState) + Send>;

    pub struct HotkeyController {
        thread_id: u32,
        pending: Arc<Mutex<Option<HotkeyRequest>>>,
    }

    impl HotkeyController {
        pub fn start(app: AppHandle) -> Result<Self, String> {
            Self::start_with_callback(move |generation, event_generation| {
                // Never wait on window work or the database from the native message thread.
                let app = app.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    if generation.load(Ordering::SeqCst) == event_generation {
                        trigger_quick_capture(&app);
                    }
                });
            })
        }

        fn start_with_callback(
            on_hotkey: impl Fn(Arc<AtomicU64>, u64) + Send + 'static,
        ) -> Result<Self, String> {
            let pending = Arc::new(Mutex::new(None::<HotkeyRequest>));
            let worker_pending = Arc::clone(&pending);
            let (tid_tx, tid_rx) = mpsc::sync_channel(1);
            thread::Builder::new()
                .name("dayweave-hotkey".into())
                .spawn(move || {
                    let mut msg: MSG = unsafe { std::mem::zeroed() };
                    // Create the message queue before publishing the thread ID.
                    unsafe {
                        PeekMessageW(&mut msg, std::ptr::null_mut(), WM_USER, WM_USER, PM_NOREMOVE);
                    }
                    if tid_tx.send(unsafe { GetCurrentThreadId() }).is_err() {
                        return;
                    }
                    let mut state = HotkeyState::default();
                    while unsafe { GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) } > 0 {
                        if msg.message == WM_HOTKEY && state.accepts(&msg) {
                            let generation = Arc::clone(&state.generation);
                            let current = generation.load(Ordering::SeqCst);
                            on_hotkey(generation, current);
                        } else if msg.message == WM_APP_HOTKEY_REQUEST {
                            let request = worker_pending.lock().unwrap().take();
                            if let Some(request) = request {
                                request(&mut state);
                            }
                        }
                    }
                })
                .map_err(|err| format!("无法启动全局快捷键服务：{err}"))?;
            let thread_id = tid_rx
                .recv()
                .map_err(|_| "全局快捷键服务未就绪".to_string())?;
            Ok(Self { thread_id, pending })
        }

        fn request<T: Send + 'static>(
            &self,
            operation: impl FnOnce(&mut HotkeyState) -> Result<T, String> + Send + 'static,
        ) -> Result<T, String> {
            let (reply_tx, reply_rx) = mpsc::sync_channel(1);
            {
                let mut pending = self.pending.lock().unwrap();
                debug_assert!(pending.is_none()); // The manager lock serializes requests.
                *pending = Some(Box::new(move |state| {
                    let _ = reply_tx.send(operation(state));
                }));
                if unsafe { PostThreadMessageW(self.thread_id, WM_APP_HOTKEY_REQUEST, 0, 0) } == 0 {
                    *pending = None;
                    return Err("无法通知全局快捷键服务".into());
                }
            }
            match reply_rx.recv_timeout(Duration::from_secs(2)) {
                Ok(result) => result,
                Err(mpsc::RecvTimeoutError::Timeout)
                    if self.pending.lock().unwrap().take().is_some() =>
                {
                    Err("全局快捷键响应超时".into())
                }
                // Once the worker took the request, use its outcome; a failed IPC must never
                // leave a late binding change that bypasses persistence or rollback.
                Err(_) => reply_rx.recv().map_err(|_| "全局快捷键服务已停止".to_string())?,
            }
        }

        pub fn probe(&self, shortcut: ParsedShortcut) -> Result<&'static str, String> {
            self.request(move |state| state.probe(shortcut))
        }

        pub fn bind(&self, shortcut: Option<ParsedShortcut>) -> Result<Option<ParsedShortcut>, String> {
            self.request(move |state| state.bind(shortcut))
        }

        pub fn bind_and_persist(
            &self,
            shortcut: Option<ParsedShortcut>,
            persist: impl FnOnce() -> Result<(), String>,
        ) -> Result<(), String> {
            let previous = self.bind(shortcut)?;
            if let Err(err) = persist() {
                if previous != shortcut {
                    if let Err(restore) = self.bind(previous) {
                        let error = format!(
                            "保存快捷键失败：{err}；恢复先前的全局快捷键失败：{restore}"
                        );
                        // Do not keep a shortcut that was never saved if restoration failed.
                        if shortcut.is_some() {
                            if let Err(cleanup) = self.bind(None) {
                                return Err(format!("{error}；解除未保存的快捷键失败：{cleanup}"));
                            }
                        }
                        return Err(error);
                    }
                }
                return Err(err);
            }
            Ok(())
        }
    }

    impl Drop for HotkeyController {
        fn drop(&mut self) {
            unsafe { PostThreadMessageW(self.thread_id, WM_QUIT, 0, 0) };
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use crate::floating_window::parse_shortcut;

        const EXTERNAL_ID: i32 = 0x4460;

        // Tests own these temporary registrations on the test thread, not the controller's
        // Win32 thread. No desktop keystrokes or application database are involved.
        struct ExternalHotkey;

        impl ExternalHotkey {
            fn claim(shortcut: ParsedShortcut) -> std::io::Result<Self> {
                let mut msg: MSG = unsafe { std::mem::zeroed() };
                unsafe {
                    PeekMessageW(&mut msg, std::ptr::null_mut(), WM_USER, WM_USER, PM_NOREMOVE);
                }
                register_hotkey(EXTERNAL_ID, shortcut)?;
                Ok(Self)
            }
        }

        impl Drop for ExternalHotkey {
            fn drop(&mut self) {
                let _ = unregister_hotkey(EXTERNAL_ID);
            }
        }

        fn post_hotkey(thread_id: u32, id: i32, shortcut: ParsedShortcut) -> bool {
            let key_data = (shortcut.vk << 16) | shortcut_modifiers(shortcut);
            unsafe { PostThreadMessageW(thread_id, WM_HOTKEY, id as WPARAM, key_data as LPARAM) != 0 }
        }

        #[test]
        fn hotkey_controller_immediate_bind_never_deadlocks_on_startup() {
            for _ in 0..30 {
                let controller = HotkeyController::start_with_callback(|_, _| {}).unwrap();
                controller
                    .bind(None)
                    .expect("immediate bind after HotkeyController::start must succeed");
            }
        }

        #[test]
        fn probing_and_conflict_leave_the_old_hotkey_registered() {
            let old = parse_shortcut("Ctrl+Alt+Shift+F7").unwrap();
            let candidate = parse_shortcut("Ctrl+Alt+Shift+F8").unwrap();
            let reserved = parse_shortcut("Alt+F12").unwrap();
            let (tx, rx) = mpsc::channel();
            let controller = HotkeyController::start_with_callback(move |generation, event| {
                let _ = tx.send((generation, event));
            })
            .unwrap();

            assert_eq!(controller.bind(Some(old)).unwrap(), None);
            assert_eq!(controller.probe(old).unwrap(), "active");
            assert_eq!(controller.probe(reserved).unwrap(), "reserved");
            assert_eq!(controller.probe(candidate).unwrap(), "available");
            // Reclaiming the probed combination on another thread proves it was released.
            let held = ExternalHotkey::claim(candidate).expect("probe left a registration behind");
            assert_eq!(controller.probe(candidate).unwrap(), "occupied");
            assert!(controller
                .bind_and_persist(Some(candidate), || panic!("conflict must not write settings"))
                .is_err());
            drop(held);
            let Err(occupied) = ExternalHotkey::claim(old) else {
                panic!("old binding was lost");
            };
            assert!(is_hotkey_occupied(&occupied));

            let tid = controller.thread_id;
            assert!(post_hotkey(tid, PROBE_ID, candidate));
            assert!(post_hotkey(tid, BINDING_IDS[0], old));
            let (generation, event) = rx.recv_timeout(Duration::from_secs(2)).unwrap();
            controller.request(|_| Ok(())).unwrap(); // Drain the posted messages before asserting.
            assert!(matches!(rx.try_recv(), Err(mpsc::TryRecvError::Empty)));
            assert_eq!(controller.bind(Some(candidate)).unwrap(), Some(old));
            assert_ne!(generation.load(Ordering::SeqCst), event);
            assert!(post_hotkey(tid, BINDING_IDS[0], old));
            assert!(post_hotkey(tid, BINDING_IDS[1], old)); // Wrong key for the current ID.
            controller.request(|_| Ok(())).unwrap();
            assert!(matches!(rx.try_recv(), Err(mpsc::TryRecvError::Empty)));

            // Place a stale message in the queue before reusing its exact ID and combination.
            controller
                .request(move |state| {
                    assert!(post_hotkey(tid, BINDING_IDS[0], old));
                    state.bind(Some(old))
                })
                .unwrap();
            controller.request(|_| Ok(())).unwrap();
            assert!(matches!(rx.try_recv(), Err(mpsc::TryRecvError::Empty)));

            assert!(post_hotkey(tid, BINDING_IDS[0], old));
            rx.recv_timeout(Duration::from_secs(2)).unwrap();
            controller.bind(None).unwrap();
            assert!(post_hotkey(tid, BINDING_IDS[0], old));
            controller.request(|_| Ok(())).unwrap();
            assert!(matches!(rx.try_recv(), Err(mpsc::TryRecvError::Empty)));
        }

        #[test]
        fn failed_persistence_restores_the_actual_runtime_binding() {
            let old = parse_shortcut("Ctrl+Alt+Shift+F9").unwrap();
            let candidate = parse_shortcut("Ctrl+Alt+Shift+F10").unwrap();
            let controller = HotkeyController::start_with_callback(|_, _| {}).unwrap();
            let fail_write = || Err("simulated database failure".to_string());

            // Simulate a configured key that the app could not acquire at startup.
            let startup_owner = ExternalHotkey::claim(old).unwrap();
            assert!(controller.bind(Some(old)).is_err());
            drop(startup_owner);
            assert_eq!(controller.bind_and_persist(Some(candidate), fail_write), fail_write());
            assert_eq!(controller.probe(old).unwrap(), "available");
            assert_eq!(controller.probe(candidate).unwrap(), "available");

            controller.bind(Some(old)).unwrap();
            assert_eq!(controller.bind_and_persist(Some(candidate), fail_write), fail_write());
            assert_eq!(controller.probe(old).unwrap(), "active");
            assert_eq!(controller.probe(candidate).unwrap(), "available");
            assert_eq!(controller.bind_and_persist(None, fail_write), fail_write());
            assert_eq!(controller.probe(old).unwrap(), "active");

            let mut new_owner = None;
            let err = controller
                .bind_and_persist(Some(candidate), || {
                    new_owner = Some(ExternalHotkey::claim(old).unwrap());
                    fail_write()
                })
                .unwrap_err();
            assert!(err.contains("simulated database failure"));
            assert!(err.contains("恢复先前的全局快捷键失败"));
            assert_eq!(controller.probe(old).unwrap(), "occupied");
            assert_eq!(controller.probe(candidate).unwrap(), "available");
            drop(new_owner);
        }
    }
}

#[cfg(target_os = "macos")]
#[path = "floating_window_macos.rs"]
mod win_impl;

#[cfg(all(not(windows), not(target_os = "macos")))]
mod win_impl {
    use tauri::{PhysicalPosition, PhysicalSize, WebviewWindow};

    pub fn read_system_prefers_dark() -> bool {
        false
    }
    pub fn apply_main_window_chrome(win: &WebviewWindow, is_dark: bool) {
        let bg = if is_dark {
            tauri::window::Color(17, 17, 19, 255)
        } else {
            tauri::window::Color(243, 246, 251, 255)
        };
        let _ = win.set_background_color(Some(bg));
    }
    pub fn apply_native_backdrop(_win: &WebviewWindow, _opacity: u8, _theme: &str, _collapsed: bool) {}
    pub fn apply_native_backdrop_sync(_win: &WebviewWindow, _opacity: u8, _theme: &str, _collapsed: bool) {}
    pub fn set_window_cloaked_if<F>(_win: &WebviewWindow, _cloaked: bool, _should_apply: F) -> bool
    where
        F: FnOnce() -> bool + Send + 'static,
    {
        false
    }
    pub fn place_notes_freeze_bridge_sync(
        _win: &WebviewWindow,
        _x: i32,
        _y: i32,
        _w: i32,
        _h: i32,
        _cloak_floating: bool,
    ) -> bool {
        false
    }
    pub fn apply_notes_wing_clip_sync(
        win: &WebviewWindow,
        _clip_local: Option<(f64, f64, f64, f64)>,
        resize_rect: Option<(i32, i32, i32, i32)>,
        _restore_shadow: bool,
    ) {
        if let Some((x, y, w, h)) = resize_rect {
            set_window_rect_direct(win, x, y, w, h);
        }
    }
    pub fn reveal_window_and_hide_notes_bridge_sync(_win: &WebviewWindow, _was_cloaked: bool) {}
    pub fn install_floating_window_hooks(_win: &WebviewWindow) {}
    pub fn force_window_repaint(_win: &WebviewWindow) {}
    pub fn apply_layer_to_window(win: &WebviewWindow, layer: &str) {
        let _ = win.set_always_on_top(layer != "desktop");
    }
    pub fn verify_and_restore_topmost(_win: &WebviewWindow) -> bool { false }
    pub fn verify_and_restore_window_topmost(_win: &WebviewWindow) -> bool { false }
    pub fn lift_for_quick_capture(_win: &WebviewWindow, _layer: &str) {}
    #[allow(dead_code)]
    pub fn show_window_no_activate(win: &WebviewWindow) {
        let _ = win.show();
    }
    pub fn raise_visible_window_no_activate(_win: &WebviewWindow, _always_on_top: bool) {}
    pub fn raise_window_no_activate(win: &WebviewWindow, _always_on_top: bool) {
        let _ = win.show();
    }
    pub fn flash_window_taskbar(_win: &WebviewWindow, _count: u32) {}
    pub fn restore_desktop_layer_after_quick(_win: &WebviewWindow) {}
    pub fn capture_previous_foreground(_win: &WebviewWindow) -> isize {
        0
    }
    pub fn release_floating_focus(_win: &WebviewWindow, _prev_fg_raw: isize) {}

    pub fn get_cursor_pos() -> Option<(i32, i32)> {
        None
    }
    pub fn is_primary_mouse_button_down() -> bool {
        false
    }
    pub fn get_window_rect(win: &WebviewWindow) -> Option<(i32, i32, i32, i32)> {
        let pos = win.outer_position().ok()?;
        let size = win.outer_size().ok()?;
        Some((pos.x, pos.y, pos.x + size.width as i32, pos.y + size.height as i32))
    }
    pub fn can_snap_outer_edges(
        _mon_rect: (i32, i32, i32, i32),
        _mid_x: i32,
        _mid_y: i32,
    ) -> (bool, bool, bool, bool) {
        (true, true, true, true)
    }
    pub fn taskbar_autohide_state() -> (bool, Option<&'static str>) {
        (false, None)
    }
    pub fn window_hwnd_raw(_win: &WebviewWindow) -> Option<isize> {
        None
    }
    pub fn move_window_hwnd_async(_hwnd_raw: isize, _x: i32, _y: i32) {}
    pub fn move_window_hwnd_sync(_hwnd_raw: isize, _x: i32, _y: i32) {}
    pub fn invalidate_third_party_edge_bar_cache() {}
    pub fn clip_taskbar_rects() -> Vec<(i32, i32, i32, i32)> {
        Vec::new()
    }
    pub fn clear_window_clip_rgn_guarded_sync(
        _win: &WebviewWindow,
        _redraw: bool,
        should_apply: impl FnOnce() -> bool + Send + 'static,
    ) -> bool {
        let _ = should_apply;
        false
    }
    pub fn move_and_clip_window_sync(
        _win: &WebviewWindow,
        _x: i32,
        _y: i32,
        _clip: Option<(i32, i32, i32, i32)>,
        _moving_inward: bool,
        should_apply: impl FnOnce() -> bool + Send + 'static,
    ) -> bool {
        let _ = should_apply;
        false
    }
    pub fn swap_window_rect_and_clip_sync(
        _win: &WebviewWindow,
        _x: i32,
        _y: i32,
        _w: i32,
        _h: i32,
        _clip: Option<(i32, i32, i32, i32)>,
        should_apply: impl FnOnce() -> bool + Send + 'static,
    ) -> bool {
        let _ = should_apply;
        false
    }
    pub fn visible_taskbar_rects() -> Vec<(i32, i32, i32, i32)> {
        Vec::new()
    }
    pub fn enum_monitors() -> Vec<((i32, i32, i32, i32), (i32, i32, i32, i32))> {
        vec![((0, 0, 1920, 1080), (0, 0, 1920, 1080))]
    }
    pub fn enum_monitors_fresh() -> Vec<((i32, i32, i32, i32), (i32, i32, i32, i32))> {
        enum_monitors()
    }
    pub fn move_window_direct(win: &WebviewWindow, x: i32, y: i32) {
        let _ = win.set_position(PhysicalPosition::new(x, y));
    }
    pub fn set_window_rect_direct(win: &WebviewWindow, x: i32, y: i32, w: i32, h: i32) {
        let _ = win.set_position(PhysicalPosition::new(x, y));
        let _ = win.set_size(PhysicalSize::new(w.max(1) as u32, h.max(1) as u32));
    }
    pub fn set_window_rect_sync(win: &WebviewWindow, x: i32, y: i32, w: i32, h: i32) -> bool {
        set_window_rect_direct(win, x, y, w, h);
        true
    }
    pub fn monitor_rect_and_work(_x: i32, _y: i32) -> ((i32, i32, i32, i32), (i32, i32, i32, i32)) {
        ((0, 0, 1920, 1080), (0, 0, 1920, 1080))
    }
    pub fn monitor_scale_factor_for_point(_x: i32, _y: i32) -> Option<f64> {
        None
    }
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
    apply_layer_to_window, apply_main_window_chrome, apply_native_backdrop,
    apply_native_backdrop_sync, apply_notes_wing_clip_sync, can_snap_outer_edges,
    capture_previous_foreground, clamp_to_monitor_work_area, clear_window_clip_rgn_guarded_sync,
    clip_taskbar_rects, enum_monitors, enum_monitors_fresh, flash_window_taskbar,
    force_window_repaint, get_cursor_pos, get_window_rect, install_floating_window_hooks,
    invalidate_third_party_edge_bar_cache, is_point_on_any_monitor, is_primary_mouse_button_down,
    lift_for_quick_capture, monitor_rect_and_work, monitor_scale_factor_for_point,
    monitor_work_rect, move_and_clip_window_sync, move_window_direct, move_window_hwnd_async,
    move_window_hwnd_sync, place_notes_freeze_bridge_sync, raise_visible_window_no_activate,
    raise_window_no_activate, read_system_prefers_dark, release_floating_focus,
    restore_desktop_layer_after_quick, reveal_window_and_hide_notes_bridge_sync,
    set_window_cloaked_if, set_window_rect_direct, set_window_rect_sync, show_window_no_activate,
    swap_window_rect_and_clip_sync, taskbar_autohide_state, verify_and_restore_topmost,
    verify_and_restore_window_topmost, visible_taskbar_rects, window_hwnd_raw,
};

pub(crate) fn win_get_cursor_pos() -> Option<(i32, i32)> {
    get_cursor_pos()
}

pub(crate) fn win_move_direct(win: &WebviewWindow, x: i32, y: i32) {
    move_window_direct(win, x, y);
}

pub(crate) fn win_set_rect_direct(win: &WebviewWindow, x: i32, y: i32, w: i32, h: i32) {
    set_window_rect_direct(win, x, y, w, h);
}

pub(crate) fn win_set_rect_sync(win: &WebviewWindow, x: i32, y: i32, w: i32, h: i32) -> bool {
    set_window_rect_sync(win, x, y, w, h)
}

pub(crate) fn win_force_repaint(win: &WebviewWindow) {
    force_window_repaint(win);
}

pub(crate) fn win_monitor_work_rect(x: i32, y: i32) -> (i32, i32, i32, i32) {
    monitor_work_rect(x, y)
}

pub(crate) fn win_invalidate_work_area_cache() {
    invalidate_third_party_edge_bar_cache();
}

pub(crate) fn win_monitor_rect_and_work(
    x: i32,
    y: i32,
) -> ((i32, i32, i32, i32), (i32, i32, i32, i32)) {
    monitor_rect_and_work(x, y)
}

pub(crate) fn win_monitor_scale_factor(win: &WebviewWindow, x: i32, y: i32) -> f64 {
    monitor_scale_factor_at(win, x, y)
}

pub(crate) fn win_is_primary_mouse_button_down() -> bool {
    is_primary_mouse_button_down()
}

pub(crate) fn win_can_snap_dock_edges(
    mon_rect: (i32, i32, i32, i32),
    mid_x: i32,
    mid_y: i32,
) -> (bool, bool, bool, bool) {
    can_snap_dock_edges(mon_rect, mid_x, mid_y)
}

pub(crate) fn win_clamp_to_work_area(x: i32, y: i32, w: i32, h: i32) -> (i32, i32) {
    clamp_to_monitor_work_area(x, y, w, h)
}

#[allow(dead_code)]
pub(crate) fn win_show_no_activate(win: &WebviewWindow) {
    show_window_no_activate(win);
}

pub(crate) fn win_raise_no_activate(win: &WebviewWindow, always_on_top: bool) {
    raise_window_no_activate(win, always_on_top);
}

pub(crate) fn win_raise_visible_no_activate(win: &WebviewWindow, always_on_top: bool) {
    raise_visible_window_no_activate(win, always_on_top);
}

pub(crate) fn win_verify_window_topmost(win: &WebviewWindow) -> bool {
    verify_and_restore_window_topmost(win)
}

pub(crate) fn win_flash_taskbar(win: &WebviewWindow, count: u32) {
    flash_window_taskbar(win, count);
}

pub(crate) fn win_is_point_on_any_monitor(x: i32, y: i32) -> bool {
    is_point_on_any_monitor(x, y)
}

/// Returns the physical rect of the floating task sidebar when it is currently visible and expanded
/// (not collapsed to a screen edge), so the independent Pomodoro window can smoothly avoid overlap.
pub(crate) fn active_sidebar_rect(app: &AppHandle) -> Option<(i32, i32, i32, i32)> {
    let state = read_state(app);
    if !state.visible {
        return None;
    }
    if let Some(rt) = app.try_state::<FloatingRuntime>() {
        if rt.dock_collapsed.load(Ordering::Relaxed) {
            return None;
        }
        if rt.dock_animating.load(Ordering::Relaxed) {
            if let Some(rect) = read_remembered_expanded_rect(app) {
                return Some(rect);
            }
        }
    }
    let win = app.get_webview_window(FLOATING_LABEL)?;
    if !win.is_visible().unwrap_or(false) {
        return None;
    }
    get_window_rect(&win).or_else(|| {
        let p = win.desktop_position().ok()?;
        let s = win.desktop_size().ok()?;
        Some((p.x, p.y, p.x + s.width as i32, p.y + s.height as i32))
    })
}

pub fn ensure_topmost_if_needed(app: &AppHandle) -> bool {
    let state = read_state(app);
    state.visible && state.layer == "top"
        && app.get_webview_window(FLOATING_LABEL)
            .is_some_and(|win| verify_and_restore_topmost(&win))
}

pub fn restore_desktop_layer_on_blur(app: &AppHandle) {
    if let Some(rt) = app.try_state::<FloatingRuntime>() {
        rt.previous_foreground_hwnd.store(0, Ordering::SeqCst);
    }
    if app
        .try_state::<crate::pomodoro::PomodoroRuntime>()
        .is_some_and(|rt| rt.dock_mode() == crate::pomodoro::DockMode::Ending)
    {
        return;
    }
    let state = read_state(app);
    if state.layer == "desktop" {
        if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
            restore_desktop_layer_after_quick(&win);
        }
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn is_floating_layer_desktop(app: &AppHandle) -> bool {
    read_state(app).layer == "desktop"
}

pub(crate) fn activate_app(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    win_impl::activate_app(app);
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

pub(crate) fn configure_pomodoro_window(win: &WebviewWindow, always_on_top: bool) {
    #[cfg(target_os = "macos")]
    win_impl::configure_pomodoro_window(win, always_on_top);
    #[cfg(not(target_os = "macos"))]
    let _ = (win, always_on_top);
}

#[cfg(any(windows, target_os = "macos"))]
fn with_hotkey_controller<T>(
    app: &AppHandle,
    f: impl FnOnce(&win_impl::HotkeyController) -> Result<T, String>,
) -> Result<T, String> {
    let runtime = app.state::<FloatingRuntime>();
    let mut guard = runtime
        .hotkey_manager
        .lock()
        .map_err(|_| "全局快捷键状态锁不可用".to_string())?;
    // Keep this guard through the native change, database write, and any rollback.
    // Requests on the hotkey thread never acquire the database or wait for the main thread.
    let controller = match &mut *guard {
        Some(controller) => controller,
        slot @ None => slot.insert(win_impl::HotkeyController::start(app.clone())?),
    };
    f(controller)
}

#[cfg(any(windows, target_os = "macos"))]
fn register_global_shortcut(app: &AppHandle, raw: &str) -> Result<(), String> {
    let parsed = parse_optional_shortcut(raw)?;
    with_hotkey_controller(app, |controller| controller.bind(parsed).map(|_| ()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn topmost_repair_checks_the_native_style_bit() {
        assert!(has_topmost_ex_style(0x0000_0008));
        assert!(has_topmost_ex_style(0x0000_0088));
        assert!(!has_topmost_ex_style(0x0000_0080));
        assert!(!has_topmost_ex_style(0));
    }

    #[test]
    fn topmost_guard_only_checks_visible_top_layer_after_interval() {
        let interval = TOPMOST_GUARD_INTERVAL_MS;
        assert!(should_run_topmost_guard(true, "top", interval, interval));
        assert!(!should_run_topmost_guard(true, "top", interval - 1, interval));
        assert!(!should_run_topmost_guard(false, "top", interval, interval));
        assert!(!should_run_topmost_guard(true, "desktop", interval, interval));
    }

    #[test]
    fn default_shortcut_applies_only_when_no_value_was_saved() {
        assert_eq!(resolve_saved_shortcut(None), "Ctrl+Alt+D");
        for saved in ["Alt+Shift+Space", "Ctrl+Shift+Enter", ""] {
            assert_eq!(resolve_saved_shortcut(Some(saved.to_string())), saved);
        }
        assert_eq!(parse_optional_shortcut("").unwrap(), None);
    }

    #[test]
    fn parses_standard_global_shortcuts() {
        let parsed = parse_shortcut("Alt+Shift+Space").unwrap();
        assert!(parsed.alt);
        assert!(parsed.shift);
        assert!(!parsed.ctrl);
        assert_eq!(parsed.vk, 0x20);

        let default = parse_shortcut(DEFAULT_SHORTCUT).unwrap();
        assert!(default.ctrl);
        assert!(default.alt);
        assert_eq!(default.vk, u32::from(b'D'));
        assert_eq!(parse_shortcut("Shift+Tab").unwrap().vk, 0x09);
        assert_eq!(parse_shortcut("Ctrl+Enter").unwrap().vk, 0x0D);
        assert_eq!(parse_shortcut("Alt+5").unwrap().vk, u32::from(b'5'));
        assert!(!parse_shortcut("Alt+F11").unwrap().is_reserved());
        assert!(parse_shortcut("Alt+F12").unwrap().is_reserved());
    }

    #[test]
    fn rejects_invalid_shortcuts() {
        assert!(parse_shortcut("Space").is_err());
        assert!(parse_shortcut("Tab").is_err());
        assert!(parse_shortcut("Alt+Shift").is_err());
        assert!(parse_shortcut("Alt+A+B").is_err());
    }

    #[test]
    fn normalizes_views_layers_and_opacity() {
        assert_eq!(normalize_view("week-compact"), "week-compact");
        assert_eq!(normalize_view("week-board"), "week-board");
        assert_eq!(normalize_view("month-board"), "month-board");
        assert_eq!(normalize_view("focus"), "today");
        assert_eq!(normalize_view("capsule"), "capsule");
        assert_eq!(normalize_view("unknown"), "today");
        assert_eq!(normalize_expanded_view("week-compact"), "week-compact");
        assert_eq!(normalize_expanded_view("week-board"), "week-board");
        assert_eq!(normalize_expanded_view("month-board"), "month-board");
        assert_eq!(normalize_expanded_view("month-compact"), "month-compact");
        assert!(is_wide_board_view("week-board"));
        assert!(is_wide_board_view("month-board"));
        assert!(!is_wide_board_view("week-compact"));
        assert!(!is_wide_board_view("today"));
        assert_eq!(normalize_expanded_view("focus"), "today");
        assert_eq!(normalize_expanded_view("capsule"), "today");
        assert_eq!(normalize_layer("desktop"), "desktop");
        assert_eq!(normalize_layer("weird"), "top");
        assert_eq!(normalize_theme("dark"), "dark");
        assert_eq!(normalize_theme("light"), "light");
        assert_eq!(normalize_theme("follow_main"), "follow_main");
        assert_eq!(normalize_theme("unknown"), "light");
        assert_eq!(resolve_effective_floating_theme("follow_main", true), "dark");
        assert_eq!(resolve_effective_floating_theme("follow_main", false), "light");
        assert_eq!(resolve_effective_floating_theme("dark", false), "dark");
        assert_eq!(resolve_effective_floating_theme("light", true), "light");
        assert_eq!(acrylic_tint_and_alpha(16, "light"), (248, 251, 255, 41));
        assert_eq!(acrylic_tint_and_alpha(16, "dark"), (22, 22, 24, 104));
        assert_eq!(acrylic_tint_and_alpha(75, "dark"), (22, 22, 24, 220));
        assert_eq!(acrylic_tint_and_alpha(0, "dark"), (22, 22, 24, 72));
        assert_eq!(clamp_opacity(-5), 0);
        assert_eq!(clamp_opacity(28), 28);
        assert_eq!(clamp_opacity(100), 75);
        assert_eq!(clamp_height_for_view("today", 200.0), 340.0);
        assert_eq!(clamp_height_for_view("today", 620.0), 620.0);
        assert_eq!(clamp_height_for_view("today", 1200.0), 900.0);
        assert_eq!(clamp_height_for_view("week-compact", 300.0), 400.0);
        assert_eq!(clamp_height_for_view("week-board", 300.0), 380.0);
        assert_eq!(clamp_width_for_view("week-board", 400.0), 560.0);
        assert_eq!(clamp_width_for_view("week-board", 840.0), 840.0);
        assert_eq!(clamp_width_for_view("week-board", 2000.0), 1280.0);
        assert_eq!(clamp_height_for_view("month-compact", 350.0), 440.0);
        assert_eq!(clamp_width_for_view("month-board", 300.0), 500.0);
        assert_eq!(clamp_width_for_view("month-board", 880.0), 880.0);
        assert_eq!(clamp_width_for_view("month-board", 2000.0), 1280.0);
    }

    #[test]
    fn resizing_views_links_compact_and_expanded_groups_independently() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut db = crate::database::Database::open(dir.path().join("shared.sqlite3")).expect("test db");

        // Unified defaults keep all compact views identical and all expanded boards identical.
        for view in ["today", "week-compact", "month-compact"] {
            assert_eq!(read_saved_width_from_db(&db, view), COMPACT_WIDTH);
            assert_eq!(read_saved_height_from_db(&db, view), SHARED_DEFAULT_COMPACT_HEIGHT);
        }
        for view in ["week-board", "month-board"] {
            assert_eq!(read_saved_width_from_db(&db, view), SHARED_DEFAULT_BOARD_WIDTH);
            assert_eq!(read_saved_height_from_db(&db, view), SHARED_DEFAULT_BOARD_HEIGHT);
        }

        // Resizing Today vertically maps height across compact views only; expanded boards stay independent.
        persist_resized_size_in_db(&mut db, "today", ResizeEdges::parse("bottom"), COMPACT_WIDTH, 680.0);
        for view in ["today", "week-compact", "month-compact"] {
            assert_eq!(read_saved_height_from_db(&db, view), 680.0, "compact height must map to {view}");
        }
        for view in ["week-board", "month-board"] {
            assert_eq!(
                read_saved_height_from_db(&db, view),
                SHARED_DEFAULT_BOARD_HEIGHT,
                "compact resize must not alter expanded {view}"
            );
        }

        // Resizing Week Board (corner) maps both width and height to Month Board only; compact views stay untouched.
        persist_resized_size_in_db(&mut db, "week-board", ResizeEdges::parse("bottom-right"), 920.0, 740.0);
        for view in ["week-board", "month-board"] {
            assert_eq!(read_saved_width_from_db(&db, view), 920.0, "board width must map to {view}");
            assert_eq!(read_saved_height_from_db(&db, view), 740.0, "board height must map to {view}");
        }
        for view in ["today", "week-compact", "month-compact"] {
            assert_eq!(read_saved_height_from_db(&db, view), 680.0, "board resize must not alter compact {view}");
        }

        // Resizing Today below month-compact minimum clamps target compact views safely without losing raw height,
        // and horizontal-only board resize preserves both board height and compact height untouched.
        persist_resized_size_in_db(&mut db, "today", ResizeEdges::parse("bottom"), COMPACT_WIDTH, 360.0);
        assert_eq!(read_saved_height_from_db(&db, "today"), 360.0);
        assert_eq!(read_saved_height_from_db(&db, "week-compact"), 400.0);
        assert_eq!(read_saved_height_from_db(&db, "month-compact"), 440.0);
        assert_eq!(read_saved_height_from_db(&db, "week-board"), 740.0);
        assert_eq!(read_saved_height_from_db(&db, "month-board"), 740.0);

        persist_resized_size_in_db(&mut db, "month-board", ResizeEdges::parse("right"), 840.0, 740.0);
        assert_eq!(read_saved_width_from_db(&db, "week-board"), 840.0);
        assert_eq!(read_saved_height_from_db(&db, "week-board"), 740.0);
        assert_eq!(read_saved_height_from_db(&db, "today"), 360.0);

        // Legacy per-view settings seed each group independently on first view switch.
        let mut legacy_db =
            crate::database::Database::open(dir.path().join("legacy.sqlite3")).expect("legacy test db");
        legacy_db.set_ui_setting(KEY_HEIGHT_TODAY, "640").unwrap();
        legacy_db.set_ui_setting(KEY_HEIGHT_WEEK_COMPACT, "520").unwrap();
        legacy_db.set_ui_setting(KEY_HEIGHT_WEEK_BOARD, "700").unwrap();
        legacy_db.set_ui_setting(KEY_HEIGHT_MONTH_BOARD, "500").unwrap();
        legacy_db.set_ui_setting(KEY_WIDTH_WEEK_BOARD, "880").unwrap();
        legacy_db.set_ui_setting(KEY_WIDTH_MONTH_BOARD, "668").unwrap();
        seed_shared_size_from_view_in_db(&mut legacy_db, "today");
        assert_eq!(read_saved_height_from_db(&legacy_db, "week-compact"), 640.0);
        assert_eq!(read_saved_height_from_db(&legacy_db, "month-compact"), 640.0);
        assert_eq!(read_saved_height_from_db(&legacy_db, "week-board"), 700.0);
        seed_shared_size_from_view_in_db(&mut legacy_db, "week-board");
        assert_eq!(read_saved_width_from_db(&legacy_db, "month-board"), 880.0);
        assert_eq!(read_saved_height_from_db(&legacy_db, "month-board"), 700.0);
        assert_eq!(read_saved_height_from_db(&legacy_db, "today"), 640.0);

        // Fallback legacy seeding stays strictly inside its own group (compact vs expanded).
        let mut fallback_db =
            crate::database::Database::open(dir.path().join("legacy-fallback.sqlite3")).expect("fallback test db");
        fallback_db.set_ui_setting(KEY_HEIGHT_WEEK_COMPACT, "620").unwrap();
        fallback_db.set_ui_setting(KEY_HEIGHT_MONTH_COMPACT, "700").unwrap();
        assert_eq!(read_saved_height_from_db(&fallback_db, "today"), 620.0);
        assert_eq!(read_saved_height_from_db(&fallback_db, "week-board"), SHARED_DEFAULT_BOARD_HEIGHT);
        seed_shared_size_from_view_in_db(&mut fallback_db, "today");
        assert_eq!(read_saved_height_from_db(&fallback_db, "month-compact"), 620.0);
        assert_eq!(read_saved_height_from_db(&fallback_db, "month-board"), SHARED_DEFAULT_BOARD_HEIGHT);
    }

    #[test]
    fn fixed_panel_sizes_are_temporary_and_independent_of_saved_heights() {
        let runtime = FloatingRuntime::new();
        for view in ["today", "week-compact", "month-compact", "capsule"] {
            assert_eq!(width_bounds_for_view(view), (364.0, 364.0, 364.0));
            assert_eq!(width_key_for_view(view), None);
        }
        assert_eq!(width_key_for_view("week-board"), Some(KEY_WIDTH_WEEK_BOARD));
        assert_eq!(width_key_for_view("month-board"), Some(KEY_WIDTH_MONTH_BOARD));
        let view = "capsule";
        let closed = (364.0, 46.0);
        let open = (364.0, 152.0);
        assert_eq!(height_key_for_view(view), None);
        assert_eq!(fixed_view_size(view, runtime.panel_open(view)), Some(closed));
        runtime.panel_flag(view).unwrap().store(true, Ordering::SeqCst);
        assert_eq!(fixed_view_size(view, runtime.panel_open(view)), Some(open));
        assert!(runtime.close_panel(view));
        assert!(!runtime.close_panel(view));
        assert_eq!(fixed_view_size(view, runtime.panel_open(view)), Some(closed));
        for view in ["today", "week-compact", "week-board", "month-compact", "month-board"] {
            assert!(runtime.panel_flag(view).is_none());
            assert!(fixed_view_size(view, true).is_none());
            assert!(height_key_for_view(view).is_some());
        }
    }

    #[test]
    fn notes_wing_expands_only_compact_views_and_follows_opposite_side_of_anchor() {
        for view in ["today", "week-compact", "month-compact"] {
            assert!(is_compact_notes_host_view(view));
            assert_eq!(notes_wing_width_for_view(view, false), COMPACT_WIDTH);
            assert_eq!(notes_wing_width_for_view(view, true), COMPACT_WIDTH + NOTES_WING_WIDTH);
        }
        for view in ["week-board", "month-board", "capsule"] {
            assert!(!is_compact_notes_host_view(view));
            assert_eq!(notes_wing_width_for_view(view, true), COMPACT_WIDTH);
        }
        assert_eq!(resolve_notes_wing_side(ViewHorizontalAnchor::Right), "left");
        assert_eq!(resolve_notes_wing_side(ViewHorizontalAnchor::Left), "right");

        // Right-anchored (left-expanding) shifts x -> needs freeze bridge covering stationary schedule pane
        let right_closed = (1556, 120, 364, 600);
        let right_open = (1216, 120, 704, 600);
        assert!(should_bridge_notes_wing_resize(right_closed.0, right_open.0));
        assert!(should_bridge_notes_wing_resize(right_open.0, right_closed.0));
        assert_eq!(compute_notes_wing_bridge_rect(true, right_closed, right_open), right_closed);
        assert_eq!(compute_notes_wing_bridge_rect(false, right_open, right_closed), right_closed);

        // Left-anchored (right-expanding) keeps x stationary -> zero bridge needed
        let left_closed = (0, 120, 364, 600);
        let left_open = (0, 120, 704, 600);
        assert!(!should_bridge_notes_wing_resize(left_closed.0, left_open.0));
        assert!(!should_bridge_notes_wing_resize(left_open.0, left_closed.0));

        // Glide interpolation preserves stationary edge on both anchors
        let right_mid = interpolate_notes_glide_rect(right_closed, right_open, 0.5);
        assert_eq!(right_mid.0 + right_mid.2, right_closed.0 + right_closed.2);
        assert_eq!(right_mid.2, 534);
        let left_mid = interpolate_notes_glide_rect(left_closed, left_open, 0.5);
        assert_eq!(left_mid.0, left_closed.0);
        assert_eq!(left_mid.2, 534);
        assert_eq!(ease_out_cubic(0.0), 0.0);
        assert_eq!(ease_out_cubic(1.0), 1.0);
        assert!(ease_out_cubic(0.5) > 0.85);

        // macOS vibrancy/layer local clip rect glides between main pane only and full width
        assert_eq!(compute_notes_clip_rect_local("left", 364.0, 704.0, 540.0, 0.0), (340.0, 0.0, 704.0, 540.0));
        assert_eq!(compute_notes_clip_rect_local("left", 364.0, 704.0, 540.0, 0.5), (170.0, 0.0, 704.0, 540.0));
        assert_eq!(compute_notes_clip_rect_local("left", 364.0, 704.0, 540.0, 1.0), (0.0, 0.0, 704.0, 540.0));
        assert_eq!(compute_notes_clip_rect_local("right", 364.0, 704.0, 540.0, 0.0), (0.0, 0.0, 364.0, 540.0));
        assert_eq!(compute_notes_clip_rect_local("right", 364.0, 704.0, 540.0, 0.5), (0.0, 0.0, 534.0, 540.0));
        assert_eq!(compute_notes_clip_rect_local("right", 364.0, 704.0, 540.0, 1.0), (0.0, 0.0, 704.0, 540.0));

        // Mask layer extends docked edge so docked corners stay square while free gliding corners stay rounded
        assert_eq!(compute_notes_mask_layer_rect((170.0, 0.0, 704.0, 540.0), 8.0, "right"), (170.0, 0.0, 712.0, 540.0));
        assert_eq!(compute_notes_mask_layer_rect((0.0, 0.0, 534.0, 540.0), 8.0, "left"), (-8.0, 0.0, 534.0, 540.0));
        assert_eq!(compute_notes_mask_layer_rect((170.0, 0.0, 704.0, 540.0), 8.0, "none"), (170.0, 0.0, 704.0, 540.0));
    }

    #[test]
    fn startup_visibility_follows_launch_on_start_only() {
        assert!(!should_show_floating_on_startup(false));
        assert!(should_show_floating_on_startup(true));
    }

    #[test]
    fn floating_visibility_and_launch_on_start_default_to_true() {
        assert!(DEFAULT_FLOATING_VISIBLE);
        assert!(DEFAULT_LAUNCH_ON_START);
        assert!(parse_bool_setting(None, DEFAULT_FLOATING_VISIBLE));
        assert!(parse_bool_setting(Some("true"), DEFAULT_FLOATING_VISIBLE));
        assert!(!parse_bool_setting(Some("false"), DEFAULT_FLOATING_VISIBLE));
        assert!(parse_bool_setting(None, DEFAULT_LAUNCH_ON_START));
        assert!(parse_bool_setting(Some("true"), DEFAULT_LAUNCH_ON_START));
        assert!(!parse_bool_setting(Some("false"), DEFAULT_LAUNCH_ON_START));
    }

    #[test]
    fn detects_left_right_top_outer_edge_snap_and_skips_inner_monitor_seam() {
        // Single monitor 0..1920 x 0..1080, window 332x480, threshold 24
        let work = (0, 0, 1920, 1080);
        let all = (true, true, true, true);
        assert_eq!(detect_snap_edge(12, 200, 332, 480, work, all, 24), "left");
        assert_eq!(detect_snap_edge(-40, 200, 332, 480, work, all, 24), "left");
        assert_eq!(detect_snap_edge(1580, 200, 332, 480, work, all, 24), "right");
        assert_eq!(detect_snap_edge(1620, 200, 332, 480, work, all, 24), "right");
        assert_eq!(detect_snap_edge(400, 14, 332, 480, work, all, 24), "top");
        assert_eq!(detect_snap_edge(400, -10, 332, 480, work, all, 24), "top");
        assert_eq!(detect_snap_edge(400, 590, 332, 480, work, all, 24), "bottom");
        assert_eq!(detect_snap_edge(400, 620, 332, 480, work, all, 24), "bottom");
        assert_eq!(detect_snap_edge(400, 200, 332, 480, work, all, 24), "none");

        // Corners pick closer edge
        assert_eq!(detect_snap_edge(8, 20, 332, 480, work, all, 24), "left");
        assert_eq!(detect_snap_edge(20, 8, 332, 480, work, all, 24), "top");
        assert_eq!(detect_snap_edge(20, 592, 332, 480, work, all, 24), "bottom");

        // Dual monitor left screen (right side has a neighbor monitor -> can_snap_right = false)
        assert_eq!(detect_snap_edge(1580, 200, 332, 480, work, (true, false, true, true), 24), "none");
        assert_eq!(detect_snap_edge(10, 200, 332, 480, work, (true, false, true, true), 24), "left");
        assert_eq!(detect_snap_edge(500, 10, 332, 480, work, (true, false, true, true), 24), "top");
        assert_eq!(detect_snap_edge(500, 590, 332, 480, work, (true, false, true, true), 24), "bottom");

        // Dual monitor right screen (left side has a neighbor monitor -> can_snap_left = false)
        let work_r = (1920, 0, 3840, 1080);
        assert_eq!(detect_snap_edge(1928, 200, 332, 480, work_r, (false, true, true, true), 24), "none");
        assert_eq!(detect_snap_edge(3500, 200, 332, 480, work_r, (false, true, true, true), 24), "right");

        // Top/bottom neighbor monitors block inner horizontal seams
        assert_eq!(detect_snap_edge(400, 10, 332, 480, work, (true, true, false, true), 24), "none");
        assert_eq!(detect_snap_edge(400, 590, 332, 480, work, (true, true, true, false), 24), "none");
    }

    #[test]
    fn computes_docked_expanded_and_collapsed_coordinates() {
        let work = (0, 0, 1920, 1040);
        assert_eq!(docked_expanded_pos("left", 10, 120, 332, 480, work), Some((0, 120)));
        assert_eq!(docked_expanded_pos("right", 1600, 120, 332, 480, work), Some((1588, 120)));
        assert_eq!(docked_expanded_pos("top", 400, 18, 332, 480, work), Some((400, 0)));
        assert_eq!(docked_expanded_pos("top", 1800, 18, 332, 480, work), Some((1584, 0)));
        assert_eq!(docked_expanded_pos("bottom", 400, 550, 332, 480, work), Some((400, 560)));
        assert_eq!(docked_expanded_pos("bottom", 1800, 550, 332, 480, work), Some((1584, 560)));
        assert_eq!(docked_expanded_pos("none", 400, 120, 332, 480, work), None);

        // Collapsed shrinks to a sculpted 10px edge fin centered along the expanded panel
        let v_tab = dock_tab_size_px("right", 1.0);
        let h_tab = dock_tab_size_px("top", 1.0);
        let b_tab = dock_tab_size_px("bottom", 1.0);
        assert_eq!(v_tab, (10, 108));
        assert_eq!(h_tab, (132, 10));
        assert_eq!(b_tab, (132, 10));
        // Expanded 332x480 at y=120..600 -> centered 108px fin starts at 120 + (480 - 108)/2 = 306
        assert_eq!(
            docked_collapsed_rect("left", (0, 120, 332, 600), work, v_tab),
            Some((0, 306, 10, 108))
        );
        assert_eq!(
            docked_collapsed_rect("right", (1588, 120, 1920, 600), work, v_tab),
            Some((1910, 306, 10, 108))
        );
        // Expanded 332x480 at x=400..732 -> centered 132px fin starts at 400 + (332 - 132)/2 = 500
        assert_eq!(
            docked_collapsed_rect("top", (400, 0, 732, 480), work, h_tab),
            Some((500, 0, 132, 10))
        );
        assert_eq!(
            docked_collapsed_rect("bottom", (400, 560, 732, 1040), work, b_tab),
            Some((500, 1030, 132, 10))
        );
        assert_eq!(
            docked_collapsed_rect("none", (400, 120, 732, 600), work, v_tab),
            None
        );

        // Capsule mode uses the same 10px sculpted edge thickness with its 46px side height and 132px top/bottom width
        let cap_side = dock_tab_size_for_view_px("right", "capsule", 1.0);
        let cap_top = dock_tab_size_for_view_px("top", "capsule", 1.0);
        let cap_bottom = dock_tab_size_for_view_px("bottom", "capsule", 1.0);
        assert_eq!(cap_side, (10, 46));
        assert_eq!(cap_top, (132, 10));
        assert_eq!(cap_bottom, (132, 10));
        assert_eq!(dock_tab_size_for_view_px("left", "capsule", 1.5), (15, 69));
        assert_eq!(dock_tab_size_for_view_px("top", "capsule", 1.5), (198, 15));
        assert_eq!(dock_tab_size_for_view_px("bottom", "capsule", 1.5), (198, 15));
        assert_eq!(dock_tab_size_for_view_px("right", "today", 1.0), (10, 108));
        assert_eq!(dock_tab_size_for_view_px("right", "today", 1.5), (15, 162));
        // Expanded capsule 364x46 at y=240..286 -> centered 46px fin stays at exact y=240
        assert_eq!(
            docked_collapsed_rect("left", (0, 240, 364, 286), work, cap_side),
            Some((0, 240, 10, 46))
        );
        assert_eq!(
            docked_collapsed_rect("right", (1556, 240, 1920, 286), work, cap_side),
            Some((1910, 240, 10, 46))
        );
        // Expanded capsule 364x46 at x=400..764 -> centered 132px horizontal fin starts at 516
        assert_eq!(
            docked_collapsed_rect("top", (400, 0, 764, 46), work, cap_top),
            Some((516, 0, 132, 10))
        );
        assert_eq!(
            docked_collapsed_rect("bottom", (400, 994, 764, 1040), work, cap_bottom),
            Some((516, 1030, 132, 10))
        );

        // Undock steps clear of the 24px snap zone without altering Y/X axis
        assert_eq!(undocked_pos("left", 0, 120, 332, 480, work, 32), Some((32, 120)));
        assert_eq!(undocked_pos("right", 1588, 120, 332, 480, work, 32), Some((1556, 120)));
        assert_eq!(undocked_pos("top", 400, 0, 332, 480, work, 32), Some((400, 32)));
        assert_eq!(undocked_pos("bottom", 400, 560, 332, 480, work, 32), Some((400, 528)));
        assert_eq!(undocked_pos("none", 400, 120, 332, 480, work, 32), None);
    }

    #[test]
    fn auto_hide_applies_to_both_layers_when_enabled_and_docked() {
        assert!(should_auto_hide_dock(true, "left", "top"));
        assert!(should_auto_hide_dock(true, "right", "top"));
        assert!(should_auto_hide_dock(true, "top", "top"));
        assert!(should_auto_hide_dock(true, "bottom", "top"));
        assert!(should_auto_hide_dock(true, "left", "desktop"));
        assert!(should_auto_hide_dock(true, "right", "desktop"));
        assert!(should_auto_hide_dock(true, "top", "desktop"));
        assert!(should_auto_hide_dock(true, "bottom", "desktop"));
        assert!(!should_auto_hide_dock(false, "right", "top"));
        assert!(!should_auto_hide_dock(false, "top", "desktop"));
        assert!(!should_auto_hide_dock(false, "bottom", "desktop"));
        assert!(!should_auto_hide_dock(true, "none", "top"));
        assert!(!should_auto_hide_dock(true, "none", "desktop"));
    }

    #[test]
    fn quick_capture_hotkey_toggles_dock_or_window_visibility() {
        // Hidden floating window always opens quick capture regardless of dock state.
        assert_eq!(
            resolve_quick_capture_hotkey_action(false, false, false),
            QuickCaptureHotkeyAction::OpenQuickCapture
        );
        assert_eq!(
            resolve_quick_capture_hotkey_action(false, true, false),
            QuickCaptureHotkeyAction::OpenQuickCapture
        );
        assert_eq!(
            resolve_quick_capture_hotkey_action(false, true, true),
            QuickCaptureHotkeyAction::OpenQuickCapture
        );

        // Edge-docked floating window expands when collapsed and retracts when expanded.
        assert_eq!(
            resolve_quick_capture_hotkey_action(
                true,
                should_auto_hide_dock(true, "right", "top"),
                true,
            ),
            QuickCaptureHotkeyAction::OpenQuickCapture
        );
        assert_eq!(
            resolve_quick_capture_hotkey_action(
                true,
                should_auto_hide_dock(true, "right", "top"),
                false,
            ),
            QuickCaptureHotkeyAction::CollapseDock
        );
        assert_eq!(
            resolve_quick_capture_hotkey_action(
                true,
                should_auto_hide_dock(true, "left", "desktop"),
                false,
            ),
            QuickCaptureHotkeyAction::CollapseDock
        );

        // Free-floating (not docked to an edge) toggles visibility directly.
        assert_eq!(
            resolve_quick_capture_hotkey_action(
                true,
                should_auto_hide_dock(true, "none", "top"),
                false,
            ),
            QuickCaptureHotkeyAction::HideWindow
        );
        assert_eq!(
            resolve_quick_capture_hotkey_action(
                true,
                should_auto_hide_dock(false, "right", "top"),
                false,
            ),
            QuickCaptureHotkeyAction::HideWindow
        );
        assert_eq!(
            resolve_quick_capture_hotkey_action(
                true,
                should_auto_hide_dock(false, "none", "desktop"),
                true,
            ),
            QuickCaptureHotkeyAction::HideWindow
        );
    }

    #[test]
    fn dock_hover_trigger_and_expanded_safe_zone_work_accurately() {
        let work = (0, 0, 1920, 1040);
        let v_tab = (10, 108);
        let h_tab = (132, 10);

        // Collapsed on right: sculpted fin 1910..1920, y = 306..414
        // Hovering above/below or over an adjacent scrollbar (x=1904) must NOT trigger expand!
        let collapsed_right = (1910, 306, 1920, 414);
        assert!(cursor_in_dock_trigger("right", 1919, 360, collapsed_right, work, v_tab));
        assert!(cursor_in_dock_trigger("right", 1910, 306, collapsed_right, work, v_tab));
        assert!(!cursor_in_dock_trigger("right", 1904, 360, collapsed_right, work, v_tab));
        assert!(!cursor_in_dock_trigger("right", 1919, 150, collapsed_right, work, v_tab));
        assert!(!cursor_in_dock_trigger("right", 1919, 520, collapsed_right, work, v_tab));

        // Collapsed on left: sculpted fin 0..10, y = 306..414
        let collapsed_left = (0, 306, 10, 414);
        assert!(cursor_in_dock_trigger("left", 0, 360, collapsed_left, work, v_tab));
        assert!(cursor_in_dock_trigger("left", 10, 414, collapsed_left, work, v_tab));
        assert!(!cursor_in_dock_trigger("left", 18, 360, collapsed_left, work, v_tab));
        assert!(!cursor_in_dock_trigger("left", 4, 120, collapsed_left, work, v_tab));

        // Even if Windows transiently resizes/moves a collapsed window on wake,
        // the trigger band stays strictly bounded to the slim fin thickness.
        let displaced_left = (0, 306, 332, 414);
        assert!(cursor_in_dock_trigger("left", 8, 360, displaced_left, work, v_tab));
        assert!(!cursor_in_dock_trigger("left", 24, 360, displaced_left, work, v_tab));
        assert!(!cursor_in_dock_trigger("left", 200, 360, displaced_left, work, v_tab));
        let displaced_right = (1588, 306, 1920, 414);
        assert!(cursor_in_dock_trigger("right", 1912, 360, displaced_right, work, v_tab));
        assert!(!cursor_in_dock_trigger("right", 1896, 360, displaced_right, work, v_tab));
        assert!(!cursor_in_dock_trigger("right", 1700, 360, displaced_right, work, v_tab));
        let displaced_top = (500, 0, 632, 480);
        assert!(cursor_in_dock_trigger("top", 560, 8, displaced_top, work, h_tab));
        assert!(!cursor_in_dock_trigger("top", 560, 24, displaced_top, work, h_tab));
        assert!(!cursor_in_dock_trigger("top", 560, 200, displaced_top, work, h_tab));

        // Collapsed on top: sculpted fin x = 500..632, y = 0..10
        let collapsed_top = (500, 0, 632, 10);
        assert!(cursor_in_dock_trigger("top", 560, 0, collapsed_top, work, h_tab));
        assert!(cursor_in_dock_trigger("top", 500, 10, collapsed_top, work, h_tab));
        assert!(!cursor_in_dock_trigger("top", 560, 18, collapsed_top, work, h_tab));
        assert!(!cursor_in_dock_trigger("top", 320, 4, collapsed_top, work, h_tab));

        // Expanded safe zone with 10px padding
        let expanded_right = (1588, 100, 1920, 580);
        assert!(cursor_in_expanded_safe_zone(1580, 200, expanded_right, 10));
        assert!(!cursor_in_expanded_safe_zone(1560, 200, expanded_right, 10));
    }

    #[test]
    fn collapsed_dock_reposition_detects_os_clamped_windows_and_ignores_minor_rounding() {
        let work = (0, 0, 1920, 1040);
        let v_tab = (10, 108);
        let h_tab = (132, 10);

        // Properly collapsed side/top fins need no realignment (even with <=4px DPI rounding jitter)
        assert_eq!(collapsed_dock_reposition_target("left", (0, 306, 10, 414), work, v_tab), None);
        assert_eq!(collapsed_dock_reposition_target("left", (2, 306, 12, 414), work, v_tab), None);
        assert_eq!(collapsed_dock_reposition_target("right", (1910, 306, 1920, 414), work, v_tab), None);
        assert_eq!(collapsed_dock_reposition_target("top", (500, 0, 632, 10), work, h_tab), None);

        // Windows clamping or expanding a collapsed fin back to full size snaps straight back
        assert_eq!(
            collapsed_dock_reposition_target("left", (0, 120, 332, 600), work, v_tab),
            Some((0, 306, 10, 108))
        );
        assert_eq!(
            collapsed_dock_reposition_target("right", (1588, 120, 1920, 600), work, v_tab),
            Some((1910, 306, 10, 108))
        );
        assert_eq!(
            collapsed_dock_reposition_target("top", (400, 0, 732, 480), work, h_tab),
            Some((500, 0, 132, 10))
        );
        assert_eq!(collapsed_dock_reposition_target("none", (0, 120, 332, 600), work, v_tab), None);
    }

    #[test]
    fn outer_dock_monitor_resolution_walks_past_inner_seams() {
        // Dual monitors matching a HiDPI laptop on the left + 1080p primary on the right.
        let left_mon = ((-2240, 0, 0, 1400), (-2240, 0, 0, 1400));
        let right_mon = ((0, 0, 1920, 1080), (0, 0, 1920, 1032));
        let dual = [left_mon, right_mon];

        // Even when Windows drops a right-docked collapsed window onto the left monitor or
        // right across the inner seam (-15..483), resolution must target the outer right edge.
        assert_eq!(
            select_outer_dock_work_rect("right", (-498, 34, 0, 1324), &dual),
            Some(right_mon.1)
        );
        assert_eq!(
            select_outer_dock_work_rect("right", (-15, 4, 483, 1294), &dual),
            Some(right_mon.1)
        );
        assert_eq!(
            select_outer_dock_work_rect("right", (2225, 34, 2723, 1324), &dual),
            Some(right_mon.1)
        );

        // Left-docked must walk past the seam to the leftmost monitor.
        assert_eq!(
            select_outer_dock_work_rect("left", (0, 120, 332, 600), &dual),
            Some(left_mon.1)
        );

        // Top-docked has no monitor above either display, so each stays on its own display.
        assert_eq!(
            select_outer_dock_work_rect("top", (400, 0, 732, 480), &dual),
            Some(right_mon.1)
        );
        assert_eq!(
            select_outer_dock_work_rect("top", (-1200, 0, -868, 480), &dual),
            Some(left_mon.1)
        );

        // Three monitors in a row: right-docked walks all the way to the rightmost screen.
        let far_right = ((1920, 0, 3840, 1080), (1920, 0, 3840, 1040));
        let triple = [left_mon, right_mon, far_right];
        assert_eq!(
            select_outer_dock_work_rect("right", (-400, 100, -68, 580), &triple),
            Some(far_right.1)
        );
    }

    #[test]
    fn synchronous_collapsed_windowpos_guard_blocks_clamping_and_dpi_drift() {
        let single = [((0, 0, 1920, 1080), (0, 0, 1920, 1032))];
        let hidpi_single = [((0, 0, 2240, 1400), (0, 0, 2240, 1328))];
        let dual = [
            ((-2240, 0, 0, 1400), (-2240, 0, 0, 1400)),
            ((0, 0, 1920, 1080), (0, 0, 1920, 1032)),
        ];
        let v_tab_1x = (10, 108);
        let v_tab_15x = (15, 162);

        // Properly collapsed Z-order-only SetWindowPos is a no-op.
        assert_eq!(
            enforce_collapsed_window_pos("right", (1910, 300, 1920, 408), 0, 0, 0, 0, true, true, &single, v_tab_1x),
            None
        );

        // Windows trying to expand or move a collapsed right-docked fin is rewritten in-place.
        assert_eq!(
            enforce_collapsed_window_pos("right", (1910, 300, 1920, 408), 1588, 120, 332, 480, false, false, &single, v_tab_1x),
            Some(CollapsedPosDecision { x: 1910, y: 306, cx: 10, cy: 108, clear_nomove: false, clear_nosize: false })
        );

        // WM_DPICHANGED suggested rect on 150% display snaps directly to scaled sculpted fin on outer edge.
        assert_eq!(
            enforce_collapsed_window_pos("right", (1910, 300, 1920, 408), 1742, 300, 498, 720, false, false, &hidpi_single, v_tab_15x),
            Some(CollapsedPosDecision { x: 2225, y: 579, cx: 15, cy: 162, clear_nomove: false, clear_nosize: false })
        );

        // Resize-only (SWP_NOMOVE set) DPI growth on left edge clears SWP_NOMOVE so fin stays flush at left edge.
        assert_eq!(
            enforce_collapsed_window_pos("left", (0, 300, 10, 408), 0, 0, 498, 720, true, false, &hidpi_single, v_tab_15x),
            Some(CollapsedPosDecision { x: 0, y: 579, cx: 15, cy: 162, clear_nomove: true, clear_nosize: false })
        );

        // Dual-monitor inner-seam clamp on left monitor redirects straight to outer right monitor.
        assert_eq!(
            enforce_collapsed_window_pos("right", (-498, 300, 0, 780), -498, 300, 498, 480, false, false, &dual, v_tab_1x),
            Some(CollapsedPosDecision { x: 1910, y: 486, cx: 10, cy: 108, clear_nomove: false, clear_nosize: false })
        );

        // Minimized sentinel and zero-size rects are ignored safely.
        assert_eq!(
            enforce_collapsed_window_pos("right", (-32000, -32000, -31668, -31140), -32000, -32000, 332, 860, false, false, &single, v_tab_1x),
            None
        );
        assert_eq!(
            enforce_collapsed_window_pos("right", (1910, 300, 1910, 300), 1588, 34, 0, 0, false, false, &single, v_tab_1x),
            None
        );
    }

    #[test]
    fn wake_cursor_guard_suppresses_spontaneous_expand_until_cursor_actually_moves() {
        let mut guard = WakeCursorGuard::PendingAnchor;
        // During cooldown: anchor cursor and keep suppressed
        assert!(should_suppress_expand_after_wake(&mut guard, (4, 240), true));
        assert_eq!(guard, WakeCursorGuard::Anchored(4, 240));
        // After cooldown with stationary cursor on edge: stay suppressed
        assert!(should_suppress_expand_after_wake(&mut guard, (4, 240), false));
        assert!(should_suppress_expand_after_wake(&mut guard, (5, 240), false));
        // Once cursor moves by >= 2px: clear guard and allow normal hover-expand
        assert!(!should_suppress_expand_after_wake(&mut guard, (6, 240), false));
        assert_eq!(guard, WakeCursorGuard::Inactive);
        assert!(!should_suppress_expand_after_wake(&mut guard, (6, 240), false));

        // Verify dock_watch_step honors expand_suppressed and resets hover_ms
        let mut timers = DockWatchTimers { hover_ms: 45, leave_ms: 0 };
        let (act, reason) = dock_watch_step(
            DockWatchInput {
                animating: false,
                collapsed: true,
                held: false,
                in_grace: false,
                in_safe_zone: false,
                in_trigger: true,
                expand_suppressed: true,
            },
            &mut timers,
            DOCK_WATCH_TICK_MS,
            DOCK_LEAVE_COLLAPSE_MS,
        );
        assert_eq!(act, DockWatchAction::None);
        assert_eq!(reason, "collapsed-wake-suppressed");
        assert_eq!(timers.hover_ms, 0);
    }

    #[test]
    fn dock_watcher_pauses_while_animating_and_collapses_after_leave() {
        let mut timers = DockWatchTimers::default();

        // While animating collapse, mid-slide trigger hits must NOT bounce back to Expand
        let (act, reason) = dock_watch_step(
            DockWatchInput {
                animating: true,
                collapsed: true,
                held: false,
                in_grace: false,
                in_safe_zone: false,
                in_trigger: true,
                expand_suppressed: false,
            },
            &mut timers,
            DOCK_WATCH_TICK_MS,
            DOCK_LEAVE_COLLAPSE_MS,
        );
        assert_eq!(act, DockWatchAction::None);
        assert_eq!(reason, "animating");
        assert_eq!(timers.hover_ms, 0);

        // Once settled and cursor is outside safe zone, accumulate leave_ms until collapse fires
        let mut triggered = false;
        for _ in 0..12 {
            let (act, _) = dock_watch_step(
                DockWatchInput {
                    animating: false,
                    collapsed: false,
                    held: false,
                    in_grace: false,
                    in_safe_zone: false,
                    in_trigger: false,
                    expand_suppressed: false,
                },
                &mut timers,
                DOCK_WATCH_TICK_MS,
                DOCK_LEAVE_COLLAPSE_MS,
            );
            if act == DockWatchAction::Collapse {
                triggered = true;
                break;
            }
        }
        assert!(triggered);
    }

    #[test]
    fn dock_watcher_expands_at_90ms_across_entire_slim_edge() {
        let mut timers = DockWatchTimers::default();
        let hover_input = DockWatchInput {
            animating: false,
            collapsed: true,
            held: false,
            in_grace: false,
            in_safe_zone: false,
            in_trigger: true,
            expand_suppressed: false,
        };

        // 1st tick (45ms < 90ms): still waiting
        let (act, reason) = dock_watch_step(
            hover_input,
            &mut timers,
            DOCK_WATCH_TICK_MS,
            DOCK_LEAVE_COLLAPSE_MS,
        );
        assert_eq!(act, DockWatchAction::None);
        assert_eq!(reason, "hovering-edge");
        assert_eq!(timers.hover_ms, 45);

        // 2nd tick reaches 90ms and expands promptly
        let (act, reason) = dock_watch_step(
            hover_input,
            &mut timers,
            DOCK_WATCH_TICK_MS,
            DOCK_LEAVE_COLLAPSE_MS,
        );
        assert_eq!(act, DockWatchAction::Expand);
        assert_eq!(reason, "hover-expand");
        assert_eq!(timers.hover_ms, 0);

        // With the drag button removed, the entire collapsed sculpted fin (including its top/left end) triggers expand
        let work = (0, 0, 1920, 1040);
        let right_strip = (1910, 306, 1920, 414);
        assert!(cursor_in_dock_trigger("right", 1916, 308, right_strip, work, (10, 108)));
        assert!(cursor_in_dock_trigger("right", 1916, 360, right_strip, work, (10, 108)));
        assert!(cursor_in_dock_trigger("right", 1916, 412, right_strip, work, (10, 108)));

        let left_strip = (0, 306, 10, 414);
        assert!(cursor_in_dock_trigger("left", 4, 308, left_strip, work, (10, 108)));
        assert!(cursor_in_dock_trigger("left", 4, 412, left_strip, work, (10, 108)));

        let top_strip = (500, 0, 632, 10);
        assert!(cursor_in_dock_trigger("top", 504, 4, top_strip, work, (132, 10)));
        assert!(cursor_in_dock_trigger("top", 628, 4, top_strip, work, (132, 10)));
    }

    #[test]
    fn sequenced_dock_hold_ignores_stale_out_of_order_ipc() {
        let rt = FloatingRuntime::new();
        assert!(update_dock_hold_sequenced(&rt, true, 1));
        assert!(rt.dock_hold.load(Ordering::Relaxed));

        assert!(update_dock_hold_sequenced(&rt, false, 2));
        assert!(!rt.dock_hold.load(Ordering::Relaxed));

        // Stale seq=1 arriving late must not re-lock dock_hold to true
        assert!(!update_dock_hold_sequenced(&rt, true, 1));
        assert!(!rt.dock_hold.load(Ordering::Relaxed));
    }

    fn simulate_view_switch(
        anchor: &mut Option<ViewResizeAnchor>,
        cur_rect: (i32, i32, i32, i32),
        next_w: i32,
        next_h: i32,
        work_rect: (i32, i32, i32, i32),
        edge_snap: bool,
        docked_edge: &str,
    ) -> (i32, i32, i32, i32) {
        let resolved = resolve_view_anchor(*anchor, cur_rect, work_rect, edge_snap, docked_edge);
        let (x, y) =
            compute_view_resize_pos(resolved, next_w, next_h, work_rect, edge_snap, docked_edge);
        *anchor = Some(resolved);
        (x, y, next_w, next_h)
    }

    #[test]
    fn capsule_quick_capture_restores_bottom_anchor_across_panel_toggles() {
        let work = (0, 0, 1920, 1040);
        for (edge, x) in [("left", 0), ("right", 1556), ("none", 1532)] {
            let mut anchor = None;
            let mut rect = (x, 970, 364, 46);
            for (open, expected) in [
                (true, (x, 884, 364, 152)),
                (false, (x, 970, 364, 46)),
            ] {
                let (w, h) = fixed_view_size("capsule", open).unwrap();
                rect = simulate_view_switch(&mut anchor, rect, w as i32, h as i32, work, true, edge);
                assert_eq!(rect, expected);
            }
        }
    }

    #[test]
    fn view_switch_keeps_right_side_position_when_docked_top_or_undocked() {
        let work = (0, 0, 1920, 1040);

        // Top-right docked ("top" edge): Today (364px) -> Month Board (668px) -> Today (364px)
        let mut anchor = None;
        let today_top_right = (1518, 0, 364, 480);
        let board = simulate_view_switch(&mut anchor, today_top_right, 668, 496, work, true, "top");
        assert_eq!(board, (1214, 0, 668, 496));
        let back_today = simulate_view_switch(&mut anchor, board, 364, 480, work, true, "top");
        assert_eq!(back_today, today_top_right);

        // Top-right corner clamped to work_right - 4: Today -> Month Board -> Today
        let mut anchor = None;
        let today_corner = (1552, 0, 364, 480);
        let board = simulate_view_switch(&mut anchor, today_corner, 668, 496, work, true, "top");
        assert_eq!(board, (1248, 0, 668, 496));
        let back_today = simulate_view_switch(&mut anchor, board, 364, 480, work, true, "top");
        assert_eq!(back_today, today_corner);

        // Right-docked ("right" edge): Today -> Month Board -> Today
        let mut anchor = None;
        let today_dock_r = (1556, 120, 364, 480);
        let board = simulate_view_switch(&mut anchor, today_dock_r, 668, 496, work, true, "right");
        assert_eq!(board, (1252, 120, 668, 496));
        let back_today = simulate_view_switch(&mut anchor, board, 364, 480, work, true, "right");
        assert_eq!(back_today, today_dock_r);

        // Undocked right side: Today -> Month Compact -> Month Board -> Capsule -> Today
        let mut anchor = None;
        let today_free_r = (1532, 80, 364, 480);
        let compact = simulate_view_switch(&mut anchor, today_free_r, 364, 540, work, true, "none");
        assert_eq!(compact, (1532, 80, 364, 540));
        let board = simulate_view_switch(&mut anchor, compact, 668, 496, work, true, "none");
        assert_eq!(board, (1228, 80, 668, 496));
        let capsule = simulate_view_switch(&mut anchor, board, 364, 46, work, true, "none");
        assert_eq!(capsule, (1532, 80, 364, 46));
        let back_today = simulate_view_switch(&mut anchor, capsule, 364, 480, work, true, "none");
        assert_eq!(back_today, today_free_r);
    }

    #[test]
    fn view_switch_keeps_left_side_position_without_drifting_right() {
        let work = (0, 0, 1920, 1040);

        // Undocked left side: Today (364px) -> Month Board (668px) -> Today (364px)
        let mut anchor = None;
        let today_free_l = (40, 120, 364, 480);
        let board = simulate_view_switch(&mut anchor, today_free_l, 668, 496, work, true, "none");
        assert_eq!(board, (40, 120, 668, 496));
        let back_today = simulate_view_switch(&mut anchor, board, 364, 480, work, true, "none");
        assert_eq!(back_today, today_free_l);

        // Top-left docked ("top" edge): Today -> Month Board -> Capsule -> Today
        let mut anchor = None;
        let today_top_l = (40, 0, 364, 480);
        let board = simulate_view_switch(&mut anchor, today_top_l, 668, 496, work, true, "top");
        assert_eq!(board, (40, 0, 668, 496));
        let capsule = simulate_view_switch(&mut anchor, board, 364, 46, work, true, "top");
        assert_eq!(capsule, (40, 0, 364, 46));
        let back_today = simulate_view_switch(&mut anchor, capsule, 364, 480, work, true, "top");
        assert_eq!(back_today, today_top_l);

        // Left-docked ("left" edge): Today -> Month Board -> Today
        let mut anchor = None;
        let today_dock_l = (0, 120, 364, 480);
        let board = simulate_view_switch(&mut anchor, today_dock_l, 668, 496, work, true, "left");
        assert_eq!(board, (0, 120, 668, 496));
        let back_today = simulate_view_switch(&mut anchor, board, 364, 480, work, true, "left");
        assert_eq!(back_today, today_dock_l);
    }

    #[test]
    fn view_switch_preserves_origin_when_crossing_center_or_clamping_edges() {
        // 1280px logical screen (e.g., 1920px at 150% DPI), work_mid = 640
        let work = (0, 0, 1280, 720);

        // Near-center right (center = 782 >= 640); expanding Month Board crosses center (630 < 640)
        // and clamping a wide board hits left edge, yet returning to Today restores exact x = 600.
        let mut anchor = None;
        let today_r = (600, 180, 364, 480);
        let board = simulate_view_switch(&mut anchor, today_r, 668, 496, work, false, "none");
        assert_eq!(board, (296, 180, 668, 496));
        let wide_board = simulate_view_switch(&mut anchor, board, 1000, 620, work, false, "none");
        assert_eq!(wide_board, (4, 96, 1000, 620)); // clamped horizontally to left & vertically above bottom
        let back_today = simulate_view_switch(&mut anchor, wide_board, 364, 480, work, false, "none");
        assert_eq!(back_today, today_r);

        // Near-center left (center = 532 < 640); expanding crosses center (684 >= 640) and hits right edge
        let mut anchor = None;
        let today_l = (350, 180, 364, 480);
        let board = simulate_view_switch(&mut anchor, today_l, 668, 496, work, false, "none");
        assert_eq!(board, (350, 180, 668, 496));
        let wide_board = simulate_view_switch(&mut anchor, board, 1000, 620, work, false, "none");
        assert_eq!(wide_board, (276, 96, 1000, 620));
        let back_today = simulate_view_switch(&mut anchor, wide_board, 364, 480, work, false, "none");
        assert_eq!(back_today, today_l);
    }

    #[test]
    fn taskbar_work_insets_prevent_top_and_side_taskbars_from_hiding_docked_panel() {
        let mon = (0, 0, 1920, 1080);

        // Standard bottom taskbar already reflected in rcWork stays unchanged.
        assert_eq!(
            apply_taskbar_work_insets(mon, (0, 0, 1920, 1032), &[(0, 1032, 1920, 1080)]),
            (0, 0, 1920, 1032)
        );

        // Top taskbar when rcWork.top was not inset (e.g., Win11 top-taskbar mod, secondary monitor,
        // or revealed auto-hide taskbar): work_top advances below the taskbar so top-docked fin is visible.
        let top_work = apply_taskbar_work_insets(mon, mon, &[(0, 0, 1920, 48)]);
        assert_eq!(top_work, (0, 48, 1920, 1080));
        assert_eq!(detect_snap_edge(400, 62, 364, 480, top_work, (true, true, true, true), 24), "top");
        assert_eq!(docked_expanded_pos("top", 400, 12, 364, 480, top_work), Some((400, 48)));
        let h_tab = dock_tab_size_px("top", 1.0);
        assert_eq!(
            docked_collapsed_rect("top", (400, 48, 764, 528), top_work, h_tab),
            Some((516, 48, 132, 10))
        );
        assert!(cursor_in_dock_trigger("top", 560, 52, (516, 48, 648, 58), top_work, h_tab));
        assert!(!cursor_in_dock_trigger("top", 560, 20, (516, 48, 648, 58), top_work, h_tab));

        // Synchronous WM_WINDOWPOSCHANGING guard pulls a collapsed top fin out from behind a top taskbar.
        let top_monitors = [(mon, top_work)];
        assert_eq!(
            enforce_collapsed_window_pos(
                "top",
                (516, 0, 648, 10),
                516,
                0,
                132,
                10,
                false,
                false,
                &top_monitors,
                h_tab,
            ),
            Some(CollapsedPosDecision {
                x: 516,
                y: 48,
                cx: 132,
                cy: 10,
                clear_nomove: false,
                clear_nosize: false,
            })
        );

        // Partial rcWork.top (e.g., multi-row or DPI mismatch) expands to the real taskbar bottom.
        assert_eq!(
            apply_taskbar_work_insets(mon, (0, 40, 1920, 1080), &[(0, 0, 1920, 64)]),
            (0, 64, 1920, 1080)
        );

        // Auto-hide top taskbar: hidden 2px strip keeps fin at y=2..12; revealed shifts to y=48..58.
        let autohide_hidden = apply_taskbar_work_insets(mon, mon, &[(0, -46, 1920, 2)]);
        assert_eq!(autohide_hidden, (0, 2, 1920, 1080));
        assert_eq!(
            docked_collapsed_rect("top", (400, 2, 764, 482), autohide_hidden, h_tab),
            Some((516, 2, 132, 10))
        );
        assert_eq!(
            collapsed_dock_reposition_target("top", (516, 2, 648, 12), top_work, h_tab),
            Some((516, 48, 132, 10))
        );
        assert_eq!(
            collapsed_dock_reposition_target("top", (516, 48, 648, 58), autohide_hidden, h_tab),
            Some((516, 2, 132, 10))
        );
        // Fully off-screen hidden taskbar does not inset work_rect.
        assert_eq!(apply_taskbar_work_insets(mon, mon, &[(0, -48, 1920, 0)]), mon);

        // Floating/centered dynamic-width top bar on an ultrawide display with small top gap.
        let ultrawide = (0, 0, 3440, 1440);
        assert_eq!(
            apply_taskbar_work_insets(ultrawide, ultrawide, &[(1120, 8, 2320, 56)]),
            (0, 56, 3440, 1440)
        );

        // Left & right taskbars inset horizontal work edges.
        assert_eq!(
            apply_taskbar_work_insets(mon, mon, &[(0, 0, 62, 1080)]),
            (62, 0, 1920, 1080)
        );
        assert_eq!(
            apply_taskbar_work_insets(mon, mon, &[(1858, 0, 1920, 1080)]),
            (0, 0, 1858, 1080)
        );

        // Dual monitors with separate primary/secondary top taskbars apply independently.
        let left_mon = (-2240, 0, 0, 1400);
        let right_mon = (0, 0, 1920, 1080);
        let taskbars = [(-2240, 0, 0, 72), (0, 0, 1920, 48)];
        assert_eq!(
            apply_taskbar_work_insets(left_mon, left_mon, &taskbars),
            (-2240, 72, 0, 1400)
        );
        assert_eq!(
            apply_taskbar_work_insets(right_mon, right_mon, &taskbars),
            (0, 48, 1920, 1080)
        );

        // Invalid fullscreen or tiny rects are ignored safely.
        assert_eq!(apply_taskbar_work_insets(mon, mon, &[mon, (0, 0, 12, 12)]), mon);
    }

    #[test]
    fn expanded_dock_reposition_moves_panel_clear_of_appearing_top_or_side_taskbar() {
        let top_work = (0, 48, 1920, 1080);
        // Top-docked expanded panel originally at y=0 shifts cleanly below a 48px top taskbar.
        assert_eq!(
            expanded_dock_reposition_target("top", (400, 0, 764, 480), top_work),
            Some((400, 48))
        );
        // Already aligned below top taskbar -> no-op.
        assert_eq!(
            expanded_dock_reposition_target("top", (400, 48, 764, 528), top_work),
            None
        );
        // Left-docked expanded panel whose top header went behind top taskbar shifts down to work_top + 4.
        assert_eq!(
            expanded_dock_reposition_target("left", (0, 4, 364, 484), top_work),
            Some((0, 52))
        );
        assert_eq!(
            expanded_dock_reposition_target("left", (0, 52, 364, 532), top_work),
            None
        );
        // Right-docked expanded panel pushed off by a right taskbar realigns flush to work_right.
        let right_tb_work = (0, 0, 1858, 1080);
        assert_eq!(
            expanded_dock_reposition_target("right", (1556, 120, 1920, 600), right_tb_work),
            Some((1494, 120))
        );
        assert_eq!(
            expanded_dock_reposition_target("right", (1494, 120, 1858, 600), right_tb_work),
            None
        );
        // Oversized window taller than work area stays idempotent once aligned to top + 4.
        let short_work = (0, 48, 1920, 400);
        assert_eq!(
            expanded_dock_reposition_target("left", (0, 52, 364, 532), short_work),
            None
        );
    }

    #[test]
    fn detects_taskbar_occupied_edges_for_clipped_dock_animations() {
        let mon = (0, 0, 1920, 1080);
        let single_outer = outer_snap_edges_for_monitor(mon, &[(mon, (0, 0, 1920, 1032))]);
        assert_eq!(single_outer, (true, true, true, true));

        // Single monitor + bottom taskbar (fixed or auto-hide): bottom is detected as taskbar-occupied
        // so dock snap remains enabled while animations clip strictly inside work_rect.
        let bottom_work = (0, 0, 1920, 1032);
        let bottom_tb = [(0, 1032, 1920, 1080)];
        assert_eq!(taskbar_occupied_edges(mon, bottom_work, &bottom_tb), (false, false, false, true));
        assert!(should_clip_dock_animation("bottom", mon, bottom_work, &bottom_tb));
        assert_eq!(detect_snap_edge(500, 540, 364, 480, bottom_work, single_outer, 24), "bottom");

        let bottom_autohide_occupied =
            taskbar_occupied_edges(mon, (0, 0, 1920, 1078), &[(0, 1078, 1920, 1126)]);
        assert_eq!(bottom_autohide_occupied, (false, false, false, true));
        let bottom_offscreen_occupied =
            taskbar_occupied_edges(mon, mon, &[(0, 1080, 1920, 1128)]);
        assert_eq!(bottom_offscreen_occupied, (false, false, false, true));

        // Single monitor + top taskbar (fixed, stale rcWork, auto-hide 2px strip, off-screen auto-hide,
        // or third-party top AppBar): top triggers clipped animation while all 4 outer edges snap cleanly.
        for (work, taskbars) in [
            ((0, 48, 1920, 1080), vec![(0, 0, 1920, 48)]),
            (mon, vec![(0, 0, 1920, 48)]),
            ((0, 2, 1920, 1080), vec![(0, -46, 1920, 2)]),
            (mon, vec![(0, -48, 1920, 0)]),
            ((0, 32, 1920, 1080), vec![]),
        ] {
            let occupied = taskbar_occupied_edges(mon, work, &taskbars);
            assert_eq!(occupied, (false, false, true, false));
            assert!(should_clip_dock_animation("top", mon, work, &taskbars));
            assert!(!should_clip_dock_animation("bottom", mon, work, &taskbars));
            assert!(is_dock_edge_allowed("top", single_outer));
            assert!(is_dock_edge_allowed("left", single_outer));
            assert!(is_dock_edge_allowed("right", single_outer));
            assert!(is_dock_edge_allowed("bottom", single_outer));

            assert_eq!(detect_snap_edge(600, work.1 + 4, 364, 480, work, single_outer, 24), "top");
            assert_eq!(detect_snap_edge(600, 592, 364, 480, work, single_outer, 24), "bottom");
        }

        // Single monitor + left taskbar / right taskbar detect occupied side for clipping.
        let left_tb = [(0, 0, 62, 1080)];
        assert_eq!(taskbar_occupied_edges(mon, (62, 0, 1920, 1080), &left_tb), (true, false, false, false));
        assert!(should_clip_dock_animation("left", mon, (62, 0, 1920, 1080), &left_tb));
        assert_eq!(detect_snap_edge(66, 300, 364, 480, (62, 0, 1920, 1080), single_outer, 24), "left");

        let right_tb = [(1858, 0, 1920, 1080)];
        assert_eq!(taskbar_occupied_edges(mon, (0, 0, 1858, 1080), &right_tb), (false, true, false, false));
        assert!(should_clip_dock_animation("right", mon, (0, 0, 1858, 1080), &right_tb));
        assert_eq!(detect_snap_edge(1490, 300, 364, 480, (0, 0, 1858, 1080), single_outer, 24), "right");

        // Dual monitors where top taskbar is only on primary right monitor:
        // left monitor top stays unclipped while right monitor top clips inside work_rect.
        let left_mon = (-2240, 0, 0, 1400);
        let right_mon = (0, 0, 1920, 1080);
        let primary_top_tb = [(0, 0, 1920, 48)];
        assert!(!should_clip_dock_animation("top", left_mon, left_mon, &primary_top_tb));
        assert!(should_clip_dock_animation("top", right_mon, (0, 48, 1920, 1080), &primary_top_tb));
    }

    #[test]
    fn work_area_outer_edges_snap_on_all_four_sides_despite_fixed_taskbars_and_docks() {
        let mon = (0, 0, 1920, 1080);
        let all_outer = (true, true, true, true);

        // Windows default fixed bottom taskbar: work area ends at 1032, yet all four work-area
        // outer edges (including the bottom edge right above the taskbar) stay snap-enabled.
        let bottom_work = (0, 0, 1920, 1032);
        assert_eq!(
            autohide_taskbar_blocked_edges(mon, &[(0, 1032, 1920, 1080)], false),
            (false, false, false, false)
        );
        assert!(edge_has_work_inset("bottom", mon, bottom_work));
        assert!(!edge_has_work_inset("top", mon, bottom_work));
        assert!(!edge_has_work_inset("left", mon, bottom_work));
        assert!(!edge_has_work_inset("right", mon, bottom_work));
        assert_eq!(detect_snap_edge(600, 1032 - 480 - 4, 364, 480, bottom_work, all_outer, 24), "bottom");
        assert_eq!(detect_snap_edge(4, 300, 364, 480, bottom_work, all_outer, 24), "left");
        assert_eq!(detect_snap_edge(1920 - 364 - 4, 300, 364, 480, bottom_work, all_outer, 24), "right");
        assert_eq!(detect_snap_edge(600, 4, 364, 480, bottom_work, all_outer, 24), "top");

        // DeskGlaze / MyDockFinder / Seelen UI third-party top + bottom bars: none blacklisted.
        let bars_work = (0, 56, 1920, 1032);
        assert_eq!(
            autohide_taskbar_blocked_edges(mon, &[(0, 0, 1920, 48)], false),
            (false, false, false, false)
        );
        assert!(edge_has_work_inset("top", mon, bars_work));
        assert!(edge_has_work_inset("bottom", mon, bars_work));
        assert!(!edge_has_work_inset("left", mon, bars_work));
        assert!(!edge_has_work_inset("right", mon, bars_work));
        assert_eq!(detect_snap_edge(600, 56 + 4, 364, 480, bars_work, all_outer, 24), "top");
        assert_eq!(detect_snap_edge(600, 1032 - 480 - 4, 364, 480, bars_work, all_outer, 24), "bottom");
        assert_eq!(detect_snap_edge(4, 300, 364, 480, bars_work, all_outer, 24), "left");
        assert_eq!(detect_snap_edge(1920 - 364 - 4, 300, 364, 480, bars_work, all_outer, 24), "right");

        // Fixed left & right Docks / taskbars: all four work-area outer edges still snap.
        let dock_work = (62, 0, 1920, 1080);
        assert_eq!(
            autohide_taskbar_blocked_edges(mon, &[(0, 0, 62, 1080)], false),
            (false, false, false, false)
        );
        assert_eq!(
            autohide_taskbar_blocked_edges(mon, &[(1858, 0, 1920, 1080)], false),
            (false, false, false, false)
        );
        assert!(edge_has_work_inset("left", mon, dock_work));
        assert!(!edge_has_work_inset("top", mon, dock_work));
        assert_eq!(detect_snap_edge(62 + 4, 300, 364, 480, dock_work, all_outer, 24), "left");
        assert_eq!(detect_snap_edge(1920 - 364 - 4, 300, 364, 480, dock_work, all_outer, 24), "right");
        assert_eq!(detect_snap_edge(600, 4, 364, 480, dock_work, all_outer, 24), "top");
        assert_eq!(detect_snap_edge(600, 1080 - 480 - 4, 364, 480, dock_work, all_outer, 24), "bottom");

        // Multi-monitor inner seams stay skipped while remaining outer edges (with bars) work.
        let left_mon = (-2240, 0, 0, 1400);
        let right_mon = (0, 0, 1920, 1080);
        let left_work = (-2240, 72, 0, 1352);
        let right_work = (0, 56, 1920, 1032);
        let left_seam_mask = (true, false, true, true);
        let right_seam_mask = (false, true, true, true);
        assert!(!is_dock_edge_allowed("right", left_seam_mask));
        assert!(!is_dock_edge_allowed("left", right_seam_mask));
        assert!(is_dock_edge_allowed("bottom", left_seam_mask));
        assert!(is_dock_edge_allowed("bottom", right_seam_mask));
        assert_eq!(detect_snap_edge(0 - 364, 400, 364, 480, left_work, left_seam_mask, 24), "none");
        assert_eq!(detect_snap_edge(-2240 + 4, 400, 364, 480, left_work, left_seam_mask, 24), "left");
        assert_eq!(detect_snap_edge(-2240 + 600, 72 + 4, 364, 480, left_work, left_seam_mask, 24), "top");
        assert_eq!(detect_snap_edge(-2240 + 600, 1352 - 480 - 4, 364, 480, left_work, left_seam_mask, 24), "bottom");
        assert_eq!(detect_snap_edge(4, 400, 364, 480, right_work, right_seam_mask, 24), "none");
        assert_eq!(detect_snap_edge(1920 - 364 - 4, 400, 364, 480, right_work, right_seam_mask, 24), "right");
        assert_eq!(detect_snap_edge(600, 56 + 4, 364, 480, right_work, right_seam_mask, 24), "top");
        assert_eq!(detect_snap_edge(600, 1032 - 480 - 4, 364, 480, right_work, right_seam_mask, 24), "bottom");

        // Pure filter consistency: fixed taskbars never strip any outer edge (host-independent).
        let fixed_taskbars = [
            (0, 1032, 1920, 1080),
            (-2240, 0, 0, 72),
            (0, 0, 1920, 48),
        ];
        for (mon_rect, outer) in [
            (mon, all_outer),
            (left_mon, left_seam_mask),
            (right_mon, right_seam_mask),
        ] {
            let blocked = autohide_taskbar_blocked_edges(mon_rect, &fixed_taskbars, false);
            assert_eq!(filter_snap_edges(outer, blocked), outer);
        }
    }

    #[test]
    fn autohide_taskbar_edges_stay_excluded_without_affecting_fixed_bars_or_other_monitors() {
        let mon = (0, 0, 1920, 1080);
        let all_outer = (true, true, true, true);

        // Auto-hide bottom taskbar: 2px sliver (even if ABS_AUTOHIDE query unavailable), off-screen
        // hidden strip (with ABS_AUTOHIDE), and temporarily revealed strip (with ABS_AUTOHIDE).
        assert_eq!(
            autohide_taskbar_blocked_edges(mon, &[(0, 1078, 1920, 1126)], false),
            (false, false, false, true)
        );
        assert_eq!(
            autohide_taskbar_blocked_edges(mon, &[(0, 1080, 1920, 1128)], true),
            (false, false, false, true)
        );
        assert_eq!(
            autohide_taskbar_blocked_edges(mon, &[(0, 1032, 1920, 1080)], true),
            (false, false, false, true)
        );
        let bottom_allowed = filter_snap_edges(
            all_outer,
            autohide_taskbar_blocked_edges(mon, &[(0, 1078, 1920, 1126)], true),
        );
        assert_eq!(bottom_allowed, (true, true, true, false));
        assert_eq!(detect_snap_edge(500, 1078 - 480 - 4, 364, 480, (0, 0, 1920, 1078), bottom_allowed, 24), "none");

        // Auto-hide top / left / right taskbars block only their own edge.
        assert_eq!(
            autohide_taskbar_blocked_edges(mon, &[(0, -46, 1920, 2)], false),
            (false, false, true, false)
        );
        assert_eq!(
            autohide_taskbar_blocked_edges(mon, &[(0, -48, 1920, 0)], true),
            (false, false, true, false)
        );
        assert_eq!(
            autohide_taskbar_blocked_edges(mon, &[(-60, 0, 2, 1080)], false),
            (true, false, false, false)
        );
        assert_eq!(
            autohide_taskbar_blocked_edges(mon, &[(1918, 0, 1980, 1080)], false),
            (false, true, false, false)
        );

        // Dual monitors where auto-hide taskbar is only on the primary right monitor:
        // left monitor keeps bottom free while right monitor blocks bottom.
        let left_mon = (-2240, 0, 0, 1400);
        let right_mon = (0, 0, 1920, 1080);
        let primary_autohide = [(0, 1078, 1920, 1126)];
        assert_eq!(
            autohide_taskbar_blocked_edges(left_mon, &primary_autohide, true),
            (false, false, false, false)
        );
        assert_eq!(
            autohide_taskbar_blocked_edges(right_mon, &primary_autohide, true),
            (false, false, false, true)
        );

        // Stacked monitors: a FIXED top taskbar on the lower monitor must NEVER falsely block the
        // upper monitor's bottom overhang when auto-hide is disabled.
        let upper_wide = (0, -1440, 2560, 0);
        let lower_fixed_top_tb = [(0, 0, 1920, 48)];
        assert_eq!(
            autohide_taskbar_blocked_edges(upper_wide, &lower_fixed_top_tb, false),
            (false, false, false, false)
        );

        // Stacked monitors WITH auto-hide enabled:
        // 1) A top auto-hide taskbar on the lower screen (0..1920) must NOT block the upper wide
        //    monitor's bottom overhang (neither by edge direction nor by probe span at x=2282).
        assert_eq!(
            autohide_taskbar_blocked_edges_at(
                upper_wide,
                &lower_fixed_top_tb,
                true,
                Some("top"),
                2282,
                -240,
            ),
            (false, false, false, false)
        );
        assert_eq!(
            autohide_taskbar_blocked_edges_at(
                upper_wide,
                &lower_fixed_top_tb,
                true,
                None,
                2282,
                -240,
            ),
            (false, false, false, false)
        );
        // 2) A bottom auto-hide taskbar tucked at the bottom of an upper 1080p screen (0..1920)
        //    must NOT block the top overhang of a wider lower ultrawide screen (0..3440).
        let lower_ultrawide = (0, 0, 3440, 1440);
        let upper_bottom_autohide = [(0, -2, 1920, 46)];
        assert_eq!(
            autohide_taskbar_blocked_edges_at(
                lower_ultrawide,
                &upper_bottom_autohide,
                true,
                Some("bottom"),
                2600,
                300,
            ),
            (false, false, false, false)
        );
        assert_eq!(
            autohide_taskbar_blocked_edges_at(
                lower_ultrawide,
                &upper_bottom_autohide,
                true,
                None,
                2600,
                300,
            ),
            (false, false, false, false)
        );
    }

    #[test]
    fn cursor_in_dock_trigger_in_monitor_blocks_bleed_into_adjacent_bars() {
        let mon = (0, 0, 1920, 1080);
        let h_tab = (132, 10);
        let v_tab = (10, 108);

        // Top third-party bar (56px): the trigger starts at work_top and never bleeds 2px into the bar.
        let top_work = (0, 56, 1920, 1080);
        let top_tab = (900, 56, 1032, 66);
        assert!(cursor_in_dock_trigger_in_monitor("top", 960, 56, top_tab, mon, top_work, h_tab));
        assert!(cursor_in_dock_trigger_in_monitor("top", 960, 68, top_tab, mon, top_work, h_tab));
        assert!(!cursor_in_dock_trigger_in_monitor("top", 960, 69, top_tab, mon, top_work, h_tab));
        assert!(!cursor_in_dock_trigger_in_monitor("top", 960, 54, top_tab, mon, top_work, h_tab));
        assert!(!cursor_in_dock_trigger_in_monitor("top", 960, 55, top_tab, mon, top_work, h_tab));
        assert!(!cursor_in_dock_trigger_in_monitor("top", 880, 60, top_tab, mon, top_work, h_tab));
        assert!(cursor_in_dock_trigger("top", 960, 55, top_tab, top_work, h_tab));

        // Bottom taskbar (48px): hovering at or below work_bottom never triggers, even within 2px.
        let bottom_work = (0, 0, 1920, 1032);
        let bottom_tab = (900, 1022, 1032, 1032);
        assert!(cursor_in_dock_trigger_in_monitor("bottom", 960, 1020, bottom_tab, mon, bottom_work, h_tab));
        assert!(cursor_in_dock_trigger_in_monitor("bottom", 960, 1031, bottom_tab, mon, bottom_work, h_tab));
        assert!(!cursor_in_dock_trigger_in_monitor("bottom", 960, 1032, bottom_tab, mon, bottom_work, h_tab));
        assert!(!cursor_in_dock_trigger_in_monitor("bottom", 960, 1034, bottom_tab, mon, bottom_work, h_tab));
        assert!(!cursor_in_dock_trigger_in_monitor("bottom", 960, 1019, bottom_tab, mon, bottom_work, h_tab));
        assert!(cursor_in_dock_trigger("bottom", 960, 1032, bottom_tab, bottom_work, h_tab));

        // Left Dock (62px): trigger starts at work_left and never bleeds into the Dock strip.
        let left_work = (62, 0, 1920, 1080);
        let left_tab = (62, 500, 72, 608);
        assert!(cursor_in_dock_trigger_in_monitor("left", 62, 540, left_tab, mon, left_work, v_tab));
        assert!(cursor_in_dock_trigger_in_monitor("left", 74, 540, left_tab, mon, left_work, v_tab));
        assert!(!cursor_in_dock_trigger_in_monitor("left", 75, 540, left_tab, mon, left_work, v_tab));
        assert!(!cursor_in_dock_trigger_in_monitor("left", 60, 540, left_tab, mon, left_work, v_tab));
        assert!(!cursor_in_dock_trigger_in_monitor("left", 61, 540, left_tab, mon, left_work, v_tab));
        assert!(cursor_in_dock_trigger_in_monitor("left", 66, 498, left_tab, mon, left_work, v_tab));
        assert!(!cursor_in_dock_trigger_in_monitor("left", 66, 497, left_tab, mon, left_work, v_tab));
        assert!(cursor_in_dock_trigger("left", 60, 540, left_tab, left_work, v_tab));

        // Right Dock (62px): trigger stops before work_right and never bleeds into the Dock strip.
        let right_work = (0, 0, 1858, 1080);
        let right_tab = (1848, 500, 1858, 608);
        assert!(cursor_in_dock_trigger_in_monitor("right", 1846, 540, right_tab, mon, right_work, v_tab));
        assert!(cursor_in_dock_trigger_in_monitor("right", 1857, 540, right_tab, mon, right_work, v_tab));
        assert!(!cursor_in_dock_trigger_in_monitor("right", 1858, 540, right_tab, mon, right_work, v_tab));
        assert!(!cursor_in_dock_trigger_in_monitor("right", 1860, 540, right_tab, mon, right_work, v_tab));
        assert!(!cursor_in_dock_trigger_in_monitor("right", 1845, 540, right_tab, mon, right_work, v_tab));
        assert!(cursor_in_dock_trigger("right", 1858, 540, right_tab, right_work, v_tab));

        // Without a work-area inset the original ±2 tolerance is preserved exactly.
        let full = (0, 0, 1920, 1080);
        assert!(cursor_in_dock_trigger("top", 960, -1, (900, 0, 1032, 10), full, h_tab));
        assert!(cursor_in_dock_trigger_in_monitor("top", 960, -1, (900, 0, 1032, 10), mon, full, h_tab));
        assert!(cursor_in_dock_trigger("bottom", 960, 1081, (900, 1070, 1032, 1080), full, h_tab));
        assert!(cursor_in_dock_trigger_in_monitor("bottom", 960, 1081, (900, 1070, 1032, 1080), mon, full, h_tab));
        assert!(cursor_in_dock_trigger("left", -1, 540, (0, 500, 10, 608), full, v_tab));
        assert!(cursor_in_dock_trigger_in_monitor("left", -1, 540, (0, 500, 10, 608), mon, full, v_tab));
        assert!(!cursor_in_dock_trigger_in_monitor("none", 960, 60, top_tab, mon, top_work, h_tab));
    }

    #[test]
    fn dock_slide_clip_rect_clips_slides_to_the_work_area_on_all_four_edges() {
        // Top bar inset: a window sliding above work_top is clipped from the top.
        let top_work = (0, 56, 1920, 1080);
        assert_eq!(dock_slide_clip_rect("top", 900, 50, 132, 10, top_work), Some((0, 6, 132, 10)));
        assert_eq!(dock_slide_clip_rect("top", 900, 40, 132, 10, top_work), Some((0, 10, 132, 10)));
        assert_eq!(dock_slide_clip_rect("top", 900, 11, 364, 46, top_work), Some((0, 45, 364, 46)));
        assert_eq!(dock_slide_clip_rect("top", 900, 56, 132, 10, top_work), None);
        assert_eq!(dock_slide_clip_rect("top", 900, 60, 132, 10, top_work), None);

        // Bottom taskbar inset: a window sliding below work_bottom is clipped from the bottom.
        let bottom_work = (0, 0, 1920, 1032);
        assert_eq!(dock_slide_clip_rect("bottom", 900, 1022, 132, 10, bottom_work), None);
        assert_eq!(dock_slide_clip_rect("bottom", 900, 1027, 132, 10, bottom_work), Some((0, 0, 132, 5)));
        assert_eq!(dock_slide_clip_rect("bottom", 900, 1025, 368, 328, bottom_work), Some((0, 0, 368, 7)));
        assert_eq!(dock_slide_clip_rect("bottom", 900, 1035, 132, 10, bottom_work), Some((0, 0, 132, 0)));

        // Left Dock inset: a window sliding left of work_left is clipped from the left.
        let left_work = (62, 0, 1920, 1080);
        assert_eq!(dock_slide_clip_rect("left", 54, 500, 10, 84, left_work), Some((8, 0, 10, 84)));
        assert_eq!(dock_slide_clip_rect("left", 40, 500, 10, 84, left_work), Some((10, 0, 10, 84)));
        assert_eq!(dock_slide_clip_rect("left", 62, 500, 10, 84, left_work), None);

        // Right Dock inset: a window sliding right of work_right is clipped from the right.
        let right_work = (0, 0, 1858, 1080);
        assert_eq!(dock_slide_clip_rect("right", 1854, 500, 10, 84, right_work), Some((0, 0, 4, 84)));
        assert_eq!(dock_slide_clip_rect("right", 1848, 500, 10, 84, right_work), None);
        assert_eq!(dock_slide_clip_rect("right", 1860, 500, 10, 84, right_work), Some((0, 0, 0, 84)));
        assert_eq!(dock_slide_clip_rect("right", 1800, 500, 368, 328, right_work), Some((0, 0, 58, 328)));

        // Unknown edge never clips.
        assert_eq!(dock_slide_clip_rect("none", 0, 0, 10, 10, top_work), None);
    }

    #[test]
    fn multi_monitor_staggered_overhangs_and_cross_seam_probes_stay_consistent() {
        // 1) Mixed-resolution side-by-side (2560x1440 left + 1920x1080 right, top-aligned).
        let left_1440 = ((-2560, 0, 0, 1440), (-2560, 0, 0, 1392));
        let right_1080 = ((0, 0, 1920, 1080), (0, 0, 1920, 1032));
        let pair_rects = [left_1440.0, right_1080.0];
        let pair_mons = [left_1440, right_1080];

        // Cross-seam drag: cursor is on right_1080 while unclamped window mid_x = -126 is still on
        // left_1440. Clamping into right_1080 ensures bottom snap on right_1080 is NOT falsely blocked.
        assert_eq!(
            outer_edges_in_monitors(right_1080.0, -126, 950, &pair_rects),
            (false, true, true, true)
        );
        // Bottom-aligned variant (right screen shifted down by 360px): top snap on right_1080 stays allowed.
        let right_1080_bottom = ((0, 360, 1920, 1440), (0, 360, 1920, 1392));
        let bottom_aligned_rects = [left_1440.0, right_1080_bottom.0];
        let bottom_aligned_mons = [left_1440, right_1080_bottom];
        assert_eq!(
            outer_edges_in_monitors(right_1080_bottom.0, -126, 400, &bottom_aligned_rects),
            (false, true, true, true)
        );
        // Upper overhang on left_1440 (y = 60..280, above right_1080_bottom's top=360):
        // right edge is an outer edge AND select_outer_dock_monitor stays on left_1440 (no teleport!).
        assert_eq!(
            outer_edges_in_monitors(left_1440.0, -182, 170, &bottom_aligned_rects),
            (true, true, true, true)
        );
        assert_eq!(
            select_outer_dock_work_rect("right", (-364, 60, 0, 280), &bottom_aligned_mons),
            Some(left_1440.1)
        );
        // Lower shared seam band (y = 500..980): right edge is blocked AND walks to right screen.
        assert_eq!(
            outer_edges_in_monitors(left_1440.0, -182, 740, &bottom_aligned_rects),
            (true, false, true, true)
        );
        assert_eq!(
            select_outer_dock_work_rect("right", (-364, 500, 0, 980), &bottom_aligned_mons),
            Some(right_1080_bottom.1)
        );
        // Lower overhang on top-aligned left_1440 (y = 1120..1360, below right_1080's bottom=1080):
        assert_eq!(
            select_outer_dock_work_rect("right", (-364, 1120, 0, 1360), &pair_mons),
            Some(left_1440.1)
        );

        // 2) Mixed-width stacked monitors (2560x1440 external above 1920x1080 laptop).
        let upper_2560 = ((0, -1440, 2560, 0), (0, -1440, 2560, -48));
        let lower_1920 = ((0, 0, 1920, 1080), (0, 0, 1920, 1032));
        let stacked_rects = [upper_2560.0, lower_1920.0];
        let stacked_mons = [upper_2560, lower_1920];

        // Overhang on upper monitor (x = 2100..2464, mid_x = 2282 > 1920):
        // bottom snap is allowed AND select_outer_dock_monitor keeps the window on upper_2560.
        assert_eq!(
            outer_edges_in_monitors(upper_2560.0, 2282, -280, &stacked_rects),
            (true, true, true, true)
        );
        assert_eq!(
            select_outer_dock_work_rect("bottom", (2100, -528, 2464, -48), &stacked_mons),
            Some(upper_2560.1)
        );
        // Shared seam portion on upper monitor (x = 400..764, mid_x = 582 < 1920):
        // bottom snap is blocked AND select_outer_dock_monitor walks down to lower_1920.
        assert_eq!(
            outer_edges_in_monitors(upper_2560.0, 582, -280, &stacked_rects),
            (true, true, true, false)
        );
        assert_eq!(
            select_outer_dock_work_rect("bottom", (400, -528, 764, -48), &stacked_mons),
            Some(lower_1920.1)
        );

        // 3) L-shaped 3-monitor layout: cross-seam probe from left+bottom-left onto right screen.
        let l_left = (-1920, 0, 0, 1080);
        let l_bottom_left = (-1920, 1080, 0, 2160);
        let l_right = (0, 0, 1920, 1080);
        let l_rects = [l_left, l_bottom_left, l_right];
        assert_eq!(
            outer_edges_in_monitors(l_right, -150, 900, &l_rects),
            (false, true, true, true)
        );
        assert_eq!(
            outer_edges_in_monitors(l_left, -960, 540, &l_rects),
            (true, false, true, false)
        );
    }

    #[test]
    fn bottom_dock_supports_trigger_realign_view_switch_and_stacked_monitors() {
        let top_tb_work = (0, 48, 1920, 1080);
        let b_tab = dock_tab_size_px("bottom", 1.0);
        assert_eq!(b_tab, (132, 10));

        // Collapsed bottom fin at y = 1070..1080: hover triggers only on fin strip, not above or off-side.
        let collapsed_bottom = (516, 1070, 648, 1080);
        assert!(cursor_in_dock_trigger("bottom", 560, 1079, collapsed_bottom, top_tb_work, b_tab));
        assert!(cursor_in_dock_trigger("bottom", 516, 1070, collapsed_bottom, top_tb_work, b_tab));
        assert!(!cursor_in_dock_trigger("bottom", 560, 1060, collapsed_bottom, top_tb_work, b_tab));
        assert!(!cursor_in_dock_trigger("bottom", 320, 1076, collapsed_bottom, top_tb_work, b_tab));

        // Displaced expanded window realigns cleanly back to bottom fin on collapse guard.
        assert_eq!(
            collapsed_dock_reposition_target("bottom", (400, 600, 764, 1080), top_tb_work, b_tab),
            Some((516, 1070, 132, 10))
        );
        assert_eq!(
            collapsed_dock_reposition_target("bottom", collapsed_bottom, top_tb_work, b_tab),
            None
        );

        // Expanded bottom-docked panel realigns if work_bottom shrinks (e.g., taskbar moves back to bottom).
        assert_eq!(
            expanded_dock_reposition_target("bottom", (400, 600, 764, 1080), (0, 0, 1920, 1032)),
            Some((400, 552))
        );
        assert_eq!(
            expanded_dock_reposition_target("bottom", (400, 552, 764, 1032), (0, 0, 1920, 1032)),
            None
        );

        // View switching while docked to bottom preserves left/right horizontal anchor and stays flush to work_bottom.
        let mut anchor_r = None;
        let today_br = (1518, 600, 364, 480);
        let board_br = simulate_view_switch(&mut anchor_r, today_br, 668, 496, top_tb_work, true, "bottom");
        assert_eq!(board_br, (1214, 584, 668, 496));
        let cap_br = simulate_view_switch(&mut anchor_r, board_br, 364, 46, top_tb_work, true, "bottom");
        assert_eq!(cap_br, (1518, 1034, 364, 46));
        let back_br = simulate_view_switch(&mut anchor_r, cap_br, 364, 480, top_tb_work, true, "bottom");
        assert_eq!(back_br, today_br);

        let mut anchor_l = None;
        let today_bl = (40, 600, 364, 480);
        let board_bl = simulate_view_switch(&mut anchor_l, today_bl, 668, 496, top_tb_work, true, "bottom");
        assert_eq!(board_bl, (40, 584, 668, 496));
        let back_bl = simulate_view_switch(&mut anchor_l, board_bl, 364, 480, top_tb_work, true, "bottom");
        assert_eq!(back_bl, today_bl);

        // Stacked dual monitors: bottom-docked outer monitor resolution walks past horizontal inner seam.
        let upper_mon = ((0, -1080, 1920, 0), (0, -1032, 1920, 0));
        let lower_mon = ((0, 0, 1920, 1080), (0, 0, 1920, 1080));
        let stacked = [upper_mon, lower_mon];
        assert_eq!(
            select_outer_dock_work_rect("bottom", (400, -480, 764, 0), &stacked),
            Some(lower_mon.1)
        );
        assert_eq!(
            select_outer_dock_work_rect("top", (400, 0, 764, 480), &stacked),
            Some(upper_mon.1)
        );
    }

    #[test]
    fn outer_snap_edges_allow_taskbar_edges_and_block_mismatched_inner_seams() {
        let single_mon = (0, 0, 1920, 1080);
        let single_work = (0, 0, 1920, 1032);
        let single = [(single_mon, single_work)];
        let single_outer = outer_snap_edges_for_monitor(single_mon, &single);
        assert_eq!(single_outer, (true, true, true, true));
        // Dragging near the bottom taskbar edge snaps cleanly to "bottom" flush against work_bottom.
        assert_eq!(detect_snap_edge(500, 540, 364, 480, single_work, single_outer, 24), "bottom");
        assert_eq!(docked_expanded_pos("bottom", 500, 540, 364, 480, single_work), Some((500, 552)));

        // Heterogeneous side-by-side monitors (2240x1400 left + 1920x1080 right):
        // inner seam is blocked across the entire monitor edge, while all outer edges (incl. bottom taskbar) snap.
        let left_mon = (-2240, 0, 0, 1400);
        let right_mon = (0, 0, 1920, 1080);
        let dual = [
            (left_mon, (-2240, 0, 0, 1328)),
            (right_mon, (0, 0, 1920, 1032)),
        ];
        assert_eq!(outer_snap_edges_for_monitor(left_mon, &dual), (true, false, true, true));
        assert_eq!(outer_snap_edges_for_monitor(right_mon, &dual), (false, true, true, true));

        // Stacked dual monitors block the inner horizontal seam while keeping outer top/bottom/sides enabled.
        let upper_mon = (0, -1080, 1920, 0);
        let lower_mon = (0, 0, 1920, 1080);
        let stacked = [(upper_mon, (0, -1080, 1920, -48)), (lower_mon, (0, 0, 1920, 1032))];
        assert_eq!(outer_snap_edges_for_monitor(upper_mon, &stacked), (true, true, true, false));
        assert_eq!(outer_snap_edges_for_monitor(lower_mon, &stacked), (true, true, false, true));
    }

    #[test]
    fn clipped_dock_animation_never_encroaches_into_taskbar_on_any_edge() {
        let mon = (0, 0, 1920, 1080);

        // Clip detection triggers for fixed taskbars, auto-hide taskbars, and AppBar work insets,
        // while staying false for free outer edges without a taskbar.
        assert!(should_clip_dock_animation("bottom", mon, (0, 0, 1920, 1032), &[(0, 1032, 1920, 1080)]));
        assert!(!should_clip_dock_animation("left", mon, (0, 0, 1920, 1032), &[(0, 1032, 1920, 1080)]));
        assert!(!should_clip_dock_animation("right", mon, (0, 0, 1920, 1032), &[(0, 1032, 1920, 1080)]));
        assert!(!should_clip_dock_animation("top", mon, (0, 0, 1920, 1032), &[(0, 1032, 1920, 1080)]));
        // Auto-hide bottom taskbar (2px strip or off-screen rect with full rcWork)
        assert!(should_clip_dock_animation("bottom", mon, mon, &[(0, 1078, 1920, 1126)]));
        assert!(should_clip_dock_animation("bottom", mon, mon, &[(0, 1080, 1920, 1128)]));
        // Third-party AppBar that shrinks rcWork without Shell_TrayWnd
        assert!(should_clip_dock_animation("top", mon, (0, 36, 1920, 1080), &[]));
        assert!(should_clip_dock_animation("left", mon, (62, 0, 1920, 1080), &[]));
        assert!(should_clip_dock_animation("right", mon, (0, 0, 1858, 1080), &[]));

        let assert_inside_work_and_disjoint_from_taskbar =
            |rect: (i32, i32, i32, i32),
             work: (i32, i32, i32, i32),
             taskbar: (i32, i32, i32, i32),
             label: &str| {
                let (x, y, w, h) = rect;
                let (wl, wt, wr, wb) = work;
                let (tl, tt, tr, tb) = taskbar;
                assert!(w >= 1 && h >= 1, "{label}: degenerate rect {rect:?}");
                assert!(
                    x >= wl && y >= wt && x + w <= wr && y + h <= wb,
                    "{label}: rect {rect:?} escaped work_rect {work:?}"
                );
                let overlaps_tb = x < tr && x + w > tl && y < tb && y + h > tt;
                assert!(
                    !overlaps_tb,
                    "{label}: rect {rect:?} encroached into taskbar {taskbar:?}"
                );
            };

        let assert_plan_safe = |plan: &[ClippedDockStep],
                                expected_final: (i32, i32, i32, i32),
                                expect_final_acrylic: bool,
                                work: (i32, i32, i32, i32),
                                taskbar: (i32, i32, i32, i32),
                                label: &str| {
            assert!(!plan.is_empty(), "{label}: plan must not be empty");
            let mut resize_count = 0usize;
            for (idx, step) in plan.iter().enumerate() {
                assert_inside_work_and_disjoint_from_taskbar(step.hwnd_rect, work, taskbar, label);
                if idx > 0 && step.hwnd_rect != plan[idx - 1].hwnd_rect {
                    resize_count += 1;
                    assert!(
                        step.cloaked,
                        "{label}: HWND resize at step {idx} must run while cloaked to prevent white flash"
                    );
                    assert!(
                        !step.native_acrylic,
                        "{label}: native acrylic must be disabled during cloaked resize at step {idx}"
                    );
                }
                if matches!(
                    step.css_phase,
                    DockAnimCssPhase::Collapsing
                        | DockAnimCssPhase::FinEnter
                        | DockAnimCssPhase::FinExit
                        | DockAnimCssPhase::Expanding
                ) {
                    assert!(!step.cloaked, "{label}: active slide step {idx} must be visible");
                    assert!(
                        !step.native_acrylic,
                        "{label}: active GPU CSS slide step {idx} must have native acrylic off"
                    );
                }
            }
            assert_eq!(resize_count, 1, "{label}: expected exactly one cloaked HWND resize");
            let last = plan.last().unwrap();
            assert_eq!(last.hwnd_rect, expected_final, "{label}: wrong final rect");
            assert!(!last.cloaked, "{label}: must finish uncloaked");
            assert_eq!(last.css_phase, DockAnimCssPhase::Clear, "{label}: must clear CSS anim phase");
            assert_eq!(last.native_acrylic, expect_final_acrylic, "{label}: wrong final acrylic state");
        };

        let cases = [
            ("bottom", (0, 0, 1920, 1032), (0, 1032, 1920, 1080), (400, 492, 364, 540)),
            ("top", (0, 48, 1920, 1080), (0, 0, 1920, 48), (400, 48, 364, 540)),
            ("left", (62, 0, 1920, 1080), (0, 0, 62, 1080), (62, 180, 364, 540)),
            ("right", (0, 0, 1858, 1080), (1858, 0, 1920, 1080), (1494, 180, 364, 540)),
        ];

        for (edge, work, taskbar, expanded) in cases {
            assert!(should_clip_dock_animation(edge, mon, work, &[taskbar]));
            let (ex, ey, ew, eh) = expanded;
            let tab_size = dock_tab_size_px(edge, 1.0);
            let fin =
                docked_collapsed_rect(edge, (ex, ey, ex + ew, ey + eh), work, tab_size).unwrap();

            // 1. Collapse: fixed expanded HWND slides on GPU -> single cloaked resize -> fin glides in.
            let collapse_plan = build_clipped_dock_plan(expanded, fin, work, true);
            assert_plan_safe(&collapse_plan, fin, false, work, taskbar, edge);

            // 2. Expand: fixed fin HWND tucks on GPU -> single cloaked resize -> panel glides in -> acrylic restored.
            let expand_plan = build_clipped_dock_plan(fin, expanded, work, false);
            assert_plan_safe(&expand_plan, expanded, true, work, taskbar, edge);

            // 3. Undock from collapsed fin: stays strictly inside work_rect with inward gap.
            let (ux, uy) = undocked_pos(edge, ex, ey, ew, eh, work, 32).unwrap();
            let undocked = (ux, uy, ew, eh);
            let undock_plan = build_clipped_dock_plan(fin, undocked, work, false);
            assert_plan_safe(&undock_plan, undocked, true, work, taskbar, edge);

            // 4. Oversized or slightly drifted start rect clamps cleanly inside work_rect.
            let drifted = (ex - 20, ey + 20, ew, eh);
            let clamped = clamp_rect_inside_work_area(drifted, work);
            assert_inside_work_and_disjoint_from_taskbar(clamped, work, taskbar, edge);
        }
    }

    #[test]
    fn third_party_edge_bar_style_matches_deskglaze_surface_and_rejects_glass_or_normal_windows() {
        // DeskGlazeSurface: WS_EX_TOPMOST (0x8) | WS_EX_TOOLWINDOW (0x80) | WS_EX_LAYERED (0x80000) | WS_EX_NOACTIVATE (0x8000000)
        assert!(is_third_party_edge_bar_window_style(0x0808_0088));
        // Native Shell_TrayWnd: WS_EX_TOPMOST | WS_EX_TOOLWINDOW
        assert!(is_third_party_edge_bar_window_style(0x0000_0088));
        // DeskGlazeGlass click-through backing: includes WS_EX_TRANSPARENT (0x20)
        assert!(!is_third_party_edge_bar_window_style(0x0828_00A8));
        // Dayweave floating / pomodoro windows: WS_EX_TOPMOST without WS_EX_TOOLWINDOW
        assert!(!is_third_party_edge_bar_window_style(0x0004_0118));
        // Normal application window
        assert!(!is_third_party_edge_bar_window_style(0x0000_0100));
    }

    #[test]
    fn third_party_edge_bar_insets_shrink_work_area_for_full_span_bars_only() {
        let mon_primary = (0, 0, 1920, 1080);
        let raw_work_primary = (0, 0, 1920, 1032);
        let mon_secondary = (-2240, 0, 0, 1400);
        let raw_work_secondary = (-2240, 0, 0, 1328);

        // Actual live DeskGlaze geometry across 100% + 150% DPI monitors plus unrelated topmost widgets.
        let edge_bars = [
            (0, 0, 1920, 30),         // Primary top bar (30px)
            (-2240, 0, 0, 45),        // Secondary 150% DPI top bar (45px)
            (445, 937, 1474, 1080),   // Centered bottom dock (53.6% width, 143px height) -> must NOT shrink work_rect
            (-1437, 1186, -804, 1400),// Secondary centered bottom dock -> must NOT shrink work_rect
            (1700, 0, 1816, 40),      // Small topmost IME status bar (116x40) -> must NOT shrink work_rect
            (0, 0, 1, 1),             // 1x1 helper window -> must NOT shrink work_rect
        ];
        let native_taskbars = [(0, 1032, 1920, 1080), (-2240, 1328, 0, 1400)];

        let eff_primary = apply_effective_work_insets(
            mon_primary,
            raw_work_primary,
            &native_taskbars,
            &edge_bars,
        );
        assert_eq!(eff_primary, (0, 30, 1920, 1032));

        let eff_secondary = apply_effective_work_insets(
            mon_secondary,
            raw_work_secondary,
            &native_taskbars,
            &edge_bars,
        );
        assert_eq!(eff_secondary, (-2240, 45, 0, 1328));

        // Top-docked collapsed fin at y=0..10 immediately shifts below the DeskGlaze top bar.
        let target = collapsed_dock_reposition_target(
            "top",
            (1522, 0, 1654, 10),
            eff_primary,
            (132, 10),
        );
        assert_eq!(target, Some((1522, 30, 132, 10)));

        // Clipping activates automatically along the inset top edge so slides never cross y=30.
        assert!(should_clip_dock_animation(
            "top",
            mon_primary,
            eff_primary,
            &native_taskbars,
        ));

        // When DeskGlaze exits (no third-party edge bars), collapsed fin returns cleanly to y=0.
        let restored_work = apply_effective_work_insets(
            mon_primary,
            raw_work_primary,
            &native_taskbars,
            &[],
        );
        assert_eq!(restored_work, (0, 0, 1920, 1032));
        assert_eq!(
            collapsed_dock_reposition_target("top", (1522, 30, 1654, 40), restored_work, (132, 10)),
            Some((1522, 0, 132, 10))
        );
    }

    #[test]
    fn third_party_edge_bar_insets_support_left_right_bottom_full_span_bars() {
        let mon = (0, 0, 1920, 1080);
        assert_eq!(
            apply_third_party_edge_bar_insets(mon, mon, &[(0, 0, 56, 1080)]),
            (56, 0, 1920, 1080)
        );
        assert_eq!(
            apply_third_party_edge_bar_insets(mon, mon, &[(1864, 0, 1920, 1080)]),
            (0, 0, 1864, 1080)
        );
        assert_eq!(
            apply_third_party_edge_bar_insets(mon, mon, &[(0, 1036, 1920, 1080)]),
            (0, 0, 1920, 1036)
        );
    }

    #[test]
    fn fit_floating_size_to_work_rect_clamps_oversized_panels_on_smaller_or_high_dpi_displays() {
        // Standard 1080p @ 100%: saved sizes up to 900px tall fit untouched.
        let fhd_100 = (0, 0, 1920, 1032);
        assert_eq!(fit_floating_size_to_work_rect(364.0, 540.0, 1.0, fhd_100, "none"), (364, 540));
        assert_eq!(fit_floating_size_to_work_rect(364.0, 860.0, 1.0, fhd_100, "right"), (364, 860));
        assert_eq!(fit_floating_size_to_work_rect(1200.0, 860.0, 1.0, fhd_100, "none"), (1200, 860));

        // 14" 1080p @ 150% laptop (work = 1920x1032 physical, ~1280x688 logical):
        // an 860px panel saved on a 1440p @ 100% external screen clamps cleanly inside 1032px.
        assert_eq!(fit_floating_size_to_work_rect(364.0, 860.0, 1.5, fhd_100, "none"), (546, 1024));
        assert_eq!(fit_floating_size_to_work_rect(364.0, 860.0, 1.5, fhd_100, "bottom"), (546, 1028));
        // Wide board saved at 1280x860 clamps both axes inside the 150% laptop work area.
        assert_eq!(fit_floating_size_to_work_rect(1280.0, 860.0, 1.5, fhd_100, "none"), (1912, 1024));
        assert_eq!(fit_floating_size_to_work_rect(1280.0, 860.0, 1.5, fhd_100, "right"), (1916, 1024));

        // Portrait 1080x1920 @ 100% secondary screen: wide board shrinks horizontally to fit.
        let portrait = (-1080, 0, 0, 1872);
        assert_eq!(fit_floating_size_to_work_rect(1200.0, 720.0, 1.0, portrait, "none"), (1072, 720));

        // Moving back from the 150% laptop to a 2560x1440 @ 100% monitor restores the saved 860px.
        let qhd_100 = (-2560, 0, 0, 1392);
        assert_eq!(fit_floating_size_to_work_rect(364.0, 860.0, 1.0, qhd_100, "none"), (364, 860));
    }

    #[test]
    fn detect_drag_snap_edge_avoids_false_snaps_across_mixed_dpi_and_clamped_displays() {
        let all = (true, true, true, true);
        let fhd_150 = (0, 0, 1920, 1032);
        let threshold_150 = (DOCK_SNAP_THRESHOLD_LOGICAL * 1.5).round() as i32;

        // 860px-tall panel dragged from 1440p@100% to 1080p@150% (raw_h=1290 -> fit_h=1024):
        // dropping in the upper-middle of the screen must NOT falsely snap to bottom.
        assert_eq!(
            detect_drag_snap_edge(600, 100, 364.0, 860.0, 1.5, fhd_150, all, threshold_150),
            "none"
        );
        // Dragging that same tall panel flush to the right edge at y=100 must snap to "right",
        // never beaten by negative bottom overflow.
        assert_eq!(
            detect_drag_snap_edge(1920 - 546, 100, 364.0, 860.0, 1.5, fhd_150, all, threshold_150),
            "right"
        );
        // Dragging it deliberately into the lower half still allows intentional bottom docking.
        assert_eq!(
            detect_drag_snap_edge(600, 420, 364.0, 860.0, 1.5, fhd_150, all, threshold_150),
            "bottom"
        );

        // 364x540 panel dragged from 150% (stale 546x810) onto 100% 1080p at y=260:
        // uses destination 540px height (260+540=800 << 1032), so it does NOT false-snap bottom.
        let fhd_100 = (0, 0, 1920, 1032);
        assert_eq!(
            detect_drag_snap_edge(600, 260, 364.0, 540.0, 1.0, fhd_100, all, 24),
            "none"
        );

        // Wide 1200x720 board dragged onto 1080x1920 portrait screen (fit_w=1072):
        // dropping in the left-center must NOT falsely snap right due to clamped width overflow.
        let portrait = (-1080, 0, 0, 1872);
        assert_eq!(
            detect_drag_snap_edge(-1000, 400, 1200.0, 720.0, 1.0, portrait, all, 24),
            "none"
        );
        assert_eq!(
            detect_drag_snap_edge(-1076, 400, 1200.0, 720.0, 1.0, portrait, all, 24),
            "left"
        );
    }

    #[test]
    fn cursor_in_dock_trigger_in_monitor_avoids_bleeding_onto_top_bar_or_taskbar() {
        let mon = (0, 0, 1920, 1080);
        let work_with_top_bar = (0, 30, 1920, 1032);
        let top_fin = (1522, 30, 1654, 40);
        let h_tab = (132, 10);

        // Hovering inside DeskGlaze's top bar (even at y=29, 1px above work_top) must NOT expand.
        assert!(!cursor_in_dock_trigger_in_monitor(
            "top",
            1580,
            29,
            top_fin,
            mon,
            work_with_top_bar,
            h_tab,
        ));
        assert!(cursor_in_dock_trigger_in_monitor(
            "top",
            1580,
            30,
            top_fin,
            mon,
            work_with_top_bar,
            h_tab,
        ));
        assert!(cursor_in_dock_trigger_in_monitor(
            "top",
            1580,
            40,
            top_fin,
            mon,
            work_with_top_bar,
            h_tab,
        ));

        // Same for bottom-docked fin above a native taskbar at y=1032..1080.
        let bottom_fin = (800, 1022, 932, 1032);
        assert!(!cursor_in_dock_trigger_in_monitor(
            "bottom",
            860,
            1032,
            bottom_fin,
            mon,
            work_with_top_bar,
            h_tab,
        ));
        assert!(cursor_in_dock_trigger_in_monitor(
            "bottom",
            860,
            1031,
            bottom_fin,
            mon,
            work_with_top_bar,
            h_tab,
        ));
    }

    #[test]
    fn work_area_snapshot_changed_and_undocked_clamp_detect_top_bar_transitions() {
        let before = vec![
            ((0, 0, 1920, 1080), (0, 0, 1920, 1032)),
            ((-2240, 0, 0, 1400), (-2240, 0, 0, 1328)),
        ];
        let reordered = vec![before[1], before[0]];
        assert!(!work_area_snapshot_changed(&before, &reordered));

        let with_deskglaze = vec![
            ((0, 0, 1920, 1080), (0, 30, 1920, 1032)),
            ((-2240, 0, 0, 1400), (-2240, 45, 0, 1328)),
        ];
        assert!(work_area_snapshot_changed(&before, &with_deskglaze));

        // Undocked window overlapping y=0..30 shifts down to y=30; clear window stays untouched.
        assert_eq!(
            clamp_undocked_rect_for_work_area((400, 8, 764, 548), (0, 30, 1920, 1032)),
            Some((400, 30))
        );
        assert_eq!(
            clamp_undocked_rect_for_work_area((400, 60, 764, 600), (0, 30, 1920, 1032)),
            None
        );
    }

    #[test]
    fn dock_clip_clear_guard_prevents_stale_animation_from_clearing_newer_clip() {
        // Inactive clip never clears.
        assert!(!should_clear_dock_clip(0, 1, 1));
        // Current generation with active clip clears cleanly.
        assert!(should_clear_dock_clip(1, 1, 1));
        // Explicit cancellation increments anim_gen to 2 while clip_gen stays 1 -> gen 2 clears it.
        assert!(should_clear_dock_clip(1, 2, 2));
        // If animation 2 already superseded animation 1, animation 1's drop MUST NOT clear clip.
        assert!(!should_clear_dock_clip(2, 2, 1));
        assert!(!should_clear_dock_clip(1, 2, 1));
    }
}
