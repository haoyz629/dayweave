use crate::database::TaskBlockNotificationDto;
use chrono::{DateTime, FixedOffset, Utc};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderTarget {
    pub date: String,
    pub block_id: String,
    pub task_id: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReminderAction {
    target: ReminderTarget,
    action: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ToastActivation {
    OpenApp,
    OpenReminder,
    Snooze,
    Complete,
    Dismiss,
}

#[cfg(any(windows, target_os = "macos", test))]
fn toast_buttons(
    reminder: Option<&TaskBlockNotificationDto>,
    is_snoozed: bool,
) -> Vec<(&'static str, &'static str)> {
    let Some(item) = reminder else {
        return vec![("打开今序", "open")];
    };
    let mut buttons = vec![("打开今序", "open")];
    if item.is_end {
        buttons.push(("快捷完成", "complete"));
        if !is_snoozed {
            buttons.push(("稍后提醒", "snooze"));
        }
    } else {
        if !is_snoozed {
            buttons.push(("稍后提醒", "snooze"));
        }
        buttons.push(("我知道了", "dismiss"));
    }
    buttons
}

#[cfg(any(windows, target_os = "macos", test))]
fn classify_activation(has_reminder: bool, action: Option<&str>) -> ToastActivation {
    let action = action.filter(|value| !value.is_empty()).unwrap_or("open");
    if action == "dismiss" {
        return ToastActivation::Dismiss;
    }
    if !has_reminder {
        return ToastActivation::OpenApp;
    }
    match action {
        "snooze" => ToastActivation::Snooze,
        "complete" => ToastActivation::Complete,
        _ => ToastActivation::OpenReminder,
    }
}

#[cfg(any(windows, target_os = "macos"))]
fn handle_activation(
    app: &AppHandle,
    reminder: Option<TaskBlockNotificationDto>,
    action: Option<String>,
) {
    let activation = classify_activation(reminder.is_some(), action.as_deref());
    match (activation, reminder) {
        (ToastActivation::Snooze, Some(reminder)) => {
            if let Err(error) = crate::snooze_task_block_reminder(app, reminder) {
                eprintln!("任务提醒延后失败：{error}");
            }
        }
        (ToastActivation::Complete, Some(reminder)) => {
            match crate::complete_task_block_reminder(app, &reminder) {
                Ok(true) => {
                    let target = ReminderAction {
                        target: ReminderTarget {
                            date: reminder.starts_at[..10].to_string(),
                            block_id: reminder.block_id,
                            task_id: reminder.task_id,
                        },
                        action: "completed".into(),
                    };
                    let _ = app.emit("reminder-activated", target);
                }
                Ok(false) => eprintln!("任务块已变化，提醒未执行完成操作"),
                Err(error) => eprintln!("任务块完成失败：{error}"),
            }
        }
        (ToastActivation::OpenReminder, Some(reminder)) => {
            crate::show_main_window(app);
            let action = action
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| "open".into());
            let target = ReminderAction {
                target: ReminderTarget {
                    date: reminder.starts_at[..10].to_string(),
                    block_id: reminder.block_id,
                    task_id: reminder.task_id,
                },
                action,
            };
            let _ = app.emit("reminder-activated", target);
        }
        (ToastActivation::OpenApp, None) => {
            crate::show_main_window(app);
        }
        (ToastActivation::Dismiss, _)
        | (_, None)
        | (ToastActivation::OpenApp, Some(_)) => {}
    }
}

pub fn task_reminder(
    block_id: &str,
    task_id: &str,
    task_title: &str,
    task_notes: Option<&str>,
    priority: Option<&str>,
    tags: &[String],
    starts_at: &str,
    ends_at: &str,
    event_at: &str,
    is_end: bool,
    now: DateTime<Utc>,
) -> Result<(String, String, ReminderTarget), String> {
    let starts_at = DateTime::parse_from_rfc3339(starts_at)
        .map_err(|_| "任务块提醒的开始时间无效".to_string())?
        .with_timezone(&FixedOffset::east_opt(8 * 3600).expect("Shanghai offset"));
    let ends_at = DateTime::parse_from_rfc3339(ends_at)
        .map_err(|_| "任务块提醒的结束时间无效".to_string())?
        .with_timezone(&FixedOffset::east_opt(8 * 3600).expect("Shanghai offset"));
    let event_at = DateTime::parse_from_rfc3339(event_at)
        .map_err(|_| "任务块提醒时间无效".to_string())?
        .with_timezone(&FixedOffset::east_opt(8 * 3600).expect("Shanghai offset"));
    let remaining =
        ((event_at.signed_duration_since(now).num_milliseconds().max(0) + 59_999) / 60_000) as u64;
    let action = if is_end { "结束" } else { "开始" };
    let timing = if remaining > 0 {
        format!("{remaining} 分钟后{action}")
    } else {
        format!("现在{action}")
    };
    let priority_part = priority
        .and_then(|value| match value {
            "P1" => Some("P1"),
            "P2" => Some("P2"),
            "urgent" => Some("P0"),
            "high" => Some("P1"),
            "medium" => Some("P2"),
            "low" => Some("P3"),
            _ => None,
        })
        .map(|value| format!(" · {value}"))
        .unwrap_or_default();
    let tags_part = if tags.is_empty() {
        String::new()
    } else {
        format!(" · {}", tags.join("、"))
    };
    let notes = task_notes.map(str::trim).filter(|value| !value.is_empty());
    let body = if block_id.starts_with("subtask:") {
        let meta = format!(
            "{timing} · {}–{}{priority_part}{tags_part}",
            starts_at.format("%H:%M"),
            ends_at.format("%H:%M"),
        );
        match notes {
            Some(parent) => format!("{meta}\n子任务 · {parent}"),
            None => meta,
        }
    } else {
        format!(
            "{timing} · {}–{}{}{priority_part}{tags_part}",
            starts_at.format("%H:%M"),
            ends_at.format("%H:%M"),
            notes
                .map(|value| format!(" · {value}"))
                .unwrap_or_default(),
        )
    };
    Ok((
        task_title.to_string(),
        body,
        ReminderTarget {
            date: starts_at.format("%Y-%m-%d").to_string(),
            block_id: block_id.into(),
            task_id: task_id.into(),
        },
    ))
}

#[cfg(windows)]
mod windows {
    use std::{fs, path::Path};
    use tauri::Manager;
    use tauri_winrt_notification::Toast;
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    use crate::database::TaskBlockNotificationDto;
    use super::{handle_activation, toast_buttons, AppHandle};

    const TRAY_LOGO: &[u8] = include_bytes!("../icons/tray.png");

    struct NotificationIdentity;

    fn register_identity(identifier: &str, display_name: &str, icon: &Path) -> std::io::Result<()> {
        let (key, _) = RegKey::predef(HKEY_CURRENT_USER)
            .create_subkey(format!("Software\\Classes\\AppUserModelId\\{identifier}"))?;
        key.set_value("DisplayName", &display_name)?;
        key.set_value("IconUri", &icon.to_string_lossy().as_ref())?;
        key.set_value("ShowInSettings", &1u32)?;
        Ok(())
    }

    pub fn initialize(app: &AppHandle, directory: &Path) -> Result<(), String> {
        fs::create_dir_all(directory).map_err(|error| error.to_string())?;
        let tray_icon = directory.join("tray.png");
        if fs::read(&tray_icon).ok().as_deref() != Some(TRAY_LOGO) {
            fs::write(&tray_icon, TRAY_LOGO).map_err(|error| error.to_string())?;
        }
        register_identity(&app.config().identifier, "今序 · dayweave", &tray_icon)
            .map_err(|error| format!("无法注册今序通知身份：{error}"))?;
        app.manage(NotificationIdentity);
        Ok(())
    }

    pub fn show(
        app: &AppHandle,
        title: &str,
        body: &str,
        reminder: Option<TaskBlockNotificationDto>,
        is_snoozed: bool,
    ) -> Result<(), String> {
        show_toast(app, title, body, reminder, is_snoozed, false)
    }

    pub(super) fn show_toast(
        app: &AppHandle,
        title: &str,
        body: &str,
        reminder: Option<TaskBlockNotificationDto>,
        is_snoozed: bool,
        silent: bool,
    ) -> Result<(), String> {
        let _identity = app
            .try_state::<NotificationIdentity>()
            .ok_or_else(|| "今序的 Windows 通知尚未就绪，请重新启动应用后重试".to_string())?;
        let activated_app = app.clone();
        let mut toast = Toast::new(&app.config().identifier).title(title);
        if silent {
            toast = toast.sound(None);
        }
        if let Some((line1, line2)) = body.split_once('\n') {
            toast = toast.text1(line1).text2(line2);
        } else {
            toast = toast.text1(body);
        }
        for (label, action) in toast_buttons(reminder.as_ref(), is_snoozed) {
            toast = toast.add_button(label, action);
        }
        toast
            .on_activated(move |action| {
                let app = activated_app.clone();
                let reminder = reminder.clone();
                let _ = activated_app.run_on_main_thread(move || {
                    handle_activation(&app, reminder, action);
                });
                Ok(())
            })
            .show()
            .map_err(|error| format!("Windows 通知发送失败：{error}"))
    }

    #[cfg(test)]
    mod tests {
        use std::path::PathBuf;
        use super::*;

        #[test]
        fn notification_identity_registers_brand_and_icon_for_uninstalled_executables() {
            let identifier = format!("com.dayweave.notification-test.{}", uuid::Uuid::new_v4());
            let directory = tempfile::tempdir().unwrap();
            let icon = directory.path().join("tray.png");
            fs::write(&icon, TRAY_LOGO).unwrap();
            let path = format!("Software\\Classes\\AppUserModelId\\{identifier}");
            let root = RegKey::predef(HKEY_CURRENT_USER);
            register_identity(&identifier, "今序 · dayweave", &icon).unwrap();
            let key = root.open_subkey(&path).unwrap();
            let name: String = key.get_value("DisplayName").unwrap();
            let icon_uri: String = key.get_value("IconUri").unwrap();
            let visible: u32 = key.get_value("ShowInSettings").unwrap();
            drop(key);
            root.delete_subkey_all(&path).unwrap();
            assert_eq!(name, "今序 · dayweave");
            assert_eq!(PathBuf::from(icon_uri), icon);
            assert_eq!(visible, 1);
            assert_eq!(fs::read(icon).unwrap(), TRAY_LOGO);
        }
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use std::path::Path;
    use std::sync::{Mutex, OnceLock};

    use block2::{DynBlock, RcBlock};
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Bool, ProtocolObject};
    use objc2::{define_class, msg_send, AnyThread};
    use objc2_foundation::{
        ns_string, NSArray, NSBundle, NSDictionary, NSError, NSObject, NSObjectProtocol, NSSet,
        NSString,
    };
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNMutableNotificationContent, UNNotification, UNNotificationAction,
        UNNotificationActionOptionNone, UNNotificationActionOptions, UNNotificationCategory,
        UNNotificationCategoryOptions, UNNotificationPresentationOptions, UNNotificationRequest,
        UNNotificationResponse, UNNotificationSound, UNUserNotificationCenter,
        UNUserNotificationCenterDelegate, UNNotificationDefaultActionIdentifier,
        UNNotificationDismissActionIdentifier,
    };

    use crate::database::TaskBlockNotificationDto;
    use super::{handle_activation, toast_buttons, AppHandle};

    const CAT_START: &str = "dayweave.reminder.start";
    const CAT_START_SNOOZED: &str = "dayweave.reminder.start.snoozed";
    const CAT_END: &str = "dayweave.reminder.end";
    const CAT_END_SNOOZED: &str = "dayweave.reminder.end.snoozed";
    const CAT_GENERAL: &str = "dayweave.general";

    const USERINFO_SILENT: &str = "dayweave_silent";
    const USERINFO_REMINDER: &str = "dayweave_reminder_json";

    static APP_HANDLE: Mutex<Option<AppHandle>> = Mutex::new(None);
    static DELEGATE_HOLDER: OnceLock<SendDelegate> = OnceLock::new();

    struct SendDelegate(#[allow(dead_code)] Retained<DayweaveNotificationDelegate>);
    unsafe impl Send for SendDelegate {}
    unsafe impl Sync for SendDelegate {}

    pub(crate) fn category_for(
        reminder: Option<&TaskBlockNotificationDto>,
        is_snoozed: bool,
    ) -> &'static str {
        match (reminder, is_snoozed) {
            (None, _) => CAT_GENERAL,
            (Some(item), false) if item.is_end => CAT_END,
            (Some(item), true) if item.is_end => CAT_END_SNOOZED,
            (Some(_), false) => CAT_START,
            (Some(_), true) => CAT_START_SNOOZED,
        }
    }

    pub(crate) fn map_macos_action_identifier(action_id: &str) -> Option<String> {
        let default_id = unsafe { UNNotificationDefaultActionIdentifier.to_string() };
        let dismiss_id = unsafe { UNNotificationDismissActionIdentifier.to_string() };
        if action_id == default_id {
            Some("open".to_string())
        } else if action_id == dismiss_id {
            Some("dismiss".to_string())
        } else if action_id.is_empty() {
            None
        } else {
            Some(action_id.to_string())
        }
    }

    fn has_bundle_identifier() -> bool {
        NSBundle::mainBundle().bundleIdentifier().is_some()
    }

    fn read_userinfo_string(dict: &NSDictionary, key: &str) -> Option<String> {
        let ns_key = NSString::from_str(key);
        let obj: Option<Retained<AnyObject>> =
            unsafe { msg_send![dict, objectForKey: &*ns_key] };
        let obj = obj?;
        obj.downcast::<NSString>().ok().map(|s| s.to_string())
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "DayweaveUNNotificationDelegate"]
        struct DayweaveNotificationDelegate;

        unsafe impl NSObjectProtocol for DayweaveNotificationDelegate {}

        unsafe impl UNUserNotificationCenterDelegate for DayweaveNotificationDelegate {
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn will_present(
                &self,
                _center: &UNUserNotificationCenter,
                notification: &UNNotification,
                completion_handler: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
            ) {
                let user_info = notification.request().content().userInfo();
                let silent = read_userinfo_string(&user_info, USERINFO_SILENT)
                    .is_some_and(|v| v == "1");
                let mut opts = UNNotificationPresentationOptions::Banner
                    | UNNotificationPresentationOptions::List;
                if !silent {
                    opts |= UNNotificationPresentationOptions::Sound;
                }
                completion_handler.call((opts,));
            }

            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn did_receive(
                &self,
                _center: &UNUserNotificationCenter,
                response: &UNNotificationResponse,
                completion_handler: &DynBlock<dyn Fn()>,
            ) {
                let action_id = response.actionIdentifier().to_string();
                let mapped_action = map_macos_action_identifier(&action_id);
                let user_info = response.notification().request().content().userInfo();
                let reminder = read_userinfo_string(&user_info, USERINFO_REMINDER)
                    .and_then(|json| serde_json::from_str::<TaskBlockNotificationDto>(&json).ok());

                if let Some(app) = APP_HANDLE.lock().ok().and_then(|g| g.clone()) {
                    let app_clone = app.clone();
                    let _ = app.run_on_main_thread(move || {
                        handle_activation(&app_clone, reminder, mapped_action);
                    });
                }
                completion_handler.call(());
            }
        }
    );

    impl DayweaveNotificationDelegate {
        fn new() -> Retained<Self> {
            unsafe { msg_send![Self::alloc(), init] }
        }
    }

    fn build_category(id: &str, buttons: &[(&str, &str)]) -> Retained<UNNotificationCategory> {
        let actions: Vec<Retained<UNNotificationAction>> = buttons
            .iter()
            .map(|&(label, action)| {
                let opts = if action == "open" {
                    UNNotificationActionOptions::Foreground
                } else {
                    UNNotificationActionOptionNone
                };
                UNNotificationAction::actionWithIdentifier_title_options(
                    &NSString::from_str(action),
                    &NSString::from_str(label),
                    opts,
                )
            })
            .collect();
        let actions_arr = NSArray::from_retained_slice(&actions);
        let empty_intents: Retained<NSArray<NSString>> = NSArray::new();
        UNNotificationCategory::categoryWithIdentifier_actions_intentIdentifiers_options(
            &NSString::from_str(id),
            &actions_arr,
            &empty_intents,
            UNNotificationCategoryOptions::empty(),
        )
    }

    fn build_categories_set() -> Retained<NSSet<UNNotificationCategory>> {
        let sample_start = TaskBlockNotificationDto {
            block_id: String::new(),
            task_id: String::new(),
            task_title: String::new(),
            task_notes: None,
            task_priority: None,
            task_tags: Vec::new(),
            starts_at: String::new(),
            ends_at: String::new(),
            event_at: String::new(),
            is_end: false,
            schedule_revision: None,
        };
        let mut sample_end = sample_start.clone();
        sample_end.is_end = true;

        let categories = vec![
            build_category(CAT_START, &toast_buttons(Some(&sample_start), false)),
            build_category(CAT_START_SNOOZED, &toast_buttons(Some(&sample_start), true)),
            build_category(CAT_END, &toast_buttons(Some(&sample_end), false)),
            build_category(CAT_END_SNOOZED, &toast_buttons(Some(&sample_end), true)),
            build_category(CAT_GENERAL, &toast_buttons(None, false)),
        ];
        NSSet::from_retained_slice(&categories)
    }

    pub fn initialize(app: &AppHandle, _directory: &Path) -> Result<(), String> {
        if let Ok(mut guard) = APP_HANDLE.lock() {
            *guard = Some(app.clone());
        }
        if !has_bundle_identifier() {
            // Unbundled `cargo run` / `tauri dev` binaries have no Info.plist bundle identifier;
            // UNUserNotificationCenter would throw an ObjC exception, so defer to fallback.
            return Ok(());
        }
        let _ = app.run_on_main_thread(|| {
            let center = UNUserNotificationCenter::currentNotificationCenter();
            let delegate = DELEGATE_HOLDER.get_or_init(|| {
                SendDelegate(DayweaveNotificationDelegate::new())
            });
            center.setDelegate(Some(ProtocolObject::from_ref(&*delegate.0)));
            let categories = build_categories_set();
            center.setNotificationCategories(&categories);

            let auth_opts = UNAuthorizationOptions::Alert
                | UNAuthorizationOptions::Sound
                | UNAuthorizationOptions::Badge;
            let auth_block = RcBlock::new(|_granted: Bool, error: *mut NSError| {
                if !error.is_null() {
                    let err = unsafe { &*error };
                    eprintln!("macOS 通知授权请求失败：{}", err.localizedDescription());
                }
            });
            center.requestAuthorizationWithOptions_completionHandler(auth_opts, &auth_block);
        });
        Ok(())
    }

    pub fn show(
        app: &AppHandle,
        title: &str,
        body: &str,
        reminder: Option<TaskBlockNotificationDto>,
        is_snoozed: bool,
    ) -> Result<(), String> {
        show_toast(app, title, body, reminder, is_snoozed, false)
    }

    pub(super) fn show_toast(
        app: &AppHandle,
        title: &str,
        body: &str,
        reminder: Option<TaskBlockNotificationDto>,
        is_snoozed: bool,
        silent: bool,
    ) -> Result<(), String> {
        if !has_bundle_identifier() {
            use tauri_plugin_notification::NotificationExt;
            return app
                .notification()
                .builder()
                .title(title)
                .body(body)
                .show()
                .map_err(|error| error.to_string());
        }

        let title = title.to_string();
        let body = body.to_string();
        let category = category_for(reminder.as_ref(), is_snoozed);
        let reminder_json = reminder
            .as_ref()
            .and_then(|r| serde_json::to_string(r).ok());

        app.run_on_main_thread(move || {
            let center = UNUserNotificationCenter::currentNotificationCenter();
            let content = UNMutableNotificationContent::new();
            content.setTitle(&NSString::from_str(&title));
            content.setBody(&NSString::from_str(&body));
            content.setCategoryIdentifier(&NSString::from_str(category));
            if !silent {
                content.setSound(Some(&UNNotificationSound::defaultSound()));
            }

            let silent_val = if silent { ns_string!("1") } else { ns_string!("0") };
            let silent_key = ns_string!("dayweave_silent");
            if let Some(json) = reminder_json {
                let rem_key = ns_string!("dayweave_reminder_json");
                let rem_val = NSString::from_str(&json);
                let keys: [&NSString; 2] = [silent_key, rem_key];
                let objs: [&AnyObject; 2] = [silent_val.as_ref(), rem_val.as_ref()];
                let info = NSDictionary::<NSString, AnyObject>::from_slices(&keys, &objs);
                unsafe {
                    let raw: &NSDictionary = &*(Retained::as_ptr(&info) as *const NSDictionary);
                    content.setUserInfo(raw);
                }
            } else {
                let keys: [&NSString; 1] = [silent_key];
                let objs: [&AnyObject; 1] = [silent_val.as_ref()];
                let info = NSDictionary::<NSString, AnyObject>::from_slices(&keys, &objs);
                unsafe {
                    let raw: &NSDictionary = &*(Retained::as_ptr(&info) as *const NSDictionary);
                    content.setUserInfo(raw);
                }
            }

            let req_id = NSString::from_str(&uuid::Uuid::new_v4().to_string());
            let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
                &req_id,
                &content,
                None,
            );
            let add_block = RcBlock::new(|error: *mut NSError| {
                if !error.is_null() {
                    let err = unsafe { &*error };
                    eprintln!("macOS 通知发送失败：{}", err.localizedDescription());
                }
            });
            center.addNotificationRequest_withCompletionHandler(&request, Some(&add_block));
        })
        .map_err(|error| format!("macOS 通知调度失败：{error}"))
    }
}

#[cfg(windows)]
pub use windows::{initialize, show};

#[cfg(target_os = "macos")]
pub use macos::{initialize, show};

pub fn pomodoro_completed(
    app: &AppHandle,
    minutes: Option<u32>,
    task: Option<&str>,
) -> Result<(), String> {
    let title = match minutes {
        Some(value) => format!("番茄专注已完成 · {value} 分钟"),
        None => "休息结束，准备进入下一轮专注".to_string(),
    };
    let body = task.unwrap_or("自由专注");
    // The native chime plays separately, so keep the system banner silent.
    #[cfg(windows)]
    return windows::show_toast(app, &title, body, None, false, true);
    #[cfg(target_os = "macos")]
    return macos::show_toast(app, &title, body, None, false, true);
    #[cfg(all(not(windows), not(target_os = "macos")))]
    show(app, &title, body, None, false)
}

#[cfg(all(not(windows), not(target_os = "macos")))]
pub fn show(
    app: &AppHandle,
    title: &str,
    body: &str,
    _reminder: Option<TaskBlockNotificationDto>,
    _is_snoozed: bool,
) -> Result<(), String> {
    use tauri_plugin_notification::NotificationExt;
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reminder(starts_at: &str, now: &str) -> (String, String, ReminderTarget) {
        task_reminder(
            "block-1",
            "task-1",
            "整理 <项目> & 方案",
            None,
            None,
            &[],
            starts_at,
            starts_at,
            starts_at,
            false,
            now.parse().unwrap(),
        )
        .unwrap()
    }

    fn sample_reminder(is_end: bool) -> TaskBlockNotificationDto {
        TaskBlockNotificationDto {
            block_id: "block-1".into(),
            task_id: "task-1".into(),
            task_title: "测试任务".into(),
            task_notes: None,
            task_priority: None,
            task_tags: Vec::new(),
            starts_at: "2026-11-11T14:30:00+08:00".into(),
            ends_at: "2026-11-11T15:00:00+08:00".into(),
            event_at: if is_end {
                "2026-11-11T15:00:00+08:00"
            } else {
                "2026-11-11T14:30:00+08:00"
            }
            .into(),
            is_end,
            schedule_revision: None,
        }
    }

    #[test]
    fn start_reminder_buttons_include_open_snooze_and_acknowledge() {
        let start = sample_reminder(false);
        assert_eq!(
            toast_buttons(Some(&start), false),
            vec![("打开今序", "open"), ("稍后提醒", "snooze"), ("我知道了", "dismiss")]
        );
        assert_eq!(
            toast_buttons(Some(&start), true),
            vec![("打开今序", "open"), ("我知道了", "dismiss")]
        );
    }

    #[test]
    fn end_and_test_notification_buttons_keep_expected_actions() {
        let end = sample_reminder(true);
        assert_eq!(
            toast_buttons(Some(&end), false),
            vec![("打开今序", "open"), ("快捷完成", "complete"), ("稍后提醒", "snooze")]
        );
        assert_eq!(
            toast_buttons(Some(&end), true),
            vec![("打开今序", "open"), ("快捷完成", "complete")]
        );
        assert_eq!(toast_buttons(None, false), vec![("打开今序", "open")]);
    }

    #[test]
    fn dismiss_activation_does_not_open_or_modify_reminder() {
        assert_eq!(classify_activation(true, Some("dismiss")), ToastActivation::Dismiss);
        assert_eq!(classify_activation(false, Some("dismiss")), ToastActivation::Dismiss);
        assert_eq!(classify_activation(true, Some("snooze")), ToastActivation::Snooze);
        assert_eq!(classify_activation(true, Some("complete")), ToastActivation::Complete);
        assert_eq!(classify_activation(true, Some("open")), ToastActivation::OpenReminder);
        assert_eq!(classify_activation(true, None), ToastActivation::OpenReminder);
        assert_eq!(classify_activation(true, Some("")), ToastActivation::OpenReminder);
        assert_eq!(classify_activation(false, Some("open")), ToastActivation::OpenApp);
        assert_eq!(classify_activation(false, None), ToastActivation::OpenApp);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_notification_categories_and_actions_cover_all_reminder_states() {
        let start = sample_reminder(false);
        let end = sample_reminder(true);
        assert_eq!(macos::category_for(Some(&start), false), "dayweave.reminder.start");
        assert_eq!(macos::category_for(Some(&start), true), "dayweave.reminder.start.snoozed");
        assert_eq!(macos::category_for(Some(&end), false), "dayweave.reminder.end");
        assert_eq!(macos::category_for(Some(&end), true), "dayweave.reminder.end.snoozed");
        assert_eq!(macos::category_for(None, false), "dayweave.general");
        assert_eq!(macos::map_macos_action_identifier("snooze").as_deref(), Some("snooze"));
        assert_eq!(macos::map_macos_action_identifier("complete").as_deref(), Some("complete"));
        assert_eq!(macos::map_macos_action_identifier("dismiss").as_deref(), Some("dismiss"));
    }

    #[test]
    fn reminder_shows_actual_remaining_time_and_exact_block() {
        let (title, body, target) = reminder("2026-11-11T14:30:00+08:00", "2026-11-11T06:25:00Z");
        assert_eq!(title, "整理 <项目> & 方案");
        assert_eq!(body, "5 分钟后开始 · 14:30–14:30");
        assert_eq!(target.date, "2026-11-11");
        assert_eq!(target.block_id, "block-1");
        assert_eq!(target.task_id, "task-1");
        assert_eq!(serde_json::to_value(target).unwrap()["blockId"], "block-1");
    }

    #[test]
    fn reminder_uses_shanghai_date_and_rounds_up_without_negative_minutes() {
        let (_, body, target) = reminder("2026-11-11T16:00:00Z", "2026-11-11T15:59:30Z");
        assert_eq!(target.date, "2026-11-12");
        assert_eq!(body, "1 分钟后开始 · 00:00–00:00");
        let (_, body, _) = reminder("2026-11-11T16:00:00Z", "2026-11-11T16:00:01Z");
        assert_eq!(body, "现在开始 · 00:00–00:00");
        assert!(task_reminder(
            "block",
            "task",
            "任务",
            None,
            None,
            &[],
            "invalid",
            "invalid",
            "invalid",
            false,
            Utc::now()
        )
        .is_err());
    }

    #[test]
    fn end_reminder_has_distinct_copy_and_keeps_start_date() {
        let (title, body, target) = task_reminder(
            "block",
            "task",
            "任务",
            None,
            None,
            &[],
            "2026-11-11T23:30:00+08:00",
            "2026-11-12T00:00:00+08:00",
            "2026-11-12T00:00:00+08:00",
            true,
            "2026-11-11T15:55:00Z".parse().unwrap(),
        )
        .unwrap();
        assert_eq!(title, "任务");
        assert_eq!(body, "5 分钟后结束 · 23:30–00:00");
        assert_eq!(target.date, "2026-11-11");
    }

    #[test]
    fn reminder_includes_notes_priority_and_tags() {
        let (_, body, _) = task_reminder(
            "block",
            "task",
            "任务",
            Some("整理资料"),
            Some("high"),
            &["工作".into(), "项目".into()],
            "2026-11-11T14:30:00+08:00",
            "2026-11-11T15:00:00+08:00",
            "2026-11-11T14:30:00+08:00",
            false,
            "2026-11-11T06:25:00Z".parse().unwrap(),
        )
        .unwrap();
        assert_eq!(body, "5 分钟后开始 · 14:30–15:00 · 整理资料 · P1 · 工作、项目");
    }

    #[test]
    fn reminder_uses_priority_labels() {
        for (priority, label) in [
            ("urgent", "P0"),
            ("high", "P1"),
            ("medium", "P2"),
            ("low", "P3"),
        ] {
            let (_, body, _) = task_reminder(
                "block",
                "task",
                "任务",
                None,
                Some(priority),
                &[],
                "2026-11-11T14:30:00+08:00",
                "2026-11-11T15:00:00+08:00",
                "2026-11-11T14:30:00+08:00",
                false,
                "2026-11-11T06:25:00Z".parse().unwrap(),
            )
            .unwrap();
            assert_eq!(body, format!("5 分钟后开始 · 14:30–15:00 · {label}"));
        }
    }
}
