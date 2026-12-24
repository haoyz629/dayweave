use serde::Deserialize;
use serde_json::{json, Value};

use super::tools::{self, ToolCallError};
use super::McpBackend;

const SUPPORTED_PROTOCOL_VERSIONS: &[&str] = &["2025-06-18", "2025-03-26", "2024-11-05"];
const DEFAULT_PROTOCOL_VERSION: &str = "2025-03-26";

const SERVER_INSTRUCTIONS: &str = "Dayweave（今序）本地任务与笔记管理 MCP 服务。默认时区为 Asia/Shanghai (+08:00)。支持任务（pool 待办池 / flex 全天或跨日 / timeline 时间轴具体时段）、子任务排期、任务取消与重启、逾期任务与可用空档查询、重复事项规则与单次实例管理，以及 Markdown 笔记/便签与分组。建议先调用 get_workspace_context 获取当前日期、可用标签与笔记分组；任务与笔记删除均默认移入回收站（30 天可恢复）。";

pub enum RpcHttpOutcome {
    Accepted,
    Json(Value),
}

#[derive(Debug, Deserialize)]
struct JsonRpcRequest {
    jsonrpc: Option<String>,
    #[serde(default)]
    id: Option<Value>,
    method: Option<String>,
    #[serde(default)]
    params: Option<Value>,
}

fn jsonrpc_ok(id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result,
    })
}

fn jsonrpc_err(id: Value, code: i64, message: impl Into<String>) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message.into(),
        },
    })
}

pub fn handle_jsonrpc(raw_body: &[u8], backend: &McpBackend) -> RpcHttpOutcome {
    let parsed: Value = match serde_json::from_slice(raw_body) {
        Ok(value) => value,
        Err(error) => {
            return RpcHttpOutcome::Json(jsonrpc_err(
                Value::Null,
                -32700,
                format!("JSON 解析失败：{error}"),
            ));
        }
    };

    if !parsed.is_object() {
        return RpcHttpOutcome::Json(jsonrpc_err(
            Value::Null,
            -32600,
            "无效的 JSON-RPC 请求：请求体必须为单个 JSON 对象",
        ));
    }

    let req: JsonRpcRequest = match serde_json::from_value(parsed) {
        Ok(req) => req,
        Err(error) => {
            return RpcHttpOutcome::Json(jsonrpc_err(
                Value::Null,
                -32600,
                format!("无效的 JSON-RPC 请求结构：{error}"),
            ));
        }
    };

    let Some(version) = req.jsonrpc.as_deref() else {
        return RpcHttpOutcome::Json(jsonrpc_err(
            req.id.unwrap_or(Value::Null),
            -32600,
            "缺少 jsonrpc 版本字段",
        ));
    };
    if version != "2.0" {
        return RpcHttpOutcome::Json(jsonrpc_err(
            req.id.unwrap_or(Value::Null),
            -32600,
            format!("不支持的 jsonrpc 版本：{version}"),
        ));
    }

    let Some(method) = req.method.as_deref() else {
        return RpcHttpOutcome::Json(jsonrpc_err(
            req.id.unwrap_or(Value::Null),
            -32600,
            "缺少 method 字段",
        ));
    };

    // Notifications carry no id.
    let Some(id) = req.id else {
        return match method {
            "notifications/initialized" | "notifications/cancelled" => RpcHttpOutcome::Accepted,
            m if m.starts_with("notifications/") => RpcHttpOutcome::Accepted,
            _ => RpcHttpOutcome::Accepted,
        };
    };

    match method {
        "initialize" => {
            let requested = req
                .params
                .as_ref()
                .and_then(|p| p.get("protocolVersion"))
                .and_then(Value::as_str);
            let negotiated = requested
                .filter(|v| SUPPORTED_PROTOCOL_VERSIONS.contains(v))
                .unwrap_or(DEFAULT_PROTOCOL_VERSION);

            RpcHttpOutcome::Json(jsonrpc_ok(
                id,
                json!({
                    "protocolVersion": negotiated,
                    "capabilities": {
                        "tools": {
                            "listChanged": false
                        }
                    },
                    "serverInfo": {
                        "name": "dayweave",
                        "version": env!("CARGO_PKG_VERSION")
                    },
                    "instructions": SERVER_INSTRUCTIONS
                }),
            ))
        }
        "ping" => RpcHttpOutcome::Json(jsonrpc_ok(id, json!({}))),
        "tools/list" => RpcHttpOutcome::Json(jsonrpc_ok(
            id,
            json!({
                "tools": tools::list_tools()
            }),
        )),
        "tools/call" => {
            let Some(params) = req.params.as_ref().and_then(Value::as_object) else {
                return RpcHttpOutcome::Json(jsonrpc_err(id, -32602, "tools/call 缺少 params 对象"));
            };
            let Some(name) = params.get("name").and_then(Value::as_str) else {
                return RpcHttpOutcome::Json(jsonrpc_err(id, -32602, "tools/call 缺少工具名称 name"));
            };
            let arguments = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            if !arguments.is_object() {
                return RpcHttpOutcome::Json(jsonrpc_err(
                    id,
                    -32602,
                    "tools/call 的 arguments 必须为 JSON 对象",
                ));
            }
            if !tools::is_known_tool(name) {
                return RpcHttpOutcome::Json(jsonrpc_err(
                    id,
                    -32601,
                    format!("未知工具：{name}"),
                ));
            }

            match tools::call_tool(backend, name, arguments) {
                Ok(success) => RpcHttpOutcome::Json(jsonrpc_ok(
                    id,
                    json!({
                        "content": [
                            {
                                "type": "text",
                                "text": success.text
                            }
                        ],
                        "structuredContent": success.structured,
                        "isError": false
                    }),
                )),
                Err(ToolCallError::InvalidInput(msg) | ToolCallError::Business(msg)) => {
                    RpcHttpOutcome::Json(jsonrpc_ok(
                        id,
                        json!({
                            "content": [
                                {
                                    "type": "text",
                                    "text": msg
                                }
                            ],
                            "isError": true
                        }),
                    ))
                }
                Err(ToolCallError::Internal(msg)) => {
                    RpcHttpOutcome::Json(jsonrpc_err(id, -32603, msg))
                }
            }
        }
        _ => RpcHttpOutcome::Json(jsonrpc_err(
            id,
            -32601,
            format!("不支持的方法：{method}"),
        )),
    }
}
