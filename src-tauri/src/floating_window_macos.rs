//! Native macOS implementation for the Desktop Floating Widget, Pomodoro Window,
//! multi-monitor Retina geometry, edge docking, native vibrancy, display sleep/wake
//! recovery, and permission-free Carbon HIToolbox global hotkeys.

use std::ffi::{c_char, c_void, CStr};
use std::sync::{
    atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering},
    mpsc, Arc, Mutex,
};
use std::time::{Duration, Instant};

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Bool, ProtocolObject};
use objc2::{msg_send, sel, MainThreadOnly};
use objc2_app_kit::{
    NSAppearance, NSAppearanceCustomization, NSAppearanceNameAqua, NSAppearanceNameDarkAqua,
    NSApplication, NSApplicationActivationOptions,
    NSApplicationDidChangeScreenParametersNotification, NSAutoresizingMaskOptions,
    NSBackingStoreType, NSBezierPath, NSColor, NSImage, NSImageResizingMode,
    NSRequestUserAttentionType, NSRunningApplication, NSScreen,
    NSUserInterfaceItemIdentification, NSView, NSVisualEffectBlendingMode,
    NSVisualEffectMaterial, NSVisualEffectState, NSVisualEffectView, NSWindow,
    NSWindowAnimationBehavior, NSWindowCollectionBehavior, NSWindowOrderingMode,
    NSWindowStyleMask, NSWorkspace, NSWorkspaceDidWakeNotification,
    NSWorkspaceScreensDidSleepNotification, NSWorkspaceScreensDidWakeNotification,
};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_core_graphics::{
    CGDirectDisplayID, CGDisplayBounds, CGError, CGEvent, CGEventSource,
    CGEventSourceStateID, CGGetActiveDisplayList, CGMainDisplayID, CGMouseButton,
    CGWindowLevelForKey, CGWindowLevelKey,
};
use objc2_foundation::{
    MainThreadMarker, NSEdgeInsets, NSNotification, NSNotificationCenter, NSObjectProtocol,
    NSPoint, NSRect, NSSize, NSString,
};
use objc2_quartz_core::{CALayer, CATransaction};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, WebviewWindow};

use crate::AppState;

use super::{
    DesktopGeometry, clamp_probe_to_monitor, compute_notes_mask_layer_rect, dock_debug_log,
    handle_display_power_off, normalize_docked_edge, normalize_resolved_theme,
    schedule_display_recovery, trigger_quick_capture, ParsedShortcut, FLOATING_LABEL,
    KEY_DOCKED_EDGE, KEY_EDGE_SNAP,
};

// =========================================================================
// CoreFoundation & Carbon HIToolbox FFI
// =========================================================================

type CFTypeRef = *const c_void;
type CFStringRef = *const c_void;
type CFArrayRef = *const c_void;
type CFDictionaryRef = *const c_void;
type CFBooleanRef = *const c_void;
type CFNumberRef = *const c_void;
type CFIndex = isize;
type CFTypeID = usize;

const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;
const K_CF_NUMBER_SINT64_TYPE: i32 = 4;

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    static kCFPreferencesAnyApplication: CFStringRef;
    fn CFPreferencesCopyAppValue(key: CFStringRef, application_id: CFStringRef) -> CFTypeRef;
    fn CFRelease(cf: CFTypeRef);
    fn CFGetTypeID(cf: CFTypeRef) -> CFTypeID;
    fn CFBooleanGetTypeID() -> CFTypeID;
    fn CFBooleanGetValue(boolean: CFBooleanRef) -> u8;
    fn CFStringGetTypeID() -> CFTypeID;
    fn CFStringCreateWithCString(
        alloc: CFTypeRef,
        c_str: *const c_char,
        encoding: u32,
    ) -> CFStringRef;
    fn CFStringGetCString(
        the_string: CFStringRef,
        buffer: *mut c_char,
        buffer_size: CFIndex,
        encoding: u32,
    ) -> u8;
    fn CFNumberGetTypeID() -> CFTypeID;
    fn CFNumberGetValue(number: CFNumberRef, the_type: i32, value_ptr: *mut c_void) -> u8;
    fn CFArrayGetCount(the_array: CFArrayRef) -> CFIndex;
    fn CFArrayGetValueAtIndex(the_array: CFArrayRef, idx: CFIndex) -> *const c_void;
    fn CFDictionaryGetTypeID() -> CFTypeID;
    fn CFDictionaryGetValue(the_dict: CFDictionaryRef, key: *const c_void) -> *const c_void;
}

type OSStatus = i32;
type OSType = u32;
type OptionBits = u32;
type EventTargetRef = *mut c_void;
type EventHandlerRef = *mut c_void;
type EventHandlerCallRef = *mut c_void;
type EventRef = *mut c_void;
type EventHotKeyRef = *mut c_void;

#[repr(C)]
#[derive(Clone, Copy)]
struct EventTypeSpec {
    event_class: OSType,
    event_kind: u32,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct EventHotKeyID {
    signature: OSType,
    id: u32,
}

type EventHandlerProcPtr = unsafe extern "C" fn(
    in_handler_call_ref: EventHandlerCallRef,
    in_event: EventRef,
    in_user_data: *mut c_void,
) -> OSStatus;

const K_EVENT_CLASS_KEYBOARD: OSType = u32::from_be_bytes(*b"keyb");
const K_EVENT_HOT_KEY_PRESSED: u32 = 5;
const K_EVENT_PARAM_DIRECT_OBJECT: OSType = u32::from_be_bytes(*b"----");
const TYPE_EVENT_HOT_KEY_ID: OSType = u32::from_be_bytes(*b"hkid");
const DAYWEAVE_HOTKEY_SIGNATURE: OSType = u32::from_be_bytes(*b"DWVK");
const K_EVENT_HOT_KEY_EXCLUSIVE: OptionBits = 1 << 0;

const NO_ERR: OSStatus = 0;
const EVENT_HOT_KEY_EXISTS_ERR: OSStatus = -9878;
const EVENT_NOT_HANDLED_ERR: OSStatus = -9874;

// Carbon modifier flags (HIToolbox/Events.h)
const CARBON_CMD_KEY: u32 = 1 << 8;
const CARBON_SHIFT_KEY: u32 = 1 << 9;
const CARBON_OPTION_KEY: u32 = 1 << 11;
const CARBON_CONTROL_KEY: u32 = 1 << 12;

// NSEvent/CopySymbolicHotKeys modifier flags
const SYMBOLIC_SHIFT_FLAG: u64 = 1 << 17;
const SYMBOLIC_CONTROL_FLAG: u64 = 1 << 18;
const SYMBOLIC_OPTION_FLAG: u64 = 1 << 19;
const SYMBOLIC_COMMAND_FLAG: u64 = 1 << 20;
const SYMBOLIC_MOD_MASK: u64 =
    SYMBOLIC_SHIFT_FLAG | SYMBOLIC_CONTROL_FLAG | SYMBOLIC_OPTION_FLAG | SYMBOLIC_COMMAND_FLAG;

#[link(name = "Carbon", kind = "framework")]
extern "C" {
    fn GetApplicationEventTarget() -> EventTargetRef;
    fn InstallEventHandler(
        in_target: EventTargetRef,
        in_handler: EventHandlerProcPtr,
        in_num_types: u32,
        in_list: *const EventTypeSpec,
        in_user_data: *mut c_void,
        out_ref: *mut EventHandlerRef,
    ) -> OSStatus;
    fn RemoveEventHandler(in_handler_ref: EventHandlerRef) -> OSStatus;
    fn RegisterEventHotKey(
        in_hot_key_code: u32,
        in_hot_key_modifiers: u32,
        in_hot_key_id: EventHotKeyID,
        in_target: EventTargetRef,
        in_options: OptionBits,
        out_ref: *mut EventHotKeyRef,
    ) -> OSStatus;
    fn UnregisterEventHotKey(in_hot_key: EventHotKeyRef) -> OSStatus;
    fn GetEventParameter(
        in_event: EventRef,
        in_name: OSType,
        in_desired_type: OSType,
        out_actual_type: *mut OSType,
        in_buffer_size: usize,
        out_actual_size: *mut usize,
        out_data: *mut c_void,
    ) -> OSStatus;
    fn CopySymbolicHotKeys(out_hot_key_array: *mut CFArrayRef) -> OSStatus;
}

unsafe fn cf_string(s: &str) -> CFStringRef {
    let mut bytes = Vec::with_capacity(s.len() + 1);
    bytes.extend_from_slice(s.as_bytes());
    bytes.push(0);
    CFStringCreateWithCString(
        std::ptr::null(),
        bytes.as_ptr().cast::<c_char>(),
        K_CF_STRING_ENCODING_UTF8,
    )
}

unsafe fn cf_pref_string(key: &str, app_id: Option<&str>) -> Option<String> {
    let cf_key = cf_string(key);
    if cf_key.is_null() {
        return None;
    }
    let cf_app = match app_id {
        Some(id) => cf_string(id),
        None => kCFPreferencesAnyApplication,
    };
    let val = CFPreferencesCopyAppValue(cf_key, cf_app);
    CFRelease(cf_key);
    if app_id.is_some() && !cf_app.is_null() {
        CFRelease(cf_app);
    }
    if val.is_null() {
        return None;
    }
    let out = if CFGetTypeID(val) == CFStringGetTypeID() {
        let mut buf = [0i8; 256];
        if CFStringGetCString(
            val,
            buf.as_mut_ptr(),
            buf.len() as CFIndex,
            K_CF_STRING_ENCODING_UTF8,
        ) != 0
        {
            CStr::from_ptr(buf.as_ptr()).to_str().ok().map(str::to_owned)
        } else {
            None
        }
    } else {
        None
    };
    CFRelease(val);
    out
}

unsafe fn cf_pref_bool(key: &str, app_id: &str) -> Option<bool> {
    let cf_key = cf_string(key);
    let cf_app = cf_string(app_id);
    if cf_key.is_null() || cf_app.is_null() {
        if !cf_key.is_null() {
            CFRelease(cf_key);
        }
        if !cf_app.is_null() {
            CFRelease(cf_app);
        }
        return None;
    }
    let val = CFPreferencesCopyAppValue(cf_key, cf_app);
    CFRelease(cf_key);
    CFRelease(cf_app);
    if val.is_null() {
        return None;
    }
    let result = if CFGetTypeID(val) == CFBooleanGetTypeID() {
        Some(CFBooleanGetValue(val) != 0)
    } else if CFGetTypeID(val) == CFNumberGetTypeID() {
        let mut n: i64 = 0;
        if CFNumberGetValue(val, K_CF_NUMBER_SINT64_TYPE, (&mut n as *mut i64).cast()) != 0 {
            Some(n != 0)
        } else {
            None
        }
    } else {
        None
    };
    CFRelease(val);
    result
}

// =========================================================================
// Global Runtime State & Main-Thread Execution Helpers
// =========================================================================

static GLOBAL_APP: Mutex<Option<AppHandle>> = Mutex::new(None);
static SCREEN_CACHE: Mutex<Option<ScreenSnapshot>> = Mutex::new(None);
static DOCK_PREF_CACHE: Mutex<Option<(Instant, DockPrefs)>> = Mutex::new(None);
static HOOKS_INSTALLED: AtomicBool = AtomicBool::new(false);
static OBSERVER_TOKENS: Mutex<Vec<SendObserverToken>> = Mutex::new(Vec::new());
static NOTES_BRIDGE_WINDOW: Mutex<Option<SendBridgeWindow>> = Mutex::new(None);
static NOTES_BRIDGE_SEQ: AtomicU64 = AtomicU64::new(0);
static LAST_BACKDROP_DARK: AtomicBool = AtomicBool::new(false);
static DESKTOP_LAYER_ACTIVE: AtomicBool = AtomicBool::new(false);
static TEMP_FRONT_ACTIVE: AtomicBool = AtomicBool::new(false);
static LAYER_APPLY_SEQ: AtomicU64 = AtomicU64::new(0);

struct SendObserverToken(#[allow(dead_code)] Retained<ProtocolObject<dyn NSObjectProtocol>>);
// Notification observer tokens returned by NSNotificationCenter are opaque objects kept alive
// for the lifetime of the application and never mutated across threads.
unsafe impl Send for SendObserverToken {}

struct SendBridgeWindow(Retained<NSWindow>);
// Bridge NSWindow is created, ordered, and released strictly on the AppKit main thread.
unsafe impl Send for SendBridgeWindow {}

#[derive(Debug, Clone, Copy)]
struct DockPrefs {
    autohide: bool,
    orientation: DockOrientation,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DockOrientation {
    Bottom,
    Left,
    Right,
}

#[derive(Debug, Clone, Copy)]
struct MacMonitorInfo {
    /// Top-left logical points `(left, top, right, bottom)`.
    frame_pt: (f64, f64, f64, f64),
    /// Rounded global points, independent of the screen backing scale.
    mon_rect: (i32, i32, i32, i32),
    /// Visible work area in the same space.
    work_rect: (i32, i32, i32, i32),
}

#[derive(Debug, Clone)]
struct ScreenSnapshot {
    primary_height_pt: f64,
    monitors: Vec<MacMonitorInfo>,
}

fn remember_app_handle(app: &AppHandle) {
    if let Ok(mut guard) = GLOBAL_APP.lock() {
        if guard.is_none() {
            *guard = Some(app.clone());
        }
    }
}

fn current_app_handle() -> Option<AppHandle> {
    GLOBAL_APP.lock().ok().and_then(|g| g.clone())
}

fn run_on_main_sync<T: Send + 'static>(
    app: &AppHandle,
    timeout_ms: u64,
    f: impl FnOnce(MainThreadMarker) -> T + Send + 'static,
) -> Option<T> {
    if let Some(mtm) = MainThreadMarker::new() {
        return Some(f(mtm));
    }
    let (tx, rx) = mpsc::sync_channel::<T>(1);
    if app
        .run_on_main_thread(move || {
            if let Some(mtm) = MainThreadMarker::new() {
                let _ = tx.send(f(mtm));
            }
        })
        .is_err()
    {
        return None;
    }
    rx.recv_timeout(Duration::from_millis(timeout_ms)).ok()
}

fn run_win_on_main_sync<T: Send + 'static>(
    win: &WebviewWindow,
    timeout_ms: u64,
    f: impl FnOnce(MainThreadMarker, &WebviewWindow) -> T + Send + 'static,
) -> Option<T> {
    if let Some(mtm) = MainThreadMarker::new() {
        return Some(f(mtm, win));
    }
    let win_clone = win.clone();
    let (tx, rx) = mpsc::sync_channel::<T>(1);
    if win
        .run_on_main_thread(move || {
            if let Some(mtm) = MainThreadMarker::new() {
                let _ = tx.send(f(mtm, &win_clone));
            }
        })
        .is_err()
    {
        return None;
    }
    rx.recv_timeout(Duration::from_millis(timeout_ms)).ok()
}

unsafe fn ns_window_ref<'a>(win: &'a WebviewWindow) -> Option<&'a NSWindow> {
    let ptr = win.ns_window().ok()?;
    if ptr.is_null() {
        return None;
    }
    Some(&*(ptr as *const NSWindow))
}

fn desktop_window_level() -> isize {
    // Sit directly above wallpaper & desktop icons, strictly below all normal app windows.
    CGWindowLevelForKey(CGWindowLevelKey::DesktopIconWindowLevelKey) as isize + 1
}

fn floating_window_level() -> isize {
    CGWindowLevelForKey(CGWindowLevelKey::FloatingWindowLevelKey) as isize
}

fn normal_window_level() -> isize {
    CGWindowLevelForKey(CGWindowLevelKey::NormalWindowLevelKey) as isize
}

// =========================================================================
// Screen & Multi-Monitor Geometry (Retina-aware, thread-safe)
// =========================================================================

fn convert_cocoa_rect_to_top_left_pt(rect: NSRect, primary_height_pt: f64) -> (f64, f64, f64, f64) {
    let left = rect.origin.x;
    let top = primary_height_pt - (rect.origin.y + rect.size.height);
    let right = left + rect.size.width;
    let bottom = top + rect.size.height;
    (left, top, right, bottom)
}

fn desktop_rect(rect: (f64, f64, f64, f64)) -> (i32, i32, i32, i32) {
    (rect.0.round() as i32, rect.1.round() as i32, rect.2.round() as i32, rect.3.round() as i32)
}

fn capture_screens_on_main(mtm: MainThreadMarker) -> ScreenSnapshot {
    let screens = NSScreen::screens(mtm);
    let count = screens.count();
    let cg_main_h = CGDisplayBounds(CGMainDisplayID()).size.height;
    let primary_height_pt = if count > 0 {
        let first = screens.objectAtIndex(0);
        let h = first.frame().size.height;
        if h > 0.0 { h } else { cg_main_h.max(1.0) }
    } else {
        cg_main_h.max(1.0)
    };
    let mut monitors = Vec::with_capacity(count);
    for i in 0..count {
        let screen = screens.objectAtIndex(i);
        let frame_pt = convert_cocoa_rect_to_top_left_pt(screen.frame(), primary_height_pt);
        let work_pt = convert_cocoa_rect_to_top_left_pt(screen.visibleFrame(), primary_height_pt);
        monitors.push(MacMonitorInfo {
            frame_pt,
            mon_rect: desktop_rect(frame_pt),
            work_rect: desktop_rect(work_pt),
        });
    }

    let snapshot = ScreenSnapshot {
        primary_height_pt,
        monitors,
    };
    if let Ok(mut guard) = SCREEN_CACHE.lock() {
        *guard = Some(snapshot.clone());
    }
    snapshot
}

fn capture_screens_cg_fallback() -> ScreenSnapshot {
    let main_id = CGMainDisplayID();
    let main_bounds = CGDisplayBounds(main_id);
    let primary_height_pt = if main_bounds.size.height > 0.0 {
        main_bounds.size.height
    } else {
        1080.0
    };
    let mut ids = [0 as CGDirectDisplayID; 16];
    let mut count: u32 = 0;
    let err = unsafe { CGGetActiveDisplayList(ids.len() as u32, ids.as_mut_ptr(), &mut count) };
    let mut monitors = Vec::new();
    if err == CGError::Success && count > 0 {
        for &id in &ids[..(count as usize).min(ids.len())] {
            let b = CGDisplayBounds(id);
            let frame_pt = (
                b.origin.x,
                b.origin.y,
                b.origin.x + b.size.width,
                b.origin.y + b.size.height,
            );
            let rect = desktop_rect(frame_pt);
            monitors.push(MacMonitorInfo {
                frame_pt,
                mon_rect: rect,
                work_rect: rect,
            });
        }
    }
    if monitors.is_empty() {
        let frame_pt = (0.0, 0.0, 1920.0, 1080.0);
        let rect = (0, 0, 1920, 1080);
        monitors.push(MacMonitorInfo {
            frame_pt,
            mon_rect: rect,
            work_rect: rect,
        });
    }
    ScreenSnapshot {
        primary_height_pt,
        monitors,
    }
}

pub fn refresh_screens(app: &AppHandle) {
    remember_app_handle(app);
    if let Some(mtm) = MainThreadMarker::new() {
        let _ = capture_screens_on_main(mtm);
    } else {
        let _ = app.run_on_main_thread(|| {
            if let Some(mtm) = MainThreadMarker::new() {
                let _ = capture_screens_on_main(mtm);
            }
        });
    }
}

fn current_screens() -> ScreenSnapshot {
    if let Some(mtm) = MainThreadMarker::new() {
        return capture_screens_on_main(mtm);
    }
    if let Ok(guard) = SCREEN_CACHE.lock() {
        if let Some(ref snap) = *guard {
            if !snap.monitors.is_empty() {
                return snap.clone();
            }
        }
    }
    if let Some(app) = current_app_handle() {
        if let Some(snap) = run_on_main_sync(&app, 120, capture_screens_on_main) {
            return snap;
        }
    }
    capture_screens_cg_fallback()
}

fn read_dock_prefs() -> DockPrefs {
    if let Ok(guard) = DOCK_PREF_CACHE.lock() {
        if let Some((at, prefs)) = *guard {
            if at.elapsed() < Duration::from_secs(3) {
                return prefs;
            }
        }
    }
    let autohide = unsafe { cf_pref_bool("autohide", "com.apple.dock") }.unwrap_or(false);
    let orientation = match unsafe { cf_pref_string("orientation", Some("com.apple.dock")) }
        .as_deref()
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("left") => DockOrientation::Left,
        Some("right") => DockOrientation::Right,
        _ => DockOrientation::Bottom,
    };
    let prefs = DockPrefs {
        autohide,
        orientation,
    };
    if let Ok(mut guard) = DOCK_PREF_CACHE.lock() {
        *guard = Some((Instant::now(), prefs));
    }
    prefs
}

fn invalidate_dock_prefs_cache() {
    if let Ok(mut guard) = DOCK_PREF_CACHE.lock() {
        *guard = None;
    }
}

fn primary_height_pt() -> f64 {
    if let Ok(guard) = SCREEN_CACHE.lock() {
        if let Some(ref snap) = *guard {
            if snap.primary_height_pt > 0.0 {
                return snap.primary_height_pt;
            }
        }
    }
    let h = CGDisplayBounds(CGMainDisplayID()).size.height;
    if h > 0.0 { h } else { 1080.0 }
}

fn find_monitor_for_point(snap: &ScreenSnapshot, x: i32, y: i32) -> Option<MacMonitorInfo> {
    if let Some(exact) = snap.monitors.iter().find(|m| {
        x >= m.mon_rect.0 && x < m.mon_rect.2 && y >= m.mon_rect.1 && y < m.mon_rect.3
    }) {
        return Some(*exact);
    }
    snap.monitors
        .iter()
        .min_by_key(|m| {
            let cx = x.clamp(m.mon_rect.0, (m.mon_rect.2 - 1).max(m.mon_rect.0));
            let cy = y.clamp(m.mon_rect.1, (m.mon_rect.3 - 1).max(m.mon_rect.1));
            let dx = i64::from(x - cx);
            let dy = i64::from(y - cy);
            dx * dx + dy * dy
        })
        .copied()
}

pub fn enum_monitors() -> Vec<((i32, i32, i32, i32), (i32, i32, i32, i32))> {
    current_screens()
        .monitors
        .into_iter()
        .map(|m| (m.mon_rect, m.work_rect))
        .collect()
}

pub fn enum_monitors_fresh() -> Vec<((i32, i32, i32, i32), (i32, i32, i32, i32))> {
    invalidate_dock_prefs_cache();
    let snap = if let Some(mtm) = MainThreadMarker::new() {
        capture_screens_on_main(mtm)
    } else if let Some(app) = current_app_handle() {
        run_on_main_sync(&app, 120, capture_screens_on_main).unwrap_or_else(current_screens)
    } else {
        current_screens()
    };
    snap.monitors
        .into_iter()
        .map(|m| (m.mon_rect, m.work_rect))
        .collect()
}

pub fn invalidate_third_party_edge_bar_cache() {
    invalidate_dock_prefs_cache();
}

pub fn monitor_rect_and_work(x: i32, y: i32) -> ((i32, i32, i32, i32), (i32, i32, i32, i32)) {
    let snap = current_screens();
    find_monitor_for_point(&snap, x, y)
        .map(|m| (m.mon_rect, m.work_rect))
        .unwrap_or(((0, 0, 1920, 1080), (0, 0, 1920, 1080)))
}

pub fn monitor_work_rect(x: i32, y: i32) -> (i32, i32, i32, i32) {
    monitor_rect_and_work(x, y).1
}

pub fn monitor_scale_factor_for_point(_x: i32, _y: i32) -> Option<f64> {
    Some(1.0)
}

pub fn is_point_on_any_monitor(x: i32, y: i32) -> bool {
    let snap = current_screens();
    snap.monitors
        .iter()
        .any(|m| x >= m.mon_rect.0 && x < m.mon_rect.2 && y >= m.mon_rect.1 && y < m.mon_rect.3)
}

pub fn clamp_to_monitor_work_area(x: i32, y: i32, w: i32, h: i32) -> (i32, i32) {
    let (work_left, work_top, work_right, work_bottom) = monitor_work_rect(x + w / 2, y + 24);
    let min_x = work_left + 4;
    let max_x = (work_right - w - 4).max(min_x);
    let min_y = work_top + 4;
    let max_y = (work_bottom - h - 4).max(min_y);
    (x.clamp(min_x, max_x), y.clamp(min_y, max_y))
}

pub fn can_snap_outer_edges(
    mon_rect: (i32, i32, i32, i32),
    mid_x: i32,
    mid_y: i32,
) -> (bool, bool, bool, bool) {
    let snap = current_screens();
    let Some(target) = snap
        .monitors
        .iter()
        .find(|m| m.mon_rect == mon_rect)
        .copied()
        .or_else(|| find_monitor_for_point(&snap, mid_x, mid_y))
    else {
        return (true, true, true, true);
    };

    let (clamped_x, clamped_y) = clamp_probe_to_monitor(target.mon_rect, mid_x, mid_y);
    let px = f64::from(clamped_x).clamp(target.frame_pt.0, target.frame_pt.2 - 1.0);
    let py = f64::from(clamped_y).clamp(target.frame_pt.1, target.frame_pt.3 - 1.0);
    let (ml, mt, mr, mb) = target.frame_pt;

    let contains_logical = |lx: f64, ly: f64| {
        snap.monitors
            .iter()
            .any(|m| lx >= m.frame_pt.0 && lx < m.frame_pt.2 && ly >= m.frame_pt.1 && ly < m.frame_pt.3)
    };

    (
        !contains_logical(ml - 4.0, py),
        !contains_logical(mr + 4.0, py),
        !contains_logical(px, mt - 4.0),
        !contains_logical(px, mb + 4.0),
    )
}

pub fn taskbar_autohide_state() -> (bool, Option<&'static str>) {
    let prefs = read_dock_prefs();
    let edge = match prefs.orientation {
        DockOrientation::Left => "left",
        DockOrientation::Right => "right",
        DockOrientation::Bottom => "bottom",
    };
    (prefs.autohide, Some(edge))
}

pub fn clip_taskbar_rects() -> Vec<(i32, i32, i32, i32)> {
    visible_taskbar_rects()
}

pub fn visible_taskbar_rects() -> Vec<(i32, i32, i32, i32)> {
    let prefs = read_dock_prefs();
    if !prefs.autohide {
        // Fixed menu bar and fixed Dock are already cleanly excluded by NSScreen.visibleFrame.
        return Vec::new();
    }
    let snap = current_screens();
    let mut rects = Vec::with_capacity(snap.monitors.len());
    for m in snap.monitors {
        let (ml, mt, mr, mb) = m.mon_rect;
        let sliver = 2;
        match prefs.orientation {
            DockOrientation::Bottom => rects.push((ml, mb - sliver, mr, mb + 1)),
            DockOrientation::Left => rects.push((ml - 1, mt, ml + sliver, mb)),
            DockOrientation::Right => rects.push((mr - sliver, mt, mr + 1, mb)),
        }
    }
    rects
}

// =========================================================================
// Cursor & Primary Mouse State (CoreGraphics, thread-safe, zero permissions)
// =========================================================================

pub fn get_cursor_pos() -> Option<(i32, i32)> {
    let event = CGEvent::new(None)?;
    let pt = CGEvent::location(Some(&event));
    Some((pt.x.round() as i32, pt.y.round() as i32))
}

pub fn is_primary_mouse_button_down() -> bool {
    CGEventSource::button_state(
        CGEventSourceStateID::CombinedSessionState,
        CGMouseButton::Left,
    )
}

// =========================================================================
// Theme, Vibrancy, Main Window Chrome & Layer Management
// =========================================================================

pub fn read_system_prefers_dark() -> bool {
    unsafe { cf_pref_string("AppleInterfaceStyle", None) }
        .is_some_and(|style| style.trim().eq_ignore_ascii_case("dark"))
}

pub fn activate_app(app: &AppHandle) {
    remember_app_handle(app);
    let _ = app.run_on_main_thread(|| {
        if let Some(mtm) = MainThreadMarker::new() {
            let ns_app = NSApplication::sharedApplication(mtm);
            ns_app.unhide(None);
            #[allow(deprecated)]
            ns_app.activateIgnoringOtherApps(true);
        }
    });
}

pub fn apply_main_window_chrome(win: &WebviewWindow, is_dark: bool) {
    remember_app_handle(win.app_handle());
    refresh_screens(win.app_handle());
    let bg = if is_dark {
        tauri::window::Color(17, 17, 19, 255)
    } else {
        tauri::window::Color(243, 246, 251, 255)
    };
    let _ = win.set_background_color(Some(bg));
    let win_clone = win.clone();
    let _ = win.run_on_main_thread(move || {
        unsafe {
            let Some(ns_win) = ns_window_ref(&win_clone) else {
                return;
            };
            let name = if is_dark {
                NSAppearanceNameDarkAqua
            } else {
                NSAppearanceNameAqua
            };
            if let Some(appearance) = NSAppearance::appearanceNamed(name) {
                ns_win.setAppearance(Some(&appearance));
            }
        }
    });
}

const VIBRANCY_VIEW_ID: &str = "dayweave-vibrancy-backdrop";
const KEY_THEME_STYLE: &str = "ui.theme_style";
// AppKit `NSImageResizingModeStretch` is 0 on macOS (opposite of UIKit's 1).
const MACOS_IMAGE_RESIZING_MODE_STRETCH: NSImageResizingMode = NSImageResizingMode(0);

fn floating_backdrop_corner_radius(theme_style: &str) -> f64 {
    match theme_style.trim() {
        "coral" => 10.0,
        "terrazzo" => 0.0,
        _ => 8.0,
    }
}

fn floating_backdrop_material(_is_dark: bool) -> NSVisualEffectMaterial {
    // `HUDWindow` delivers macOS's clearest native behind-window frosted glass blur in both
    // light (~48% tint) and dark (~40% tint) appearances while the CSS veil scales frost density.
    NSVisualEffectMaterial::HUDWindow
}

fn vibrancy_mask_square_rect(edge: f64, radius: f64, docked_edge: &str) -> Option<NSRect> {
    if radius <= 0.0 || edge <= 0.0 {
        return None;
    }
    let strip = radius.min(edge);
    // `flipped = false` uses standard AppKit bottom-left coordinates (y = 0 at bottom).
    match normalize_docked_edge(docked_edge) {
        "left" => Some(NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(strip, edge))),
        "right" => Some(NSRect::new(
            NSPoint::new(edge - strip, 0.0),
            NSSize::new(strip, edge),
        )),
        "top" => Some(NSRect::new(
            NSPoint::new(0.0, edge - strip),
            NSSize::new(edge, strip),
        )),
        "bottom" => Some(NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(edge, strip))),
        _ => None,
    }
}

fn create_vibrancy_mask_image(radius: f64, docked_edge: &str) -> Option<Retained<NSImage>> {
    if radius <= 0.0 {
        return None;
    }
    let edge = radius * 2.0 + 2.0;
    let square_rect = vibrancy_mask_square_rect(edge, radius, docked_edge);
    let handler = RcBlock::new(move |rect: NSRect| -> Bool {
        NSColor::blackColor().setFill();
        let rounded =
            NSBezierPath::bezierPathWithRoundedRect_xRadius_yRadius(rect, radius, radius);
        rounded.fill();
        if let Some(strip) = square_rect {
            NSBezierPath::fillRect(strip);
        }
        Bool::YES
    });
    let img = NSImage::imageWithSize_flipped_drawingHandler(
        NSSize::new(edge, edge),
        false,
        &handler,
    );
    img.setCapInsets(NSEdgeInsets {
        top: radius,
        left: radius,
        bottom: radius,
        right: radius,
    });
    img.setResizingMode(MACOS_IMAGE_RESIZING_MODE_STRETCH);
    Some(img)
}

fn read_floating_backdrop_mask_spec(app: &AppHandle) -> (f64, String) {
    let mut theme_style = String::from("skylight");
    let mut edge_snap = true;
    let mut docked_edge = String::from("none");
    if let Some(state) = app.try_state::<AppState>() {
        if let Ok(db) = state.database.lock() {
            if let Ok(Some(v)) = db.get_ui_setting(KEY_THEME_STYLE) {
                theme_style = v;
            }
            if let Ok(Some(v)) = db.get_ui_setting(KEY_EDGE_SNAP) {
                edge_snap = v != "false";
            }
            if let Ok(Some(v)) = db.get_ui_setting(KEY_DOCKED_EDGE) {
                docked_edge = normalize_docked_edge(&v).to_string();
            }
        }
    }
    if !edge_snap {
        docked_edge = "none".to_string();
    }
    (floating_backdrop_corner_radius(&theme_style), docked_edge)
}

unsafe fn find_or_create_vibrancy_view(
    mtm: MainThreadMarker,
    content_view: &NSView,
) -> Retained<NSVisualEffectView> {
    let target_id = NSString::from_str(VIBRANCY_VIEW_ID);
    let subviews = content_view.subviews();
    for i in 0..subviews.count() {
        let sub = subviews.objectAtIndex(i);
        if sub.identifier().as_deref() == Some(&*target_id) {
            if let Ok(vev) = sub.downcast::<NSVisualEffectView>() {
                return vev;
            }
        }
    }
    let bounds = content_view.bounds();
    let vev = NSVisualEffectView::initWithFrame(NSVisualEffectView::alloc(mtm), bounds);
    vev.setIdentifier(Some(&target_id));
    vev.setAutoresizingMask(
        NSAutoresizingMaskOptions::ViewWidthSizable | NSAutoresizingMaskOptions::ViewHeightSizable,
    );
    vev.setBlendingMode(NSVisualEffectBlendingMode::BehindWindow);
    vev.setState(NSVisualEffectState::Active);
    content_view.addSubview_positioned_relativeTo(&vev, NSWindowOrderingMode::Below, None);
    vev
}

unsafe fn apply_native_backdrop_on_main(
    mtm: MainThreadMarker,
    win: &WebviewWindow,
    is_dark: bool,
    collapsed: bool,
    corner_radius: f64,
    docked_edge: &str,
) {
    let Some(ns_win) = ns_window_ref(win) else {
        return;
    };
    LAST_BACKDROP_DARK.store(is_dark, Ordering::SeqCst);
    ns_win.setOpaque(false);
    ns_win.setBackgroundColor(Some(&NSColor::clearColor()));
    ns_win.setAcceptsMouseMovedEvents(true);
    let name = if is_dark {
        NSAppearanceNameDarkAqua
    } else {
        NSAppearanceNameAqua
    };
    if let Some(appearance) = NSAppearance::appearanceNamed(name) {
        ns_win.setAppearance(Some(&appearance));
    }
    let Some(content_view) = ns_win.contentView() else {
        return;
    };
    let vev = find_or_create_vibrancy_view(mtm, &content_view);
    vev.setFrame(content_view.bounds());
    if collapsed {
        vev.setHidden(true);
        vev.setMaskImage(None);
        ns_win.setHasShadow(false);
    } else {
        vev.setHidden(false);
        vev.setBlendingMode(NSVisualEffectBlendingMode::BehindWindow);
        vev.setState(NSVisualEffectState::Active);
        vev.setMaterial(floating_backdrop_material(is_dark));
        // Keep NSVisualEffectView strictly at alphaValue = 1.0: any alpha < 1.0 forces
        // group-opacity compositing over CABackdropLayer and destroys/washes out native blur.
        // Frost density is controlled cleanly by the CSS surface veil above WKWebView.
        vev.setAlphaValue(1.0);
        let mask = create_vibrancy_mask_image(corner_radius, docked_edge);
        vev.setMaskImage(mask.as_deref());
        ns_win.setHasShadow(true);
        ns_win.invalidateShadow();
    }
}

pub fn apply_native_backdrop(win: &WebviewWindow, _opacity: u8, theme: &str, collapsed: bool) {
    let app = win.app_handle();
    remember_app_handle(app);
    let is_dark = normalize_resolved_theme(theme) == "dark";
    let (corner_radius, docked_edge) = if collapsed {
        (0.0, String::from("none"))
    } else {
        read_floating_backdrop_mask_spec(app)
    };
    let win_clone = win.clone();
    let _ = win.run_on_main_thread(move || {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        unsafe {
            apply_native_backdrop_on_main(
                mtm,
                &win_clone,
                is_dark,
                collapsed,
                corner_radius,
                &docked_edge,
            );
        }
    });
}

pub fn apply_native_backdrop_sync(win: &WebviewWindow, _opacity: u8, theme: &str, collapsed: bool) {
    let app = win.app_handle();
    remember_app_handle(app);
    let is_dark = normalize_resolved_theme(theme) == "dark";
    let (corner_radius, docked_edge) = if collapsed {
        (0.0, String::from("none"))
    } else {
        read_floating_backdrop_mask_spec(app)
    };
    let win_clone = win.clone();
    let _ = run_win_on_main_sync(win, 250, move |mtm, _w| unsafe {
        apply_native_backdrop_on_main(
            mtm,
            &win_clone,
            is_dark,
            collapsed,
            corner_radius,
            &docked_edge,
        );
    });
}

fn notes_bridge_snapshot_rect_in_view(
    win_top_left_pt: (f64, f64),
    view_size_pt: (f64, f64),
    bridge_rect_pt: (i32, i32, i32, i32),
    view_flipped: bool,
) -> NSRect {
    let (vw, vh) = (view_size_pt.0.max(1.0), view_size_pt.1.max(1.0));
    let (bx, by, bw, bh) = bridge_rect_pt;
    let local_l = (f64::from(bx) - win_top_left_pt.0).clamp(0.0, vw);
    let local_t = (f64::from(by) - win_top_left_pt.1).clamp(0.0, vh);
    let local_r = (local_l + f64::from(bw.max(1))).clamp(local_l, vw);
    let local_b = (local_t + f64::from(bh.max(1))).clamp(local_t, vh);
    let y = if view_flipped { local_t } else { vh - local_b };
    NSRect::new(
        NSPoint::new(local_l, y),
        NSSize::new((local_r - local_l).max(1.0), (local_b - local_t).max(1.0)),
    )
}

unsafe fn find_snapshot_webview_in_subviews(
    parent: &NSView,
    depth: usize,
) -> Option<Retained<NSView>> {
    let subviews = parent.subviews();
    for i in 0..subviews.count() {
        let sub = subviews.objectAtIndex(i);
        if sub.respondsToSelector(sel!(takeSnapshotWithConfiguration:completionHandler:)) {
            return Some(sub);
        }
        if depth > 0 {
            if let Some(found) = find_snapshot_webview_in_subviews(&sub, depth - 1) {
                return Some(found);
            }
        }
    }
    None
}

unsafe fn destroy_notes_bridge_on_main(_mtm: MainThreadMarker) {
    let old = NOTES_BRIDGE_WINDOW.lock().ok().and_then(|mut g| g.take());
    if let Some(SendBridgeWindow(bridge)) = old {
        bridge.orderOut(None);
    }
}

fn notify_bridge_ready(slot: &Mutex<Option<mpsc::SyncSender<bool>>>, ok: bool) {
    if let Ok(mut guard) = slot.lock() {
        if let Some(sender) = guard.take() {
            let _ = sender.send(ok);
        }
    }
}

/// Snapshot the stationary schedule pane, mount a borderless bridge `NSWindow` with matching
/// `NSVisualEffectView` vibrancy + shadow underneath the snapshot, and atomically order it above
/// (optionally cloaking `win` with `alphaValue = 0.0`) inside a single disabled-action `CATransaction`
/// so macOS never shows a blur drop, double-blur frame, or blank gap during left-shift resizes.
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
    remember_app_handle(win.app_handle());
    // Never block the AppKit main runloop waiting for an async WKWebView snapshot callback.
    if MainThreadMarker::new().is_some() {
        return false;
    }
    let my_seq = NOTES_BRIDGE_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    let (tx, rx) = mpsc::sync_channel::<bool>(1);
    let tx_slot = Arc::new(Mutex::new(Some(tx)));

    let win_clone = win.clone();
    let tx_main = Arc::clone(&tx_slot);
    if win
        .run_on_main_thread(move || {
            let Some(mtm) = MainThreadMarker::new() else {
                notify_bridge_ready(&tx_main, false);
                return;
            };
            if NOTES_BRIDGE_SEQ.load(Ordering::SeqCst) != my_seq {
                notify_bridge_ready(&tx_main, false);
                return;
            }
            unsafe {
                destroy_notes_bridge_on_main(mtm);
                CATransaction::flush();
                let Some(ns_win) = ns_window_ref(&win_clone) else {
                    notify_bridge_ready(&tx_main, false);
                    return;
                };
                let Some(content_view) = ns_win.contentView() else {
                    notify_bridge_ready(&tx_main, false);
                    return;
                };
                let Some(webview) = find_snapshot_webview_in_subviews(&content_view, 4) else {
                    notify_bridge_ready(&tx_main, false);
                    return;
                };
                let Some(cfg_cls) = CStr::from_bytes_with_nul(b"WKSnapshotConfiguration\0")
                    .ok()
                    .and_then(AnyClass::get)
                else {
                    notify_bridge_ready(&tx_main, false);
                    return;
                };
                let config: Option<Retained<AnyObject>> = msg_send![cfg_cls, new];
                let Some(config) = config else {
                    notify_bridge_ready(&tx_main, false);
                    return;
                };

                let primary_h = primary_height_pt();
                let win_tl = convert_cocoa_rect_to_top_left_pt(ns_win.frame(), primary_h);
                let wv_bounds = webview.bounds();
                let snap_rect = notes_bridge_snapshot_rect_in_view(
                    (win_tl.0, win_tl.1),
                    (wv_bounds.size.width, wv_bounds.size.height),
                    (x, y, w, h),
                    webview.isFlipped(),
                );
                let _: () = msg_send![&*config, setRect: snap_rect];
                let _: () = msg_send![&*config, setAfterScreenUpdates: Bool::YES];

                let floating_level = ns_win.level();
                let floating_collection = ns_win.collectionBehavior();
                let floating_scale = ns_win.backingScaleFactor().max(1.0);
                let floating_win_num = ns_win.windowNumber();
                let is_dark = LAST_BACKDROP_DARK.load(Ordering::SeqCst);
                let (corner_radius, docked_edge) =
                    read_floating_backdrop_mask_spec(win_clone.app_handle());
                let bridge_rect = NSRect::new(
                    NSPoint::new(f64::from(x), primary_h - (f64::from(y) + f64::from(h))),
                    NSSize::new(f64::from(w), f64::from(h)),
                );

                let win_cb = win_clone.clone();
                let tx_cb = Arc::clone(&tx_main);
                let block: RcBlock<dyn Fn(*mut AnyObject, *mut AnyObject)> =
                    RcBlock::new(move |img_ptr: *mut AnyObject, _err_ptr: *mut AnyObject| {
                        if NOTES_BRIDGE_SEQ.load(Ordering::SeqCst) != my_seq || img_ptr.is_null() {
                            notify_bridge_ready(&tx_cb, false);
                            return;
                        }
                        let Some(mtm) = MainThreadMarker::new() else {
                            notify_bridge_ready(&tx_cb, false);
                            return;
                        };
                        unsafe {
                            let Some(ns_win_now) = ns_window_ref(&win_cb) else {
                                notify_bridge_ready(&tx_cb, false);
                                return;
                            };
                            let bridge = NSWindow::initWithContentRect_styleMask_backing_defer(
                                NSWindow::alloc(mtm),
                                bridge_rect,
                                NSWindowStyleMask::Borderless,
                                NSBackingStoreType::Buffered,
                                false,
                            );
                            bridge.setReleasedWhenClosed(false);
                            bridge.setOpaque(false);
                            bridge.setBackgroundColor(Some(&NSColor::clearColor()));
                            bridge.setHasShadow(true);
                            bridge.setIgnoresMouseEvents(true);
                            bridge.setAnimationBehavior(NSWindowAnimationBehavior::None);
                            bridge.setLevel(floating_level);
                            bridge.setCollectionBehavior(floating_collection);
                            let appearance_name = if is_dark {
                                NSAppearanceNameDarkAqua
                            } else {
                                NSAppearanceNameAqua
                            };
                            if let Some(appearance) = NSAppearance::appearanceNamed(appearance_name) {
                                bridge.setAppearance(Some(&appearance));
                            }

                            let Some(cv) = bridge.contentView() else {
                                notify_bridge_ready(&tx_cb, false);
                                return;
                            };
                            let bounds = cv.bounds();
                            let vev = NSVisualEffectView::initWithFrame(
                                NSVisualEffectView::alloc(mtm),
                                bounds,
                            );
                            vev.setBlendingMode(NSVisualEffectBlendingMode::BehindWindow);
                            vev.setState(NSVisualEffectState::Active);
                            vev.setMaterial(floating_backdrop_material(is_dark));
                            vev.setAlphaValue(1.0);
                            let mask = create_vibrancy_mask_image(corner_radius, &docked_edge);
                            vev.setMaskImage(mask.as_deref());
                            cv.addSubview_positioned_relativeTo(
                                &vev,
                                NSWindowOrderingMode::Below,
                                None,
                            );

                            let img_view = NSView::initWithFrame(NSView::alloc(mtm), bounds);
                            let vev_ref: &NSView = &vev;
                            let img_ref: &NSView = &img_view;
                            cv.addSubview_positioned_relativeTo(
                                img_ref,
                                NSWindowOrderingMode::Above,
                                Some(vev_ref),
                            );
                            img_view.setWantsLayer(true);
                            let Some(layer) = img_view.layer() else {
                                notify_bridge_ready(&tx_cb, false);
                                return;
                            };
                            layer.setContentsScale(floating_scale);
                            layer.setContents(Some(&*img_ptr));

                            CATransaction::begin();
                            CATransaction::setDisableActions(true);
                            destroy_notes_bridge_on_main(mtm);
                            bridge.orderWindow_relativeTo(
                                NSWindowOrderingMode::Above,
                                floating_win_num,
                            );
                            bridge.invalidateShadow();
                            if cloak_floating {
                                ns_win_now.setAlphaValue(0.0);
                            }
                            CATransaction::commit();
                            CATransaction::flush();
                            if let Ok(mut guard) = NOTES_BRIDGE_WINDOW.lock() {
                                *guard = Some(SendBridgeWindow(bridge));
                            } else {
                                CATransaction::begin();
                                CATransaction::setDisableActions(true);
                                if cloak_floating {
                                    ns_win_now.setAlphaValue(1.0);
                                }
                                bridge.orderOut(None);
                                CATransaction::commit();
                                CATransaction::flush();
                                notify_bridge_ready(&tx_cb, false);
                                return;
                            }
                            notify_bridge_ready(&tx_cb, true);
                        }
                    });

                let _: () = msg_send![
                    &*webview,
                    takeSnapshotWithConfiguration: &*config,
                    completionHandler: &*block
                ];
            }
        })
        .is_err()
    {
        return false;
    }

    match rx.recv_timeout(Duration::from_millis(220)) {
        Ok(true) => true,
        _ => {
            let _ = NOTES_BRIDGE_SEQ.compare_exchange(
                my_seq,
                my_seq.wrapping_add(1),
                Ordering::SeqCst,
                Ordering::SeqCst,
            );
            false
        }
    }
}

/// Atomically resize (optional) and clip both `NSVisualEffectView` (live behind-window vibrancy)
/// and `contentView.layer.mask` (rounded `CALayer`) inside one disabled-action `CATransaction`
/// so macOS glides the notes wing smoothly without resizing `WKWebView` or toggling vibrancy.
pub fn apply_notes_wing_clip_sync(
    win: &WebviewWindow,
    clip_local: Option<(f64, f64, f64, f64)>,
    resize_rect: Option<(i32, i32, i32, i32)>,
    restore_shadow: bool,
) {
    remember_app_handle(win.app_handle());
    let (corner_radius, docked_edge) = read_floating_backdrop_mask_spec(win.app_handle());
    let win_clone = win.clone();
    let _ = run_win_on_main_sync(win, 250, move |_mtm, _w| unsafe {
        let Some(ns_win) = ns_window_ref(&win_clone) else {
            return;
        };
        CATransaction::begin();
        CATransaction::setDisableActions(true);
        if let Some((x, y, w, h)) = resize_rect {
            set_ns_window_rect_pt(ns_win, x, y, w, h);
        }
        if let Some(content_view) = ns_win.contentView() {
            let bounds = content_view.bounds();
            let view_flipped = content_view.isFlipped();
            let vibrancy_id = NSString::from_str(VIBRANCY_VIEW_ID);
            match clip_local {
                Some(vis_tl) => {
                    content_view.setWantsLayer(true);
                    let subviews = content_view.subviews();
                    for i in 0..subviews.count() {
                        let sub = subviews.objectAtIndex(i);
                        if sub.identifier().as_deref() == Some(&*vibrancy_id) {
                            sub.setFrame(top_left_to_ns_rect(
                                vis_tl,
                                bounds.size.height,
                                view_flipped,
                            ));
                        }
                    }
                    if let Some(root_layer) = content_view.layer() {
                        root_layer.setMasksToBounds(true);
                        let layer_flipped = root_layer.isGeometryFlipped();
                        let (ml, mt, mr, mb) =
                            compute_notes_mask_layer_rect(vis_tl, corner_radius, &docked_edge);
                        let mask_w = (mr - ml).max(0.0);
                        let mask_h = (mb - mt).max(0.0);
                        let mask_y = if layer_flipped {
                            mt
                        } else {
                            bounds.size.height - mb
                        };
                        let mask = CALayer::new();
                        mask.setFrame(CGRect::new(
                            CGPoint::new(ml, mask_y),
                            CGSize::new(mask_w, mask_h),
                        ));
                        let black = NSColor::blackColor();
                        mask.setBackgroundColor(Some(&black.CGColor()));
                        if corner_radius > 0.0 {
                            let _: () = msg_send![&*mask, setCornerRadius: corner_radius];
                        }
                        root_layer.setMask(Some(&mask));
                    }
                    ns_win.setHasShadow(false);
                }
                None => {
                    reset_slide_visuals(ns_win);
                    if restore_shadow {
                        ns_win.setHasShadow(true);
                        ns_win.invalidateShadow();
                    }
                }
            }
        }
        CATransaction::commit();
        CATransaction::flush();
    });
}

/// Atomically uncloak `win` and order out any active freeze bridge inside the same
/// disabled-action `CATransaction` so macOS WindowServer swaps them on one vsync frame.
pub fn reveal_window_and_hide_notes_bridge_sync(win: &WebviewWindow, was_cloaked: bool) {
    NOTES_BRIDGE_SEQ.fetch_add(1, Ordering::SeqCst);
    let has_bridge = NOTES_BRIDGE_WINDOW
        .lock()
        .ok()
        .is_some_and(|g| g.is_some());
    if !was_cloaked && !has_bridge {
        return;
    }
    let win_clone = win.clone();
    let _ = run_win_on_main_sync(win, 250, move |mtm, _w| unsafe {
        CATransaction::begin();
        CATransaction::setDisableActions(true);
        if was_cloaked {
            if let Some(ns_win) = ns_window_ref(&win_clone) {
                ns_win.setAlphaValue(1.0);
                ns_win.invalidateShadow();
            }
        }
        destroy_notes_bridge_on_main(mtm);
        CATransaction::commit();
        CATransaction::flush();
    });
}

pub fn set_window_cloaked_if<F>(win: &WebviewWindow, cloaked: bool, should_apply: F) -> bool
where
    F: FnOnce() -> bool + Send + 'static,
{
    let win_clone = win.clone();
    run_win_on_main_sync(win, 200, move |_mtm, _w| {
        if !should_apply() {
            return false;
        }
        unsafe {
            let Some(ns_win) = ns_window_ref(&win_clone) else {
                return false;
            };
            ns_win.setAlphaValue(if cloaked { 0.0 } else { 1.0 });
            true
        }
    })
    .unwrap_or(false)
}

pub fn configure_pomodoro_window(win: &WebviewWindow, always_on_top: bool) {
    remember_app_handle(win.app_handle());
    let win_clone = win.clone();
    let _ = win.run_on_main_thread(move || unsafe {
        let Some(ns_win) = ns_window_ref(&win_clone) else {
            return;
        };
        ns_win.setOpaque(false);
        ns_win.setBackgroundColor(Some(&NSColor::clearColor()));
        ns_win.setHasShadow(false);
        ns_win.setAcceptsMouseMovedEvents(true);
        ns_win.setLevel(if always_on_top {
            floating_window_level()
        } else {
            normal_window_level()
        });
        ns_win.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary
                | NSWindowCollectionBehavior::IgnoresCycle,
        );
    });
}

pub fn install_floating_window_hooks(win: &WebviewWindow) {
    let app = win.app_handle().clone();
    remember_app_handle(&app);
    refresh_screens(&app);

    if HOOKS_INSTALLED.swap(true, Ordering::SeqCst) {
        return;
    }

    let app_for_main = app.clone();
    let _ = win.run_on_main_thread(move || {
        if let Some(mtm) = MainThreadMarker::new() {
            let _ = capture_screens_on_main(mtm);
        }
        unsafe {
            let ws_nc = NSWorkspace::sharedWorkspace().notificationCenter();
            let app_nc = NSNotificationCenter::defaultCenter();

            let mut tokens = Vec::new();

            // Screen sleep
            let app_sleep = app_for_main.clone();
            let sleep_block = RcBlock::new(move |_note: std::ptr::NonNull<NSNotification>| {
                handle_display_power_off(&app_sleep, "screens-sleep");
            });
            let tok = ws_nc.addObserverForName_object_queue_usingBlock(
                Some(NSWorkspaceScreensDidSleepNotification),
                None,
                None,
                &sleep_block,
            );
            tokens.push(SendObserverToken(tok));

            // Screen wake
            let app_swake = app_for_main.clone();
            let swake_block = RcBlock::new(move |_note: std::ptr::NonNull<NSNotification>| {
                invalidate_dock_prefs_cache();
                if let Some(mtm) = MainThreadMarker::new() {
                    let _ = capture_screens_on_main(mtm);
                }
                schedule_display_recovery(&app_swake, "screens-wake", true);
            });
            let tok = ws_nc.addObserverForName_object_queue_usingBlock(
                Some(NSWorkspaceScreensDidWakeNotification),
                None,
                None,
                &swake_block,
            );
            tokens.push(SendObserverToken(tok));

            // System wake from sleep
            let app_wake = app_for_main.clone();
            let wake_block = RcBlock::new(move |_note: std::ptr::NonNull<NSNotification>| {
                invalidate_dock_prefs_cache();
                if let Some(mtm) = MainThreadMarker::new() {
                    let _ = capture_screens_on_main(mtm);
                }
                schedule_display_recovery(&app_wake, "power-resume", false);
            });
            let tok = ws_nc.addObserverForName_object_queue_usingBlock(
                Some(NSWorkspaceDidWakeNotification),
                None,
                None,
                &wake_block,
            );
            tokens.push(SendObserverToken(tok));

            // Display / Dock / resolution changes
            let app_disp = app_for_main.clone();
            let disp_block = RcBlock::new(move |_note: std::ptr::NonNull<NSNotification>| {
                invalidate_dock_prefs_cache();
                if let Some(mtm) = MainThreadMarker::new() {
                    let _ = capture_screens_on_main(mtm);
                }
                schedule_display_recovery(&app_disp, "display-change", false);
                let app_pomo = app_disp.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    crate::pomodoro_window::sync_sidebar_avoidance(&app_pomo);
                });
            });
            let tok = app_nc.addObserverForName_object_queue_usingBlock(
                Some(NSApplicationDidChangeScreenParametersNotification),
                None,
                None,
                &disp_block,
            );
            tokens.push(SendObserverToken(tok));

            if let Ok(mut guard) = OBSERVER_TOKENS.lock() {
                guard.extend(tokens);
            }
        }
    });
}

pub fn force_window_repaint(win: &WebviewWindow) {
    let win_clone = win.clone();
    let _ = win.run_on_main_thread(move || unsafe {
        if let Some(ns_win) = ns_window_ref(&win_clone) {
            if let Some(content) = ns_win.contentView() {
                content.setNeedsDisplay(true);
            }
            ns_win.displayIfNeeded();
        }
    });
}

pub fn apply_layer_to_window(win: &WebviewWindow, layer: &str) {
    remember_app_handle(win.app_handle());
    let is_desktop = layer == "desktop";
    let seq = LAYER_APPLY_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    let win_clone = win.clone();
    let _ = win.run_on_main_thread(move || {
        if LAYER_APPLY_SEQ.load(Ordering::SeqCst) != seq {
            return;
        }
        TEMP_FRONT_ACTIVE.store(false, Ordering::SeqCst);
        unsafe {
            let Some(ns_win) = ns_window_ref(&win_clone) else {
                return;
            };
            if is_desktop {
                DESKTOP_LAYER_ACTIVE.store(true, Ordering::SeqCst);
                ns_win.setLevel(desktop_window_level());
                ns_win.setCollectionBehavior(
                    NSWindowCollectionBehavior::CanJoinAllSpaces
                        | NSWindowCollectionBehavior::Stationary
                        | NSWindowCollectionBehavior::IgnoresCycle,
                );
            } else {
                DESKTOP_LAYER_ACTIVE.store(false, Ordering::SeqCst);
                ns_win.setLevel(floating_window_level());
                ns_win.setCollectionBehavior(
                    NSWindowCollectionBehavior::CanJoinAllSpaces
                        | NSWindowCollectionBehavior::FullScreenAuxiliary
                        | NSWindowCollectionBehavior::IgnoresCycle,
                );
            }
        }
    });
}

pub fn verify_and_restore_topmost(win: &WebviewWindow) -> bool {
    let seq = LAYER_APPLY_SEQ.load(Ordering::SeqCst);
    if DESKTOP_LAYER_ACTIVE.load(Ordering::SeqCst) {
        return false;
    }
    let app = win.app_handle().clone();
    let win_clone = win.clone();
    let target_level = floating_window_level();
    run_win_on_main_sync(win, 120, move |_mtm, _w| unsafe {
        if LAYER_APPLY_SEQ.load(Ordering::SeqCst) != seq
            || DESKTOP_LAYER_ACTIVE.load(Ordering::SeqCst)
        {
            return false;
        }
        let Some(ns_win) = ns_window_ref(&win_clone) else {
            return false;
        };
        if !ns_win.isVisible() {
            return false;
        }
        if ns_win.level() < target_level {
            ns_win.setLevel(target_level);
            ns_win.orderFrontRegardless();
            dock_debug_log(&app, "topmost-restored");
            return true;
        }
        false
    })
    .unwrap_or(false)
}

pub fn verify_and_restore_window_topmost(win: &WebviewWindow) -> bool {
    let win_clone = win.clone();
    let target_level = floating_window_level();
    run_win_on_main_sync(win, 120, move |_mtm, _w| unsafe {
        let Some(ns_win) = ns_window_ref(&win_clone) else {
            return false;
        };
        if !ns_win.isVisible() {
            return false;
        }
        if ns_win.level() < target_level {
            ns_win.setLevel(target_level);
            ns_win.orderFrontRegardless();
            return true;
        }
        false
    })
    .unwrap_or(false)
}

pub fn lift_for_quick_capture(win: &WebviewWindow, layer: &str) {
    let is_desktop = layer == "desktop";
    let win_clone = win.clone();
    let _ = win.run_on_main_thread(move || {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        unsafe {
            let Some(ns_win) = ns_window_ref(&win_clone) else {
                return;
            };
            if is_desktop {
                TEMP_FRONT_ACTIVE.store(true, Ordering::SeqCst);
                ns_win.setLevel(floating_window_level());
            }
            let ns_app = NSApplication::sharedApplication(mtm);
            #[allow(deprecated)]
            ns_app.activateIgnoringOtherApps(true);
            ns_win.makeKeyAndOrderFront(None);
        }
    });
}

#[allow(dead_code)]
pub fn show_window_no_activate(win: &WebviewWindow) {
    let win_clone = win.clone();
    let _ = win.run_on_main_thread(move || unsafe {
        if let Some(ns_win) = ns_window_ref(&win_clone) {
            ns_win.orderFrontRegardless();
        }
    });
}

pub fn raise_visible_window_no_activate(win: &WebviewWindow, always_on_top: bool) {
    let win_clone = win.clone();
    let _ = run_win_on_main_sync(win, 250, move |_mtm, _w| unsafe {
        if let Some(ns_win) = ns_window_ref(&win_clone) {
            if !ns_win.isVisible() {
                return;
            }
            ns_win.setLevel(if always_on_top {
                floating_window_level()
            } else {
                normal_window_level()
            });
            ns_win.orderFrontRegardless();
        }
    });
}

pub fn raise_window_no_activate(win: &WebviewWindow, always_on_top: bool) {
    let win_clone = win.clone();
    let _ = run_win_on_main_sync(win, 250, move |_mtm, _w| unsafe {
        if let Some(ns_win) = ns_window_ref(&win_clone) {
            ns_win.setLevel(if always_on_top {
                floating_window_level()
            } else {
                normal_window_level()
            });
            ns_win.orderFrontRegardless();
        }
    });
}

pub fn flash_window_taskbar(win: &WebviewWindow, _count: u32) {
    let _ = win.run_on_main_thread(|| {
        if let Some(mtm) = MainThreadMarker::new() {
            let ns_app = NSApplication::sharedApplication(mtm);
            if !ns_app.isActive() {
                ns_app.requestUserAttention(NSRequestUserAttentionType::InformationalRequest);
            }
        }
    });
}

pub fn restore_desktop_layer_after_quick(win: &WebviewWindow) {
    if !DESKTOP_LAYER_ACTIVE.load(Ordering::SeqCst) {
        return;
    }
    let win_clone = win.clone();
    let _ = win.run_on_main_thread(move || {
        TEMP_FRONT_ACTIVE.store(false, Ordering::SeqCst);
        if !DESKTOP_LAYER_ACTIVE.load(Ordering::SeqCst) {
            return;
        }
        unsafe {
            if let Some(ns_win) = ns_window_ref(&win_clone) {
                ns_win.setLevel(desktop_window_level());
            }
        }
    });
}

pub fn capture_previous_foreground(_win: &WebviewWindow) -> isize {
    let self_pid = std::process::id() as i32;
    let ws = NSWorkspace::sharedWorkspace();
    if let Some(front) = ws.frontmostApplication() {
        let pid = front.processIdentifier();
        if pid > 0 && pid != self_pid {
            return pid as isize;
        }
    }
    0
}

pub fn release_floating_focus(win: &WebviewWindow, prev_fg_raw: isize) {
    if prev_fg_raw <= 0 {
        return;
    }
    let pid = prev_fg_raw as i32;
    let _ = win.run_on_main_thread(move || {
        if let Some(prev) = NSRunningApplication::runningApplicationWithProcessIdentifier(pid) {
            #[allow(deprecated)]
            let _ = prev.activateWithOptions(
                NSApplicationActivationOptions::ActivateIgnoringOtherApps,
            );
        }
    });
}

// =========================================================================
// Window Geometry, Atomic Move/Resize & CALayer Slide Clipping
// =========================================================================

pub fn get_window_rect(win: &WebviewWindow) -> Option<(i32, i32, i32, i32)> {
    let pos = win.desktop_position().ok()?;
    let size = win.desktop_size().ok()?;
    Some((
        pos.x,
        pos.y,
        pos.x + size.width as i32,
        pos.y + size.height as i32,
    ))
}

pub fn window_hwnd_raw(win: &WebviewWindow) -> Option<isize> {
    remember_app_handle(win.app_handle());
    win.ns_window().ok().map(|p| p as isize)
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct ClampedSlideLayout {
    tx_pt: f64,
    /// Desired shift in top-left logical points (`negative` = content shifts UP into top edge).
    ty_top_left_pt: f64,
    clamped: bool,
    /// Visible slice inside the actual (possibly OS-clamped) window in top-left logical points.
    visible_rect_top_left: Option<(f64, f64, f64, f64)>,
}

impl ClampedSlideLayout {
    /// Suppress AppKit's unmasked window shadow whenever the slide is OS-clamped (top menu bar)
    /// or actively clipped against a work-area edge (bottom/left/right Dock) so no ghost shadow
    /// bleeds over adjacent system bars; `clear_floating_clip_if_active` restores shadow on end.
    fn suppress_shadow(self) -> bool {
        self.clamped || self.visible_rect_top_left.is_some()
    }
}

/// Pure geometry: when macOS `NSWindow::constrainFrameRect:toScreen:` clamps a borderless window
/// (e.g. refusing to move above the menu bar on top-dock collapse/expand), translate the window's
/// visual content by the clamped residual `(desired - actual)` and shift the clip rect into the
/// actual window's coordinate frame so top-dock slides retract bottom-to-top and expand top-to-bottom.
fn compute_clamped_slide_layout(
    desired_origin_pt: (f64, f64),
    actual_origin_pt: (f64, f64),
    win_size_pt: (f64, f64),
    clip_pt: Option<(f64, f64, f64, f64)>,
) -> ClampedSlideLayout {
    let tx_pt = desired_origin_pt.0 - actual_origin_pt.0;
    let ty_top_left_pt = desired_origin_pt.1 - actual_origin_pt.1;
    let clamped = tx_pt.abs() > 0.5 || ty_top_left_pt.abs() > 0.5;
    let (w_pt, h_pt) = (win_size_pt.0.max(0.0), win_size_pt.1.max(0.0));

    let visible_rect_top_left = match clip_pt {
        Some((cl, ct, cr, cb)) if cr <= cl || cb <= ct => Some((0.0, 0.0, 0.0, 0.0)),
        Some((cl, ct, cr, cb)) => {
            let l = (cl + tx_pt).clamp(0.0, w_pt);
            let t = (ct + ty_top_left_pt).clamp(0.0, h_pt);
            let r = (cr + tx_pt).clamp(l, w_pt);
            let b = (cb + ty_top_left_pt).clamp(t, h_pt);
            Some((l, t, r, b))
        }
        None if clamped => {
            let l = tx_pt.clamp(0.0, w_pt);
            let t = ty_top_left_pt.clamp(0.0, h_pt);
            let r = (w_pt + tx_pt).clamp(l, w_pt);
            let b = (h_pt + ty_top_left_pt).clamp(t, h_pt);
            Some((l, t, r, b))
        }
        None => None,
    };

    ClampedSlideLayout {
        tx_pt,
        ty_top_left_pt,
        clamped,
        visible_rect_top_left,
    }
}

unsafe fn set_ns_window_origin_pt(ns_win: &NSWindow, x: i32, y: i32) {
    let mut frame = ns_win.frame();
    let lx = f64::from(x);
    let ly = f64::from(y);
    frame.origin = NSPoint::new(lx, primary_height_pt() - (ly + frame.size.height));
    CATransaction::begin();
    CATransaction::setDisableActions(true);
    ns_win.setFrame_display(frame, true);
    CATransaction::commit();
}

unsafe fn set_ns_window_rect_pt(ns_win: &NSWindow, x: i32, y: i32, w: i32, h: i32) {
    let lx = f64::from(x);
    let ly = f64::from(y);
    let lw = f64::from(w.max(1));
    let lh = f64::from(h.max(1));
    let frame = NSRect::new(
        NSPoint::new(lx, primary_height_pt() - (ly + lh)),
        NSSize::new(lw, lh),
    );
    CATransaction::begin();
    CATransaction::setDisableActions(true);
    // Ensure subview frames match contentView.bounds() before resizing so autoresizing masks
    // scale WKWebView and vibrancy cleanly to the target window dimensions.
    if let Some(content_view) = ns_win.contentView() {
        let bounds = content_view.bounds();
        let subviews = content_view.subviews();
        for i in 0..subviews.count() {
            let sub = subviews.objectAtIndex(i);
            let cur = sub.frame();
            if (cur.origin.x - bounds.origin.x).abs() > 0.5
                || (cur.origin.y - bounds.origin.y).abs() > 0.5
                || (cur.size.width - bounds.size.width).abs() > 0.5
                || (cur.size.height - bounds.size.height).abs() > 0.5
            {
                sub.setFrame(bounds);
            }
        }
    }
    ns_win.setFrame_display(frame, true);
    CATransaction::commit();
}

unsafe fn top_left_to_ns_rect(
    rect_tl: (f64, f64, f64, f64),
    container_h: f64,
    is_flipped: bool,
) -> NSRect {
    let (l, t, r, b) = rect_tl;
    let w = (r - l).max(0.0);
    let h = (b - t).max(0.0);
    let y = if is_flipped { t } else { container_h - b };
    NSRect::new(NSPoint::new(l, y), NSSize::new(w, h))
}

unsafe fn apply_slide_visuals(ns_win: &NSWindow, layout: ClampedSlideLayout) {
    let Some(content_view) = ns_win.contentView() else {
        return;
    };
    content_view.setWantsLayer(true);
    let Some(root_layer) = content_view.layer() else {
        return;
    };
    root_layer.setMasksToBounds(true);

    let bounds = content_view.bounds();
    let view_flipped = content_view.isFlipped();
    let layer_flipped = root_layer.isGeometryFlipped();
    let vibrancy_id = NSString::from_str(VIBRANCY_VIEW_ID);

    let subviews = content_view.subviews();
    for i in 0..subviews.count() {
        let sub = subviews.objectAtIndex(i);
        if sub.identifier().as_deref() == Some(&*vibrancy_id) {
            if let Some(vis) = layout.visible_rect_top_left {
                sub.setFrame(top_left_to_ns_rect(vis, bounds.size.height, view_flipped));
            } else {
                sub.setFrame(bounds);
            }
        } else if layout.clamped {
            // Shift WKWebView's NSView frame origin while keeping bounds.size unchanged so
            // WebKit's out-of-process compositor tracks the slide without triggering DOM relayout.
            let sub_y = if view_flipped {
                bounds.origin.y + layout.ty_top_left_pt
            } else {
                bounds.origin.y - layout.ty_top_left_pt
            };
            sub.setFrame(NSRect::new(
                NSPoint::new(bounds.origin.x + layout.tx_pt, sub_y),
                bounds.size,
            ));
        } else {
            sub.setFrame(bounds);
        }
    }

    if layout.suppress_shadow() {
        ns_win.setHasShadow(false);
    }

    match layout.visible_rect_top_left {
        Some((vl, vt, vr, vb)) => {
            let mask_w = (vr - vl).max(0.0);
            let mask_h = (vb - vt).max(0.0);
            let mask_y = if layer_flipped {
                vt
            } else {
                bounds.size.height - vb
            };
            let mask = CALayer::new();
            mask.setFrame(CGRect::new(
                CGPoint::new(vl, mask_y),
                CGSize::new(mask_w, mask_h),
            ));
            let black = NSColor::blackColor();
            mask.setBackgroundColor(Some(&black.CGColor()));
            root_layer.setMask(Some(&mask));
        }
        None => {
            root_layer.setMask(None);
        }
    }
}

unsafe fn reset_slide_visuals(ns_win: &NSWindow) {
    let Some(content_view) = ns_win.contentView() else {
        return;
    };
    let bounds = content_view.bounds();
    let subviews = content_view.subviews();
    for i in 0..subviews.count() {
        let sub = subviews.objectAtIndex(i);
        sub.setFrame(bounds);
    }
    if let Some(root_layer) = content_view.layer() {
        root_layer.setMask(None);
        root_layer.setMasksToBounds(false);
    }
}

unsafe fn apply_layer_clip_for_desired_pos(
    ns_win: &NSWindow,
    desired_x: i32,
    desired_y: i32,
    clip: Option<(i32, i32, i32, i32)>,
) {
    let actual_frame = ns_win.frame();
    let actual_top_left = convert_cocoa_rect_to_top_left_pt(actual_frame, primary_height_pt());
    let desired_origin_pt = (f64::from(desired_x), f64::from(desired_y));
    let clip_pt = clip.map(|(l, t, r, b)| {
        (
            f64::from(l),
            f64::from(t),
            f64::from(r),
            f64::from(b),
        )
    });
    let layout = compute_clamped_slide_layout(
        desired_origin_pt,
        (actual_top_left.0, actual_top_left.1),
        (actual_frame.size.width, actual_frame.size.height),
        clip_pt,
    );
    apply_slide_visuals(ns_win, layout);
}

pub fn move_window_hwnd_async(hwnd_raw: isize, x: i32, y: i32) {
    if hwnd_raw == 0 {
        return;
    }
    let Some(app) = current_app_handle() else {
        return;
    };
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(win) = app_clone.get_webview_window(FLOATING_LABEL) {
            if win.ns_window().ok().map(|p| p as isize) == Some(hwnd_raw) {
                unsafe {
                    if let Some(ns_win) = ns_window_ref(&win) {
                        set_ns_window_origin_pt(ns_win, x, y);
                    }
                }
            }
        }
    });
}

pub fn move_window_hwnd_sync(hwnd_raw: isize, x: i32, y: i32) {
    if hwnd_raw == 0 {
        return;
    }
    let Some(app) = current_app_handle() else {
        return;
    };
    let app_clone = app.clone();
    let _ = run_on_main_sync(&app, 180, move |_mtm| {
        if let Some(win) = app_clone.get_webview_window(FLOATING_LABEL) {
            if win.ns_window().ok().map(|p| p as isize) == Some(hwnd_raw) {
                unsafe {
                    if let Some(ns_win) = ns_window_ref(&win) {
                        set_ns_window_origin_pt(ns_win, x, y);
                    }
                }
            }
        }
    });
}

pub fn clear_window_clip_rgn_guarded_sync(
    win: &WebviewWindow,
    _redraw: bool,
    should_apply: impl FnOnce() -> bool + Send + 'static,
) -> bool {
    let win_clone = win.clone();
    run_win_on_main_sync(win, 200, move |_mtm, _w| {
        if !should_apply() {
            return false;
        }
        unsafe {
            if let Some(ns_win) = ns_window_ref(&win_clone) {
                CATransaction::begin();
                CATransaction::setDisableActions(true);
                reset_slide_visuals(ns_win);
                CATransaction::commit();
                return true;
            }
        }
        false
    })
    .unwrap_or(false)
}

pub fn move_and_clip_window_sync(
    win: &WebviewWindow,
    x: i32,
    y: i32,
    clip: Option<(i32, i32, i32, i32)>,
    _moving_inward: bool,
    should_apply: impl FnOnce() -> bool + Send + 'static,
) -> bool {
    let win_clone = win.clone();
    run_win_on_main_sync(win, 120, move |_mtm, _w| {
        if !should_apply() {
            return false;
        }
        unsafe {
            let Some(ns_win) = ns_window_ref(&win_clone) else {
                return false;
            };
            CATransaction::begin();
            CATransaction::setDisableActions(true);
            set_ns_window_origin_pt(ns_win, x, y);
            apply_layer_clip_for_desired_pos(ns_win, x, y, clip);
            CATransaction::commit();
        }
        true
    })
    .unwrap_or(false)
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
    let win_clone = win.clone();
    run_win_on_main_sync(win, 250, move |_mtm, _w| {
        if !should_apply() {
            return false;
        }
        unsafe {
            let Some(ns_win) = ns_window_ref(&win_clone) else {
                return false;
            };
            CATransaction::begin();
            CATransaction::setDisableActions(true);
            ns_win.setHasShadow(false);
            reset_slide_visuals(ns_win);
            if let Some(content_view) = ns_win.contentView() {
                content_view.setWantsLayer(true);
                if let Some(root_layer) = content_view.layer() {
                    let empty_mask = CALayer::new();
                    empty_mask.setFrame(CGRect::new(
                        CGPoint::new(0.0, 0.0),
                        CGSize::new(0.0, 0.0),
                    ));
                    let black = NSColor::blackColor();
                    empty_mask.setBackgroundColor(Some(&black.CGColor()));
                    root_layer.setMask(Some(&empty_mask));
                }
            }
            set_ns_window_rect_pt(ns_win, x, y, w, h);
            apply_layer_clip_for_desired_pos(ns_win, x, y, clip);
            CATransaction::commit();
        }
        true
    })
    .unwrap_or(false)
}

pub fn move_window_direct(win: &WebviewWindow, x: i32, y: i32) {
    let win_clone = win.clone();
    let _ = win.run_on_main_thread(move || unsafe {
        if let Some(ns_win) = ns_window_ref(&win_clone) {
            set_ns_window_origin_pt(ns_win, x, y);
        } else {
            let _ = win_clone.set_position(LogicalPosition::new(x, y));
        }
    });
}

pub fn set_window_rect_direct(win: &WebviewWindow, x: i32, y: i32, w: i32, h: i32) {
    let win_clone = win.clone();
    let _ = win.run_on_main_thread(move || unsafe {
        if let Some(ns_win) = ns_window_ref(&win_clone) {
            set_ns_window_rect_pt(ns_win, x, y, w, h);
        } else {
            let _ = win_clone.set_position(LogicalPosition::new(x, y));
            let _ = win_clone.set_size(LogicalSize::new(w.max(1) as u32, h.max(1) as u32));
        }
    });
}

pub fn set_window_rect_sync(win: &WebviewWindow, x: i32, y: i32, w: i32, h: i32) -> bool {
    let win_clone = win.clone();
    run_win_on_main_sync(win, 250, move |_mtm, _w| unsafe {
        if let Some(ns_win) = ns_window_ref(&win_clone) {
            set_ns_window_rect_pt(ns_win, x, y, w, h);
            true
        } else {
            let _ = win_clone.set_position(LogicalPosition::new(x, y));
            let _ = win_clone.set_size(LogicalSize::new(w.max(1) as u32, h.max(1) as u32));
            true
        }
    })
    .unwrap_or(false)
}

// =========================================================================
// Global Hotkeys Engine (Carbon HIToolbox — zero Accessibility permission)
// =========================================================================

pub fn macos_virtual_keycode(vk: u32) -> Option<u32> {
    match vk {
        // Letters A-Z (ASCII uppercase)
        0x41 => Some(0x00), // A
        0x53 => Some(0x01), // S
        0x44 => Some(0x02), // D
        0x46 => Some(0x03), // F
        0x48 => Some(0x04), // H
        0x47 => Some(0x05), // G
        0x5A => Some(0x06), // Z
        0x58 => Some(0x07), // X
        0x43 => Some(0x08), // C
        0x56 => Some(0x09), // V
        0x42 => Some(0x0B), // B
        0x51 => Some(0x0C), // Q
        0x57 => Some(0x0D), // W
        0x45 => Some(0x0E), // E
        0x52 => Some(0x0F), // R
        0x59 => Some(0x10), // Y
        0x54 => Some(0x11), // T
        0x4F => Some(0x1F), // O
        0x55 => Some(0x20), // U
        0x49 => Some(0x22), // I
        0x50 => Some(0x23), // P
        0x4C => Some(0x25), // L
        0x4A => Some(0x26), // J
        0x4B => Some(0x28), // K
        0x4E => Some(0x2D), // N
        0x4D => Some(0x2E), // M
        // Digits 0-9
        0x31 => Some(0x12), // 1
        0x32 => Some(0x13), // 2
        0x33 => Some(0x14), // 3
        0x34 => Some(0x15), // 4
        0x36 => Some(0x16), // 6
        0x35 => Some(0x17), // 5
        0x39 => Some(0x19), // 9
        0x37 => Some(0x1A), // 7
        0x38 => Some(0x1C), // 8
        0x30 => Some(0x1D), // 0
        // Special keys
        0x0D => Some(0x24), // Return
        0x09 => Some(0x30), // Tab
        0x20 => Some(0x31), // Space
        // Function keys F1-F12
        0x70 => Some(0x7A), // F1
        0x71 => Some(0x78), // F2
        0x72 => Some(0x63), // F3
        0x73 => Some(0x76), // F4
        0x74 => Some(0x60), // F5
        0x75 => Some(0x61), // F6
        0x76 => Some(0x62), // F7
        0x77 => Some(0x64), // F8
        0x78 => Some(0x65), // F9
        0x79 => Some(0x6D), // F10
        0x7A => Some(0x67), // F11
        0x7B => Some(0x6F), // F12
        _ => None,
    }
}

pub fn carbon_modifiers(shortcut: ParsedShortcut) -> u32 {
    let mut mods = 0u32;
    if shortcut.win {
        mods |= CARBON_CMD_KEY;
    }
    if shortcut.shift {
        mods |= CARBON_SHIFT_KEY;
    }
    if shortcut.alt {
        mods |= CARBON_OPTION_KEY;
    }
    if shortcut.ctrl {
        mods |= CARBON_CONTROL_KEY;
    }
    mods
}

pub fn symbolic_modifiers(shortcut: ParsedShortcut) -> u64 {
    let mut mods = 0u64;
    if shortcut.shift {
        mods |= SYMBOLIC_SHIFT_FLAG;
    }
    if shortcut.ctrl {
        mods |= SYMBOLIC_CONTROL_FLAG;
    }
    if shortcut.alt {
        mods |= SYMBOLIC_OPTION_FLAG;
    }
    if shortcut.win {
        mods |= SYMBOLIC_COMMAND_FLAG;
    }
    mods
}

/// Core macOS system/app chords that should never be hijacked globally.
pub fn is_macos_reserved_shortcut(shortcut: ParsedShortcut) -> bool {
    let cmd_only = shortcut.win && !shortcut.ctrl && !shortcut.alt && !shortcut.shift;
    let cmd_shift_only = shortcut.win && shortcut.shift && !shortcut.ctrl && !shortcut.alt;
    // Cmd+Q (Quit), Cmd+H (Hide), Cmd+M (Minimize), Cmd+W (Close), Cmd+Tab (App Switcher),
    // Cmd+Shift+Q (Log out)
    (cmd_only && matches!(shortcut.vk, 0x51 | 0x48 | 0x4D | 0x57 | 0x09))
        || (cmd_shift_only && shortcut.vk == 0x51)
}

unsafe fn is_occupied_by_symbolic_hotkey(keycode: u32, expected_mods: u64) -> bool {
    let mut array: CFArrayRef = std::ptr::null();
    if CopySymbolicHotKeys(&mut array) != NO_ERR || array.is_null() {
        return false;
    }
    let key_code = cf_string("kHISymbolicHotKeyCode");
    let key_mods = cf_string("kHISymbolicHotKeyModifiers");
    let key_enabled = cf_string("kHISymbolicHotKeyEnabled");
    let mut occupied = false;

    if !key_code.is_null() && !key_mods.is_null() && !key_enabled.is_null() {
        let count = CFArrayGetCount(array);
        for i in 0..count {
            let item = CFArrayGetValueAtIndex(array, i);
            if item.is_null() || CFGetTypeID(item) != CFDictionaryGetTypeID() {
                continue;
            }
            let enabled_val = CFDictionaryGetValue(item, key_enabled);
            if enabled_val.is_null()
                || CFGetTypeID(enabled_val) != CFBooleanGetTypeID()
                || CFBooleanGetValue(enabled_val) == 0
            {
                continue;
            }
            let code_val = CFDictionaryGetValue(item, key_code);
            let mods_val = CFDictionaryGetValue(item, key_mods);
            if code_val.is_null()
                || mods_val.is_null()
                || CFGetTypeID(code_val) != CFNumberGetTypeID()
                || CFGetTypeID(mods_val) != CFNumberGetTypeID()
            {
                continue;
            }
            let mut sym_code: i64 = -1;
            let mut sym_mods: i64 = 0;
            if CFNumberGetValue(
                code_val,
                K_CF_NUMBER_SINT64_TYPE,
                (&mut sym_code as *mut i64).cast(),
            ) != 0
                && CFNumberGetValue(
                    mods_val,
                    K_CF_NUMBER_SINT64_TYPE,
                    (&mut sym_mods as *mut i64).cast(),
                ) != 0
            {
                if sym_code == i64::from(keycode)
                    && ((sym_mods as u64) & SYMBOLIC_MOD_MASK) == expected_mods
                {
                    occupied = true;
                    break;
                }
            }
        }
    }

    if !key_code.is_null() {
        CFRelease(key_code);
    }
    if !key_mods.is_null() {
        CFRelease(key_mods);
    }
    if !key_enabled.is_null() {
        CFRelease(key_enabled);
    }
    CFRelease(array);
    occupied
}

const BINDING_IDS: [u32; 2] = [0x4457, 0x4458];
const PROBE_ID: u32 = 0x4459;

type HotkeyCallback = Arc<dyn Fn(Arc<AtomicU64>, u64) + Send + Sync>;

struct ActiveHotkeyDispatch {
    active_id: AtomicU32,
    generation: Arc<AtomicU64>,
    callback: Mutex<Option<HotkeyCallback>>,
}

static HOTKEY_DISPATCH: std::sync::OnceLock<ActiveHotkeyDispatch> = std::sync::OnceLock::new();

fn hotkey_dispatch() -> &'static ActiveHotkeyDispatch {
    HOTKEY_DISPATCH.get_or_init(|| ActiveHotkeyDispatch {
        active_id: AtomicU32::new(0),
        generation: Arc::new(AtomicU64::new(0)),
        callback: Mutex::new(None),
    })
}

unsafe extern "C" fn carbon_hotkey_handler(
    _next_handler: EventHandlerCallRef,
    event: EventRef,
    _user_data: *mut c_void,
) -> OSStatus {
    let mut hk_id = EventHotKeyID {
        signature: 0,
        id: 0,
    };
    let status = GetEventParameter(
        event,
        K_EVENT_PARAM_DIRECT_OBJECT,
        TYPE_EVENT_HOT_KEY_ID,
        std::ptr::null_mut(),
        std::mem::size_of::<EventHotKeyID>(),
        std::ptr::null_mut(),
        (&mut hk_id as *mut EventHotKeyID).cast::<c_void>(),
    );
    if status != NO_ERR || hk_id.signature != DAYWEAVE_HOTKEY_SIGNATURE {
        return EVENT_NOT_HANDLED_ERR;
    }
    let dispatch = hotkey_dispatch();
    let expected = dispatch.active_id.load(Ordering::SeqCst);
    if expected != 0 && hk_id.id == expected {
        let gen = dispatch.generation.load(Ordering::SeqCst);
        if let Ok(guard) = dispatch.callback.try_lock() {
            if let Some(ref cb) = *guard {
                cb(Arc::clone(&dispatch.generation), gen);
            }
        }
        return NO_ERR;
    }
    EVENT_NOT_HANDLED_ERR
}

struct CarbonBinding {
    id: u32,
    shortcut: ParsedShortcut,
    hotkey_ref: EventHotKeyRef,
}

// Carbon EventHotKeyRef is only ever accessed via the main thread dispatcher.
unsafe impl Send for CarbonBinding {}

struct CarbonHotkeyInner {
    handler_ref: EventHandlerRef,
    active: Option<CarbonBinding>,
    next_slot: usize,
}

unsafe impl Send for CarbonHotkeyInner {}

impl CarbonHotkeyInner {
    unsafe fn install_handler() -> Result<EventHandlerRef, String> {
        let spec = EventTypeSpec {
            event_class: K_EVENT_CLASS_KEYBOARD,
            event_kind: K_EVENT_HOT_KEY_PRESSED,
        };
        let mut handler_ref: EventHandlerRef = std::ptr::null_mut();
        let status = InstallEventHandler(
            GetApplicationEventTarget(),
            carbon_hotkey_handler,
            1,
            &spec,
            std::ptr::null_mut(),
            &mut handler_ref,
        );
        if status != NO_ERR || handler_ref.is_null() {
            return Err(format!("无法注册 macOS 全局快捷键事件处理器（状态码 {status}）"));
        }
        Ok(handler_ref)
    }

    unsafe fn register_raw(id: u32, shortcut: ParsedShortcut) -> Result<EventHotKeyRef, OSStatus> {
        let Some(vk) = macos_virtual_keycode(shortcut.vk) else {
            return Err(-50); // paramErr
        };
        let mods = carbon_modifiers(shortcut);
        let hk_id = EventHotKeyID {
            signature: DAYWEAVE_HOTKEY_SIGNATURE,
            id,
        };
        let mut hk_ref: EventHotKeyRef = std::ptr::null_mut();
        let status = RegisterEventHotKey(
            vk,
            mods,
            hk_id,
            GetApplicationEventTarget(),
            K_EVENT_HOT_KEY_EXCLUSIVE,
            &mut hk_ref,
        );
        if status == NO_ERR && !hk_ref.is_null() {
            Ok(hk_ref)
        } else {
            Err(status)
        }
    }

    unsafe fn probe(&mut self, shortcut: ParsedShortcut) -> Result<&'static str, String> {
        if self.active.as_ref().is_some_and(|b| b.shortcut == shortcut) {
            return Ok("active");
        }
        if is_macos_reserved_shortcut(shortcut) {
            return Ok("reserved");
        }
        let Some(vk) = macos_virtual_keycode(shortcut.vk) else {
            return Err("不支持的快捷键主键".into());
        };
        if is_occupied_by_symbolic_hotkey(vk, symbolic_modifiers(shortcut)) {
            return Ok("occupied");
        }
        match Self::register_raw(PROBE_ID, shortcut) {
            Ok(hk_ref) => {
                let _ = UnregisterEventHotKey(hk_ref);
                Ok("available")
            }
            Err(EVENT_HOT_KEY_EXISTS_ERR) => Ok("occupied"),
            Err(status) => Err(format!("无法检测 macOS 全局快捷键（状态码 {status}）")),
        }
    }

    unsafe fn bind(
        &mut self,
        shortcut: Option<ParsedShortcut>,
    ) -> Result<Option<ParsedShortcut>, String> {
        let previous = self.active.as_ref().map(|b| b.shortcut);
        if previous == shortcut {
            return Ok(previous);
        }
        let candidate = if let Some(sc) = shortcut {
            if is_macos_reserved_shortcut(sc) {
                return Err("该快捷键为 macOS 系统保留，请更换组合".into());
            }
            let Some(vk) = macos_virtual_keycode(sc.vk) else {
                return Err("不支持的快捷键主键".into());
            };
            if is_occupied_by_symbolic_hotkey(vk, symbolic_modifiers(sc)) {
                return Err("快捷键已被 macOS 系统快捷键占用，请更换组合".into());
            }
            let id = BINDING_IDS[self.next_slot];
            let hk_ref = Self::register_raw(id, sc).map_err(|status| {
                if status == EVENT_HOT_KEY_EXISTS_ERR {
                    "快捷键已被其他应用占用，请更换组合".to_string()
                } else {
                    format!("无法注册 macOS 全局快捷键（状态码 {status}）")
                }
            })?;
            Some(CarbonBinding {
                id,
                shortcut: sc,
                hotkey_ref: hk_ref,
            })
        } else {
            None
        };

        let dispatch = hotkey_dispatch();
        dispatch.generation.fetch_add(1, Ordering::SeqCst);
        if let Some(old) = self.active.take() {
            let _ = UnregisterEventHotKey(old.hotkey_ref);
        }
        if let Some(binding) = candidate {
            dispatch.active_id.store(binding.id, Ordering::SeqCst);
            self.active = Some(binding);
            self.next_slot ^= 1;
        } else {
            dispatch.active_id.store(0, Ordering::SeqCst);
        }
        Ok(previous)
    }

    unsafe fn cleanup(&mut self) {
        let dispatch = hotkey_dispatch();
        dispatch.generation.fetch_add(1, Ordering::SeqCst);
        dispatch.active_id.store(0, Ordering::SeqCst);
        if let Some(old) = self.active.take() {
            let _ = UnregisterEventHotKey(old.hotkey_ref);
        }
        if !self.handler_ref.is_null() {
            let _ = RemoveEventHandler(self.handler_ref);
            self.handler_ref = std::ptr::null_mut();
        }
    }
}

pub struct HotkeyController {
    app: Option<AppHandle>,
    inner: Arc<Mutex<CarbonHotkeyInner>>,
}

impl HotkeyController {
    pub fn start(app: AppHandle) -> Result<Self, String> {
        remember_app_handle(&app);
        let app_for_cb = app.clone();
        Self::start_internal(
            Some(app),
            Arc::new(move |generation, event_generation| {
                let app = app_for_cb.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    if generation.load(Ordering::SeqCst) == event_generation {
                        trigger_quick_capture(&app);
                    }
                });
            }),
        )
    }

    fn start_internal(
        app: Option<AppHandle>,
        callback: HotkeyCallback,
    ) -> Result<Self, String> {
        if let Ok(mut cb) = hotkey_dispatch().callback.lock() {
            *cb = Some(callback);
        }
        let handler_ref = match &app {
            Some(app) => run_on_main_sync(app, 2000, |_mtm| unsafe {
                CarbonHotkeyInner::install_handler().map(|ptr| ptr as usize)
            })
            .ok_or_else(|| "无法在主线程初始化 macOS 全局快捷键".to_string())??
                as EventHandlerRef,
            None => unsafe { CarbonHotkeyInner::install_handler()? },
        };
        Ok(Self {
            app,
            inner: Arc::new(Mutex::new(CarbonHotkeyInner {
                handler_ref,
                active: None,
                next_slot: 0,
            })),
        })
    }

    fn with_inner_on_main<T: Send + 'static>(
        &self,
        op: impl FnOnce(&mut CarbonHotkeyInner) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let inner = Arc::clone(&self.inner);
        let run = move || {
            let mut guard = inner
                .lock()
                .map_err(|_| "macOS 全局快捷键状态锁不可用".to_string())?;
            op(&mut guard)
        };
        match &self.app {
            Some(app) => run_on_main_sync(app, 2000, move |_mtm| run())
                .ok_or_else(|| "macOS 全局快捷键响应超时".to_string())?,
            None => run(),
        }
    }

    pub fn probe(&self, shortcut: ParsedShortcut) -> Result<&'static str, String> {
        self.with_inner_on_main(move |inner| unsafe { inner.probe(shortcut) })
    }

    pub fn bind(&self, shortcut: Option<ParsedShortcut>) -> Result<Option<ParsedShortcut>, String> {
        self.with_inner_on_main(move |inner| unsafe { inner.bind(shortcut) })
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
        let inner = Arc::clone(&self.inner);
        let cleanup = move || {
            if let Ok(mut guard) = inner.lock() {
                unsafe { guard.cleanup() };
            }
        };
        match &self.app {
            Some(app) => {
                if MainThreadMarker::new().is_some() {
                    cleanup();
                } else {
                    let _ = app.run_on_main_thread(cleanup);
                }
            }
            None => cleanup(),
        }
    }
}

// =========================================================================
// Unit Tests (macOS-native)
// =========================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use crate::floating_window::parse_shortcut;

    #[test]
    fn macos_virtual_keycodes_cover_all_supported_keys() {
        for ch in b'A'..=b'Z' {
            assert!(
                macos_virtual_keycode(u32::from(ch)).is_some(),
                "missing macOS keycode for letter {}",
                ch as char
            );
        }
        for ch in b'0'..=b'9' {
            assert!(
                macos_virtual_keycode(u32::from(ch)).is_some(),
                "missing macOS keycode for digit {}",
                ch as char
            );
        }
        for vk in [0x09, 0x0D, 0x20, 0x70, 0x71, 0x72, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7A, 0x7B] {
            assert!(macos_virtual_keycode(vk).is_some(), "missing keycode for 0x{vk:02X}");
        }
        assert_eq!(macos_virtual_keycode(0x41), Some(0x00)); // A
        assert_eq!(macos_virtual_keycode(0x44), Some(0x02)); // D
        assert_eq!(macos_virtual_keycode(0x20), Some(0x31)); // Space
        assert_eq!(macos_virtual_keycode(0x0D), Some(0x24)); // Return
        assert_eq!(macos_virtual_keycode(0x09), Some(0x30)); // Tab
    }

    #[test]
    fn macos_modifiers_and_reserved_chords_match_appkit_conventions() {
        let default = parse_shortcut("Ctrl+Alt+D").unwrap();
        assert_eq!(carbon_modifiers(default), CARBON_CONTROL_KEY | CARBON_OPTION_KEY);
        assert_eq!(
            symbolic_modifiers(default),
            SYMBOLIC_CONTROL_FLAG | SYMBOLIC_OPTION_FLAG
        );
        assert!(!is_macos_reserved_shortcut(default));

        let cmd_q = parse_shortcut("Cmd+Q").unwrap();
        assert_eq!(carbon_modifiers(cmd_q), CARBON_CMD_KEY);
        assert!(is_macos_reserved_shortcut(cmd_q));
        assert!(is_macos_reserved_shortcut(parse_shortcut("Win+H").unwrap()));
        assert!(is_macos_reserved_shortcut(parse_shortcut("Meta+Tab").unwrap()));
        assert!(!is_macos_reserved_shortcut(parse_shortcut("Cmd+Shift+D").unwrap()));
    }

    #[test]
    fn cocoa_rect_flips_y_origin_and_keeps_desktop_points() {
        // 1440x900 logical Retina (2x) display with 25pt top menu bar and 65pt bottom Dock.
        let frame = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(1440.0, 900.0));
        let visible = NSRect::new(NSPoint::new(0.0, 65.0), NSSize::new(1440.0, 810.0));
        let frame_pt = convert_cocoa_rect_to_top_left_pt(frame, 900.0);
        let work_pt = convert_cocoa_rect_to_top_left_pt(visible, 900.0);
        assert_eq!(frame_pt, (0.0, 0.0, 1440.0, 900.0));
        assert_eq!(work_pt, (0.0, 25.0, 1440.0, 835.0));
        assert_eq!(desktop_rect(frame_pt), (0, 0, 1440, 900));
        assert_eq!(desktop_rect(work_pt), (0, 25, 1440, 835));
    }

    #[test]
    fn mixed_density_desktops_are_contiguous_in_both_orders() {
        for (left_scale, right_scale) in [(2.0, 1.0), (1.0, 2.0)] {
            let monitor = |frame_pt| MacMonitorInfo {
                frame_pt, mon_rect: desktop_rect(frame_pt), work_rect: desktop_rect(frame_pt),
            };
            let left = monitor((0.0, 0.0, 1440.0, 900.0));
            let right = monitor((1440.0, 0.0, 3360.0, 1080.0));
            let snap = ScreenSnapshot { primary_height_pt: 900.0, monitors: vec![left, right] };
            let pos = |x, scale| tauri::PhysicalPosition::new(x, 0).to_logical::<i32>(scale).x;
            let before = pos((1439.0 * left_scale) as i32, left_scale);
            let after = pos((1440.0 * right_scale) as i32, right_scale);
            assert_eq!(after - before, 1);
            assert_eq!(find_monitor_for_point(&snap, before, 10).unwrap().mon_rect, left.mon_rect);
            assert_eq!(find_monitor_for_point(&snap, after, 10).unwrap().mon_rect, right.mon_rect);
        }
    }

    #[test]
    fn carbon_hotkey_controller_probes_binds_and_rolls_back_cleanly() {
        let controller = HotkeyController::start_internal(None, Arc::new(|_, _| {})).unwrap();
        let sc_a = parse_shortcut("Ctrl+Alt+Shift+F7").unwrap();
        let sc_b = parse_shortcut("Ctrl+Alt+Shift+F8").unwrap();
        let reserved = parse_shortcut("Cmd+Q").unwrap();

        assert_eq!(controller.probe(reserved).unwrap(), "reserved");
        assert_eq!(controller.probe(sc_a).unwrap(), "available");
        assert_eq!(controller.bind(Some(sc_a)).unwrap(), None);
        assert_eq!(controller.probe(sc_a).unwrap(), "active");
        assert_eq!(controller.probe(sc_b).unwrap(), "available");

        // Persistence failure rolls back to sc_a.
        let fail = || Err("simulated db error".to_string());
        assert_eq!(controller.bind_and_persist(Some(sc_b), fail), fail());
        assert_eq!(controller.probe(sc_a).unwrap(), "active");
        assert_eq!(controller.probe(sc_b).unwrap(), "available");

        assert_eq!(controller.bind(Some(sc_b)).unwrap(), Some(sc_a));
        assert_eq!(controller.probe(sc_b).unwrap(), "active");
        assert_eq!(controller.probe(sc_a).unwrap(), "available");

        assert_eq!(controller.bind(None).unwrap(), Some(sc_b));
        assert_eq!(controller.probe(sc_b).unwrap(), "available");
    }

    #[test]
    fn clamped_top_dock_slide_shifts_content_upward_and_clips_bottom_to_top() {
        // Window is 364x540pt docked below 25pt menu bar. AppKit clamps actual Y to 25pt when
        // collapsing upward to desired Y = -245pt (halfway retracted).
        let mid = compute_clamped_slide_layout(
            (500.0, -245.0),
            (500.0, 25.0),
            (364.0, 540.0),
            Some((0.0, 270.0, 364.0, 540.0)),
        );
        assert!(mid.clamped);
        assert_eq!(mid.tx_pt, 0.0);
        assert_eq!(mid.ty_top_left_pt, -270.0);
        // Visible slice must stay anchored to top edge [0..270pt], NOT [270..540pt].
        assert_eq!(mid.visible_rect_top_left, Some((0.0, 0.0, 364.0, 270.0)));

        // Almost fully hidden (1pt peeking under menu bar)
        let almost = compute_clamped_slide_layout(
            (500.0, -514.0),
            (500.0, 25.0),
            (364.0, 540.0),
            Some((0.0, 539.0, 364.0, 540.0)),
        );
        assert_eq!(almost.ty_top_left_pt, -539.0);
        assert_eq!(almost.visible_rect_top_left, Some((0.0, 0.0, 364.0, 1.0)));

        // Unclamped side/bottom slide keeps original clip rect, zero translation, and suppresses
        // native window shadow so no unmasked shadow bleeds over a bottom/side Dock.
        let side = compute_clamped_slide_layout(
            (1300.0, 100.0),
            (1300.0, 100.0),
            (364.0, 540.0),
            Some((0.0, 0.0, 140.0, 540.0)),
        );
        assert!(!side.clamped);
        assert!(side.suppress_shadow());
        assert_eq!(side.visible_rect_top_left, Some((0.0, 0.0, 140.0, 540.0)));

        // Fully visible unclipped frame keeps shadow enabled.
        let full = compute_clamped_slide_layout(
            (500.0, 25.0),
            (500.0, 25.0),
            (364.0, 540.0),
            None,
        );
        assert!(!full.clamped);
        assert!(!full.suppress_shadow());
        assert_eq!(full.visible_rect_top_left, None);
    }

    #[test]
    fn floating_backdrop_radius_material_and_mask_geometry_match_themes_and_dock_edges() {
        assert_eq!(floating_backdrop_corner_radius("skylight"), 8.0);
        assert_eq!(floating_backdrop_corner_radius("coral"), 10.0);
        assert_eq!(floating_backdrop_corner_radius("terrazzo"), 0.0);
        assert_eq!(floating_backdrop_corner_radius("unknown"), 8.0);

        assert_eq!(floating_backdrop_material(false), NSVisualEffectMaterial::HUDWindow);
        assert_eq!(floating_backdrop_material(true), NSVisualEffectMaterial::HUDWindow);

        assert_eq!(vibrancy_mask_square_rect(18.0, 8.0, "none"), None);
        assert_eq!(vibrancy_mask_square_rect(0.0, 0.0, "left"), None);
        assert_eq!(
            vibrancy_mask_square_rect(18.0, 8.0, "left"),
            Some(NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(8.0, 18.0)))
        );
        assert_eq!(
            vibrancy_mask_square_rect(18.0, 8.0, "right"),
            Some(NSRect::new(NSPoint::new(10.0, 0.0), NSSize::new(8.0, 18.0)))
        );
        // AppKit flipped = false puts top edge at y = edge - radius and bottom edge at y = 0.
        assert_eq!(
            vibrancy_mask_square_rect(18.0, 8.0, "top"),
            Some(NSRect::new(NSPoint::new(0.0, 10.0), NSSize::new(18.0, 8.0)))
        );
        assert_eq!(
            vibrancy_mask_square_rect(18.0, 8.0, "bottom"),
            Some(NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(18.0, 8.0)))
        );
    }

    #[test]
    fn vibrancy_mask_image_creates_stretchable_9_slice_and_skips_square_theme() {
        assert!(create_vibrancy_mask_image(0.0, "none").is_none());

        let img = create_vibrancy_mask_image(8.0, "right").expect("rounded mask image");
        assert_eq!(img.size(), NSSize::new(18.0, 18.0));
        assert_eq!(
            img.capInsets(),
            NSEdgeInsets {
                top: 8.0,
                left: 8.0,
                bottom: 8.0,
                right: 8.0,
            }
        );
        assert_eq!(img.resizingMode(), MACOS_IMAGE_RESIZING_MODE_STRETCH);
    }

    #[test]
    fn notes_bridge_snapshot_rect_maps_expand_and_left_collapse_in_both_orientations() {
        // Expand on left side: capture full 364x640 schedule pane at origin (0, 0).
        let expand_unflipped = notes_bridge_snapshot_rect_in_view(
            (1076.0, 100.0),
            (364.0, 640.0),
            (1076, 100, 364, 640),
            false,
        );
        let expand_flipped = notes_bridge_snapshot_rect_in_view(
            (1076.0, 100.0),
            (364.0, 640.0),
            (1076, 100, 364, 640),
            true,
        );
        assert_eq!(expand_unflipped, NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(364.0, 640.0)));
        assert_eq!(expand_flipped, NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(364.0, 640.0)));

        // Collapse on left side: capture stationary right-side schedule slice [340..704].
        let collapse_unflipped = notes_bridge_snapshot_rect_in_view(
            (736.0, 100.0),
            (704.0, 640.0),
            (1076, 100, 364, 640),
            false,
        );
        let collapse_flipped = notes_bridge_snapshot_rect_in_view(
            (736.0, 100.0),
            (704.0, 640.0),
            (1076, 100, 364, 640),
            true,
        );
        assert_eq!(collapse_unflipped, NSRect::new(NSPoint::new(340.0, 0.0), NSSize::new(364.0, 640.0)));
        assert_eq!(collapse_flipped, NSRect::new(NSPoint::new(340.0, 0.0), NSSize::new(364.0, 640.0)));

        // Sub-height vertical offset respects flipped vs AppKit bottom-left Y coordinates.
        let sub_flipped = notes_bridge_snapshot_rect_in_view(
            (736.0, 100.0),
            (704.0, 640.0),
            (1076, 120, 364, 500),
            true,
        );
        let sub_unflipped = notes_bridge_snapshot_rect_in_view(
            (736.0, 100.0),
            (704.0, 640.0),
            (1076, 120, 364, 500),
            false,
        );
        assert_eq!(sub_flipped, NSRect::new(NSPoint::new(340.0, 20.0), NSSize::new(364.0, 500.0)));
        assert_eq!(sub_unflipped, NSRect::new(NSPoint::new(340.0, 120.0), NSSize::new(364.0, 500.0)));
    }

    #[test]
    fn cg_display_and_cursor_queries_succeed_on_macos() {
        let monitors = enum_monitors();
        assert!(!monitors.is_empty());
        let (mon, work) = monitors[0];
        assert!(mon.2 > mon.0 && mon.3 > mon.1);
        assert!(work.2 > work.0 && work.3 > work.1);
        assert!(get_cursor_pos().is_some());
    }
}
