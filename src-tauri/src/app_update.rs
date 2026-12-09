use std::{future::Future, time::Duration};

use serde::Serialize;
use tauri::{async_runtime::Mutex, AppHandle, Manager, Runtime, State, Url, WebviewWindow};
use tauri_plugin_updater::{Update, UpdaterBuilder, UpdaterExt};

const GITHUB_MANIFEST: &str = "https://github.com/haoyz629/dayweave/releases/latest/download/latest.json";
const GITHUB_RELEASE_PATH: &str = "/haoyz629/dayweave/releases/download/";
const ACCELERATOR: &str = "https://gh-proxy.org/";
const VERSION_CHANGED: &str = "可用版本已变化，请重新检查更新";

fn accepts_installer(url: &Url, version: &str) -> bool {
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && url.host_str() == Some("github.com")
        && url.query().is_none()
        && url.fragment().is_none()
        && url.path().strip_prefix(&format!("{GITHUB_RELEASE_PATH}v{version}/"))
            .is_some_and(|name| !name.contains('/') && name.ends_with(".exe"))
}

fn accelerated(url: &Url) -> Url {
    Url::parse(&format!("{ACCELERATOR}{url}")).expect("valid built-in accelerator URL")
}

struct PreparedUpdate {
    update: Update,
    bytes: Vec<u8>,
}

#[derive(Default)]
pub(crate) struct AppUpdateState(Mutex<Option<PreparedUpdate>>);

#[derive(Serialize)]
pub(crate) struct AppUpdateInfo {
    version: String,
    enabled: bool,
}

fn has_public_key(app: &AppHandle) -> bool {
    cfg!(windows)
        && app.config().plugins.0.get("updater")
            .and_then(|config| config.get("pubkey"))
            .and_then(|key| key.as_str())
            .is_some_and(|key| !key.trim().is_empty())
}

fn main_only(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("请在主窗口操作软件更新".into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn get_app_update_info(app: AppHandle) -> AppUpdateInfo {
    AppUpdateInfo {
        version: app.package_info().version.to_string(),
        enabled: has_public_key(&app),
    }
}

pub(crate) fn updater_builder<R: Runtime>(app: &AppHandle<R>, endpoint: Url) -> tauri_plugin_updater::Result<UpdaterBuilder> {
    Ok(app.updater_builder()
        .endpoints(vec![endpoint])?
        .timeout(Duration::from_secs(15))
        .version_comparator(|current, release| release.version.pre.is_empty() && release.version > current))
}

async fn check_manifest(app: &AppHandle, endpoint: Url) -> Result<Option<Update>, String> {
    let direct = endpoint.host_str() == Some("github.com");
    let updater = updater_builder(app, endpoint)
        .and_then(|builder| {
            let builder = if direct { builder } else { builder.timeout(Duration::from_secs(5)) };
            builder.configure_client(|client| client.https_only(true)).build()
        })
        .map_err(|error| format!("更新配置无效：{error}"))?;
    let update = updater.check().await.map_err(|error| {
        eprintln!("GitHub update check (direct={direct}) failed: {error}");
        "无法确认最新版本，请检查网络后重试".to_owned()
    })?;
    if let Some(update) = &update {
        if !accepts_installer(&update.download_url, &update.version) || update.signature.trim().is_empty() {
            return Err("更新清单的安装包地址或签名无效".into());
        }
    }
    Ok(update)
}

async fn check_routes<T, F>(check: impl Fn(Url) -> F) -> Result<Option<T>, String>
where
    F: Future<Output = Result<Option<T>, String>>,
{
    let official = Url::parse(GITHUB_MANIFEST).expect("valid GitHub manifest URL");
    // A proxy can serve cached metadata, so it cannot decide that no update exists.
    if let Ok(Some(update)) = check(accelerated(&official)).await {
        return Ok(Some(update));
    }
    check(official).await
}

async fn check(app: &AppHandle, expected_version: Option<&str>) -> Result<Option<Update>, String> {
    if !has_public_key(app) {
        return Err("此安装包未启用应用内更新".into());
    }
    check_routes(|endpoint| async move {
        Ok(check_manifest(app, endpoint).await?
            .filter(|update| expected_version.is_none_or(|expected| update.version == expected)))
    }).await
}

async fn download_via(update: &Update, url: Url, timeout: Duration) -> tauri_plugin_updater::Result<Vec<u8>> {
    let mut attempt = update.clone();
    attempt.download_url = url;
    attempt.timeout = Some(timeout);
    attempt.download(|_, _| {}, || {}).await
}

pub(crate) async fn download_with_fallback<F>(
    mut update: Update,
    proxy_url: Url,
    refresh_official: impl FnOnce() -> F,
) -> Result<(Update, Vec<u8>), String>
where
    F: Future<Output = Result<Option<Update>, String>>,
{
    let bytes = match download_via(&update, proxy_url, Duration::from_secs(45)).await {
        Ok(bytes) => bytes,
        Err(error) => {
            eprintln!("Accelerated update download or verification failed: {error}");
            // Refresh the signature too; proxy metadata can be stale or corrupt.
            if let Ok(release) = refresh_official().await {
                update = release.filter(|release| release.version == update.version).ok_or(VERSION_CHANGED)?;
            }
            download_via(&update, update.download_url.clone(), Duration::from_secs(300)).await
                .map_err(|error| {
                    eprintln!("Direct update download or verification failed: {error}");
                    "下载或签名校验失败，未运行安装程序。请重新检查更新".to_owned()
                })?
        }
    };
    Ok((update, bytes))
}

#[tauri::command]
pub(crate) async fn check_app_update(window: WebviewWindow) -> Result<Option<String>, String> {
    main_only(&window)?;
    Ok(check(window.app_handle(), None).await?.map(|update| update.version))
}

#[tauri::command]
pub(crate) async fn download_app_update(
    window: WebviewWindow,
    state: State<'_, AppUpdateState>,
    version: String,
) -> Result<(), String> {
    main_only(&window)?;
    let mut prepared = state.0.try_lock().map_err(|_| "更新正在处理中")?;
    *prepared = None;
    let app = window.app_handle();
    let update = check(app, Some(&version)).await?.ok_or(VERSION_CHANGED)?;
    let proxy_url = accelerated(&update.download_url);
    let (update, bytes) = download_with_fallback(update, proxy_url, || {
        check_manifest(app, Url::parse(GITHUB_MANIFEST).expect("valid GitHub manifest URL"))
    }).await?;
    *prepared = Some(PreparedUpdate { update, bytes });
    Ok(())
}

#[tauri::command]
pub(crate) async fn install_app_update(
    window: WebviewWindow,
    state: State<'_, AppUpdateState>,
    version: String,
) -> Result<(), String> {
    main_only(&window)?;
    let prepared = state.0.try_lock().map_err(|_| "更新正在处理中")?;
    let prepared = prepared.as_ref()
        .filter(|item| item.update.version == version)
        .ok_or("没有与此版本匹配的已校验安装包，请重新下载")?;
    prepared.update.install(&prepared.bytes).map_err(|error| format!("无法启动安装程序：{error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::RefCell, future::ready};

    #[test]
    fn only_official_installer_urls_for_the_announced_version_are_accepted() {
        let valid = "https://github.com/haoyz629/dayweave/releases/download/v0.2.11/dayweave_0.2.11_x64-setup.exe";
        let url = Url::parse(valid).unwrap();
        assert!(accepts_installer(&url, "0.2.11"));
        assert_eq!(accelerated(&url).as_str(), format!("{ACCELERATOR}{valid}"));
        assert!(!accepts_installer(&url, "0.2.12"));
        for invalid in [
            valid.replace("https:", "http:"),
            valid.replace("github.com", "github.com.example.org"),
            valid.replace("github.com", "username@github.com"),
            valid.replace("haoyz629", "another-owner"),
            valid.replace("v0.2.11/", "v0.2.11/nested/"),
            format!("{ACCELERATOR}{valid}"),
        ] {
            assert!(!accepts_installer(&Url::parse(&invalid).unwrap(), "0.2.11"));
        }
    }

    #[test]
    fn stale_or_failed_proxy_falls_back_and_only_official_can_confirm_current() {
        let official = GITHUB_MANIFEST.to_owned();
        let proxy = format!("{ACCELERATOR}{official}");
        for (cached, direct, expected, should_try_direct) in [
            (Ok(Some("0.2.12")), Err("offline"), Ok(Some("0.2.12")), false),
            (Err("bad JSON"), Ok(Some("0.2.12")), Ok(Some("0.2.12")), true),
            (Ok(None), Ok(Some("0.2.12")), Ok(Some("0.2.12")), true),
            (Ok(None), Ok(None), Ok(None), true),
            (Ok(None), Err("offline"), Err("offline"), true),
        ] {
            let calls = RefCell::new(Vec::new());
            let result = tauri::async_runtime::block_on(check_routes(|endpoint| {
                let result = if endpoint.as_str() == official { direct } else { cached };
                calls.borrow_mut().push(endpoint.to_string());
                ready(result.map_err(str::to_owned))
            }));
            assert_eq!(result, expected.map_err(str::to_owned));
            let expected_calls = if should_try_direct { vec![proxy.clone(), official.clone()] } else { vec![proxy.clone()] };
            assert_eq!(calls.into_inner(), expected_calls);
        }
    }
}
