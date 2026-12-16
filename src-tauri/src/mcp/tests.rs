use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc, Mutex, RwLock,
};

use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::database::{Database, RecurringRuleInput};

use super::config::{constant_time_eq, generate_token, validate_port};
use super::http_server::{start_server, MAX_BODY_BYTES};
use super::McpBackend;

fn test_backend() -> (McpBackend, Arc<AtomicUsize>) {
    let db = Arc::new(Mutex::new(Database::in_memory().expect("in-memory db")));
    let emits = Arc::new(AtomicUsize::new(0));
    let emits_clone = emits.clone();
    let backend = McpBackend::new(
        db,
        Arc::new(move || {
            emits_clone.fetch_add(1, Ordering::SeqCst);
        }),
    );
    (backend, emits)
}

async fn send_raw_http(addr: std::net::SocketAddr, raw_request: &[u8]) -> (u16, String, String) {
    let mut stream = TcpStream::connect(addr).await.expect("connect to mcp server");
    stream.write_all(raw_request).await.expect("write request");
    stream.flush().await.expect("flush request");
    let mut buf = Vec::new();
    stream.read_to_end(&mut buf).await.expect("read response");
    let text = String::from_utf8_lossy(&buf).to_string();
    let (head, body) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
    let status_line = head.lines().next().unwrap_or("");
    let status: u16 = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    (status, head.to_string(), body.to_string())
}

async fn post_rpc(
    addr: std::net::SocketAddr,
    token: &str,
    payload: &Value,
) -> (u16, Value) {
    let body = serde_json::to_string(payload).expect("serialize payload");
    let raw = format!(
        "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        addr.port(),
        body.len(),
        body
    );
    let (status, _head, resp_body) = send_raw_http(addr, raw.as_bytes()).await;
    let parsed = if resp_body.trim().is_empty() {
        Value::Null
    } else {
        serde_json::from_str(&resp_body).unwrap_or(Value::String(resp_body))
    };
    (status, parsed)
}

#[test]
fn token_generation_and_validation_helpers() {
    let t1 = generate_token();
    let t2 = generate_token();
    assert!(t1.starts_with("dw_"));
    assert_eq!(t1.len(), 3 + 64);
    assert_ne!(t1, t2);
    assert!(constant_time_eq(t1.as_bytes(), t1.as_bytes()));
    assert!(!constant_time_eq(t1.as_bytes(), t2.as_bytes()));
    assert!(!constant_time_eq(b"short", b"longer"));

    assert!(validate_port(1023).is_err());
    assert_eq!(validate_port(1024).unwrap(), 1024);
    assert_eq!(validate_port(38471).unwrap(), 38471);
    assert_eq!(validate_port(65535).unwrap(), 65535);
}

#[test]
fn http_security_guards_and_protocol_handshake() {
    let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
    rt.block_on(async {
        let (backend, _emits) = test_backend();
        let token_str = generate_token();
        let token = Arc::new(RwLock::new(token_str.clone()));
        let (addr, handle) = start_server(0, token.clone(), backend)
            .await
            .expect("start server");

        // 1. Missing Authorization -> 401
        let raw_no_auth = format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}",
            addr.port()
        );
        let (status, head, _) = send_raw_http(addr, raw_no_auth.as_bytes()).await;
        assert_eq!(status, 401);
        assert!(head.to_ascii_lowercase().contains("www-authenticate: bearer"));

        // 2. Wrong Bearer token -> 401
        let (status, _) = post_rpc(
            addr,
            "dw_wrong_token",
            &json!({"jsonrpc": "2.0", "id": 1, "method": "ping"}),
        )
        .await;
        assert_eq!(status, 401);

        // 3. Invalid Host -> 403 (DNS rebinding guard)
        let raw_bad_host = format!(
            "POST /mcp HTTP/1.1\r\nHost: evil.example:{}\r\nAuthorization: Bearer {token_str}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}",
            addr.port()
        );
        let (status, _, _) = send_raw_http(addr, raw_bad_host.as_bytes()).await;
        assert_eq!(status, 403);

        // 4. Browser Origin header -> 403 (CSRF guard)
        let raw_origin = format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nOrigin: https://evil.example\r\nAuthorization: Bearer {token_str}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}",
            addr.port()
        );
        let (status, _, _) = send_raw_http(addr, raw_origin.as_bytes()).await;
        assert_eq!(status, 403);

        // 5. GET /mcp -> 405
        let raw_get = format!(
            "GET /mcp HTTP/1.1\r\nHost: localhost:{}\r\nAuthorization: Bearer {token_str}\r\nConnection: close\r\n\r\n",
            addr.port()
        );
        let (status, _, _) = send_raw_http(addr, raw_get.as_bytes()).await;
        assert_eq!(status, 405);

        // 6. DELETE /mcp -> 204
        let raw_delete = format!(
            "DELETE /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {token_str}\r\nConnection: close\r\n\r\n",
            addr.port()
        );
        let (status, _, _) = send_raw_http(addr, raw_delete.as_bytes()).await;
        assert_eq!(status, 204);

        // 7. Oversized body (> 1 MiB) -> 413
        let big = "a".repeat(MAX_BODY_BYTES + 128);
        let raw_big = format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {token_str}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            addr.port(),
            big.len(),
            big
        );
        let (status, _, _) = send_raw_http(addr, raw_big.as_bytes()).await;
        assert_eq!(status, 413);

        // 8. MCP initialize + notifications/initialized + tools/list
        let (status, resp) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-03-26",
                    "capabilities": {},
                    "clientInfo": { "name": "test-client", "version": "1.0" }
                }
            }),
        )
        .await;
        assert_eq!(status, 200);
        assert_eq!(resp["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(resp["result"]["serverInfo"]["name"], "dayweave");

        let (status, _) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "method": "notifications/initialized"
            }),
        )
        .await;
        assert_eq!(status, 202);

        let (status, resp) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/list"
            }),
        )
        .await;
        assert_eq!(status, 200);
        let tools = resp["result"]["tools"].as_array().expect("tools array");
        assert_eq!(tools.len(), 16);
        assert!(tools.iter().any(|t| t["name"] == "postpone_recurring_occurrence"));

        // 9. Token rotation invalidates old token immediately
        let next_token = generate_token();
        *token.write().unwrap() = next_token.clone();
        let (status, _) = post_rpc(
            addr,
            &token_str,
            &json!({"jsonrpc": "2.0", "id": 3, "method": "ping"}),
        )
        .await;
        assert_eq!(status, 401);
        let (status, resp) = post_rpc(
            addr,
            &next_token,
            &json!({"jsonrpc": "2.0", "id": 4, "method": "ping"}),
        )
        .await;
        assert_eq!(status, 200);
        assert!(resp["result"].is_object());

        // 10. Shutdown releases port immediately
        handle.stop().await;
        let rebound = tokio::net::TcpListener::bind(addr).await;
        assert!(rebound.is_ok(), "port should be released after stop");
    });
}

#[test]
fn end_to_end_task_crud_batch_subtasks_recurring_and_tags() {
    let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
    rt.block_on(async {
        let (backend, emits) = test_backend();
        // Seed one recurring rule for occurrence queries and check-offs
        let (rule_id, weekly_rule_id) = backend
            .with_db_mut(|db| {
                let rule = db.create_recurring_rule(RecurringRuleInput {
                    title: "每日站会".into(),
                    note: "同步进度".into(),
                    tag_id: "work".into(),
                    priority: "P2".into(),
                    frequency: "daily".into(),
                    interval: 1,
                    weekdays: vec![],
                    month_day: None,
                    mode: "timeline".into(),
                    start_min: Some(9 * 60 + 30),
                    duration: 30,
                    starts_on: "2026-12-01".into(),
                    ends_on: None,
                    active: true,
                    subtasks: vec![],
                })?;
                let weekly = db.create_recurring_rule(RecurringRuleInput {
                    title: "每周复盘".into(),
                    note: "核对目标".into(),
                    tag_id: String::new(),
                    priority: "P1".into(),
                    frequency: "weekly".into(),
                    interval: 1,
                    weekdays: vec![4], // Thursday 2026-12-10
                    month_day: None,
                    mode: "timeline".into(),
                    start_min: Some(15 * 60),
                    duration: 60,
                    starts_on: "2026-12-01".into(),
                    ends_on: None,
                    active: true,
                    subtasks: vec![],
                })?;
                Ok((rule.id, weekly.id))
            })
            .expect("seed rules");

        let token_str = generate_token();
        let token = Arc::new(RwLock::new(token_str.clone()));
        let (addr, handle) = start_server(0, token, backend).await.expect("start server");

        // 1. Context & create_tag
        let (_, ctx) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/call",
                "params": { "name": "get_workspace_context", "arguments": {} }
            }),
        )
        .await;
        assert_eq!(ctx["result"]["isError"], false);
        assert_eq!(ctx["result"]["structuredContent"]["tags"].as_array().unwrap().len(), 5);

        let (_, tag_res) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 11,
                "method": "tools/call",
                "params": { "name": "create_tag", "arguments": { "name": "副业", "color": "emerald" } }
            }),
        )
        .await;
        assert_eq!(tag_res["result"]["isError"], false);
        let new_tag_id = tag_res["result"]["structuredContent"]["tag"]["id"]
            .as_str()
            .unwrap()
            .to_string();

        // 2. batch_create_tasks (atomic rollback on invalid item)
        let (_, bad_batch) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 12,
                "method": "tools/call",
                "params": {
                    "name": "batch_create_tasks",
                    "arguments": {
                        "atomic": true,
                        "tasks": [
                            { "title": "有效任务A", "date": "2026-12-09", "startTime": "10:00", "duration": 60, "tag": "副业" },
                            { "title": "跨午夜无效任务", "date": "2026-12-09", "startTime": "23:30", "duration": 60 }
                        ]
                    }
                }
            }),
        )
        .await;
        assert_eq!(bad_batch["result"]["isError"], true);

        let (_, check_empty) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 13,
                "method": "tools/call",
                "params": { "name": "list_tasks", "arguments": { "date": "2026-12-09", "includeRecurring": false } }
            }),
        )
        .await;
        assert_eq!(check_empty["result"]["structuredContent"]["totalTasks"], 0);

        // 3. batch_create_tasks (atomic success: timeline + flex with subtasks + pool)
        let emits_before = emits.load(Ordering::SeqCst);
        let (_, ok_batch) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 14,
                "method": "tools/call",
                "params": {
                    "name": "batch_create_tasks",
                    "arguments": {
                        "tasks": [
                            { "title": "写接口文档", "date": "2026-12-09", "startTime": "14:30", "duration": 90, "tag": "副业", "priority": "P1", "note": "保留原备注" },
                            { "title": "季度总结", "dateStart": "2026-12-09", "dateEnd": "2026-12-11", "tag": "工作", "subtasks": ["收集数据", "撰写PPT"] },
                            { "title": "整理灵感清单" }
                        ]
                    }
                }
            }),
        )
        .await;
        assert_eq!(ok_batch["result"]["isError"], false);
        assert_eq!(ok_batch["result"]["structuredContent"]["createdCount"], 3);
        // Batch emits exactly one workspace-updated event.
        assert_eq!(emits.load(Ordering::SeqCst), emits_before + 1);

        let items = ok_batch["result"]["structuredContent"]["items"].as_array().unwrap();
        let timeline_id = items[0]["task"]["id"].as_str().unwrap().to_string();
        assert_eq!(items[0]["task"]["mode"], "timeline");
        assert_eq!(items[0]["task"]["startMin"], 870);
        assert_eq!(items[0]["task"]["startTime"], "14:30");
        assert_eq!(items[0]["task"]["endTime"], "16:00");
        assert_eq!(items[0]["task"]["tagId"], new_tag_id);
        assert_eq!(items[0]["task"]["tagName"], "副业");

        let flex_id = items[1]["task"]["id"].as_str().unwrap().to_string();
        let sub_id = items[1]["task"]["subtasks"][0]["id"].as_str().unwrap().to_string();
        assert_eq!(items[1]["task"]["mode"], "flex");

        let pool_id = items[2]["task"]["id"].as_str().unwrap().to_string();
        assert_eq!(items[2]["task"]["mode"], "pool");

        // 4. Schedule subtask & toggle subtask done
        let (_, sched_res) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 15,
                "method": "tools/call",
                "params": {
                    "name": "set_subtask_schedule",
                    "arguments": {
                        "taskId": flex_id,
                        "subtaskId": sub_id,
                        "schedule": { "date": "2026-12-10", "startTime": "11:00", "duration": 45 }
                    }
                }
            }),
        )
        .await;
        assert_eq!(sched_res["result"]["isError"], false);
        assert_eq!(
            sched_res["result"]["structuredContent"]["task"]["subtasks"][0]["schedule"]["startTime"],
            "11:00"
        );

        let (_, sub_done_res) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 16,
                "method": "tools/call",
                "params": {
                    "name": "set_subtask_done",
                    "arguments": { "taskId": flex_id, "subtaskId": sub_id, "done": true }
                }
            }),
        )
        .await;
        assert_eq!(sub_done_res["result"]["isError"], false);
        let sub_completed_at = sub_done_res["result"]["structuredContent"]["task"]["subtasks"][0]
            ["completedAt"]
            .as_str()
            .expect("completedAt recorded")
            .to_string();

        // 5. Patch update preserves untouched fields AND subtask completedAt/schedule!
        let (_, patch_res) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 17,
                "method": "tools/call",
                "params": {
                    "name": "batch_update_tasks",
                    "arguments": {
                        "updates": [
                            { "taskId": timeline_id, "done": true },
                            { "taskId": flex_id, "note": "仅补充备注" }
                        ]
                    }
                }
            }),
        )
        .await;
        assert_eq!(patch_res["result"]["isError"], false);
        let updated_items = patch_res["result"]["structuredContent"]["items"].as_array().unwrap();
        assert_eq!(updated_items[0]["task"]["done"], true);
        assert_eq!(updated_items[0]["task"]["note"], "保留原备注");
        assert_eq!(updated_items[0]["task"]["startTime"], "14:30");
        assert_eq!(updated_items[1]["task"]["note"], "仅补充备注");
        assert_eq!(
            updated_items[1]["task"]["subtasks"][0]["completedAt"],
            sub_completed_at
        );
        assert_eq!(
            updated_items[1]["task"]["subtasks"][0]["schedule"]["startTime"],
            "11:00"
        );

        // 6. list_tasks with date & recurring occurrence + mark recurring occurrence done
        let (_, list_day) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 18,
                "method": "tools/call",
                "params": { "name": "list_tasks", "arguments": { "date": "2026-12-09" } }
            }),
        )
        .await;
        assert_eq!(list_day["result"]["isError"], false);
        assert_eq!(list_day["result"]["structuredContent"]["totalTasks"], 2); // timeline + flex (pool hidden by default on date query)
        assert_eq!(
            list_day["result"]["structuredContent"]["recurringOccurrences"]
                .as_array()
                .unwrap()
                .len(),
            1
        );

        let (_, occ_done) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 19,
                "method": "tools/call",
                "params": {
                    "name": "set_recurring_occurrence_state",
                    "arguments": { "ruleId": rule_id, "occurrenceDate": "2026-12-09", "done": true }
                }
            }),
        )
        .await;
        assert_eq!(occ_done["result"]["isError"], false);
        assert_eq!(occ_done["result"]["structuredContent"]["occurrence"]["done"], true);

        // 6b. Postpone recurring occurrence: daily rule is lightweight-blocked on next day; weekly rule postpones cleanly
        let (_, blocked_postpone) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 191,
                "method": "tools/call",
                "params": {
                    "name": "postpone_recurring_occurrence",
                    "arguments": { "ruleId": rule_id, "occurrenceDate": "2026-12-10" }
                }
            }),
        )
        .await;
        assert_eq!(blocked_postpone["result"]["isError"], false);
        assert_eq!(blocked_postpone["result"]["structuredContent"]["status"], "blocked_duplicate");
        assert_eq!(blocked_postpone["result"]["structuredContent"]["targetDate"], "2026-12-11");
        assert!(blocked_postpone["result"]["structuredContent"]["createdTask"].is_null());

        let (_, postponed_res) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 192,
                "method": "tools/call",
                "params": {
                    "name": "postpone_recurring_occurrence",
                    "arguments": { "ruleId": weekly_rule_id, "occurrenceDate": "2026-12-10" }
                }
            }),
        )
        .await;
        assert_eq!(postponed_res["result"]["isError"], false);
        assert_eq!(postponed_res["result"]["structuredContent"]["status"], "postponed");
        assert_eq!(postponed_res["result"]["structuredContent"]["targetDate"], "2026-12-11");
        assert_eq!(postponed_res["result"]["structuredContent"]["occurrence"]["skipped"], true);
        assert_eq!(postponed_res["result"]["structuredContent"]["createdTask"]["date"], "2026-12-11");
        assert_eq!(postponed_res["result"]["structuredContent"]["createdTask"]["startTime"], "15:00");
        assert_eq!(postponed_res["result"]["structuredContent"]["createdTask"]["duration"], 60);

        // 7. Soft delete + restore
        let (_, del_res) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 20,
                "method": "tools/call",
                "params": { "name": "delete_task", "arguments": { "taskId": pool_id } }
            }),
        )
        .await;
        assert_eq!(del_res["result"]["isError"], false);
        assert_eq!(del_res["result"]["structuredContent"]["recoverable"], true);

        let (_, restore_res) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 21,
                "method": "tools/call",
                "params": { "name": "restore_task", "arguments": { "taskId": pool_id } }
            }),
        )
        .await;
        assert_eq!(restore_res["result"]["isError"], false);
        assert_eq!(restore_res["result"]["structuredContent"]["restored"], true);

        handle.stop().await;
    });
}

#[test]
fn runtime_lifecycle_port_conflict_and_edge_cases() {
    let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
    rt.block_on(async {
        let (backend, _emits) = test_backend();
        let runtime = super::McpRuntime::new();

        // Default config from DB is disabled.
        let initial = runtime.initialize_from_db(backend.clone()).await;
        assert!(!initial.enabled);
        assert!(!initial.running);
        assert_eq!(initial.port, super::config::DEFAULT_MCP_PORT);

        // Bind a busy port to simulate port conflict.
        let occupied = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .expect("bind occupied port");
        let busy_port = occupied.local_addr().unwrap().port();

        // Pick a free port first via ephemeral bind + drop.
        let free_port = {
            let probe = tokio::net::TcpListener::bind(("127.0.0.1", 0))
                .await
                .expect("probe free port");
            probe.local_addr().unwrap().port()
        };

        let status = runtime
            .set_port(backend.clone(), free_port)
            .await
            .expect("save port while disabled");
        assert!(!status.running);
        assert_eq!(status.port, free_port);

        let started = runtime
            .set_enabled(backend.clone(), true)
            .await
            .expect("enable mcp");
        assert!(started.enabled);
        assert!(started.running);
        assert!(started.token.starts_with("dw_"));
        assert!(started.last_error.is_none());

        let addr: std::net::SocketAddr = format!("127.0.0.1:{free_port}").parse().unwrap();

        // Non-atomic batch_create_tasks returns per-item errors while committing valid ones.
        let (_, partial) = post_rpc(
            addr,
            &started.token,
            &json!({
                "jsonrpc": "2.0",
                "id": 100,
                "method": "tools/call",
                "params": {
                    "name": "batch_create_tasks",
                    "arguments": {
                        "atomic": false,
                        "tasks": [
                            { "title": "上午评审", "date": "2026-12-09", "startTime": "09:00", "duration": 60 },
                            { "title": "坏标签任务", "date": "2026-12-09", "startTime": "10:00", "duration": 30, "tag": "不存在的标签" },
                            { "title": "下午编码", "date": "2026-12-09", "startTime": "15:00", "duration": 120 }
                        ]
                    }
                }
            }),
        )
        .await;
        assert_eq!(partial["result"]["isError"], false);
        assert_eq!(partial["result"]["structuredContent"]["createdCount"], 2);
        assert_eq!(partial["result"]["structuredContent"]["failedCount"], 1);

        // Time window filtering returns only overlapping timeline task.
        let (_, afternoon) = post_rpc(
            addr,
            &started.token,
            &json!({
                "jsonrpc": "2.0",
                "id": 101,
                "method": "tools/call",
                "params": {
                    "name": "list_tasks",
                    "arguments": {
                        "date": "2026-12-09",
                        "timeFrom": "14:00",
                        "timeTo": "18:00"
                    }
                }
            }),
        )
        .await;
        assert_eq!(afternoon["result"]["structuredContent"]["totalTasks"], 1);
        assert_eq!(
            afternoon["result"]["structuredContent"]["tasks"][0]["title"],
            "下午编码"
        );

        // Switching to occupied port reports clear error and stops cleanly.
        let conflict = runtime
            .set_port(backend.clone(), busy_port)
            .await
            .expect("conflict returns status");
        assert!(conflict.enabled);
        assert!(!conflict.running);
        assert!(conflict
            .last_error
            .as_deref()
            .is_some_and(|e| e.contains("已被占用")));

        drop(occupied);

        // Retrying same port now succeeds.
        let recovered = runtime
            .set_port(backend.clone(), busy_port)
            .await
            .expect("rebind after port freed");
        assert!(recovered.running);
        assert!(recovered.last_error.is_none());

        // Regenerate token rotates immediately in DB + runtime.
        let rotated = runtime
            .regenerate_token(backend.clone())
            .await
            .expect("rotate token");
        assert_ne!(rotated.token, started.token);

        let busy_addr: std::net::SocketAddr = format!("127.0.0.1:{busy_port}").parse().unwrap();
        let (old_status, _) = post_rpc(
            busy_addr,
            &started.token,
            &json!({ "jsonrpc": "2.0", "id": 102, "method": "ping" }),
        )
        .await;
        assert_eq!(old_status, 401);
        let (new_status, _) = post_rpc(
            busy_addr,
            &rotated.token,
            &json!({ "jsonrpc": "2.0", "id": 103, "method": "ping" }),
        )
        .await;
        assert_eq!(new_status, 200);

        // Disable stops server and releases port.
        let stopped = runtime
            .set_enabled(backend, false)
            .await
            .expect("disable mcp");
        assert!(!stopped.enabled);
        assert!(!stopped.running);
        assert!(tokio::net::TcpListener::bind(busy_addr).await.is_ok());
    });
}
