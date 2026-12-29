use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Mutex,
};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow};

use crate::floating_window::{DesktopGeometry, DesktopPosition};
use crate::{floating_window, pomodoro::PomodoroRuntime, AppState};

pub const POMODORO_LABEL: &str = "pomodoro";

const KEY_MINI: &str = "pomodoro.window.mini";
const KEY_DOCK: &str = "pomodoro.window.dock";
const KEY_POS_X: &str = "pomodoro.window.pos_x";
const KEY_POS_Y: &str = "pomodoro.window.pos_y";
const KEY_MINI_WIDTH: &str = "pomodoro.window.mini_width";
const KEY_MINI_HEIGHT: &str = "pomodoro.window.mini_height";
const KEY_MINI_CUSTOM: &str = "pomodoro.window.mini_custom";

// 344px card. The docked side has no transparent margin.
pub const EXPANDED_WIDTH: f64 = 368.0;
pub const EXPANDED_DEFAULT_HEIGHT: f64 = 312.0;
const EXPANDED_MIN_HEIGHT: f64 = 300.0;
const EXPANDED_MAX_HEIGHT: f64 = 520.0;
// Side-docked running card: 118x52px + 12px transparent margin on non-docked sides.
const DOCK_SIDE_WIDTH: f64 = 130.0;
const DOCK_SIDE_HEIGHT: f64 = 76.0;
// Top-docked running slim bar: 214x36px + 12px left/right/bottom transparent margin.
const DOCK_TOP_WIDTH: f64 = 238.0;
const DOCK_TOP_HEIGHT: f64 = 48.0;
// Paused / idle full-collapse edge fin: 10px flush against screen edge with zero outer margin.
const DOCK_FIN_THICKNESS: f64 = 10.0;
const DOCK_FIN_SIDE_HEIGHT: f64 = 84.0;
const DOCK_FIN_TOP_WIDTH: f64 = 108.0;
const DOCK_SNAP: f64 = 16.0;
const DOCK_RELEASE: f64 = 40.0;

// Visual mini capsule + 12px transparent shadow/beam padding per side (24px total)
const WINDOW_OUTER_PAD: f64 = 24.0;
pub const MINI_MIN_WIDTH: f64 = 260.0; // auto-fit min (236 + 24)
pub const MINI_DEFAULT_WIDTH: f64 = 292.0; // default (268 + 24)
pub const MINI_MAX_WIDTH: f64 = 384.0; // auto-fit max (360 + 24)
pub const MINI_CUSTOM_MIN_CARD_WIDTH: f64 = 216.0;
pub const MINI_CUSTOM_MAX_WIDTH: f64 = 584.0; // 560 + 24
pub const MINI_MIN_HEIGHT: f64 = 78.0; // 54 + 24
pub const MINI_HEIGHT: f64 = 86.0; // default 62 + 24
pub const MINI_MAX_HEIGHT: f64 = 136.0; // 112 + 24

const SIDEBAR_AVOID_GAP_LOGICAL: f64 = 12.0;
const DODGE_ANIM_DURATION_MS: u64 = 170;
const DODGE_ANIM_FRAME_MS: u64 = 12;
#[cfg(target_os = "macos")]
const HOVER_WATCH_TICK_MS: u64 = 50;
#[cfg(target_os = "macos")]
const HOVER_IDLE_TICK_MS: u64 = 240;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PomodoroWindowStateDto {
    pub visible: bool,
    pub mini: bool,
    pub docked_edge: Option<DockEdge>,
    pub dock_collapsed: bool,
    pub dock_slim: bool,
    pub always_on_top: bool,
    pub avoid_sidebar: bool,
    pub dodging: bool,
    pub mini_width: f64,
    pub mini_height: f64,
    pub mini_custom_size: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum DockEdge {
    Left,
    Right,
    Top,
    Bottom,
}

fn is_dock_edge_allowed(edge: DockEdge, allowed: (bool, bool, bool, bool)) -> bool {
    match edge {
        DockEdge::Left => allowed.0,
        DockEdge::Right => allowed.1,
        DockEdge::Top => allowed.2,
        DockEdge::Bottom => allowed.3,
    }
}

fn is_dock_position_valid(dock: DockPosition) -> bool {
    let (px, py) = dock.probe_point();
    if !floating_window::win_is_point_on_any_monitor(px, py) {
        return false;
    }
    let (mon_rect, _) = floating_window::win_monitor_rect_and_work(px, py);
    let allowed = floating_window::win_can_snap_dock_edges(mon_rect, px, py);
    is_dock_edge_allowed(dock.edge, allowed)
}

fn docked_drag_inward_delta(edge: DockEdge, dx: i32, dy: i32) -> i32 {
    match edge {
        DockEdge::Left => dx,
        DockEdge::Right => -dx,
        DockEdge::Top => dy,
        DockEdge::Bottom => -dy,
    }
}

// Store a point on the chosen monitor, independent of the expanded card's size
// and any temporary displacement caused by the task sidebar.
// Extra fields carry `#[serde(default)]` for backward compatibility with saved Left/Right JSON.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
struct DockPosition {
    edge: DockEdge,
    x: i32,
    #[serde(default)]
    y: i32,
    #[serde(default)]
    center_x: i32,
    #[serde(default)]
    center_y: i32,
}

#[derive(Debug, Clone, Copy)]
struct DragSession {
    start_cursor_x: i32,
    start_cursor_y: i32,
    start_win_x: i32,
    start_win_y: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResizeEdge {
    N,
    S,
    E,
    W,
    NW,
    NE,
    SW,
    SE,
}

impl ResizeEdge {
    fn parse(s: &str) -> Option<Self> {
        match s {
            "n" => Some(Self::N),
            "s" => Some(Self::S),
            "e" => Some(Self::E),
            "w" => Some(Self::W),
            "nw" => Some(Self::NW),
            "ne" => Some(Self::NE),
            "sw" => Some(Self::SW),
            "se" => Some(Self::SE),
            _ => None,
        }
    }

    fn has_n(self) -> bool {
        matches!(self, Self::N | Self::NW | Self::NE)
    }
    fn has_s(self) -> bool {
        matches!(self, Self::S | Self::SW | Self::SE)
    }
    fn has_w(self) -> bool {
        matches!(self, Self::W | Self::NW | Self::SW)
    }
    fn has_e(self) -> bool {
        matches!(self, Self::E | Self::NE | Self::SE)
    }
}

#[derive(Debug, Clone, Copy)]
struct ResizeSession {
    edge: ResizeEdge,
    start_cursor_x: i32,
    start_cursor_y: i32,
    start_x: i32,
    start_y: i32,
    start_w: i32,
    start_h: i32,
    scale: f64,
    work_rect: (i32, i32, i32, i32),
}

pub struct PomodoroWindowRuntime {
    create_lock: Mutex<()>,
    drag_session: Mutex<Option<DragSession>>,
    resize_session: Mutex<Option<ResizeSession>>,
    drag_active: AtomicBool,
    dock: Mutex<Option<DockPosition>>,
    dock_collapsed: AtomicBool,
    expanded_height: Mutex<f64>,
    mini_width: Mutex<f64>,
    mini_height: Mutex<f64>,
    mini_custom_loaded: AtomicBool,
    mini_custom_size: AtomicBool,
    anchor_pos: Mutex<Option<(i32, i32)>>,
    dodging: AtomicBool,
    anim_gen: AtomicU64,
    #[cfg(target_os = "macos")]
    hover_watcher_started: AtomicBool,
    #[cfg(target_os = "macos")]
    hover_sync_gen: AtomicU64,
}

impl PomodoroWindowRuntime {
    pub fn new() -> Self {
        Self {
            create_lock: Mutex::new(()),
            drag_session: Mutex::new(None),
            resize_session: Mutex::new(None),
            drag_active: AtomicBool::new(false),
            dock: Mutex::new(None),
            dock_collapsed: AtomicBool::new(false),
            expanded_height: Mutex::new(EXPANDED_DEFAULT_HEIGHT),
            mini_width: Mutex::new(MINI_DEFAULT_WIDTH),
            mini_height: Mutex::new(MINI_HEIGHT),
            mini_custom_loaded: AtomicBool::new(false),
            mini_custom_size: AtomicBool::new(false),
            anchor_pos: Mutex::new(None),
            dodging: AtomicBool::new(false),
            anim_gen: AtomicU64::new(0),
            #[cfg(target_os = "macos")]
            hover_watcher_started: AtomicBool::new(false),
            #[cfg(target_os = "macos")]
            hover_sync_gen: AtomicU64::new(0),
        }
    }
}

fn read_setting(app: &AppHandle, key: &str) -> Option<String> {
    app.try_state::<AppState>()?
        .database
        .lock()
        .ok()?
        .get_ui_setting(key)
        .ok()
        .flatten()
}

fn write_setting(app: &AppHandle, key: &str, value: &str) -> Result<(), String> {
    let state = app.state::<AppState>();
    let mut db = state.database.lock().map_err(|_| "数据库锁不可用".to_string())?;
    db.set_ui_setting(key, value).map_err(|e| e.to_string())
}

fn read_saved_position(app: &AppHandle) -> Option<(i32, i32)> {
    let x = read_setting(app, KEY_POS_X)?.parse::<i32>().ok()?;
    let y = read_setting(app, KEY_POS_Y)?.parse::<i32>().ok()?;
    Some((x, y))
}

fn save_anchor_position(app: &AppHandle, x: i32, y: i32) {
    if let Some(rt) = app.try_state::<PomodoroWindowRuntime>() {
        if let Ok(mut guard) = rt.anchor_pos.lock() {
            *guard = Some((x, y));
        }
    }
    let _ = write_setting(app, KEY_POS_X, &x.to_string());
    let _ = write_setting(app, KEY_POS_Y, &y.to_string());
}

fn current_anchor_position(app: &AppHandle) -> Option<(i32, i32)> {
    if let Some(rt) = app.try_state::<PomodoroWindowRuntime>() {
        if let Ok(guard) = rt.anchor_pos.lock() {
            if let Some(pos) = *guard {
                return Some(pos);
            }
        }
    }
    read_saved_position(app)
}

fn read_mini(app: &AppHandle) -> bool {
    current_dock(app).is_none() && read_setting(app, KEY_MINI).is_some_and(|v| v == "true")
}

fn current_dock(app: &AppHandle) -> Option<DockPosition> {
    app.try_state::<PomodoroWindowRuntime>()?.dock.lock().ok().and_then(|g| *g)
}

fn dock_collapsed(app: &AppHandle) -> bool {
    app.state::<PomodoroWindowRuntime>().dock_collapsed.load(Ordering::SeqCst)
}

fn read_prefs(app: &AppHandle) -> (bool, bool) {
    app.try_state::<PomodoroRuntime>()
        .map(|rt| rt.window_prefs())
        .unwrap_or((true, true))
}

fn current_expanded_height(app: &AppHandle) -> f64 {
    app.try_state::<PomodoroWindowRuntime>()
        .and_then(|rt| rt.expanded_height.lock().ok().map(|h| *h))
        .unwrap_or(EXPANDED_DEFAULT_HEIGHT)
}

pub fn min_mini_window_width_for_height(win_h_log: f64) -> f64 {
    let card_h = (win_h_log - WINDOW_OUTER_PAD).clamp(54.0, 112.0);
    let min_card_w = (224.0 * (card_h / 62.0)).round().max(MINI_CUSTOM_MIN_CARD_WIDTH);
    min_card_w + WINDOW_OUTER_PAD
}

fn ensure_mini_size_loaded(app: &AppHandle) {
    let Some(rt) = app.try_state::<PomodoroWindowRuntime>() else {
        return;
    };
    if rt.mini_custom_loaded.swap(true, Ordering::SeqCst) {
        return;
    }
    let custom = read_setting(app, KEY_MINI_CUSTOM).is_some_and(|v| v == "true");
    rt.mini_custom_size.store(custom, Ordering::SeqCst);
    if custom {
        let saved_h = read_setting(app, KEY_MINI_HEIGHT)
            .and_then(|v| v.parse::<f64>().ok())
            .map(|h| h.clamp(MINI_MIN_HEIGHT, MINI_MAX_HEIGHT).round())
            .unwrap_or(MINI_HEIGHT);
        let min_w = min_mini_window_width_for_height(saved_h);
        let saved_w = read_setting(app, KEY_MINI_WIDTH)
            .and_then(|v| v.parse::<f64>().ok())
            .map(|w| w.clamp(min_w, MINI_CUSTOM_MAX_WIDTH).round())
            .unwrap_or(MINI_DEFAULT_WIDTH);
        if let Ok(mut guard) = rt.mini_height.lock() {
            *guard = saved_h;
        }
        if let Ok(mut guard) = rt.mini_width.lock() {
            *guard = saved_w;
        }
    }
}

fn is_mini_custom_size(app: &AppHandle) -> bool {
    ensure_mini_size_loaded(app);
    app.try_state::<PomodoroWindowRuntime>()
        .is_some_and(|rt| rt.mini_custom_size.load(Ordering::Relaxed))
}

fn current_mini_width(app: &AppHandle) -> f64 {
    ensure_mini_size_loaded(app);
    app.try_state::<PomodoroWindowRuntime>()
        .and_then(|rt| rt.mini_width.lock().ok().map(|w| *w))
        .unwrap_or(MINI_DEFAULT_WIDTH)
}

fn current_mini_height(app: &AppHandle) -> f64 {
    ensure_mini_size_loaded(app);
    app.try_state::<PomodoroWindowRuntime>()
        .and_then(|rt| rt.mini_height.lock().ok().map(|h| *h))
        .unwrap_or(MINI_HEIGHT)
}

fn prefers_slim_dock_fin(app: &AppHandle) -> bool {
    app.try_state::<PomodoroRuntime>()
        .is_some_and(|rt| rt.prefers_slim_dock_fin())
}

fn is_dock_slim_active(app: &AppHandle) -> bool {
    current_dock(app).is_some() && dock_collapsed(app) && prefers_slim_dock_fin(app)
}

/// Convert logical Pomodoro window dimensions `(w_log, h_log)` into physical pixels for `scale`
/// and clamp them so the window never exceeds `work_rect` on smaller or high-DPI displays.
pub fn fit_pomodoro_size_to_work_rect(
    w_log: f64,
    h_log: f64,
    scale: f64,
    work_rect: (i32, i32, i32, i32),
) -> (i32, i32) {
    let s = scale.max(0.5);
    let max_w = (work_rect.2 - work_rect.0).max(1);
    let max_h = (work_rect.3 - work_rect.1).max(1);
    let w = (w_log * s).round().max(1.0) as i32;
    let h = (h_log * s).round().max(1.0) as i32;
    (w.min(max_w), h.min(max_h))
}

fn logical_size_for_dock(edge: DockEdge, collapsed: bool, slim_fin: bool, expanded_height: f64) -> (f64, f64) {
    if collapsed {
        if slim_fin {
            match edge {
                DockEdge::Left | DockEdge::Right => (DOCK_FIN_THICKNESS, DOCK_FIN_SIDE_HEIGHT),
                DockEdge::Top | DockEdge::Bottom => (DOCK_FIN_TOP_WIDTH, DOCK_FIN_THICKNESS),
            }
        } else {
            match edge {
                DockEdge::Left | DockEdge::Right => (DOCK_SIDE_WIDTH, DOCK_SIDE_HEIGHT),
                DockEdge::Top | DockEdge::Bottom => (DOCK_TOP_WIDTH, DOCK_TOP_HEIGHT),
            }
        }
    } else {
        match edge {
            DockEdge::Left | DockEdge::Right => (EXPANDED_WIDTH - WINDOW_OUTER_PAD / 2.0, expanded_height),
            DockEdge::Top | DockEdge::Bottom => (
                EXPANDED_WIDTH,
                (expanded_height - WINDOW_OUTER_PAD / 2.0).max(EXPANDED_MIN_HEIGHT - WINDOW_OUTER_PAD / 2.0),
            ),
        }
    }
}

fn logical_size_for_mode(app: &AppHandle, mini: bool) -> (f64, f64) {
    if let Some(dock) = current_dock(app) {
        logical_size_for_dock(
            dock.edge,
            dock_collapsed(app),
            prefers_slim_dock_fin(app),
            current_expanded_height(app),
        )
    } else if mini {
        (current_mini_width(app), current_mini_height(app))
    } else {
        (EXPANDED_WIDTH, current_expanded_height(app))
    }
}

pub fn read_state(app: &AppHandle) -> PomodoroWindowStateDto {
    let (always_on_top, avoid_sidebar) = read_prefs(app);
    let visible = app
        .get_webview_window(POMODORO_LABEL)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    let dodging = app
        .try_state::<PomodoroWindowRuntime>()
        .is_some_and(|rt| rt.dodging.load(Ordering::Relaxed));
    let dock_collapsed = dock_collapsed(app);
    let dock_slim = is_dock_slim_active(app);
    PomodoroWindowStateDto {
        visible,
        mini: read_mini(app),
        docked_edge: current_dock(app).map(|d| d.edge),
        dock_collapsed,
        dock_slim,
        always_on_top,
        avoid_sidebar,
        dodging,
        mini_width: current_mini_width(app),
        mini_height: current_mini_height(app),
        mini_custom_size: is_mini_custom_size(app),
    }
}

fn emit_state(app: &AppHandle) {
    let state = read_state(app);
    let _ = app.emit("pomodoro-window-state-updated", &state);
}

fn dock_edge_at(
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    work: (i32, i32, i32, i32),
    scale: f64,
    previous: Option<DockEdge>,
    allowed_edges: (bool, bool, bool, bool),
) -> Option<DockEdge> {
    let candidates = [
        (DockEdge::Left, allowed_edges.0, x - work.0),
        (DockEdge::Right, allowed_edges.1, work.2 - (x + width)),
        (DockEdge::Top, allowed_edges.2, y - work.1),
        (DockEdge::Bottom, allowed_edges.3, work.3 - (y + height)),
    ];
    let mut best: Option<(DockEdge, i32)> = None;
    for (edge, allowed, dist) in candidates {
        if !allowed {
            continue;
        }
        let threshold = if previous == Some(edge) { DOCK_RELEASE } else { DOCK_SNAP };
        if dist <= (threshold * scale).round() as i32 {
            let better = match best {
                None => true,
                Some((best_edge, best_dist)) => {
                    dist < best_dist || (dist == best_dist && previous == Some(edge) && previous != Some(best_edge))
                }
            };
            if better {
                best = Some((edge, dist));
            }
        }
    }
    best.map(|(edge, _)| edge)
}

impl DockPosition {
    fn probe_point(self) -> (i32, i32) {
        match self.edge {
            DockEdge::Left | DockEdge::Right => (self.x, self.center_y),
            DockEdge::Top | DockEdge::Bottom => (self.center_x, self.y),
        }
    }

    fn origin(self, w: i32, h: i32, work: (i32, i32, i32, i32)) -> (i32, i32) {
        match self.edge {
            DockEdge::Left => {
                let y = (self.center_y - h / 2).clamp(work.1, (work.3 - h).max(work.1));
                (work.0, y)
            }
            DockEdge::Right => {
                let y = (self.center_y - h / 2).clamp(work.1, (work.3 - h).max(work.1));
                ((work.2 - w).max(work.0), y)
            }
            DockEdge::Top => {
                let x = (self.center_x - w / 2).clamp(work.0, (work.2 - w).max(work.0));
                (x, work.1)
            }
            DockEdge::Bottom => {
                let x = (self.center_x - w / 2).clamp(work.0, (work.2 - w).max(work.0));
                (x, (work.3 - h).max(work.1))
            }
        }
    }
}

/// Pure geometry: compute default top-center initial position inside `work_rect`,
/// shifting away if an expanded sidebar overlaps it.
pub fn compute_default_pos(
    w: i32,
    h: i32,
    work_rect: (i32, i32, i32, i32),
    sidebar_rect: Option<(i32, i32, i32, i32)>,
    gap_px: i32,
) -> (i32, i32) {
    let (wl, wt, wr, wb) = work_rect;
    let margin_y = gap_px.max(18);
    let base_x = wl + ((wr - wl - w).max(0)) / 2;
    let base_y = (wt + margin_y).min((wb - h - 8).max(wt));
    let (x, y, _) = compute_avoidance_pos(base_x, base_y, w, h, work_rect, sidebar_rect, true, gap_px);
    (x, y)
}

/// Pure geometry: given the user's resting anchor `(anchor_x, anchor_y)` and current size `(w, h)`,
/// shift horizontally out of `sidebar_rect` when overlapping and `avoid_sidebar` is true.
/// Returns `(effective_x, effective_y, is_dodging)`.
pub fn compute_avoidance_pos(
    anchor_x: i32,
    anchor_y: i32,
    w: i32,
    h: i32,
    work_rect: (i32, i32, i32, i32),
    sidebar_rect: Option<(i32, i32, i32, i32)>,
    avoid_sidebar: bool,
    gap_px: i32,
) -> (i32, i32, bool) {
    let (wl, wt, wr, wb) = work_rect;
    let max_x = (wr - w).max(wl);
    let max_y = (wb - h).max(wt);
    let x = anchor_x.clamp(wl, max_x);
    let y = anchor_y.clamp(wt, max_y);

    if !avoid_sidebar {
        return (x, y, false);
    }
    let Some((sl, st, sr, sb)) = sidebar_rect else {
        return (x, y, false);
    };

    // Only dodge if on the same horizontal/vertical neighborhood (overlapping with gap).
    let overlaps_y = y + h > st && y < sb;
    let overlaps_x = x + w > sl - gap_px && x < sr + gap_px;
    if !(overlaps_x && overlaps_y) {
        return (x, y, false);
    }

    let work_mid = wl + (wr - wl) / 2;
    let sb_mid = sl + (sr - sl) / 2;

    // Prefer moving to the open side opposite the sidebar's dock half.
    let left_candidate = sl - gap_px - w;
    let right_candidate = sr + gap_px;

    let shifted_x = if sb_mid >= work_mid {
        if left_candidate >= wl {
            left_candidate
        } else if right_candidate + w <= wr {
            right_candidate
        } else {
            left_candidate.clamp(wl, max_x)
        }
    } else if right_candidate + w <= wr {
        right_candidate
    } else if left_candidate >= wl {
        left_candidate
    } else {
        right_candidate.clamp(wl, max_x)
    };

    (shifted_x, y, shifted_x != x)
}

/// Pure geometry: when switching between mini pill and expanded card, keep the right edge
/// anchored if the window sits on the right half (or near a right-side sidebar) so expanding
/// grows leftward and never punches into the sidebar or off-screen.
pub fn compute_resize_anchor_pos(
    cur_x: i32,
    cur_y: i32,
    prev_w: i32,
    next_w: i32,
    next_h: i32,
    work_rect: (i32, i32, i32, i32),
) -> (i32, i32) {
    let (wl, wt, wr, wb) = work_rect;
    let work_mid = wl + (wr - wl) / 2;
    let cur_mid = cur_x + prev_w / 2;
    let raw_x = if cur_mid >= work_mid {
        cur_x + prev_w - next_w
    } else {
        cur_x
    };
    let max_x = (wr - next_w).max(wl);
    let max_y = (wb - next_h).max(wt);
    (raw_x.clamp(wl, max_x), cur_y.clamp(wt, max_y))
}

/// Compute a physical monitor-probe point near the center of an anchored window at `(x, y)` using
/// the monitor's scale factor at `(x, y)` (so physical origin + physical half-size never mix units).
fn probe_point_for_anchor(
    win: &WebviewWindow,
    x: i32,
    y: i32,
    w_log: f64,
    h_log: f64,
) -> (i32, i32) {
    let est_scale = floating_window::win_monitor_scale_factor(win, x, y);
    let est_work = floating_window::win_monitor_work_rect(x, y);
    let (est_w, est_h) = fit_pomodoro_size_to_work_rect(w_log, h_log, est_scale, est_work);
    (x + est_w / 2, y + est_h / 2)
}

fn active_probe_point(app: &AppHandle) -> (i32, i32) {
    if let Some((ax, ay)) = current_anchor_position(app) {
        if floating_window::win_is_point_on_any_monitor(ax, ay) {
            return (ax, ay);
        }
    }
    if let Some(main_win) = app.get_webview_window("main") {
        if main_win.is_visible().unwrap_or(false) {
            if let (Ok(pos), Ok(size)) = (main_win.desktop_position(), main_win.desktop_size()) {
                return (pos.x + size.width as i32 / 2, pos.y + size.height as i32 / 2);
            }
        }
    }
    if let Some((cx, cy)) = floating_window::win_get_cursor_pos() {
        return (cx, cy);
    }
    (120, 120)
}

fn animate_window_to(app: &AppHandle, win: &WebviewWindow, target_x: i32, target_y: i32) {
    let rt = app.state::<PomodoroWindowRuntime>();
    let gen = rt.anim_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let Ok(cur) = win.desktop_position() else {
        let _ = win.set_position(DesktopPosition::new(target_x, target_y));
        return;
    };
    if (cur.x - target_x).abs() <= 2 && (cur.y - target_y).abs() <= 2 {
        let _ = win.set_position(DesktopPosition::new(target_x, target_y));
        return;
    }

    let app_clone = app.clone();
    let start_x = cur.x as f64;
    let start_y = cur.y as f64;
    let dx = target_x as f64 - start_x;
    let dy = target_y as f64 - start_y;

    std::thread::spawn(move || {
        let steps = (DODGE_ANIM_DURATION_MS / DODGE_ANIM_FRAME_MS).max(1);
        for step in 1..=steps {
            if let Some(rt) = app_clone.try_state::<PomodoroWindowRuntime>() {
                if rt.anim_gen.load(Ordering::SeqCst) != gen || rt.drag_active.load(Ordering::SeqCst) {
                    return;
                }
            } else {
                return;
            }
            let t = step as f64 / steps as f64;
            let eased = 1.0 - (1.0 - t).powi(3);
            let x = (start_x + dx * eased).round() as i32;
            let y = (start_y + dy * eased).round() as i32;
            if let Some(w) = app_clone.get_webview_window(POMODORO_LABEL) {
                #[cfg(target_os = "macos")]
                floating_window::win_move_direct(&w, x, y);
                #[cfg(not(target_os = "macos"))]
                let _ = w.set_position(DesktopPosition::new(x, y));
            } else {
                return;
            }
            if step < steps {
                std::thread::sleep(Duration::from_millis(DODGE_ANIM_FRAME_MS));
            }
        }
        #[cfg(target_os = "macos")]
        if let Some(rt) = app_clone.try_state::<PomodoroWindowRuntime>() {
            rt.hover_sync_gen.fetch_add(1, Ordering::SeqCst);
        }
    });
}

/// Pure geometry: determine whether the global physical cursor `(cx, cy)` lies within the
/// docked Pomodoro window's hover-expand / stay-open hit region, excluding drag-grip strips
/// on collapsed running tabs so grabbing the grip never triggers hover expansion.
#[cfg(any(target_os = "macos", test))]
pub fn cursor_in_pomodoro_hover_zone(
    edge: DockEdge,
    collapsed: bool,
    slim_fin: bool,
    win_rect: (i32, i32, i32, i32),
    scale: f64,
    cx: i32,
    cy: i32,
) -> bool {
    let (l, t, r, b) = win_rect;
    let s = scale.max(0.5);
    if !collapsed {
        let pad = (8.0 * s).round() as i32;
        return cx >= l - pad && cx < r + pad && cy >= t - pad && cy < b + pad;
    }
    let edge_pad = (4.0 * s).round() as i32;
    if slim_fin {
        return cx >= l - edge_pad && cx < r + edge_pad && cy >= t - edge_pad && cy < b + edge_pad;
    }
    let outer_pad = (8.0 * s).round() as i32;
    match edge {
        DockEdge::Right => {
            // 130x76 logical: 12px left pad + 18px left drag grip -> expand body starts at +30pt.
            let x_min = l + (30.0 * s).round() as i32;
            cx >= x_min && cx < r + edge_pad && cy >= t + outer_pad && cy < b - outer_pad
        }
        DockEdge::Left => {
            // 130x76 logical: expand body 0..100pt, drag grip 100..118pt, 12px right pad.
            let x_max = l + (100.0 * s).round() as i32;
            cx >= l - edge_pad && cx < x_max && cy >= t + outer_pad && cy < b - outer_pad
        }
        DockEdge::Top => {
            // 238x48 logical: 12px left/right/bottom pad, drag grip on rightmost 20pt before pad.
            let x_min = l + outer_pad;
            let x_max = r - (32.0 * s).round() as i32;
            let y_max = b - outer_pad;
            cx >= x_min && cx < x_max && cy >= t - edge_pad && cy < y_max
        }
        DockEdge::Bottom => {
            let x_min = l + outer_pad;
            let x_max = r - (32.0 * s).round() as i32;
            let y_min = t + outer_pad;
            cx >= x_min && cx < x_max && cy >= y_min && cy < b + edge_pad
        }
    }
}

#[cfg(target_os = "macos")]
fn ensure_hover_watcher(app: &AppHandle) {
    let Some(rt) = app.try_state::<PomodoroWindowRuntime>() else {
        return;
    };
    if rt.hover_watcher_started.swap(true, Ordering::SeqCst) {
        return;
    }
    let app_clone = app.clone();
    std::thread::spawn(move || {
        let mut last_hovered: Option<bool> = None;
        let mut last_sync_gen: u64 = 0;

        loop {
            let Some(rt) = app_clone.try_state::<PomodoroWindowRuntime>() else {
                break;
            };
            let Some(dock) = current_dock(&app_clone) else {
                if last_hovered == Some(true) {
                    let _ = app_clone.emit_to(POMODORO_LABEL, "pomodoro-native-hover", false);
                }
                last_hovered = None;
                std::thread::sleep(Duration::from_millis(HOVER_IDLE_TICK_MS));
                continue;
            };
            let Some(win) = app_clone.get_webview_window(POMODORO_LABEL) else {
                last_hovered = None;
                std::thread::sleep(Duration::from_millis(HOVER_IDLE_TICK_MS));
                continue;
            };
            if !win.is_visible().unwrap_or(false) || rt.drag_active.load(Ordering::Relaxed) {
                last_hovered = None;
                std::thread::sleep(Duration::from_millis(HOVER_IDLE_TICK_MS));
                continue;
            }

            let sync_gen = rt.hover_sync_gen.load(Ordering::Relaxed);
            let force_emit = sync_gen != last_sync_gen;
            if force_emit {
                last_sync_gen = sync_gen;
            }

            if let (Some((cx, cy)), Ok(pos), Ok(size)) = (
                floating_window::win_get_cursor_pos(),
                win.desktop_position(),
                win.desktop_size(),
            ) {
                let win_rect = (
                    pos.x,
                    pos.y,
                    pos.x + size.width as i32,
                    pos.y + size.height as i32,
                );
                let scale = win.desktop_scale();
                let collapsed = dock_collapsed(&app_clone);
                let slim_fin = is_dock_slim_active(&app_clone);
                let mut hovered = cursor_in_pomodoro_hover_zone(
                    dock.edge,
                    collapsed,
                    slim_fin,
                    win_rect,
                    scale,
                    cx,
                    cy,
                );
                if collapsed && hovered {
                    if floating_window::win_is_primary_mouse_button_down() {
                        hovered = false;
                    } else {
                        let (always_on_top, _) = read_prefs(&app_clone);
                        let floating_behind_pomo =
                            always_on_top && floating_window::is_floating_layer_desktop(&app_clone);
                        if !floating_behind_pomo {
                            if let Some((sl, st, sr, sb)) =
                                floating_window::active_sidebar_rect(&app_clone)
                            {
                                if cx >= sl && cx < sr && cy >= st && cy < sb {
                                    hovered = false;
                                }
                            }
                        }
                    }
                }
                if last_hovered != Some(hovered) || force_emit {
                    last_hovered = Some(hovered);
                    let _ = app_clone.emit_to(POMODORO_LABEL, "pomodoro-native-hover", hovered);
                }
            }

            std::thread::sleep(Duration::from_millis(HOVER_WATCH_TICK_MS));
        }

        if let Some(rt) = app_clone.try_state::<PomodoroWindowRuntime>() {
            rt.hover_watcher_started.store(false, Ordering::SeqCst);
        }
    });
}

fn ensure_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window(POMODORO_LABEL) {
        return Ok(existing);
    }

    let rt = app.state::<PomodoroWindowRuntime>();
    let _guard = rt
        .create_lock
        .lock()
        .map_err(|_| "番茄浮窗创建锁不可用".to_string())?;
    if let Some(existing) = app.get_webview_window(POMODORO_LABEL) {
        return Ok(existing);
    }

    let saved_dock = read_setting(app, KEY_DOCK)
        .and_then(|value| serde_json::from_str::<DockPosition>(&value).ok());
    let dock = saved_dock.filter(|&d| is_dock_position_valid(d));
    if saved_dock.is_some() && dock.is_none() {
        let _ = write_setting(app, KEY_DOCK, "null");
    }
    if let Ok(mut saved) = rt.dock.lock() {
        *saved = dock;
    }
    let pinned = read_setting(app, "pomodoro.keep_docked_visible").is_some_and(|s| s == "true");
    rt.dock_collapsed.store(dock.is_some() && !pinned, Ordering::SeqCst);
    let mini = read_mini(app);
    let (always_on_top, avoid_sidebar) = read_prefs(app);
    let (w_log, h_log) = logical_size_for_mode(app, mini);

    let window = tauri::WebviewWindowBuilder::new(
        app,
        POMODORO_LABEL,
        WebviewUrl::App("index.html?window=pomodoro".into()),
    )
    .title("今序 · 番茄专注")
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .skip_taskbar(true)
    .resizable(false)
    .inner_size(w_log, h_log)
    .always_on_top(always_on_top)
    .visible(false)
    .focused(false)
    .accept_first_mouse(true)
    .initialization_script(concat!(
        "window.__DAYWEAVE_POMODORO_WINDOW__ = true;\n",
        "window.addEventListener('contextmenu', function (e) { e.preventDefault(); }, true);"
    ))
    .build()
    .map_err(|e| format!("创建独立番茄浮窗失败：{e}"))?;

    let _ = window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
    floating_window::configure_pomodoro_window(&window, always_on_top);
    #[cfg(target_os = "macos")]
    ensure_hover_watcher(app);

    if let Some(dock) = dock {
        let (px, py) = dock.probe_point();
        let work = floating_window::win_monitor_work_rect(px, py);
        let scale = floating_window::win_monitor_scale_factor(&window, px, py);
        let (w_phys, h_phys) = fit_pomodoro_size_to_work_rect(w_log, h_log, scale, work);
        let (x, y) = dock.origin(w_phys, h_phys, work);
        let _ = floating_window::win_set_rect_sync(&window, x, y, w_phys, h_phys);
        return Ok(window);
    }

    let probe = active_probe_point(app);
    let work_rect = floating_window::win_monitor_work_rect(probe.0, probe.1);
    let scale = floating_window::win_monitor_scale_factor(&window, probe.0, probe.1);
    let (w_phys, h_phys) = fit_pomodoro_size_to_work_rect(w_log, h_log, scale, work_rect);
    let gap_px = (SIDEBAR_AVOID_GAP_LOGICAL * scale).round() as i32;
    let sidebar_rect = floating_window::active_sidebar_rect(app);

    let (anchor_x, anchor_y) = match current_anchor_position(app) {
        Some((ax, ay)) if floating_window::win_is_point_on_any_monitor(ax, ay) => (
            ax.clamp(work_rect.0, (work_rect.2 - w_phys).max(work_rect.0)),
            ay.clamp(work_rect.1, (work_rect.3 - h_phys).max(work_rect.1)),
        ),
        _ => compute_default_pos(w_phys, h_phys, work_rect, sidebar_rect, gap_px),
    };
    save_anchor_position(app, anchor_x, anchor_y);

    let (eff_x, eff_y, dodging) = compute_avoidance_pos(
        anchor_x,
        anchor_y,
        w_phys,
        h_phys,
        work_rect,
        sidebar_rect,
        avoid_sidebar,
        gap_px,
    );
    rt.dodging.store(dodging, Ordering::SeqCst);
    let _ = floating_window::win_set_rect_sync(&window, eff_x, eff_y, w_phys, h_phys);
    Ok(window)
}

fn clear_interaction_state(app: &AppHandle) {
    if let Some(rt) = app.try_state::<PomodoroWindowRuntime>() {
        rt.drag_active.store(false, Ordering::SeqCst);
        if let Ok(mut g) = rt.drag_session.lock() {
            *g = None;
        }
        if let Ok(mut g) = rt.resize_session.lock() {
            *g = None;
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToggleWindowAction {
    Hide,
    Show,
}

pub fn decide_toggle_window_action(is_visible: bool) -> ToggleWindowAction {
    if is_visible {
        ToggleWindowAction::Hide
    } else {
        ToggleWindowAction::Show
    }
}

pub fn open_window(app: &AppHandle, expand_if_mini: bool) -> Result<PomodoroWindowStateDto, String> {
    floating_window::win_invalidate_work_area_cache();
    clear_interaction_state(app);
    if expand_if_mini && read_mini(app) {
        let _ = write_setting(app, KEY_MINI, "false");
    }
    let win = ensure_window(app)?;
    if let Some(rt) = app.try_state::<PomodoroWindowRuntime>() {
        // Explicit open/reveal should always present an actionable card instead of staying hidden in an edge tab.
        if let Some(d) = current_dock(app) {
            if !is_dock_position_valid(d) {
                if let Ok(mut guard) = rt.dock.lock() {
                    *guard = None;
                }
                let _ = write_setting(app, KEY_DOCK, "null");
            }
        }
        rt.dock_collapsed.store(false, Ordering::SeqCst);
    }
    sync_sidebar_avoidance_internal(app, false);
    let _ = win.unminimize();
    win.show().map_err(|e| format!("显示番茄浮窗失败：{e}"))?;
    let (always_on_top, _) = read_prefs(app);
    let _ = win.set_always_on_top(always_on_top);
    let _ = win.set_focus();
    floating_window::win_force_repaint(&win);
    let state = read_state(app);
    emit_state(app);
    Ok(state)
}

pub fn close_window(app: &AppHandle) -> Result<PomodoroWindowStateDto, String> {
    clear_interaction_state(app);
    if let Some(rt) = app.try_state::<PomodoroWindowRuntime>() {
        rt.anim_gen.fetch_add(1, Ordering::SeqCst);
        rt.dodging.store(false, Ordering::SeqCst);
    }
    if let Some(win) = app.get_webview_window(POMODORO_LABEL) {
        win.hide().map_err(|e| format!("隐藏番茄浮窗失败：{e}"))?;
    }
    let state = read_state(app);
    emit_state(app);
    Ok(state)
}

pub fn toggle_window(app: &AppHandle) -> Result<PomodoroWindowStateDto, String> {
    let is_visible = app
        .get_webview_window(POMODORO_LABEL)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    match decide_toggle_window_action(is_visible) {
        ToggleWindowAction::Hide => close_window(app),
        ToggleWindowAction::Show => open_window(app, false),
    }
}

/// Reveal the final countdown without taking keyboard focus.
pub fn reveal_for_ending(app: &AppHandle) {
    reveal_timer(app, false, false);
}

pub fn show_phase_notice(app: &AppHandle, waiting_for_user: bool) -> bool {
    reveal_timer(app, true, waiting_for_user)
}

fn reveal_timer(app: &AppHandle, completed: bool, waiting_for_user: bool) -> bool {
    let Ok(win) = ensure_window(app) else {
        return false;
    };
    let (always_on_top, _) = read_prefs(app);
    let _ = win.set_always_on_top(always_on_top);
    let rt = app.state::<PomodoroWindowRuntime>();
    if completed && !rt.drag_active.load(Ordering::SeqCst) {
        rt.dock_collapsed.store(false, Ordering::SeqCst);
    }
    sync_sidebar_avoidance_internal(app, false);
    floating_window::win_raise_no_activate(&win, always_on_top);
    floating_window::win_force_repaint(&win);
    if waiting_for_user {
        if let Some(main) = app.get_webview_window("main").filter(|w| w.is_visible().unwrap_or(false)) {
            floating_window::win_flash_taskbar(&main, 1);
        }
    }
    emit_state(app);
    win.is_visible().unwrap_or(false)
}

pub fn set_mini(app: &AppHandle, mini: bool) -> Result<PomodoroWindowStateDto, String> {
    if current_dock(app).is_some() {
        return set_dock_collapsed(app, mini);
    }
    let prev_mini = read_mini(app);
    write_setting(app, KEY_MINI, if mini { "true" } else { "false" })?;
    if let Some(win) = app.get_webview_window(POMODORO_LABEL) {
        let (prev_w_log, prev_h_log) = logical_size_for_mode(app, prev_mini);
        let (next_w_log, next_h_log) = logical_size_for_mode(app, mini);

        if let Some((ax, ay)) = current_anchor_position(app).or_else(|| {
            win.desktop_position().ok().map(|p| (p.x, p.y))
        }) {
            let (probe_x, probe_y) = probe_point_for_anchor(&win, ax, ay, prev_w_log, prev_h_log);
            let work_rect = floating_window::win_monitor_work_rect(probe_x, probe_y);
            let scale = floating_window::win_monitor_scale_factor(&win, probe_x, probe_y);
            let (prev_w_phys, _) =
                fit_pomodoro_size_to_work_rect(prev_w_log, prev_h_log, scale, work_rect);
            let (next_w_phys, next_h_phys) =
                fit_pomodoro_size_to_work_rect(next_w_log, next_h_log, scale, work_rect);
            let (next_ax, next_ay) =
                compute_resize_anchor_pos(ax, ay, prev_w_phys, next_w_phys, next_h_phys, work_rect);
            save_anchor_position(app, next_ax, next_ay);
        }

        sync_sidebar_avoidance_internal(app, false);
    }
    let state = read_state(app);
    emit_state(app);
    Ok(state)
}

pub fn set_expanded_height(app: &AppHandle, height: f64) -> Result<(), String> {
    let clamped = height.clamp(EXPANDED_MIN_HEIGHT, EXPANDED_MAX_HEIGHT).round();
    if let Some(rt) = app.try_state::<PomodoroWindowRuntime>() {
        if let Ok(mut guard) = rt.expanded_height.lock() {
            if (*guard - clamped).abs() < 1.0 {
                return Ok(());
            }
            *guard = clamped;
        }
    }
    if !read_mini(app) {
        if app.get_webview_window(POMODORO_LABEL).is_some() {
            sync_sidebar_avoidance_internal(app, false);
        }
    }
    Ok(())
}

pub fn set_mini_width(app: &AppHandle, width: f64) -> Result<(), String> {
    // Respect manual user edge-resize dimensions; auto title-fit only applies in auto mode.
    if is_mini_custom_size(app) {
        return Ok(());
    }
    let clamped = width.clamp(MINI_MIN_WIDTH, MINI_MAX_WIDTH).round();
    let prev_width = if let Some(rt) = app.try_state::<PomodoroWindowRuntime>() {
        if let Ok(mut guard) = rt.mini_width.lock() {
            let prev = *guard;
            if (prev - clamped).abs() < 1.0 {
                return Ok(());
            }
            *guard = clamped;
            prev
        } else {
            MINI_DEFAULT_WIDTH
        }
    } else {
        MINI_DEFAULT_WIDTH
    };

    if read_mini(app) {
        if let Some(win) = app.get_webview_window(POMODORO_LABEL) {
            let cur_h = current_mini_height(app);
            if let Some((ax, ay)) = current_anchor_position(app).or_else(|| {
                win.desktop_position().ok().map(|p| (p.x, p.y))
            }) {
                let (probe_x, probe_y) = probe_point_for_anchor(&win, ax, ay, prev_width, cur_h);
                let work_rect = floating_window::win_monitor_work_rect(probe_x, probe_y);
                let scale = floating_window::win_monitor_scale_factor(&win, probe_x, probe_y);
                let (prev_w_phys, _) =
                    fit_pomodoro_size_to_work_rect(prev_width, cur_h, scale, work_rect);
                let (next_w_phys, h_phys) =
                    fit_pomodoro_size_to_work_rect(clamped, cur_h, scale, work_rect);
                let (next_ax, next_ay) =
                    compute_resize_anchor_pos(ax, ay, prev_w_phys, next_w_phys, h_phys, work_rect);
                save_anchor_position(app, next_ax, next_ay);
            }

            sync_sidebar_avoidance_internal(app, false);
        }
    }
    Ok(())
}

/// Pure geometry for 8-edge/corner capsule resize in physical pixels:
/// anchors the opposite edge (right when dragging W, bottom when dragging N),
/// enforces height-proportional minimum width so controls never crush, and clamps inside `work_rect`.
pub fn compute_edge_resize_rect(
    edge: ResizeEdge,
    start_x: i32,
    start_y: i32,
    start_w: i32,
    start_h: i32,
    dx: i32,
    dy: i32,
    scale: f64,
    work_rect: (i32, i32, i32, i32),
) -> (i32, i32, i32, i32) {
    let (wx0, wy0, wx1, wy1) = work_rect;
    let right = start_x + start_w;
    let bottom = start_y + start_h;

    let min_h = (MINI_MIN_HEIGHT * scale).round() as i32;
    let max_h = (MINI_MAX_HEIGHT * scale).round() as i32;
    let max_w = (MINI_CUSTOM_MAX_WIDTH * scale).round() as i32;

    let (ny, nh) = if edge.has_s() {
        let bound_h = (wy1 - start_y).min(max_h).max(min_h);
        let h = (start_h + dy).clamp(min_h, bound_h);
        (start_y, h)
    } else if edge.has_n() {
        let bound_h = (bottom - wy0).min(max_h).max(min_h);
        let h = (start_h - dy).clamp(min_h, bound_h);
        (bottom - h, h)
    } else {
        (start_y, start_h.clamp(min_h, max_h))
    };

    let next_h_log = (nh as f64) / scale.max(0.5);
    let min_w = (min_mini_window_width_for_height(next_h_log) * scale).round() as i32;

    let (nx, nw) = if edge.has_e() {
        let bound_w = (wx1 - start_x).min(max_w).max(min_w);
        let w = (start_w + dx).clamp(min_w, bound_w);
        (start_x, w)
    } else if edge.has_w() {
        let bound_w = (right - wx0).min(max_w).max(min_w);
        let w = (start_w - dx).clamp(min_w, bound_w);
        (right - w, w)
    } else if start_w < min_w {
        let w = min_w.min((wx1 - wx0).max(min_w));
        let center_x = start_x + start_w / 2;
        let x = if center_x > (wx0 + wx1) / 2 {
            (right - w).max(wx0)
        } else {
            start_x.min((wx1 - w).max(wx0))
        };
        (x, w)
    } else {
        (start_x, start_w)
    };

    let clamped_x = nx.clamp(wx0, (wx1 - nw).max(wx0));
    let clamped_y = ny.clamp(wy0, (wy1 - nh).max(wy0));
    (clamped_x, clamped_y, nw, nh)
}

pub fn begin_mini_resize(app: &AppHandle, edge_str: &str) -> Result<(), String> {
    if !read_mini(app) {
        return Ok(());
    }
    let Some(edge) = ResizeEdge::parse(edge_str) else {
        return Err("无效的缩放方向".into());
    };
    let Some(win) = app.get_webview_window(POMODORO_LABEL) else {
        return Ok(());
    };
    let Some((cx, cy)) = floating_window::win_get_cursor_pos() else {
        return Ok(());
    };
    let pos = win.desktop_position().map_err(|e| e.to_string())?;
    let size = win.desktop_size().map_err(|e| e.to_string())?;
    let mid_x = pos.x + (size.width as i32) / 2;
    let mid_y = pos.y + (size.height as i32) / 2;
    let scale = floating_window::win_monitor_scale_factor(&win, mid_x, mid_y);
    let work_rect = floating_window::win_monitor_work_rect(mid_x, mid_y);

    let rt = app.state::<PomodoroWindowRuntime>();
    rt.anim_gen.fetch_add(1, Ordering::SeqCst);
    if let Ok(mut guard) = rt.resize_session.lock() {
        *guard = Some(ResizeSession {
            edge,
            start_cursor_x: cx,
            start_cursor_y: cy,
            start_x: pos.x,
            start_y: pos.y,
            start_w: size.width as i32,
            start_h: size.height as i32,
            scale,
            work_rect,
        });
        rt.drag_active.store(true, Ordering::SeqCst);
    }
    Ok(())
}

pub fn update_mini_resize(app: &AppHandle) -> Result<(), String> {
    let rt = app.state::<PomodoroWindowRuntime>();
    let session = rt.resize_session.lock().ok().and_then(|g| *g);
    let Some(s) = session else {
        return Ok(());
    };
    let Some(win) = app.get_webview_window(POMODORO_LABEL) else {
        return Ok(());
    };
    let Some((cx, cy)) = floating_window::win_get_cursor_pos() else {
        return Ok(());
    };
    let (nx, ny, nw, nh) = compute_edge_resize_rect(
        s.edge,
        s.start_x,
        s.start_y,
        s.start_w,
        s.start_h,
        cx - s.start_cursor_x,
        cy - s.start_cursor_y,
        s.scale,
        s.work_rect,
    );
    floating_window::win_set_rect_direct(&win, nx, ny, nw, nh);
    Ok(())
}

pub fn end_mini_resize(app: &AppHandle) -> Result<PomodoroWindowStateDto, String> {
    let rt = app.state::<PomodoroWindowRuntime>();
    let session = rt.resize_session.lock().ok().and_then(|mut g| g.take());
    rt.drag_active.store(false, Ordering::SeqCst);
    if let Some(s) = session {
        if let Some(win) = app.get_webview_window(POMODORO_LABEL) {
            // Apply the final cursor sample on release so fast drags never drop the trailing delta.
            if let Some((cx, cy)) = floating_window::win_get_cursor_pos() {
                let (nx, ny, nw, nh) = compute_edge_resize_rect(
                    s.edge,
                    s.start_x,
                    s.start_y,
                    s.start_w,
                    s.start_h,
                    cx - s.start_cursor_x,
                    cy - s.start_cursor_y,
                    s.scale,
                    s.work_rect,
                );
                floating_window::win_set_rect_direct(&win, nx, ny, nw, nh);
            }
            if let (Ok(pos), Ok(size)) = (win.desktop_position(), win.desktop_size()) {
                let scale = s.scale.max(0.5);
                let h_log = ((size.height as f64) / scale).clamp(MINI_MIN_HEIGHT, MINI_MAX_HEIGHT).round();
                let min_w_log = min_mini_window_width_for_height(h_log);
                let w_log = ((size.width as f64) / scale).clamp(min_w_log, MINI_CUSTOM_MAX_WIDTH).round();

                if let Ok(mut g) = rt.mini_width.lock() {
                    *g = w_log;
                }
                if let Ok(mut g) = rt.mini_height.lock() {
                    *g = h_log;
                }
                rt.mini_custom_loaded.store(true, Ordering::SeqCst);
                rt.mini_custom_size.store(true, Ordering::SeqCst);
                let _ = write_setting(app, KEY_MINI_CUSTOM, "true");
                let _ = write_setting(app, KEY_MINI_WIDTH, &w_log.to_string());
                let _ = write_setting(app, KEY_MINI_HEIGHT, &h_log.to_string());

                let (cx, cy) = floating_window::win_clamp_to_work_area(
                    pos.x,
                    pos.y,
                    size.width as i32,
                    size.height as i32,
                );
                save_anchor_position(app, cx, cy);
            }
        }
        sync_sidebar_avoidance_internal(app, true);
    }
    let state = read_state(app);
    emit_state(app);
    Ok(state)
}

pub fn reset_mini_size(app: &AppHandle) -> Result<PomodoroWindowStateDto, String> {
    let rt = app.state::<PomodoroWindowRuntime>();
    rt.mini_custom_loaded.store(true, Ordering::SeqCst);
    rt.mini_custom_size.store(false, Ordering::SeqCst);
    let prev_w = current_mini_width(app);
    if let Ok(mut g) = rt.mini_height.lock() {
        *g = MINI_HEIGHT;
    }
    if let Ok(mut g) = rt.mini_width.lock() {
        *g = MINI_DEFAULT_WIDTH;
    }
    let _ = write_setting(app, KEY_MINI_CUSTOM, "false");
    let _ = write_setting(app, KEY_MINI_HEIGHT, &MINI_HEIGHT.to_string());
    let _ = write_setting(app, KEY_MINI_WIDTH, &MINI_DEFAULT_WIDTH.to_string());

    if read_mini(app) {
        if let Some(win) = app.get_webview_window(POMODORO_LABEL) {
            if let Some((ax, ay)) = current_anchor_position(app).or_else(|| {
                win.desktop_position().ok().map(|p| (p.x, p.y))
            }) {
                let (probe_x, probe_y) = probe_point_for_anchor(&win, ax, ay, prev_w, MINI_HEIGHT);
                let work_rect = floating_window::win_monitor_work_rect(probe_x, probe_y);
                let scale = floating_window::win_monitor_scale_factor(&win, probe_x, probe_y);
                let (prev_w_phys, _) =
                    fit_pomodoro_size_to_work_rect(prev_w, MINI_HEIGHT, scale, work_rect);
                let (next_w_phys, h_phys) = fit_pomodoro_size_to_work_rect(
                    MINI_DEFAULT_WIDTH,
                    MINI_HEIGHT,
                    scale,
                    work_rect,
                );
                let (next_ax, next_ay) =
                    compute_resize_anchor_pos(ax, ay, prev_w_phys, next_w_phys, h_phys, work_rect);
                save_anchor_position(app, next_ax, next_ay);
            }
            sync_sidebar_avoidance_internal(app, false);
        }
    }
    let state = read_state(app);
    emit_state(app);
    Ok(state)
}

pub fn apply_settings(app: &AppHandle, always_on_top: bool, _avoid_sidebar: bool) {
    if let Some(win) = app.get_webview_window(POMODORO_LABEL) {
        let _ = win.set_always_on_top(always_on_top);
        floating_window::configure_pomodoro_window(&win, always_on_top);
    }
    sync_sidebar_avoidance_internal(app, true);
    emit_state(app);
}

pub fn sync_sidebar_avoidance(app: &AppHandle) {
    sync_sidebar_avoidance_internal(app, true);
}

/// Immediately realign an existing Pomodoro window (docked or undocked) when the effective desktop
/// work area shifts (e.g., when a third-party desktop bar like DeskGlaze starts or exits).
pub fn sync_work_area_change(app: &AppHandle) {
    let Some(rt) = app.try_state::<PomodoroWindowRuntime>() else {
        return;
    };
    if rt.drag_active.load(Ordering::SeqCst)
        || rt.resize_session.lock().ok().is_some_and(|g| g.is_some())
    {
        return;
    }
    let Some(win) = app.get_webview_window(POMODORO_LABEL) else {
        return;
    };
    sync_sidebar_avoidance_internal(app, false);
    if win.is_visible().unwrap_or(false) {
        let (always_on_top, _) = read_prefs(app);
        if always_on_top {
            floating_window::win_raise_visible_no_activate(&win, true);
        }
    }
}

/// Re-assert `HWND_TOPMOST` if a visible always-on-top Pomodoro window lost its topmost bit.
pub fn verify_topmost_if_needed(app: &AppHandle) {
    let Some(win) = app.get_webview_window(POMODORO_LABEL) else {
        return;
    };
    if !win.is_visible().unwrap_or(false) {
        return;
    }
    let (always_on_top, _) = read_prefs(app);
    if always_on_top {
        floating_window::win_verify_window_topmost(&win);
    }
}

/// Sync the collapsed docked window's native size and state when timer status toggles between
/// paused/idle (10px edge fin) and active countdown (compact side tab or slim top bar).
pub fn sync_dock_collapsed_surface(app: &AppHandle) {
    let Some(rt) = app.try_state::<PomodoroWindowRuntime>() else {
        return;
    };
    if current_dock(app).is_none() || !dock_collapsed(app) || rt.drag_active.load(Ordering::SeqCst) {
        return;
    }
    sync_sidebar_avoidance_internal(app, false);
    emit_state(app);
}

fn set_dock_collapsed(app: &AppHandle, collapsed: bool) -> Result<PomodoroWindowStateDto, String> {
    let rt = app.state::<PomodoroWindowRuntime>();
    if current_dock(app).is_some() && !rt.drag_active.load(Ordering::SeqCst)
        && rt.dock_collapsed.swap(collapsed, Ordering::SeqCst) != collapsed
    {
        sync_sidebar_avoidance_internal(app, false);
        #[cfg(target_os = "macos")]
        {
            if !collapsed {
                if let Some(win) = app.get_webview_window(POMODORO_LABEL) {
                    let (always_on_top, _) = read_prefs(app);
                    floating_window::win_raise_no_activate(&win, always_on_top);
                }
            }
            rt.hover_sync_gen.fetch_add(1, Ordering::SeqCst);
        }
        emit_state(app);
    }
    Ok(read_state(app))
}

fn sync_sidebar_avoidance_internal(app: &AppHandle, animate: bool) {
    let Some(rt) = app.try_state::<PomodoroWindowRuntime>() else {
        return;
    };
    if rt.drag_active.load(Ordering::SeqCst) {
        return;
    }
    let Some(win) = app.get_webview_window(POMODORO_LABEL) else {
        return;
    };
    let mut dock = current_dock(app);
    let mut dock_released = false;
    if let Some(d) = dock {
        if !is_dock_position_valid(d) {
            if let Ok(mut guard) = rt.dock.lock() {
                *guard = None;
            }
            let _ = write_setting(app, KEY_DOCK, "null");
            rt.dock_collapsed.store(false, Ordering::SeqCst);
            dock = None;
            dock_released = true;
        }
    }

    let mini = read_mini(app);
    let (w_log, h_log) = logical_size_for_mode(app, mini);

    let ((anchor_x, anchor_y), work_rect, w_phys, h_phys, scale) = if let Some(dock) = dock {
        let (px, py) = dock.probe_point();
        let work = floating_window::win_monitor_work_rect(px, py);
        let scale = floating_window::win_monitor_scale_factor(&win, px, py);
        let (w_phys, h_phys) = fit_pomodoro_size_to_work_rect(w_log, h_log, scale, work);
        (dock.origin(w_phys, h_phys, work), work, w_phys, h_phys, scale)
    } else if dock_released {
        let (raw_x, raw_y) = win
            .desktop_position()
            .ok()
            .map(|p| (p.x, p.y))
            .or_else(|| current_anchor_position(app))
            .unwrap_or((120, 120));
        let (probe_x, probe_y) = win
            .desktop_size()
            .ok()
            .map(|s| (raw_x + (s.width as i32) / 2, raw_y + (s.height as i32) / 2))
            .unwrap_or_else(|| probe_point_for_anchor(&win, raw_x, raw_y, w_log, h_log));
        let work = floating_window::win_monitor_work_rect(probe_x, probe_y);
        let scale = floating_window::win_monitor_scale_factor(&win, probe_x, probe_y);
        let (w_phys, h_phys) = fit_pomodoro_size_to_work_rect(w_log, h_log, scale, work);
        let ax = raw_x.clamp(work.0, (work.2 - w_phys).max(work.0));
        let ay = raw_y.clamp(work.1, (work.3 - h_phys).max(work.1));
        save_anchor_position(app, ax, ay);
        ((ax, ay), work, w_phys, h_phys, scale)
    } else {
        let Some((x, y)) = current_anchor_position(app)
            .filter(|(ax, ay)| floating_window::win_is_point_on_any_monitor(*ax, *ay))
            .or_else(|| win.desktop_position().ok().map(|p| (p.x, p.y)))
        else {
            return;
        };
        let (probe_x, probe_y) = probe_point_for_anchor(&win, x, y, w_log, h_log);
        let work = floating_window::win_monitor_work_rect(probe_x, probe_y);
        let scale = floating_window::win_monitor_scale_factor(&win, probe_x, probe_y);
        let (w_phys, h_phys) = fit_pomodoro_size_to_work_rect(w_log, h_log, scale, work);
        ((x, y), work, w_phys, h_phys, scale)
    };
    let gap_px = (SIDEBAR_AVOID_GAP_LOGICAL * scale).round() as i32;

    let (_, avoid_sidebar) = read_prefs(app);
    let sidebar_rect = floating_window::active_sidebar_rect(app);
    let (eff_x, eff_y, dodging) = compute_avoidance_pos(
        anchor_x,
        anchor_y,
        w_phys,
        h_phys,
        work_rect,
        sidebar_rect,
        avoid_sidebar,
        gap_px,
    );

    let prev_dodging = rt.dodging.swap(dodging, Ordering::SeqCst);
    let visible = win.is_visible().unwrap_or(false);
    let moved = win
        .desktop_position()
        .ok()
        .is_none_or(|p| (p.x - eff_x).abs() > 1 || (p.y - eff_y).abs() > 1);
    let resized = win.desktop_size().is_ok_and(|s| {
        (s.width as i32 - w_phys).abs() > 1 || (s.height as i32 - h_phys).abs() > 1
    });
    if resized || dock_released || (dock.is_some() && !animate && moved) {
        // Change the native hit area and position together on the window UI thread so
        // transparent WebView2 surfaces never desync or freeze across threads, and mixed-DPI
        // target dimensions are applied atomically.
        rt.anim_gen.fetch_add(1, Ordering::SeqCst);
        let _ = floating_window::win_set_rect_sync(&win, eff_x, eff_y, w_phys, h_phys);
        if visible {
            floating_window::win_force_repaint(&win);
        }
    } else if moved {
        if animate && visible {
            animate_window_to(app, &win, eff_x, eff_y);
        } else {
            rt.anim_gen.fetch_add(1, Ordering::SeqCst);
            let _ = floating_window::win_set_rect_sync(&win, eff_x, eff_y, w_phys, h_phys);
            if visible {
                floating_window::win_force_repaint(&win);
            }
        }
    }
    #[cfg(target_os = "macos")]
    if prev_dodging != dodging || dock_released || moved || resized {
        rt.hover_sync_gen.fetch_add(1, Ordering::SeqCst);
    }
    if prev_dodging != dodging || dock_released {
        emit_state(app);
    }
}

pub fn begin_drag(app: &AppHandle) -> Result<(), String> {
    let Some(win) = app.get_webview_window(POMODORO_LABEL) else {
        return Ok(());
    };
    let Some((cx, cy)) = floating_window::win_get_cursor_pos() else {
        return Ok(());
    };
    let rt = app.state::<PomodoroWindowRuntime>();
    rt.anim_gen.fetch_add(1, Ordering::SeqCst);
    let pos = win.desktop_position().map_err(|e| e.to_string())?;
    if let Ok(mut guard) = rt.drag_session.lock() {
        *guard = Some(DragSession {
            start_cursor_x: cx,
            start_cursor_y: cy,
            start_win_x: pos.x,
            start_win_y: pos.y,
        });
        rt.drag_active.store(true, Ordering::SeqCst);
    }
    Ok(())
}

fn docked_drag_position(
    start_x: i32,
    start_y: i32,
    dx: i32,
    dy: i32,
    win_w: i32,
    win_h: i32,
    dock_edge: DockEdge,
    same_monitor: bool,
    work: (i32, i32, i32, i32),
    release: i32,
) -> (i32, i32) {
    let inward = docked_drag_inward_delta(dock_edge, dx, dy);
    if inward > release || !same_monitor {
        return (start_x + dx, start_y + dy);
    }
    match dock_edge {
        DockEdge::Left | DockEdge::Right => {
            let clamped_y = (start_y + dy).clamp(work.1, (work.3 - win_h).max(work.1));
            (start_x, clamped_y)
        }
        DockEdge::Top | DockEdge::Bottom => {
            let clamped_x = (start_x + dx).clamp(work.0, (work.2 - win_w).max(work.0));
            (clamped_x, start_y)
        }
    }
}

pub fn update_drag(app: &AppHandle) -> Result<(), String> {
    let rt = app.state::<PomodoroWindowRuntime>();
    let session = rt.drag_session.lock().ok().and_then(|g| *g);
    let Some(session) = session else {
        return Ok(());
    };
    let Some(win) = app.get_webview_window(POMODORO_LABEL) else {
        return Ok(());
    };
    let Some((cx, cy)) = floating_window::win_get_cursor_pos() else {
        return Ok(());
    };
    let dx = cx - session.start_cursor_x;
    let dy = cy - session.start_cursor_y;
    let (next_x, next_y) = if let Some(dock) = current_dock(app) {
        let (px, py) = dock.probe_point();
        let (dock_mon, dock_work) = floating_window::win_monitor_rect_and_work(px, py);
        let scale = floating_window::win_monitor_scale_factor(&win, px, py);
        let release = (DOCK_RELEASE * scale).round() as i32;
        let same_monitor = floating_window::win_monitor_work_rect(cx, cy) == dock_work;
        let (fallback_w, fallback_h) = match dock.edge {
            DockEdge::Top | DockEdge::Bottom => (DOCK_TOP_WIDTH, DOCK_TOP_HEIGHT),
            DockEdge::Left | DockEdge::Right => (DOCK_SIDE_WIDTH, DOCK_SIDE_HEIGHT),
        };
        let (win_w, win_h) = win
            .desktop_size()
            .map(|s| (s.width as i32, s.height as i32))
            .unwrap_or_else(|_| ((fallback_w * scale).round() as i32, (fallback_h * scale).round() as i32));
        let cand_mid_x = (session.start_win_x + dx).clamp(dock_work.0, (dock_work.2 - win_w).max(dock_work.0)) + win_w / 2;
        let cand_mid_y = (session.start_win_y + dy).clamp(dock_work.1, (dock_work.3 - win_h).max(dock_work.1)) + win_h / 2;
        let edge_still_allowed = is_dock_edge_allowed(
            dock.edge,
            floating_window::win_can_snap_dock_edges(dock_mon, cand_mid_x, cand_mid_y),
        );
        docked_drag_position(
            session.start_win_x,
            session.start_win_y,
            dx,
            dy,
            win_w,
            win_h,
            dock.edge,
            same_monitor && edge_still_allowed,
            dock_work,
            release,
        )
    } else {
        (session.start_win_x + dx, session.start_win_y + dy)
    };
    floating_window::win_move_direct(&win, next_x, next_y);
    Ok(())
}

pub fn end_drag(app: &AppHandle) -> Result<(), String> {
    let rt = app.state::<PomodoroWindowRuntime>();
    let session = rt.drag_session.lock().ok().and_then(|mut g| g.take());
    rt.drag_active.store(false, Ordering::SeqCst);
    let (Some(s), Some(win), Some((cx, cy))) = (
        session,
        app.get_webview_window(POMODORO_LABEL),
        floating_window::win_get_cursor_pos(),
    ) else {
        return Ok(());
    };
    let (mon_rect, work) = floating_window::win_monitor_rect_and_work(cx, cy);
    let scale = floating_window::win_monitor_scale_factor(&win, cx, cy);
    let (dx, dy) = (cx - s.start_cursor_x, cy - s.start_cursor_y);
    if dx.abs().max(dy.abs()) <= (3.0 * scale).round() as i32 {
        sync_sidebar_avoidance_internal(app, false);
        return Ok(());
    }
    let size = win.desktop_size().map_err(|e| e.to_string())?;
    let (w, h) = (size.width as i32, size.height as i32);
    let (x, y) = (s.start_win_x + dx, s.start_win_y + dy);
    let previous = current_dock(app);
    // Evaluate target-monitor snap edges using the fitted size for the destination monitor's DPI
    // so dragging across mixed-DPI displays never false-snaps with stale source-DPI dimensions.
    let (mode_w_log, mode_h_log) = logical_size_for_mode(app, read_mini(app));
    let (eval_w, eval_h) = fit_pomodoro_size_to_work_rect(mode_w_log, mode_h_log, scale, work);
    let allowed_edges =
        floating_window::win_can_snap_dock_edges(mon_rect, x + eval_w / 2, y + eval_h / 2);
    let mut edge = dock_edge_at(
        x,
        y,
        eval_w,
        eval_h,
        work,
        scale,
        previous.map(|d| d.edge),
        allowed_edges,
    );
    if let Some(old) = previous {
        // Dragging along the docked edge (or pushing outward toward the edge / adjacent bar,
        // or sliding while temporarily avoiding the sidebar) stays docked until pulled inward
        // past the release threshold.
        let inward = docked_drag_inward_delta(old.edge, dx, dy);
        let old_allowed = is_dock_edge_allowed(old.edge, allowed_edges);
        let (px, py) = old.probe_point();
        if old_allowed
            && inward <= (DOCK_RELEASE * scale).round() as i32
            && work == floating_window::win_monitor_work_rect(px, py)
        {
            edge = Some(old.edge);
        }
    }

    let compact = dock_collapsed(app) || read_mini(app);
    if let Some(edge) = edge {
        let dock = match edge {
            DockEdge::Left | DockEdge::Right => {
                let half = (DOCK_SIDE_HEIGHT * scale / 2.0).round() as i32;
                let anchor_x = if edge == DockEdge::Left { work.0 } else { work.2 - 1 };
                DockPosition {
                    edge,
                    x: anchor_x,
                    y: work.1,
                    center_x: anchor_x,
                    center_y: (y + eval_h / 2).clamp(work.1 + half, (work.3 - half).max(work.1 + half)),
                }
            }
            DockEdge::Top => {
                let half = (DOCK_TOP_WIDTH * scale / 2.0).round() as i32;
                DockPosition {
                    edge,
                    x: work.0,
                    y: work.1,
                    center_x: (x + eval_w / 2).clamp(work.0 + half, (work.2 - half).max(work.0 + half)),
                    center_y: work.1,
                }
            }
            DockEdge::Bottom => {
                let half = (DOCK_TOP_WIDTH * scale / 2.0).round() as i32;
                let anchor_y = work.3 - 1;
                DockPosition {
                    edge,
                    x: work.0,
                    y: anchor_y,
                    center_x: (x + eval_w / 2).clamp(work.0 + half, (work.2 - half).max(work.0 + half)),
                    center_y: anchor_y,
                }
            }
        };
        write_setting(app, KEY_DOCK, &serde_json::to_string(&dock).map_err(|e| e.to_string())?)?;
        *rt.dock.lock().map_err(|_| "番茄贴边位置不可用")? = Some(dock);
        let pinned = read_setting(app, "pomodoro.keep_docked_visible").is_some_and(|s| s == "true");
        rt.dock_collapsed.store(compact && !pinned, Ordering::SeqCst);
    } else {
        if previous.is_some() {
            write_setting(app, KEY_DOCK, "null")?;
            write_setting(app, KEY_MINI, if compact { "true" } else { "false" })?;
            *rt.dock.lock().map_err(|_| "番茄贴边位置不可用")? = None;
            rt.dock_collapsed.store(false, Ordering::SeqCst);
        }
        let (width, height) = logical_size_for_mode(app, compact);
        let (nw, nh) = fit_pomodoro_size_to_work_rect(width, height, scale, work);
        let left = match previous.map(|d| d.edge) {
            Some(DockEdge::Right) => x + w - nw,
            Some(DockEdge::Top | DockEdge::Bottom) => x + (w - nw) / 2,
            _ => x,
        };
        let top = match previous.map(|d| d.edge) {
            Some(DockEdge::Bottom) => y + h - nh,
            _ => y,
        };
        let ax = left.clamp(work.0, (work.2 - nw).max(work.0));
        let ay = top.clamp(work.1, (work.3 - nh).max(work.1));
        save_anchor_position(app, ax, ay);
        if previous.is_some() || (nw - w).abs() > 1 || (nh - h).abs() > 1 {
            let _ = floating_window::win_set_rect_sync(&win, ax, ay, nw, nh);
        }
    }
    sync_sidebar_avoidance_internal(app, edge.is_none());
    emit_state(app);
    Ok(())
}

// ---- Tauri Commands ----

#[tauri::command]
pub fn get_pomodoro_window_state(app: AppHandle) -> Result<PomodoroWindowStateDto, String> {
    Ok(read_state(&app))
}

#[tauri::command]
pub async fn open_pomodoro_window(
    app: AppHandle,
    expand: Option<bool>,
) -> Result<PomodoroWindowStateDto, String> {
    tauri::async_runtime::spawn_blocking(move || open_window(&app, expand.unwrap_or(false)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn close_pomodoro_window(app: AppHandle) -> Result<PomodoroWindowStateDto, String> {
    tauri::async_runtime::spawn_blocking(move || close_window(&app))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn toggle_pomodoro_window(app: AppHandle) -> Result<PomodoroWindowStateDto, String> {
    tauri::async_runtime::spawn_blocking(move || toggle_window(&app))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn set_pomodoro_dock_collapsed(
    app: AppHandle,
    collapsed: bool,
) -> Result<PomodoroWindowStateDto, String> {
    set_dock_collapsed(&app, collapsed)
}

#[tauri::command]
pub async fn set_pomodoro_window_mini(
    app: AppHandle,
    mini: bool,
) -> Result<PomodoroWindowStateDto, String> {
    tauri::async_runtime::spawn_blocking(move || set_mini(&app, mini))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn set_pomodoro_window_height(app: AppHandle, height: f64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || set_expanded_height(&app, height))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn set_pomodoro_window_mini_width(app: AppHandle, width: f64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || set_mini_width(&app, width))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn begin_pomodoro_drag(app: AppHandle) -> Result<(), String> {
    begin_drag(&app)
}

#[tauri::command]
pub fn update_pomodoro_drag(app: AppHandle) -> Result<(), String> {
    update_drag(&app)
}

#[tauri::command]
pub fn end_pomodoro_drag(app: AppHandle) -> Result<(), String> {
    end_drag(&app)
}

#[tauri::command]
pub fn begin_pomodoro_mini_resize(app: AppHandle, edge: String) -> Result<(), String> {
    begin_mini_resize(&app, &edge)
}

#[tauri::command]
pub fn update_pomodoro_mini_resize(app: AppHandle) -> Result<(), String> {
    update_mini_resize(&app)
}

#[tauri::command]
pub async fn end_pomodoro_mini_resize(app: AppHandle) -> Result<PomodoroWindowStateDto, String> {
    tauri::async_runtime::spawn_blocking(move || end_mini_resize(&app))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn reset_pomodoro_mini_size(app: AppHandle) -> Result<PomodoroWindowStateDto, String> {
    tauri::async_runtime::spawn_blocking(move || reset_mini_size(&app))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snap_has_a_larger_release_threshold_and_supports_all_four_edges_and_negative_monitor_origins() {
        let work = (-1920, 40, 0, 1080);
        let all = (true, true, true, true);
        assert_eq!(dock_edge_at(-1900, 300, 400, 480, work, 1.5, None, all), Some(DockEdge::Left));
        assert_eq!(dock_edge_at(-425, 300, 400, 480, work, 1.5, None, all), None);
        assert_eq!(dock_edge_at(-425, 300, 400, 480, work, 1.5, Some(DockEdge::Right), all), Some(DockEdge::Right));
        assert_eq!(dock_edge_at(-461, 300, 400, 480, work, 1.5, Some(DockEdge::Right), all), None);
        assert_eq!(dock_edge_at(-1930, 300, 400, 480, work, 1.5, Some(DockEdge::Right), all), Some(DockEdge::Left));
        // Top edge snap and release hysteresis
        assert_eq!(dock_edge_at(-900, 56, 368, 480, work, 1.5, None, all), Some(DockEdge::Top));
        assert_eq!(dock_edge_at(-900, 90, 368, 480, work, 1.5, None, all), None);
        assert_eq!(dock_edge_at(-900, 90, 368, 480, work, 1.5, Some(DockEdge::Top), all), Some(DockEdge::Top));
        assert_eq!(dock_edge_at(-900, 105, 368, 480, work, 1.5, Some(DockEdge::Top), all), None);
        // Bottom edge snap and release hysteresis (mirrors Top)
        assert_eq!(dock_edge_at(-900, 1080 - 480 - 16, 368, 480, work, 1.5, None, all), Some(DockEdge::Bottom));
        assert_eq!(dock_edge_at(-900, 1080 - 480 - 50, 368, 480, work, 1.5, None, all), None);
        assert_eq!(
            dock_edge_at(-900, 1080 - 480 - 50, 368, 480, work, 1.5, Some(DockEdge::Bottom), all),
            Some(DockEdge::Bottom)
        );
        assert_eq!(dock_edge_at(-900, 1080 - 480 - 65, 368, 480, work, 1.5, Some(DockEdge::Bottom), all), None);
        // A disallowed bottom edge (multi-monitor inner seam or auto-hide taskbar) neither snaps nor holds.
        let no_bottom = (true, true, true, false);
        assert_eq!(dock_edge_at(-900, 1080 - 480 - 2, 368, 480, work, 1.5, None, no_bottom), None);
        assert_eq!(
            dock_edge_at(-900, 1080 - 480 - 2, 368, 480, work, 1.5, Some(DockEdge::Bottom), no_bottom),
            None
        );
    }

    #[test]
    fn dock_edge_at_skips_inner_monitor_seams() {
        // Left monitor of a side-by-side pair: its right edge is an inner seam.
        let work = (-2240, 72, 0, 1400);
        let seam_right = (true, false, true, true);
        assert_eq!(dock_edge_at(0 - 368, 400, 368, 328, work, 1.5, None, seam_right), None);
        assert_eq!(dock_edge_at(-2240 + 6, 400, 368, 328, work, 1.5, None, seam_right), Some(DockEdge::Left));
        assert_eq!(dock_edge_at(-1300, 72 + 6, 368, 328, work, 1.5, None, seam_right), Some(DockEdge::Top));
        assert_eq!(
            dock_edge_at(-1300, 1400 - 328 - 6, 368, 328, work, 1.5, None, seam_right),
            Some(DockEdge::Bottom)
        );

        // Right monitor: its left edge is the shared seam.
        let work_r = (0, 48, 1920, 1080);
        let seam_left = (false, true, true, true);
        assert_eq!(dock_edge_at(4, 300, 368, 328, work_r, 1.5, None, seam_left), None);
        assert_eq!(dock_edge_at(1920 - 368 - 6, 300, 368, 328, work_r, 1.5, None, seam_left), Some(DockEdge::Right));
        assert_eq!(dock_edge_at(600, 48 + 6, 368, 328, work_r, 1.5, None, seam_left), Some(DockEdge::Top));
        assert_eq!(dock_edge_at(600, 1080 - 328 - 6, 368, 328, work_r, 1.5, None, seam_left), Some(DockEdge::Bottom));

        // Stacked monitors: the shared horizontal seam skips top on the lower screen.
        let lower_seam_top = (true, true, false, true);
        assert_eq!(dock_edge_at(400, 8, 368, 328, (0, 0, 1920, 1080), 1.5, None, lower_seam_top), None);
        assert_eq!(
            dock_edge_at(400, 1080 - 328 - 8, 368, 328, (0, 0, 1920, 1080), 1.5, None, lower_seam_top),
            Some(DockEdge::Bottom)
        );
    }

    #[test]
    fn bottom_dock_probe_origin_size_and_drag_mirror_top() {
        let work = (20, 50, 1920, 1040);
        let mut bottom = DockPosition { edge: DockEdge::Bottom, x: 20, y: 1039, center_x: 960, center_y: 1039 };
        assert_eq!(bottom.probe_point(), (960, 1039));
        assert_eq!(bottom.origin(368, 300, work), (776, 1040 - 300));
        assert_eq!(bottom.origin(238, 48, work), (841, 1040 - 48));
        bottom.center_x = 1880;
        assert_eq!(bottom.origin(368, 300, work), (1920 - 368, 1040 - 300));
        // Bottom shares the horizontal (Top) logical sizes in fin, running tab and expanded forms.
        assert_eq!(logical_size_for_dock(DockEdge::Bottom, true, true, 312.0), (108.0, 10.0));
        assert_eq!(logical_size_for_dock(DockEdge::Bottom, true, false, 312.0), (238.0, 48.0));
        assert_eq!(logical_size_for_dock(DockEdge::Bottom, false, true, 340.0), (368.0, 328.0));

        // Bottom edge drag: horizontal slide clamps to the work width and keeps start_y pinned.
        let work1 = (0, 0, 1920, 1040);
        assert_eq!(
            docked_drag_position(840, 992, 180, -18, 238, 48, DockEdge::Bottom, true, work1, 40),
            (1020, 992)
        );
        assert_eq!(
            docked_drag_position(100, 992, -300, -12, 238, 48, DockEdge::Bottom, true, work1, 40),
            (0, 992)
        );
        assert_eq!(
            docked_drag_position(1600, 992, 400, -10, 238, 48, DockEdge::Bottom, true, work1, 40),
            (1920 - 238, 992)
        );
        // Pushing outward (downward into the bottom taskbar) stays pinned and keeps inward delta <= 0.
        assert_eq!(
            docked_drag_position(840, 992, 10, 60, 238, 48, DockEdge::Bottom, true, work1, 40),
            (850, 992)
        );
        assert!(docked_drag_inward_delta(DockEdge::Bottom, -200, 60) <= 40);
        assert!(docked_drag_inward_delta(DockEdge::Top, -200, -60) <= 40);
        assert!(docked_drag_inward_delta(DockEdge::Left, -60, 120) <= 40);
        assert!(docked_drag_inward_delta(DockEdge::Right, 60, 120) <= 40);
        // Pulling upward past the release threshold detaches from the bottom edge.
        assert_eq!(
            docked_drag_position(840, 992, 20, -72, 238, 48, DockEdge::Bottom, true, work1, 40),
            (860, 920)
        );
        assert!(docked_drag_inward_delta(DockEdge::Bottom, 20, -72) > 40);
    }

    #[test]
    fn dock_expansion_preserves_center_and_anchor_near_the_taskbar() {
        let work = (20, 50, 1920, 1040);
        let mut dock = DockPosition { edge: DockEdge::Right, x: 1919, y: 50, center_x: 1919, center_y: 500 };
        assert_eq!(dock.origin(130, 76, work), (1790, 462));
        assert_eq!(dock.origin(10, 84, work), (1910, 458));
        assert_eq!(dock.origin(356, 312, work), (1564, 344));
        dock.center_y = 990;
        assert_eq!(dock.origin(356, 452, work), (1564, 588));
        assert_eq!(dock.origin(130, 76, work), (1790, 952));
        dock.edge = DockEdge::Left;
        dock.center_y = 96;
        assert_eq!(dock.origin(356, 312, work), (20, 50));
        assert_eq!(dock.origin(10, 84, work), (20, 54));
        // Top dock preserves center_x and clamps inside monitor horizontal work bounds
        let mut top = DockPosition { edge: DockEdge::Top, x: 20, y: 50, center_x: 960, center_y: 50 };
        assert_eq!(top.origin(238, 48, work), (841, 50));
        assert_eq!(top.origin(108, 10, work), (906, 50));
        assert_eq!(top.origin(368, 300, work), (776, 50));
        top.center_x = 1880;
        assert_eq!(top.origin(368, 300, work), (1552, 50));
    }

    #[test]
    fn legacy_dock_position_json_deserializes_with_defaults() {
        let legacy: DockPosition = serde_json::from_str(r#"{"edge":"right","x":1919,"center_y":500}"#).unwrap();
        assert_eq!(legacy.edge, DockEdge::Right);
        assert_eq!(legacy.probe_point(), (1919, 500));
        assert_eq!(legacy.origin(10, 84, (0, 0, 1920, 1040)), (1910, 458));
    }

    #[test]
    fn logical_size_for_dock_switches_between_fin_running_tab_and_expanded() {
        assert_eq!(logical_size_for_dock(DockEdge::Right, true, true, 312.0), (10.0, 84.0));
        assert_eq!(logical_size_for_dock(DockEdge::Left, true, true, 312.0), (10.0, 84.0));
        assert_eq!(logical_size_for_dock(DockEdge::Top, true, true, 312.0), (108.0, 10.0));
        assert_eq!(logical_size_for_dock(DockEdge::Right, true, false, 312.0), (130.0, 76.0));
        assert_eq!(logical_size_for_dock(DockEdge::Top, true, false, 312.0), (238.0, 48.0));
        assert_eq!(logical_size_for_dock(DockEdge::Right, false, true, 340.0), (356.0, 340.0));
        assert_eq!(logical_size_for_dock(DockEdge::Top, false, true, 340.0), (368.0, 328.0));
    }

    #[test]
    fn docked_drag_clamps_axis_slide_and_releases_inward() {
        let work = (0, 0, 1920, 1040);
        // Right edge slide stays pinned horizontally and clamps vertical bounds to work area
        assert_eq!(
            docked_drag_position(1790, 120, -18, 200, 130, 76, DockEdge::Right, true, work, 40),
            (1790, 320)
        );
        assert_eq!(
            docked_drag_position(1790, 120, -10, -400, 130, 76, DockEdge::Right, true, work, 40),
            (1790, 0)
        );
        assert_eq!(
            docked_drag_position(1790, 900, 0, 300, 130, 76, DockEdge::Right, true, work, 40),
            (1790, 1040 - 76)
        );
        // Pulling inward beyond release threshold frees horizontal movement
        assert_eq!(
            docked_drag_position(1790, 120, -64, 30, 130, 76, DockEdge::Right, true, work, 40),
            (1726, 150)
        );
        // Top edge slide stays pinned vertically and clamps horizontal bounds to work area
        assert_eq!(
            docked_drag_position(840, 0, 180, 18, 238, 48, DockEdge::Top, true, work, 40),
            (1020, 0)
        );
        assert_eq!(
            docked_drag_position(100, 0, -300, 12, 238, 48, DockEdge::Top, true, work, 40),
            (0, 0)
        );
        assert_eq!(
            docked_drag_position(1600, 0, 400, 10, 238, 48, DockEdge::Top, true, work, 40),
            (1920 - 238, 0)
        );
        // Pulling downward past release threshold detaches from top edge
        assert_eq!(
            docked_drag_position(840, 0, 20, 72, 238, 48, DockEdge::Top, true, work, 40),
            (860, 72)
        );
    }

    #[test]
    fn toggle_window_hides_visible_window_and_shows_hidden_window() {
        assert_eq!(decide_toggle_window_action(false), ToggleWindowAction::Show);
        assert_eq!(decide_toggle_window_action(true), ToggleWindowAction::Hide);
    }

    #[test]
    fn right_sidebar_overlap_dodges_left_and_restores_when_collapsed() {
        let work = (0, 0, 1920, 1040);
        let sidebar = Some((1540, 20, 1904, 800));
        // User parked the mini pill in the top-right corner inside the sidebar zone
        let (dx, dy, dodging) = compute_avoidance_pos(1660, 80, 228, 44, work, sidebar, true, 12);
        assert!(dodging);
        assert_eq!(dx, 1540 - 12 - 228);
        assert_eq!(dy, 80);

        // When sidebar collapses (None), window restores to original resting anchor
        let (rx, ry, dodging_after) = compute_avoidance_pos(1660, 80, 228, 44, work, None, true, 12);
        assert!(!dodging_after);
        assert_eq!((rx, ry), (1660, 80));
    }

    #[test]
    fn left_sidebar_overlap_dodges_right() {
        let work = (0, 0, 1920, 1040);
        let sidebar = Some((16, 20, 380, 800));
        let (dx, dy, dodging) = compute_avoidance_pos(40, 100, 316, 250, work, sidebar, true, 12);
        assert!(dodging);
        assert_eq!(dx, 380 + 12);
        assert_eq!(dy, 100);
    }

    #[test]
    fn avoidance_disabled_keeps_anchor_position() {
        let work = (0, 0, 1920, 1040);
        let sidebar = Some((1540, 20, 1904, 800));
        let (x, y, dodging) = compute_avoidance_pos(1660, 80, 228, 44, work, sidebar, false, 12);
        assert!(!dodging);
        assert_eq!((x, y), (1660, 80));
    }

    #[test]
    fn default_pos_starts_top_center_away_from_right_sidebar() {
        let work = (0, 0, 1920, 1040);
        let sidebar = Some((1540, 20, 1904, 800));
        let (x, y) = compute_default_pos(316, 250, work, sidebar, 12);
        assert_eq!(x, (1920 - 316) / 2);
        assert!(x + 316 < 1540);
        assert_eq!(y, 18);
    }

    #[test]
    fn expanding_from_mini_on_right_half_anchors_right_edge() {
        let work = (0, 0, 1920, 1040);
        // Mini pill sits at x=1260..1528 right next to sidebar left=1540
        let (nx, ny) = compute_resize_anchor_pos(1260, 80, 268, 384, 408, work);
        assert_eq!(nx + 384, 1528);
        assert_eq!(ny, 80);
    }

    #[test]
    fn dynamic_mini_width_on_right_half_preserves_right_edge() {
        let work = (0, 0, 1920, 1040);
        // Mini pill grows from 240 to 360 while parked on the right half
        let (nx, ny) = compute_resize_anchor_pos(1280, 80, 240, 360, 74, work);
        assert_eq!(nx + 360, 1520);
        assert_eq!(ny, 80);
    }

    #[test]
    fn edge_resize_left_anchors_right_and_clamps_bounds() {
        let work = (0, 0, 1920, 1040);
        // Dragging west edge left by 100px grows width 292 -> 392 while keeping right edge = 1292
        let (x, y, w, h) = compute_edge_resize_rect(ResizeEdge::W, 1000, 100, 292, 86, -100, 0, 1.0, work);
        assert_eq!((x, y, w, h), (900, 100, 392, 86));
        assert_eq!(x + w, 1292);

        // Dragging west edge past minimum clamps cleanly while keeping right edge = 1292
        let (x2, _, w2, _) = compute_edge_resize_rect(ResizeEdge::W, 1000, 100, 292, 86, 220, 0, 1.0, work);
        assert_eq!(w2, min_mini_window_width_for_height(86.0) as i32);
        assert_eq!(x2 + w2, 1292);
    }

    #[test]
    fn edge_resize_nw_anchors_bottom_right_and_south_expands_min_width() {
        let work = (0, 0, 1920, 1040);
        // Dragging NW corner up-left anchors bottom-right (1292, 286)
        let (x, y, w, h) = compute_edge_resize_rect(ResizeEdge::NW, 1000, 200, 292, 86, -150, -50, 1.0, work);
        assert_eq!(x + w, 1292);
        assert_eq!(y + h, 286);
        assert_eq!(w, 442);
        assert_eq!(h, 136);

        // Pure vertical south drag on a narrow capsule automatically widens to height-safe min width
        let (_, _, w_tall, h_tall) =
            compute_edge_resize_rect(ResizeEdge::S, 400, 100, 240, 86, 0, 60, 1.0, work);
        assert_eq!(h_tall, 136);
        assert!(w_tall >= min_mini_window_width_for_height(136.0) as i32);
    }

    #[test]
    fn top_docked_and_undocked_pomodoro_realign_below_third_party_top_bar_and_restore() {
        let dock = DockPosition {
            edge: DockEdge::Top,
            x: 0,
            y: 0,
            center_x: 892,
            center_y: 0,
        };
        let normal_work = (0, 0, 1920, 1032);
        let deskglaze_work = (0, 30, 1920, 1032);

        // Collapsed top fin (108x10) moves from y=0 to y=30 when DeskGlaze top bar appears,
        // and returns cleanly to y=0 once DeskGlaze exits.
        assert_eq!(dock.origin(108, 10, normal_work), (838, 0));
        assert_eq!(dock.origin(108, 10, deskglaze_work), (838, 30));
        assert_eq!(dock.origin(108, 10, normal_work), (838, 0));

        // Undocked Pomodoro overlapping y=0..30 shifts below y=30 and restores when work_rect reverts.
        let (x_with_bar, y_with_bar, _) =
            compute_avoidance_pos(860, 8, 292, 86, deskglaze_work, None, true, 12);
        assert_eq!((x_with_bar, y_with_bar), (860, 30));
        let (x_restored, y_restored, _) =
            compute_avoidance_pos(860, 8, 292, 86, normal_work, None, true, 12);
        assert_eq!((x_restored, y_restored), (860, 8));
    }

    #[test]
    fn fit_pomodoro_size_to_work_rect_scales_for_target_dpi_and_clamps_small_displays() {
        // Target 100% 1080p screen uses 1x physical pixels (not a stale 2x 4K screen scale).
        assert_eq!(
            fit_pomodoro_size_to_work_rect(368.0, 312.0, 1.0, (0, 0, 1920, 1032)),
            (368, 312)
        );
        // Target 150% laptop screen scales cleanly while fitting inside work_rect.
        assert_eq!(
            fit_pomodoro_size_to_work_rect(368.0, 520.0, 1.5, (0, 0, 1920, 1032)),
            (552, 780)
        );
        // Tiny / ultra-high-DPI work area clamps expanded card so it never overflows off-screen.
        assert_eq!(
            fit_pomodoro_size_to_work_rect(584.0, 520.0, 2.0, (0, 0, 1024, 720)),
            (1024, 720)
        );
    }

    #[test]
    fn dock_edge_at_with_fitted_target_size_avoids_false_cross_dpi_bottom_snap() {
        // Dragging an expanded 368x420 Pomodoro card from a 150% display (stale 552x630) onto
        // a 100% 1080p display at y=420: using target-DPI fitted size (368x420 -> bottom=840 << 1032)
        // avoids falsely snapping to Bottom (which stale 630px height at y=420 -> 1050 would trigger).
        let target_work = (0, 0, 1920, 1032);
        let all = (true, true, true, true);
        let (eval_w, eval_h) = fit_pomodoro_size_to_work_rect(368.0, 420.0, 1.0, target_work);
        assert_eq!((eval_w, eval_h), (368, 420));
        assert_eq!(dock_edge_at(600, 420, eval_w, eval_h, target_work, 1.0, None, all), None);
        // Deliberately dragging near the bottom work edge still snaps cleanly to Bottom.
        assert_eq!(
            dock_edge_at(600, 1032 - eval_h - 10, eval_w, eval_h, target_work, 1.0, None, all),
            Some(DockEdge::Bottom)
        );
    }

    #[test]
    fn cursor_in_pomodoro_hover_zone_matches_fin_tab_and_excludes_drag_grips() {
        // Collapsed slim fin on right edge (10x84 @ 2x -> 20x168)
        let fin = (2860, 400, 2880, 568);
        assert!(cursor_in_pomodoro_hover_zone(DockEdge::Right, true, true, fin, 2.0, 2875, 480));
        assert!(!cursor_in_pomodoro_hover_zone(DockEdge::Right, true, true, fin, 2.0, 2840, 480));

        // Collapsed running tab on right edge (130x76 @ 1x): left drag grip [0..30) excluded, body [30..130] included
        let right_tab = (1790, 200, 1920, 276);
        assert!(!cursor_in_pomodoro_hover_zone(DockEdge::Right, true, false, right_tab, 1.0, 1810, 238));
        assert!(cursor_in_pomodoro_hover_zone(DockEdge::Right, true, false, right_tab, 1.0, 1850, 238));

        // Collapsed running bar on top edge (238x48 @ 1x): right drag grip excluded, left expand body included
        let top_bar = (800, 25, 1038, 73);
        assert!(cursor_in_pomodoro_hover_zone(DockEdge::Top, true, false, top_bar, 1.0, 900, 40));
        assert!(!cursor_in_pomodoro_hover_zone(DockEdge::Top, true, false, top_bar, 1.0, 1020, 40));

        // Expanded docked card keeps hover active with an 8pt safety pad
        let expanded = (1564, 200, 1920, 512);
        assert!(cursor_in_pomodoro_hover_zone(DockEdge::Right, false, false, expanded, 1.0, 1560, 350));
        assert!(!cursor_in_pomodoro_hover_zone(DockEdge::Right, false, false, expanded, 1.0, 1540, 350));
    }
}
