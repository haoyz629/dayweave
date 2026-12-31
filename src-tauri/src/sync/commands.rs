use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};

fn main_only(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("请在主窗口中操作同步".into());
    }
    Ok(())
}
pub(crate) struct Guard<'a>(&'a Runtime);
impl Drop for Guard<'_> {
    fn drop(&mut self) {
        self.0.busy.store(false, Ordering::Release);
    }
}
pub(crate) fn acquire(rt: &Runtime) -> Result<Guard<'_>, String> {
    rt.busy
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .map_err(|_| BUSY)?;
    Ok(Guard(rt))
}
fn exclusive<T>(app: &AppHandle, f: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    let rt = app.state::<Runtime>();
    let guard = acquire(&rt)?;
    let result = f();
    drop(guard);
    let _ = app.emit_to("main", "sync-updated", ());
    result
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Cadence {
    pub(crate) delay: u64,
    pub(crate) max: u64,
    pub(crate) interval: u64,
    pub(crate) gap: u64,
}
pub(crate) fn cadence(provider: &str) -> Cadence {
    match provider {
        "github" => Cadence {
            delay: 20,
            max: 90,
            interval: 45,
            gap: 10,
        },
        "gitee" => Cadence {
            delay: 20,
            max: 90,
            interval: 60,
            gap: 10,
        },
        _ => Cadence {
            delay: 4,
            max: 30,
            interval: 30,
            gap: 5,
        },
    }
}
fn window_active(app: &AppHandle) -> bool {
    let main_active = app.get_webview_window("main").is_some_and(|w| {
        w.is_focused().unwrap_or(false)
            || (w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false))
    });
    if main_active {
        return true;
    }
    app.get_webview_window(crate::floating_window::FLOATING_LABEL)
        .is_some_and(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false))
}
fn run(app: &AppHandle, manual: bool) -> Result<(), String> {
    exclusive(app, || {
        let rt = app.state::<Runtime>();
        let result = round(app, manual);
        if result.is_err() {
            rt.clear_git_head();
        }
        *rt.last_run.lock().map_err(msg)? = Some(Instant::now());
        *rt.error.lock().map_err(msg)? = result.as_ref().err().cloned();
        result
    })
}
#[tauri::command]
pub(crate) fn sync_status(window: WebviewWindow) -> Result<Status, String> {
    main_only(&window)?;
    let app = window.app_handle();
    let mut s = database(app, |db| status(&db.connection))?;
    let rt = app.state::<Runtime>();
    s.busy = rt.busy.load(Ordering::Acquire);
    s.error = rt.error.lock().map_err(msg)?.clone();
    Ok(s)
}

#[tauri::command]
pub(crate) async fn sync_choose_base(window: WebviewWindow) -> Result<Option<Json>, String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let app = window.app_handle();
        let Some(file) = app
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("选择两台设备共用的原始备份")
            .add_filter("今序备份", &[EXTENSION])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let path = file.into_path().map_err(msg)?;
        let file_name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let b = read_backup(&path).map_err(msg)?;
        validate_backup(&b, String::new()).map_err(msg)?;
        let id = Uuid::new_v4().to_string();
        // Normalize older v1 backup columns using the same defaults as restore.
        let scratch = Database::in_memory().map_err(msg)?;
        for &(t, _) in TABLES.iter().rev() {
            scratch
                .connection
                .execute(&format!("DELETE FROM {t}"), [])
                .map_err(msg)?;
        }
        insert_rows(&scratch.connection, &b, false).map_err(msg)?;
        *app.state::<Runtime>().base.lock().map_err(msg)? =
            Some((id.clone(), current(&scratch.connection)?));
        Ok(Some(json!({ "id": id, "fileName": file_name })))
    })
    .await
    .map_err(msg)?
}

fn initial_batch(plan: &Plan, mode: &str) -> Result<merge::Batch, String> {
    let session = &plan.session;
    let mut b = session
        .ledger
        .batch(&session.device, &session.config.device_name);
    merge::initial(
        &session.ledger.view()?,
        &plan.local,
        plan.base.as_ref(),
        mode,
        &mut b,
    );
    Ok(b)
}
#[tauri::command]
pub(crate) async fn sync_refresh_access(
    window: WebviewWindow,
    config: Config,
    secret: String,
    pass: String,
    recovery: bool,
) -> Result<(), String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let app = window.app_handle();
        exclusive(app, || {
            let rt = app.state::<Runtime>();
            let secret = Zeroizing::new(secret);
            let pass = Zeroizing::new(pass);
            let mut current = database(app, |db| load(&db.connection))?;
            if !config.same_location(&current.config) {
                return Err("存储位置已更改，请预览后再连接".into());
            }
            let store = Remote::connect(&config, &secret)?;
            let header = wire::header(&store)?.ok_or("无法找到原同步空间")?;
            let key = header.unlock(&pass, recovery)?;
            if header.vault != current.header.vault {
                return Err("目标不是原同步空间，请检查存储位置".into());
            }
            current.header.verify(&key)?;
            let record = Zeroizing::new(format!("{}\n{}", crypto::encode(&key), secret.as_str()));
            credential(&current.device)?
                .set_password(&record)
                .map_err(|_| CREDENTIAL)?;
            current.config = config;
            let session = serde_json::to_string(&current).map_err(msg)?;
            let cfg = serde_json::to_string(&current.config).map_err(msg)?;
            database(app, |db| {
                db.connection
                    .execute(
                        "UPDATE cloud_state SET session=?1,config=?2",
                        [session, cfg],
                    )
                    .map_err(msg)
            })?;
            rt.clear_git_head();
            *rt.error.lock().map_err(msg)? = None;
            rt.wake.store(true, Ordering::Release);
            Ok(())
        })
    })
    .await
    .map_err(msg)?
}

#[tauri::command]
pub(crate) async fn sync_preview(
    window: WebviewWindow,
    config: Config,
    secret: String,
    pass: String,
    recovery: bool,
    base: Option<String>,
    probe: bool,
) -> Result<Json, String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let app = window.app_handle();
        exclusive(app, || {
            let rt = app.state::<Runtime>();
            let secret = Zeroizing::new(secret);
            let pass = Zeroizing::new(pass);
            let remote = Remote::connect(&config, &secret)?;
            let existing = wire::header(&remote)?;
            let new_space = existing.is_none();
            if probe {
                return Ok(json!({"newSpace":new_space}));
            }
            let old = database(app, |db| status(&db.connection))?;
            if old.config.is_some() && !old.restored && old.pending > 0 {
                return Err("请先同步待传内容。如凭据已失效，请使用原存储位置更新授权。".into());
            }
            let (header, key) = match existing {
                Some(h) => {
                    let k = h.unlock(&pass, recovery)?;
                    (h, k)
                }
                None => {
                    if old.config.as_ref().is_some_and(|c| c.same_location(&config)) || recovery {
                        return Err("未找到原同步空间，请核对存储位置".into());
                    }
                    crypto::Header::create(&pass)?
                }
            };
            let mut ledger = Ledger::default();
            if !new_space {
                wire::pull(&remote, &header, &key, &mut ledger)?;
            }
            let base = match base {
                None => None,
                Some(id) => Some(rt.base.lock().map_err(msg)?.as_ref().filter(|(k, _)| *k == id).ok_or("比较基准已失效")?.1.clone()),
            };
            let local = database(app, |db| current(&db.connection))?;
            let view = ledger.view()?;
            let plan = Plan {
                at: Instant::now(),
                token: Uuid::new_v4(),
                session: Session {
                    config,
                    header,
                    device: Uuid::new_v4().to_string(),
                    ledger,
                },
                local,
                base,
                secret,
                key,
                new_space,
            };
            let same_record =
                |k: &str| plan.local.get(k) == view.rows.get(k) || (k.starts_with("tags:") && merge::pristine_tag(plan.local.get(k)) && merge::pristine_tag(view.rows.get(k)));
            let same = plan.local.keys().filter(|k| same_record(k)).count();
            let here = plan.local.keys().filter(|k| !view.rows.contains_key(*k)).count();
            let there = view.rows.keys().filter(|k| !plan.local.contains_key(*k)).count();
            let mut simulated = plan.session.ledger.clone();
            let batch = initial_batch(&plan, if new_space { "local" } else { "merge" })?;
            if !batch.edits.is_empty() {
                simulated.add(batch)?;
            }
            let computed = simulated.view()?;
            let details = plan
                .local
                .keys()
                .chain(view.rows.keys())
                .collect::<std::collections::BTreeSet<_>>()
                .into_iter()
                .filter_map(|k| {
                    let here = plan.local.get(k);
                    let there = view.rows.get(k);
                    if same_record(k) {
                        return None;
                    }
                    let item = here.or(there)?;
                    let title = ["title", "name", "task_title_snapshot"]
                        .iter()
                        .find_map(|f| item[*f].as_str())
                        .or(item["occurrence"]["occurrence"]["title"].as_str())
                        .unwrap_or(k);
                    let state = if computed.conflicts.iter().any(|c| c.key == *k) {
                        "待确认"
                    } else if !computed.rows.contains_key(k) {
                        "移除"
                    } else if there.is_none() {
                        "仅本机"
                    } else if here.is_none() {
                        "仅云端"
                    } else if computed.rows.get(k) == here {
                        "采用本机"
                    } else if computed.rows.get(k) == there {
                        "采用云端"
                    } else {
                        "自动合并"
                    };
                    Some(json!({
                        "type": k.split(':').next(),
                        "title": title.chars().take(100).collect::<String>(),
                        "state": state
                    }))
                })
                .collect::<Vec<_>>();
            let devices = plan
                .session
                .ledger
                .clocks
                .iter()
                .filter_map(|(d, n)| plan.session.ledger.events.get(&format!("{d}-{n}")))
                .map(|b| json!({"name":b.name,"at":b.at}))
                .collect::<Vec<_>>();
            let result = json!({
                "token": plan.token,
                "newSpace": new_space,
                "same": same,
                "local": here,
                "remote": there,
                "different": plan.local.len()-same-here,
                "details": details,
                "devices": devices,
                "emptyLocal": plan.local.values().all(|v|merge::pristine_tag(Some(v))),
                "conflicts": computed.conflicts.len(),
                "recoveryKey": if new_space{Some(crypto::encode(&plan.key))}else{None},
                "deleted":plan.local.keys().filter(|k|!computed.rows.contains_key(*k)).count(),
                "cloudDeleted":view.rows.keys().filter(|k|!computed.rows.contains_key(*k)).count()});
            *rt.preview.lock().map_err(msg)? = Some(plan);
            Ok(result)
        })
    })
    .await
    .map_err(msg)?
}

fn safety(app: &AppHandle, p: &Plan) -> Result<(), String> {
    let dir = app.path().app_data_dir().map_err(msg)?.join("backups");
    fs::create_dir_all(&dir).map_err(msg)?;
    let backup = rows::backup(&p.local).map_err(msg)?;
    let bytes = crypto::seal(
        &p.key,
        "dayweave-v1/local-backup",
        &serde_json::to_vec(&backup).map_err(msg)?,
    )?;
    let envelope = json!({"header":p.session.header,"data":STANDARD.encode(bytes)});
    let mut file = tempfile::NamedTempFile::new_in(&dir).map_err(msg)?;
    serde_json::to_writer(&mut file, &envelope).map_err(msg)?;
    file.as_file().sync_all().map_err(msg)?;
    file.persist_noclobber(dir.join(format!(
        "同步前-{}-{}.dw-safe",
        shanghai_now().format("%Y%m%d-%H%M%S"),
        p.token
    )))
    .map_err(msg)?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn sync_save_recovery_key(
    window: WebviewWindow,
    token: Uuid,
    location: String,
) -> Result<Option<String>, String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let app = window.app_handle();
        let recovery_key = {
            let rt = app.state::<Runtime>();
            let guard = rt.preview.lock().map_err(msg)?;
            let plan = guard
                .as_ref()
                .filter(|p| p.token == token && p.new_space && p.at.elapsed() < Duration::from_secs(900))
                .ok_or("预览已过期，请重新预览后再保存恢复密钥")?;
            Zeroizing::new(crypto::encode(&plan.key))
        };
        let stamp = shanghai_now().format("%Y%m%d-%H%M%S");
        let Some(file) = app
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("保存云同步恢复密钥")
            .set_file_name(format!("今序恢复密钥-{stamp}.txt"))
            .add_filter("文本文件", &["txt"])
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let mut path = file.into_path().map_err(msg)?;
        if cfg!(target_os = "macos") && path.extension().is_none() {
            path.set_extension("txt");
        }
        let parent = path.parent().ok_or("无法定位目标目录")?;
        let text = Zeroizing::new(format!(
            "今序（Dayweave）云同步恢复密钥\n================================\n存储位置：{}\n生成时间：{}\n恢复密钥：{}\n\n用途：忘记同步密码时，可用于直接解锁云端同步空间及本机 .dw-safe 加密快照。\n请妥善离线保管，切勿分享给他人。\n",
            location.trim(),
            shanghai_now().format("%Y-%m-%d %H:%M:%S"),
            recovery_key.as_str()
        ));
        let mut staged = tempfile::NamedTempFile::new_in(parent).map_err(msg)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            staged
                .as_file()
                .set_permissions(fs::Permissions::from_mode(0o600))
                .map_err(msg)?;
        }
        use std::io::Write;
        staged
            .as_file_mut()
            .write_all(text.as_bytes())
            .map_err(msg)?;
        staged.as_file().sync_all().map_err(msg)?;
        staged.persist(&path).map_err(|e| msg(e.error))?;
        Ok(Some(
            path.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
        ))
    })
    .await
    .map_err(msg)?
}

#[tauri::command]
pub(crate) async fn sync_choose_safe(window: WebviewWindow) -> Result<Option<Json>, String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let app = window.app_handle();
        let dir = app.path().app_data_dir().map_err(msg)?.join("backups");
        let mut picker = app
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("选择同步前安全快照")
            .add_filter("加密安全快照", &["dw-safe"]);
        if dir.is_dir() {
            picker = picker.set_directory(dir);
        }
        let Some(file) = picker.blocking_pick_file() else {
            return Ok(None);
        };
        let path = file.into_path().map_err(msg)?;
        let file_name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let token = Uuid::new_v4().to_string();
        *app.state::<Runtime>().safe_file.lock().map_err(msg)? = Some((token.clone(), path));
        Ok(Some(json!({ "token": token, "fileName": file_name })))
    })
    .await
    .map_err(msg)?
}

#[tauri::command]
pub(crate) async fn sync_open_safe(
    window: WebviewWindow,
    pass: String,
    recovery: bool,
    token: Option<String>,
) -> Result<Option<Preview>, String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let app = window.app_handle();
        let path = if let Some(ref t) = token {
            app.state::<Runtime>()
                .safe_file
                .lock()
                .map_err(msg)?
                .as_ref()
                .filter(|(k, _)| k == t)
                .map(|(_, p)| p.clone())
                .ok_or("已选快照已失效，请重新选择文件")?
        } else {
            let dir = app.path().app_data_dir().map_err(msg)?.join("backups");
            let mut picker = app
                .dialog()
                .file()
                .set_parent(&window)
                .set_title("选择同步前安全快照")
                .add_filter("加密安全快照", &["dw-safe"]);
            if dir.is_dir() {
                picker = picker.set_directory(dir);
            }
            let Some(file) = picker.blocking_pick_file() else {
                return Ok(None);
            };
            file.into_path().map_err(msg)?
        };
        let envelope: Json =
            serde_json::from_reader(File::open(&path).map_err(msg)?.take(MAX_BYTES * 3))
                .map_err(|_| "安全快照格式错误")?;
        let h: Header = serde_json::from_value(envelope["header"].clone()).map_err(msg)?;
        let key = h.unlock(&pass, recovery)?;
        let data = STANDARD
            .decode(envelope["data"].as_str().ok_or(INVALID)?)
            .map_err(msg)?;
        let b: Backup =
            serde_json::from_slice(&crypto::open(&key, "dayweave-v1/local-backup", &data)?)
                .map_err(msg)?;
        let preview = validate_backup(
            &b,
            path.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
        )
        .map_err(msg)?;
        if token.is_some() {
            *app.state::<Runtime>().safe_file.lock().map_err(msg)? = None;
        }
        *app.state::<PendingBackup>().0.lock().map_err(msg)? = Some((preview.token, b));
        Ok(Some(preview))
    })
    .await
    .map_err(msg)?
}

#[tauri::command]
pub(crate) async fn sync_confirm(
    window: WebviewWindow,
    token: Uuid,
    mode: String,
) -> Result<(), String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let app = window.app_handle();
        exclusive(app, || {
            let rt = app.state::<Runtime>();
            let mut p = rt
                .preview
                .lock()
                .map_err(msg)?
                .take()
                .filter(|p| p.token == token && p.at.elapsed() < Duration::from_secs(900))
                .ok_or("预览已过期，请重新预览")?;
            if !matches!(mode.as_str(), "local" | "merge" | "remote")
                || (p.new_space && mode != "local")
            {
                return Err("无效的同步选择".into());
            }
            let batch = initial_batch(&p, &mode)?;
            let old = database(app, |db| {
                if current(&db.connection)? != p.local {
                    return Err(STALE.into());
                }
                let state = status(&db.connection)?;
                if !state.restored && state.pending > 0 {
                    return Err(STALE.into());
                }
                db.connection
                    .query_row(
                        "SELECT json_extract(session,'$.device') FROM cloud_state",
                        [],
                        |r| r.get::<_, String>(0),
                    )
                    .optional()
                    .map_err(msg)
            })?;
            app.state::<crate::pomodoro::PomodoroRuntime>()
                .while_idle_for_restore(|| Ok(()))?;
            let store = Remote::connect(&p.session.config, &p.secret)?;
            if p.new_space {
                if wire::header(&store)?.is_some() {
                    return Err(STALE.into());
                }
            } else {
                ensure_header(&store, &p.session, &p.key)?;
                if wire::pull(&store, &p.session.header, &p.key, &mut p.session.ledger)? {
                    return Err(STALE.into());
                }
            }
            if !batch.edits.is_empty() {
                p.session.ledger.add(batch.clone())?;
            }
            rows::backup(&p.session.ledger.view()?.rows).map_err(msg)?;
            safety(app, &p)?;
            let entry = credential(&p.session.device)?;
            let record =
                Zeroizing::new(format!("{}\n{}", crypto::encode(&p.key), p.secret.as_str()));
            entry.set_password(&record).map_err(|_| CREDENTIAL)?;
            let res = (|| {
                if !batch.edits.is_empty() {
                    let data = wire::encrypted(&p.session.header, &p.key, &batch)?;
                    wire::upload(&store, &p.session.header, &batch, &data)?;
                }
                if p.new_space {
                    wire::publish_header(&store, &p.session.header)?;
                }
                ensure_header(&store, &p.session, &p.key)?;
                app.state::<crate::pomodoro::PomodoroRuntime>()
                    .while_idle_for_restore(|| {
                        database(app, |db| {
                            persist(db, &p.session, &p.local, None, true)?;
                            Ok(())
                        })
                    })
            })();
            if res.is_err() {
                let _ = entry.delete_credential();
            }
            res?;
            if let Some(old) = old {
                if let Ok(e) = credential(&old) {
                    let _ = e.delete_credential();
                }
            }
            rt.clear_git_head();
            *rt.last_run.lock().map_err(msg)? = None;
            *rt.base.lock().map_err(msg)? = None;
            *rt.error.lock().map_err(msg)? = None;
            let _ = app.emit("workspace-updated", "synced");
            rt.wake.store(true, Ordering::Release);
            Ok(())
        })
    })
    .await
    .map_err(msg)?
}

#[tauri::command]
pub(crate) async fn sync_resolve(
    window: WebviewWindow,
    key: String,
    versions: Vec<String>,
    choice: String,
    custom: Option<Json>,
) -> Result<(), String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let app = window.app_handle();
        exclusive(app, || {
            let mut s = database(app, |db| load(&db.connection))?;
            let v = s.ledger.view()?;
            let conflict = v.conflicts.iter().find(|c| c.key == key).ok_or(STALE)?;
            if !conflict.versions.iter().map(|c| &c.id).eq(versions.iter()) {
                return Err(STALE.into());
            }
            let actual = database(app, |db| current(&db.connection))?;
            if actual.get(&key) != v.rows.get(&key) {
                return Err(STALE.into());
            }
            let mut row = conflict
                .versions
                .iter()
                .find(|c| c.id == choice)
                .ok_or(STALE)?
                .value
                .clone();
            let mut b = s.ledger.batch(&s.device, &s.config.device_name);
            v.diff(&actual, &mut b);
            if let Some(edit) = custom {
                if key.starts_with("tasks:") && row["schedule"]["mode"] == "timeline" {
                    let start = edit["start"].as_i64().ok_or(INVALID)?;
                    let duration = edit["duration"].as_i64().ok_or(INVALID)?;
                    if !(0..=1425).contains(&start) || duration < 15 || duration > 1440 - start {
                        return Err("请检查时间范围".into());
                    }
                    row["schedule"]["start_min"] = json!(start);
                    row["schedule"]["duration"] = json!(duration);
                } else if key.starts_with("tags:") && row.is_object() {
                    let name =
                        crate::domain::validate_tag_name(edit["name"].as_str().ok_or(INVALID)?)
                            .map_err(msg)?;
                    if v.rows.iter().any(|(k, t)| {
                        k.starts_with("tags:")
                            && *k != key
                            && t["name"]
                                .as_str()
                                .is_some_and(|s| s.to_lowercase() == name.to_lowercase())
                    }) {
                        return Err("已有同名标签，请修改名称".into());
                    }
                    row["name"] = json!(name);
                } else if key.starts_with("notes:")
                    && edit["keepBoth"] == true
                    && conflict.versions.iter().all(|c| c.value.is_object())
                {
                    for other in conflict.versions.iter().filter(|v| v.id != choice) {
                        let id = Uuid::new_v4().to_string();
                        let mut copy = other.value.clone();
                        copy["id"] = json!(id);
                        copy["updated_at"] = json!(b.at);
                        b.edits.insert(
                            format!("notes:{id}"),
                            merge::Edit {
                                parents: vec![],
                                value: copy,
                                original: None,
                            },
                        );
                    }
                } else if key.starts_with("notes:") && row.is_object() {
                    row["content"] = json!(edit["content"].as_str().ok_or(INVALID)?);
                } else {
                    return Err(STALE.into());
                }
            }
            if row.get("updated_at").is_some() {
                row["updated_at"] = json!(b.at);
            }
            if conflict.versions.iter().any(|c| c.value.is_null()) && row.is_object() {
                let new_id = Uuid::new_v4().to_string();
                let (table, _) = key.split_once(':').ok_or(INVALID)?;
                if !matches!(table, "tasks" | "notes") {
                    return Err("原记录已永久删除，请选择删除版本".into());
                }
                row["id"] = json!(new_id);
                if table == "tasks" {
                    let mut children = json!({});
                    for child in row["children"].as_object_mut().ok_or(INVALID)?.values_mut() {
                        let id = Uuid::new_v4().to_string();
                        child["id"] = json!(id);
                        child["task_id"] = json!(new_id);
                        children[id] = child.clone();
                    }
                    row["children"] = children;
                }
                b.edits.insert(
                    format!("{table}:{new_id}"),
                    merge::Edit {
                        parents: vec![],
                        value: row,
                        original: None,
                    },
                );
                row = Json::Null;
            }
            let parents = v.heads[&key].clone();
            b.edits.insert(
                key,
                merge::Edit {
                    parents,
                    value: row,
                    original: None,
                },
            );
            let (_, k) = unlock(&s.device)?;
            let bytes = wire::encrypted(&s.header, &k, &b)?;
            let seq = b.seq;
            s.ledger.add(b)?;
            database(app, |db| {
                persist(db, &s, &actual, Some((seq, bytes)), false)
            })?;
            app.state::<Runtime>().wake.store(true, Ordering::Release);
            let _ = app.emit("workspace-updated", "synced");
            Ok(())
        })
    })
    .await
    .map_err(msg)?
}

#[tauri::command]
pub(crate) async fn sync_control(window: WebviewWindow, action: String) -> Result<(), String> {
    main_only(&window)?;
    let app = window.app_handle().clone();
    let rt = app.state::<Runtime>();
    match action.as_str() {
        "editing" | "idle" => {
            rt.editing.store(action == "editing", Ordering::Release);
            return Ok(());
        }
        "cancel" => {
            *rt.preview.lock().map_err(msg)? = None;
            *rt.base.lock().map_err(msg)? = None;
            *rt.safe_file.lock().map_err(msg)? = None;
            return Ok(());
        }
        _ => {}
    }
    tauri::async_runtime::spawn_blocking(move || {
        if action == "run" {
            return run(&app, true);
        }
        exclusive(&app, || {
            let rt = app.state::<Runtime>();
            match action.as_str() {
                "auto" | "pause" => database(&app, |db| {
                    db.connection
                        .execute(
                            "UPDATE cloud_state SET auto=?1 WHERE restored=0",
                            [action == "auto"],
                        )
                        .map_err(msg)?;
                    rt.wake.store(true, Ordering::Release);
                    Ok(())
                }),
                "disconnect" => {
                    let id = database(&app, |db| {
                        db.connection
                            .query_row(
                                "SELECT json_extract(session,'$.device') FROM cloud_state",
                                [],
                                |r| r.get::<_, String>(0),
                            )
                            .map_err(msg)
                    })?;
                    match credential(&id)?.delete_credential() {
                        Ok(()) | Err(keyring::Error::NoEntry) => {}
                        _ => return Err(CREDENTIAL.into()),
                    }
                    database(&app, |db| {
                        let tx = db.connection.transaction().map_err(msg)?;
                        tx.execute_batch(
                            "DELETE FROM cloud_dirty;
                            DELETE FROM cloud_outbox;
                            DELETE FROM cloud_state;",
                        )
                        .map_err(msg)?;
                        tx.commit().map_err(msg)
                    })?;
                    rt.clear_git_head();
                    *rt.last_run.lock().map_err(msg)? = None;
                    rt.editing.store(false, Ordering::Release);
                    *rt.error.lock().map_err(msg)? = None;
                    *rt.preview.lock().map_err(msg)? = None;
                    Ok(())
                }
                _ => Err(INVALID.into()),
            }
        })
    })
    .await
    .map_err(msg)?
}

pub(crate) fn launch(app: AppHandle) {
    std::thread::spawn(move || {
        let started = Instant::now();
        let mut dirty_since = None;
        let mut last_edit = started;
        let mut rev = 0;
        let mut backoff = Duration::ZERO;
        let rt = app.state::<Runtime>();
        loop {
            std::thread::sleep(Duration::from_secs(2));
            if rt.busy.load(Ordering::Acquire) || rt.editing.load(Ordering::Acquire) {
                continue;
            }
            if let Ok(mut p) = rt.preview.lock() {
                if p.as_ref()
                    .is_some_and(|p| p.at.elapsed() < Duration::from_secs(900))
                {
                    continue;
                }
                *p = None;
            }
            let Ok(s) = database(&app, |db| status(&db.connection)) else {
                continue;
            };
            if !s.auto || s.restored {
                rt.clear_git_head();
                if let Ok(mut last) = rt.last_run.lock() {
                    *last = None;
                }
                dirty_since = None;
                backoff = Duration::ZERO;
                continue;
            }
            let c = cadence(
                s.config
                    .as_ref()
                    .map(|cfg| cfg.provider.as_str())
                    .unwrap_or(""),
            );
            let now = Instant::now();
            if s.pending > 0 {
                dirty_since.get_or_insert(now);
                if s.rev != rev {
                    last_edit = now;
                    rev = s.rev;
                }
            } else {
                dirty_since = None;
            }
            if rt.error.lock().ok().is_some_and(|e| e.is_none()) {
                backoff = Duration::ZERO;
            }
            let elapsed = rt
                .last_run
                .lock()
                .ok()
                .and_then(|t| t.map(|instant| instant.elapsed().as_secs()))
                .unwrap_or(u64::MAX);
            if started.elapsed().as_secs() < 5 || elapsed < backoff.as_secs() {
                continue;
            }
            let forced = rt.wake.swap(false, Ordering::AcqRel);
            let active = window_active(&app);
            let due = dirty_since.is_some_and(|t| {
                t.elapsed().as_secs() >= c.max || last_edit.elapsed().as_secs() >= c.delay
            });
            if due
                || forced
                || elapsed == u64::MAX
                || (active && elapsed >= c.interval)
                || (active
                    && elapsed >= c.gap
                    && rt.foreground.swap(false, Ordering::AcqRel))
            {
                let result = run(&app, false);
                if matches!(&result, Err(e) if e == BUSY) {
                    continue;
                }
                backoff = match result {
                    Ok(()) => Duration::ZERO,
                    Err(e) if e.contains("权限") || e.contains("凭据") => {
                        Duration::from_secs(1800)
                    }
                    Err(e) if e.contains("频繁") => Duration::from_secs(
                        e.split('（')
                            .nth(1)
                            .and_then(|v| v.split(' ').next()?.parse().ok())
                            .unwrap_or(600),
                    ),
                    Err(_) => {
                        (backoff * 2).clamp(Duration::from_secs(30), Duration::from_secs(1800))
                    }
                };
                dirty_since = None;
            }
        }
    });
}
