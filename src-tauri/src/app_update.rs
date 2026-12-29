use std::{cmp::Ordering, future::Future, time::Duration};

use serde::Serialize;
use tauri::{async_runtime::Mutex, AppHandle, Manager, Runtime, State, Url, WebviewWindow};
use tauri_plugin_updater::{Update, UpdaterBuilder, UpdaterExt};

const GITHUB_MANIFEST: &str = "https://github.com/haoyz629/dayweave/releases/latest/download/latest.json";
const GITHUB_RELEASE_PATH: &str = "/haoyz629/dayweave/releases/download/";
const ACCELERATOR: &str = "https://gh-proxy.org/";
const OFFICIAL_GRACE_AFTER_PROXY: Duration = Duration::from_secs(3);
const VERSION_CHANGED: &str = "可用版本已变化，请重新检查更新";

fn accepts_installer_for_os(url: &Url, version: &str, mac_arch: Option<&str>) -> bool {
    let expected = match mac_arch {
        Some(arch) => format!("Dayweave_{version}_{arch}.app.tar.gz"),
        None => format!("dayweave_{version}_x64-setup.exe"),
    };
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && url.host_str() == Some("github.com")
        && url.query().is_none()
        && url.fragment().is_none()
        && url.path() == format!("{GITHUB_RELEASE_PATH}v{version}/{expected}")
}

fn accepts_installer(url: &Url, version: &str) -> bool {
    let arch = if cfg!(target_os = "macos") {
        Some(if cfg!(target_arch = "aarch64") { "aarch64" } else { "x64" })
    } else {
        None
    };
    accepts_installer_for_os(url, version, arch)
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
    cfg!(any(windows, target_os = "macos"))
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
            let builder = if direct {
                builder
            } else {
                builder
                    .timeout(Duration::from_secs(5))
                    .header("Cache-Control", "no-cache")?
                    .header("Pragma", "no-cache")?
            };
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

fn parse_stable_version(raw: &str) -> Option<(u64, u64, u64)> {
    let mut parts = raw.trim().strip_prefix('v').unwrap_or(raw.trim()).split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let patch = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

fn compare_versions(left: &str, right: &str) -> Ordering {
    match (parse_stable_version(left), parse_stable_version(right)) {
        (Some(a), Some(b)) => a.cmp(&b),
        _ => left.cmp(right),
    }
}

async fn check_routes_with_grace<T, F>(
    grace: Duration,
    version_of: impl Fn(&T) -> &str,
    check: impl Fn(Url) -> F,
) -> Result<Option<T>, String>
where
    F: Future<Output = Result<Option<T>, String>>,
{
    let official = Url::parse(GITHUB_MANIFEST).expect("valid GitHub manifest URL");
    let proxy = accelerated(&official);
    let official_fut = check(official);
    let proxy_fut = check(proxy);
    tokio::pin!(official_fut, proxy_fut);

    // Query proxy and official concurrently so a stale cached proxy manifest (e.g. vN-1 when
    // the user is on vN-2 and vN is out) cannot short-circuit a reachable official manifest,
    // while unreachable direct networks still settle quickly on the proxy result.
    tokio::select! {
        official_res = &mut official_fut => {
            match official_res {
                Ok(official_opt) => Ok(official_opt),
                Err(official_err) => match proxy_fut.await {
                    Ok(Some(proxy_update)) => Ok(Some(proxy_update)),
                    // A proxy can serve cached metadata, so it cannot decide that no update exists.
                    _ => Err(official_err),
                },
            }
        }
        proxy_res = &mut proxy_fut => {
            match proxy_res {
                Ok(Some(proxy_update)) => {
                    match tokio::time::timeout(grace, &mut official_fut).await {
                        Ok(Ok(Some(official_update))) => {
                            if compare_versions(version_of(&proxy_update), version_of(&official_update)) == Ordering::Greater {
                                Ok(Some(proxy_update))
                            } else {
                                Ok(Some(official_update))
                            }
                        }
                        Ok(Ok(None)) => Ok(None),
                        Ok(Err(_)) | Err(_) => Ok(Some(proxy_update)),
                    }
                }
                _ => official_fut.await,
            }
        }
    }
}

async fn check_routes<T, F>(
    version_of: impl Fn(&T) -> &str,
    check: impl Fn(Url) -> F,
) -> Result<Option<T>, String>
where
    F: Future<Output = Result<Option<T>, String>>,
{
    check_routes_with_grace(OFFICIAL_GRACE_AFTER_PROXY, version_of, check).await
}

async fn check(app: &AppHandle, expected_version: Option<&str>) -> Result<Option<Update>, String> {
    if !has_public_key(app) {
        return Err("此安装包未启用应用内更新".into());
    }
    check_routes(
        |update: &Update| update.version.as_str(),
        |endpoint| async move {
            Ok(check_manifest(app, endpoint).await?
                .filter(|update| expected_version.is_none_or(|expected| update.version == expected)))
        },
    )
    .await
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
    prepared.update.install(&prepared.bytes).map_err(|error| format!("无法启动安装程序：{error}"))?;
    #[cfg(target_os = "macos")]
    {
        window.app_handle().restart();
    }
    #[cfg(not(target_os = "macos"))]
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn only_official_installer_urls_for_the_announced_version_are_accepted() {
        let valid_win = "https://github.com/haoyz629/dayweave/releases/download/v0.2.11/dayweave_0.2.11_x64-setup.exe";
        let url_win = Url::parse(valid_win).unwrap();
        assert!(accepts_installer_for_os(&url_win, "0.2.11", None));
        assert!(!accepts_installer_for_os(&url_win, "0.2.11", Some("aarch64")));
        assert_eq!(accelerated(&url_win).as_str(), format!("{ACCELERATOR}{valid_win}"));
        assert!(!accepts_installer_for_os(&url_win, "0.2.12", None));

        let valid_mac = "https://github.com/haoyz629/dayweave/releases/download/v0.2.20/Dayweave_0.2.20_aarch64.app.tar.gz";
        let url_mac = Url::parse(valid_mac).unwrap();
        let intel = Url::parse(&valid_mac.replace("aarch64", "x64")).unwrap();
        assert!(accepts_installer_for_os(&intel, "0.2.20", Some("x64")));
        assert!(!accepts_installer_for_os(&intel, "0.2.20", Some("aarch64")));
        assert!(!accepts_installer_for_os(&url_mac, "0.2.20", Some("x64")));
        assert!(accepts_installer_for_os(&url_mac, "0.2.20", Some("aarch64")));
        assert!(!accepts_installer_for_os(&url_mac, "0.2.20", None));
        assert!(!accepts_installer_for_os(&url_mac, "0.2.19", Some("aarch64")));

        for invalid in [
            valid_win.replace("https:", "http:"),
            valid_win.replace("github.com", "github.com.example.org"),
            valid_win.replace("github.com", "username@github.com"),
            valid_win.replace("haoyz629", "another-owner"),
            valid_win.replace("v0.2.11/", "v0.2.11/nested/"),
            format!("{ACCELERATOR}{valid_win}"),
        ] {
            assert!(!accepts_installer_for_os(&Url::parse(&invalid).unwrap(), "0.2.11", None));
        }
        for invalid in [
            valid_mac.replace("https:", "http:"),
            valid_mac.replace("github.com", "github.com.example.org"),
            valid_mac.replace(".app.tar.gz", ".dmg"),
            valid_mac.replace("v0.2.20/", "v0.2.20/nested/"),
            format!("{ACCELERATOR}{valid_mac}"),
        ] {
            assert!(!accepts_installer_for_os(&Url::parse(&invalid).unwrap(), "0.2.20", Some("aarch64")));
        }
    }

    #[test]
    fn stale_or_failed_proxy_falls_back_and_only_official_can_confirm_current() {
        let official = GITHUB_MANIFEST.to_owned();
        let proxy = format!("{ACCELERATOR}{official}");
        for (cached, direct, expected) in [
            (Ok(Some("0.2.12")), Err("offline"), Ok(Some("0.2.12"))),
            (Ok(Some("0.2.13")), Ok(Some("0.2.14")), Ok(Some("0.2.14"))),
            (Ok(Some("0.2.9")), Ok(Some("0.2.10")), Ok(Some("0.2.10"))),
            (Err("bad JSON"), Ok(Some("0.2.12")), Ok(Some("0.2.12"))),
            (Ok(None), Ok(Some("0.2.12")), Ok(Some("0.2.12"))),
            (Ok(None), Ok(None), Ok(None)),
            (Ok(None), Err("offline"), Err("offline")),
        ] {
            let calls = RefCell::new(Vec::new());
            let result = tauri::async_runtime::block_on(check_routes_with_grace(
                Duration::from_millis(80),
                |version: &&str| *version,
                |endpoint| {
                    let is_official = endpoint.as_str() == official;
                    let result = if is_official { direct } else { cached };
                    calls.borrow_mut().push(endpoint.to_string());
                    async move {
                        if is_official {
                            tokio::time::sleep(Duration::from_millis(10)).await;
                        }
                        result.map_err(str::to_owned)
                    }
                },
            ));
            assert_eq!(result, expected.map_err(str::to_owned));
            let called = calls.into_inner();
            assert!(called.contains(&proxy));
            assert!(called.contains(&official));
        }
    }

    #[test]
    fn slow_or_unreachable_official_yields_to_proxy_after_grace_and_fast_official_wins_immediately() {
        let official = GITHUB_MANIFEST.to_owned();
        // Proxy returns a cached newer version while official hangs past the grace window -> proxy wins quickly.
        let started = std::time::Instant::now();
        let res = tauri::async_runtime::block_on(check_routes_with_grace(
            Duration::from_millis(50),
            |version: &&str| *version,
            |endpoint| {
                let is_official = endpoint.as_str() == official;
                async move {
                    if is_official {
                        tokio::time::sleep(Duration::from_secs(5)).await;
                        Ok(Some("0.2.14"))
                    } else {
                        Ok(Some("0.2.13"))
                    }
                }
            },
        ));
        assert_eq!(res, Ok(Some("0.2.13")));
        assert!(started.elapsed() < Duration::from_secs(1));

        // Official confirms up-to-date first while proxy is slow -> returns Ok(None) without waiting for proxy.
        let started = std::time::Instant::now();
        let res = tauri::async_runtime::block_on(check_routes_with_grace(
            Duration::from_millis(50),
            |version: &&str| *version,
            |endpoint| {
                let is_official = endpoint.as_str() == official;
                async move {
                    if is_official {
                        Ok(None::<&str>)
                    } else {
                        tokio::time::sleep(Duration::from_secs(5)).await;
                        Ok(Some("0.2.13"))
                    }
                }
            },
        ));
        assert_eq!(res, Ok(None));
        assert!(started.elapsed() < Duration::from_secs(1));
    }
}
