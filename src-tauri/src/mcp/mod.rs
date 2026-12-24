pub mod config;
pub mod http_server;
pub mod protocol;
pub mod tools;
mod tools_notes;
mod tools_recurring;
mod tools_schedule;

#[cfg(test)]
mod tests;

use std::sync::{Arc, Mutex, RwLock};

use tauri::{AppHandle, Emitter, Manager};

use crate::database::Database;
use crate::AppState;

use self::config::{
    endpoint_url, ensure_token, generate_token, load_config, save_enabled, save_port, save_token,
    validate_port, McpStatusDto, DEFAULT_MCP_PORT,
};
use self::http_server::{start_server, ServerHandle};
use self::tools::ToolCallError;

#[derive(Clone)]
pub struct McpBackend {
    database: Arc<Mutex<Database>>,
    on_workspace_updated: Arc<dyn Fn() + Send + Sync>,
    is_task_actively_bound: Arc<dyn Fn(&str) -> bool + Send + Sync>,
}

impl McpBackend {
    pub fn new(database: Arc<Mutex<Database>>, on_workspace_updated: Arc<dyn Fn() + Send + Sync>) -> Self {
        Self {
            database,
            on_workspace_updated,
            is_task_actively_bound: Arc::new(|_| false),
        }
    }

    pub fn with_pomodoro_guard(
        mut self,
        is_task_actively_bound: Arc<dyn Fn(&str) -> bool + Send + Sync>,
    ) -> Self {
        self.is_task_actively_bound = is_task_actively_bound;
        self
    }

    pub fn from_app(app: &AppHandle) -> Result<Self, String> {
        let state = app
            .try_state::<AppState>()
            .ok_or_else(|| "应用数据库状态尚未就绪".to_string())?;
        let database = state.database.clone();
        let app_for_emit = app.clone();
        let app_for_pomo = app.clone();
        Ok(Self::new(
            database,
            Arc::new(move || {
                let _ = app_for_emit.emit("workspace-updated", ());
            }),
        )
        .with_pomodoro_guard(Arc::new(move |task_id| {
            app_for_pomo
                .try_state::<crate::pomodoro::PomodoroRuntime>()
                .is_some_and(|pomo| pomo.is_task_actively_bound(task_id))
        })))
    }

    pub fn with_db<T>(
        &self,
        op: impl FnOnce(&Database) -> Result<T, ToolCallError>,
    ) -> Result<T, ToolCallError> {
        let guard = self
            .database
            .lock()
            .map_err(|_| ToolCallError::Internal("数据库锁不可用，请重试".into()))?;
        op(&guard)
    }

    pub fn with_db_mut<T>(
        &self,
        op: impl FnOnce(&mut Database) -> Result<T, ToolCallError>,
    ) -> Result<T, ToolCallError> {
        let mut guard = self
            .database
            .lock()
            .map_err(|_| ToolCallError::Internal("数据库锁不可用，请重试".into()))?;
        op(&mut guard)
    }

    pub fn emit_workspace_updated(&self) {
        (self.on_workspace_updated)();
    }

    pub fn is_task_actively_bound(&self, task_id: &str) -> bool {
        (self.is_task_actively_bound)(task_id)
    }
}

struct RuntimeInner {
    enabled: bool,
    port: u16,
    last_error: Option<String>,
    handle: Option<ServerHandle>,
}

pub struct McpRuntime {
    inner: tokio::sync::Mutex<RuntimeInner>,
    token: Arc<RwLock<String>>,
}

impl McpRuntime {
    pub fn new() -> Self {
        Self {
            inner: tokio::sync::Mutex::new(RuntimeInner {
                enabled: false,
                port: DEFAULT_MCP_PORT,
                last_error: None,
                handle: None,
            }),
            token: Arc::new(RwLock::new(String::new())),
        }
    }

    fn set_runtime_token(&self, value: &str) {
        if let Ok(mut guard) = self.token.write() {
            *guard = value.to_string();
        }
    }

    fn read_runtime_token(&self) -> String {
        self.token
            .read()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    fn build_status(&self, inner: &RuntimeInner) -> McpStatusDto {
        McpStatusDto {
            enabled: inner.enabled,
            running: inner.handle.is_some(),
            port: inner.port,
            endpoint_url: endpoint_url(inner.port),
            token: self.read_runtime_token(),
            last_error: inner.last_error.clone(),
        }
    }

    pub async fn initialize_from_db(&self, backend: McpBackend) -> McpStatusDto {
        let cfg = {
            let mut db = match backend.database.lock() {
                Ok(guard) => guard,
                Err(_) => {
                    let mut inner = self.inner.lock().await;
                    inner.last_error = Some("数据库锁不可用，无法初始化本地 MCP 服务".into());
                    return self.build_status(&inner);
                }
            };
            let mut cfg = load_config(&db);
            if cfg.enabled && cfg.token.is_empty() {
                if let Ok(generated) = ensure_token(&mut db) {
                    cfg.token = generated;
                }
            }
            cfg
        };

        self.set_runtime_token(&cfg.token);

        let mut inner = self.inner.lock().await;
        inner.enabled = cfg.enabled;
        inner.port = cfg.port;
        inner.last_error = None;

        if cfg.enabled {
            if let Some(prev) = inner.handle.take() {
                prev.stop().await;
            }
            match start_server(cfg.port, self.token.clone(), backend).await {
                Ok((_addr, handle)) => {
                    inner.handle = Some(handle);
                    inner.last_error = None;
                }
                Err(error) => {
                    inner.handle = None;
                    inner.last_error = Some(error);
                }
            }
        }
        self.build_status(&inner)
    }

    pub async fn status(&self) -> McpStatusDto {
        let inner = self.inner.lock().await;
        self.build_status(&inner)
    }

    pub async fn set_enabled(&self, backend: McpBackend, enabled: bool) -> Result<McpStatusDto, String> {
        let (port, token) = {
            let mut db = backend
                .database
                .lock()
                .map_err(|_| "数据库锁不可用，请重试".to_string())?;
            save_enabled(&mut db, enabled).map_err(|e| e.to_string())?;
            let token = if enabled {
                ensure_token(&mut db).map_err(|e| e.to_string())?
            } else {
                load_config(&db).token
            };
            let port = load_config(&db).port;
            (port, token)
        };

        self.set_runtime_token(&token);

        let mut inner = self.inner.lock().await;
        if enabled && inner.handle.is_some() && inner.port == port && inner.last_error.is_none() {
            return Ok(self.build_status(&inner));
        }
        inner.enabled = enabled;
        inner.port = port;

        if let Some(prev) = inner.handle.take() {
            prev.stop().await;
        }

        if enabled {
            match start_server(port, self.token.clone(), backend).await {
                Ok((_addr, handle)) => {
                    inner.handle = Some(handle);
                    inner.last_error = None;
                }
                Err(error) => {
                    inner.handle = None;
                    inner.last_error = Some(error);
                }
            }
        } else {
            inner.last_error = None;
        }

        Ok(self.build_status(&inner))
    }

    pub async fn set_port(&self, backend: McpBackend, port: u16) -> Result<McpStatusDto, String> {
        let port = validate_port(port)?;
        let (enabled, token) = {
            let mut db = backend
                .database
                .lock()
                .map_err(|_| "数据库锁不可用，请重试".to_string())?;
            save_port(&mut db, port).map_err(|e| e.to_string())?;
            let cfg = load_config(&db);
            let token = if cfg.enabled {
                ensure_token(&mut db).map_err(|e| e.to_string())?
            } else {
                cfg.token
            };
            (cfg.enabled, token)
        };

        self.set_runtime_token(&token);

        let mut inner = self.inner.lock().await;
        if enabled && inner.handle.is_some() && inner.port == port && inner.last_error.is_none() {
            return Ok(self.build_status(&inner));
        }
        inner.enabled = enabled;
        inner.port = port;

        if let Some(prev) = inner.handle.take() {
            prev.stop().await;
        }

        if enabled {
            match start_server(port, self.token.clone(), backend).await {
                Ok((_addr, handle)) => {
                    inner.handle = Some(handle);
                    inner.last_error = None;
                }
                Err(error) => {
                    inner.handle = None;
                    inner.last_error = Some(error);
                }
            }
        } else {
            inner.last_error = None;
        }

        Ok(self.build_status(&inner))
    }

    pub async fn regenerate_token(&self, backend: McpBackend) -> Result<McpStatusDto, String> {
        let fresh = generate_token();
        {
            let mut db = backend
                .database
                .lock()
                .map_err(|_| "数据库锁不可用，请重试".to_string())?;
            save_token(&mut db, &fresh).map_err(|e| e.to_string())?;
        }
        self.set_runtime_token(&fresh);
        let inner = self.inner.lock().await;
        Ok(self.build_status(&inner))
    }

    pub async fn shutdown(&self) {
        let mut inner = self.inner.lock().await;
        if let Some(prev) = inner.handle.take() {
            prev.stop().await;
        }
    }
}
