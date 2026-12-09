use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::database::Database;
use crate::error::AppResult;

pub const KEY_MCP_ENABLED: &str = "mcp.enabled";
pub const KEY_MCP_PORT: &str = "mcp.port";
pub const KEY_MCP_TOKEN: &str = "mcp.token";

pub const DEFAULT_MCP_PORT: u16 = 38471;
pub const MIN_MCP_PORT: u16 = 1024;
pub const MAX_MCP_PORT: u16 = 65535;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpConfig {
    pub enabled: bool,
    pub port: u16,
    pub token: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct McpStatusDto {
    pub enabled: bool,
    pub running: bool,
    pub port: u16,
    pub endpoint_url: String,
    pub token: String,
    pub last_error: Option<String>,
}

pub fn endpoint_url(port: u16) -> String {
    format!("http://127.0.0.1:{port}/mcp")
}

pub fn validate_port(port: u16) -> Result<u16, String> {
    if (MIN_MCP_PORT..=MAX_MCP_PORT).contains(&port) {
        Ok(port)
    } else {
        Err(format!("端口必须在 {MIN_MCP_PORT} 至 {MAX_MCP_PORT} 之间"))
    }
}

pub fn generate_token() -> String {
    format!("dw_{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn load_config(db: &Database) -> McpConfig {
    let enabled = db
        .get_ui_setting(KEY_MCP_ENABLED)
        .ok()
        .flatten()
        .is_some_and(|v| v == "true");
    let port = db
        .get_ui_setting(KEY_MCP_PORT)
        .ok()
        .flatten()
        .and_then(|v| v.trim().parse::<u16>().ok())
        .filter(|&p| (MIN_MCP_PORT..=MAX_MCP_PORT).contains(&p))
        .unwrap_or(DEFAULT_MCP_PORT);
    let token = db
        .get_ui_setting(KEY_MCP_TOKEN)
        .ok()
        .flatten()
        .map(|v| v.trim().to_string())
        .unwrap_or_default();
    McpConfig {
        enabled,
        port,
        token,
    }
}

pub fn ensure_token(db: &mut Database) -> AppResult<String> {
    let existing = db
        .get_ui_setting(KEY_MCP_TOKEN)?
        .map(|v| v.trim().to_string())
        .unwrap_or_default();
    if !existing.is_empty() {
        return Ok(existing);
    }
    let fresh = generate_token();
    db.set_ui_setting(KEY_MCP_TOKEN, &fresh)?;
    Ok(fresh)
}

pub fn save_enabled(db: &mut Database, enabled: bool) -> AppResult<()> {
    db.set_ui_setting(KEY_MCP_ENABLED, if enabled { "true" } else { "false" })
}

pub fn save_port(db: &mut Database, port: u16) -> AppResult<()> {
    db.set_ui_setting(KEY_MCP_PORT, &port.to_string())
}

pub fn save_token(db: &mut Database, token: &str) -> AppResult<()> {
    db.set_ui_setting(KEY_MCP_TOKEN, token)
}
