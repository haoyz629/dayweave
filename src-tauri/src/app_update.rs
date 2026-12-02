use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{async_runtime::Mutex, AppHandle, Manager, Runtime, State, Url, WebviewWindow};
use tauri_plugin_updater::{Update, UpdaterBuilder, UpdaterExt};

const GITHUB_MANIFEST: &str = "https://github.com/haoyz629/dayweave/releases/latest/download/latest.json";

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum UpdateSource {
    Github,
    Gitee,
}

impl UpdateSource {
    fn accepts(self, url: &Url) -> bool {
        url.scheme() == "https"
            && url.username().is_empty()
            && url.password().is_none()
            && url.port().is_none()
            && url.host_str().is_some_and(|host| match self {
                Self::Github => host == "github.com" && url.path().starts_with("/haoyz629/dayweave/releases/"),
                Self::Gitee => host == "gitee.com" || host.ends_with(".gitee.com"),
            })
    }

    fn endpoint(self, gitee: Option<&str>) -> Option<Url> {
        let raw = match self {
            Self::Github => GITHUB_MANIFEST,
            Self::Gitee => gitee?,
        };
        Url::parse(raw).ok().filter(|url| self.accepts(url))
    }
}

struct PreparedUpdate {
    source: UpdateSource,
    update: Update,
    bytes: Vec<u8>,
}

#[derive(Default)]
pub(crate) struct AppUpdateState(Mutex<Option<PreparedUpdate>>);

#[derive(Serialize)]
pub(crate) struct AppUpdateInfo {
    version: String,
    sources: Vec<UpdateSource>,
}

fn gitee_endpoint(app: &AppHandle) -> Option<&str> {
    app.config().plugins.0.get("dayweaveUpdate")?.get("giteeEndpoint")?.as_str()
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
    let sources = if has_public_key(&app) {
        [UpdateSource::Github, UpdateSource::Gitee]
            .into_iter()
            .filter(|source| source.endpoint(gitee_endpoint(&app)).is_some())
            .collect()
    } else {
        Vec::new()
    };
    AppUpdateInfo { version: app.package_info().version.to_string(), sources }
}

pub(crate) fn updater_builder<R: Runtime>(app: &AppHandle<R>, endpoint: Url) -> tauri_plugin_updater::Result<UpdaterBuilder> {
    Ok(app.updater_builder()
        .endpoints(vec![endpoint])?
        .timeout(Duration::from_secs(15))
        .version_comparator(|current, release| release.version.pre.is_empty() && release.version > current))
}

async fn check(app: &AppHandle, source: UpdateSource) -> Result<Option<Update>, String> {
    if !has_public_key(app) {
        return Err("此安装包未启用应用内更新".into());
    }
    let endpoint = source.endpoint(gitee_endpoint(app)).ok_or("此更新源尚未配置")?;
    let updater = updater_builder(app, endpoint)
        .and_then(|builder| builder.configure_client(|client| client.https_only(true)).build())
        .map_err(|error| format!("更新配置无效：{error}"))?;
    let update = updater.check().await.map_err(|error| {
        eprintln!("{source:?} 更新检查失败：{error}");
        "无法读取此来源的更新清单，请检查网络或切换来源后重试".to_owned()
    })?;
    if let Some(update) = &update {
        if !source.accepts(&update.download_url) || update.signature.trim().is_empty() {
            return Err("更新清单的安装包地址或签名无效".into());
        }
    }
    Ok(update)
}

#[tauri::command]
pub(crate) async fn check_app_update(window: WebviewWindow, source: UpdateSource) -> Result<Option<String>, String> {
    main_only(&window)?;
    Ok(check(window.app_handle(), source).await?.map(|update| update.version))
}

#[tauri::command]
pub(crate) async fn download_app_update(
    window: WebviewWindow,
    state: State<'_, AppUpdateState>,
    source: UpdateSource,
    version: String,
) -> Result<(), String> {
    main_only(&window)?;
    let mut prepared = state.0.try_lock().map_err(|_| "更新正在处理中")?;
    *prepared = None;
    let mut update = check(window.app_handle(), source).await?
        .filter(|update| update.version == version)
        .ok_or("可用版本已变化，请重新检查更新")?;
    update.timeout = Some(Duration::from_secs(300));
    let bytes = update.download(|_, _| {}, || {}).await.map_err(|error| {
        eprintln!("{source:?} 更新下载或签名校验失败：{error}");
        "下载或签名校验失败，未运行安装程序。请重新检查更新".to_owned()
    })?;
    *prepared = Some(PreparedUpdate { source, update, bytes });
    Ok(())
}

#[tauri::command]
pub(crate) async fn install_app_update(
    window: WebviewWindow,
    state: State<'_, AppUpdateState>,
    source: UpdateSource,
    version: String,
) -> Result<(), String> {
    main_only(&window)?;
    let prepared = state.0.try_lock().map_err(|_| "更新正在处理中")?;
    let prepared = prepared.as_ref()
        .filter(|item| item.source == source && item.update.version == version)
        .ok_or("没有与此来源和版本匹配的已校验安装包，请重新下载")?;
    prepared.update.install(&prepared.bytes).map_err(|error| format!("无法启动安装程序：{error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sources_require_https_and_do_not_fall_back() {
        let gitee = "https://gitee.com/example/dayweave/raw/updates/latest.json";
        assert_eq!(UpdateSource::Github.endpoint(Some(gitee)).unwrap().as_str(), GITHUB_MANIFEST);
        assert_eq!(UpdateSource::Gitee.endpoint(Some(gitee)).unwrap().as_str(), gitee);
        for invalid in [None, Some(GITHUB_MANIFEST), Some("http://gitee.com/latest.json"), Some("https://gitee.com.evil.example/latest.json"), Some("https://username@gitee.com/latest.json")] {
            assert!(UpdateSource::Gitee.endpoint(invalid).is_none());
        }
        assert!(!UpdateSource::Github.accepts(&Url::parse("https://github.com/other/dayweave/releases/download/v1/setup.exe").unwrap()));
    }
}
