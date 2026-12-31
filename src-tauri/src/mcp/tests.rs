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
        assert_eq!(tools.len(), 38);
        let mut seen_names = std::collections::HashSet::new();
        for tool in tools {
            let name = tool["name"].as_str().expect("tool name");
            assert!(seen_names.insert(name.to_string()), "duplicate tool {name}");
            assert!(super::tools::is_known_tool(name), "unregistered tool {name}");
            assert!(tool["inputSchema"].is_object(), "schema object for {name}");
            assert!(tool["annotations"].is_object(), "annotations for {name}");
        }
        assert!(seen_names.contains("postpone_recurring_occurrence"));
        assert!(seen_names.contains("create_note"));
        assert!(seen_names.contains("append_note"));
        assert!(seen_names.contains("create_recurring_rule"));
        assert!(seen_names.contains("reschedule_recurring_occurrence"));
        assert!(seen_names.contains("cancel_task"));
        assert!(seen_names.contains("find_free_slots"));
        let list_tasks_tool = tools
            .iter()
            .find(|t| t["name"] == "list_tasks")
            .expect("list_tasks schema");
        assert!(
            list_tasks_tool["inputSchema"]["properties"]["includeCancelled"].is_object(),
            "list_tasks schema must expose includeCancelled"
        );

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
        assert_eq!(occ_done["result"]["structuredContent"]["occurrence"]["noteOverridden"], false);

        // 6a. Override single-occurrence note and restore rule default via null
        let (_, occ_note_set) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 190,
                "method": "tools/call",
                "params": {
                    "name": "set_recurring_occurrence_state",
                    "arguments": { "ruleId": rule_id, "occurrenceDate": "2026-12-10", "overrideNote": "今天同步发布计划" }
                }
            }),
        )
        .await;
        assert_eq!(occ_note_set["result"]["isError"], false);
        assert_eq!(occ_note_set["result"]["structuredContent"]["occurrence"]["note"], "今天同步发布计划");
        assert_eq!(occ_note_set["result"]["structuredContent"]["occurrence"]["noteOverridden"], true);

        let (_, occ_note_reset) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 1901,
                "method": "tools/call",
                "params": {
                    "name": "set_recurring_occurrence_state",
                    "arguments": { "ruleId": rule_id, "occurrenceDate": "2026-12-10", "overrideNote": null }
                }
            }),
        )
        .await;
        assert_eq!(occ_note_reset["result"]["isError"], false);
        assert_eq!(occ_note_reset["result"]["structuredContent"]["occurrence"]["noteOverridden"], false);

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

#[test]
fn end_to_end_notes_and_note_groups_lifecycle() {
    let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
    rt.block_on(async {
        let (backend, emits) = test_backend();
        let token_str = generate_token();
        let token = Arc::new(RwLock::new(token_str.clone()));
        let (addr, handle) = start_server(0, token, backend).await.expect("start server");

        // 1. Create note groups + duplicate rejection
        let (_, g1_res) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 201,
                "method": "tools/call",
                "params": { "name": "create_note_group", "arguments": { "name": "项目复盘" } }
            }),
        )
        .await;
        assert_eq!(g1_res["result"]["isError"], false);
        let group_id = g1_res["result"]["structuredContent"]["group"]["id"]
            .as_str()
            .unwrap()
            .to_string();

        let (_, dup_group) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 202,
                "method": "tools/call",
                "params": { "name": "create_note_group", "arguments": { "name": "项目复盘" } }
            }),
        )
        .await;
        assert_eq!(dup_group["result"]["isError"], true);

        // 2. Rename group
        let (_, rename_res) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 203,
                "method": "tools/call",
                "params": { "name": "update_note_group", "arguments": { "groupId": group_id, "name": "周报与复盘" } }
            }),
        )
        .await;
        assert_eq!(rename_res["result"]["isError"], false);
        assert_eq!(rename_res["result"]["structuredContent"]["group"]["name"], "周报与复盘");

        // 3. Reject empty note and unknown group
        let (_, empty_note) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 204,
                "method": "tools/call",
                "params": { "name": "create_note", "arguments": { "title": "  ", "content": "" } }
            }),
        )
        .await;
        assert_eq!(empty_note["result"]["isError"], true);

        let (_, bad_group_note) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 205,
                "method": "tools/call",
                "params": { "name": "create_note", "arguments": { "title": "测试", "group": "不存在分组" } }
            }),
        )
        .await;
        assert_eq!(bad_group_note["result"]["isError"], true);
        assert!(bad_group_note["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("周报与复盘"));

        // 4. Create two notes (one grouped + pinned + linkedDate, one ungrouped)
        let (_, n1_res) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 206,
                "method": "tools/call",
                "params": {
                    "name": "create_note",
                    "arguments": {
                        "title": "发布复盘",
                        "content": "## 结论\n一切顺利",
                        "group": "周报与复盘",
                        "tag": "工作",
                        "pinned": true,
                        "linkedDate": "2026-12-24"
                    }
                }
            }),
        )
        .await;
        assert_eq!(n1_res["result"]["isError"], false);
        let note1_id = n1_res["result"]["structuredContent"]["note"]["id"]
            .as_str()
            .unwrap()
            .to_string();
        assert_eq!(n1_res["result"]["structuredContent"]["note"]["groupName"], "周报与复盘");
        assert_eq!(n1_res["result"]["structuredContent"]["note"]["tagName"], "工作");
        assert_eq!(n1_res["result"]["structuredContent"]["note"]["pinned"], true);

        let (_, n2_res) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 207,
                "method": "tools/call",
                "params": {
                    "name": "create_note",
                    "arguments": { "content": "随手记一条灵感" }
                }
            }),
        )
        .await;
        assert_eq!(n2_res["result"]["isError"], false);
        let note2_id = n2_res["result"]["structuredContent"]["note"]["id"]
            .as_str()
            .unwrap()
            .to_string();

        // 5. list_note_groups counts + workspace context summary
        let (_, groups_res) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 208,
                "method": "tools/call",
                "params": { "name": "list_note_groups", "arguments": {} }
            }),
        )
        .await;
        assert_eq!(groups_res["result"]["structuredContent"]["groups"][0]["noteCount"], 1);
        assert_eq!(groups_res["result"]["structuredContent"]["ungroupedNoteCount"], 1);

        let (_, ctx_res) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 209,
                "method": "tools/call",
                "params": { "name": "get_workspace_context", "arguments": {} }
            }),
        )
        .await;
        assert_eq!(ctx_res["result"]["structuredContent"]["noteGroups"].as_array().unwrap().len(), 1);
        assert_eq!(ctx_res["result"]["structuredContent"]["summary"]["activeNotes"], 2);
        assert_eq!(ctx_res["result"]["structuredContent"]["summary"]["noteGroups"], 1);

        // 6. append_note preserves metadata and appends cleanly
        let (_, app_res) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 210,
                "method": "tools/call",
                "params": {
                    "name": "append_note",
                    "arguments": { "noteId": note1_id, "content": "- 下周继续跟进" }
                }
            }),
        )
        .await;
        assert_eq!(app_res["result"]["isError"], false);
        assert_eq!(
            app_res["result"]["structuredContent"]["note"]["content"],
            "## 结论\n一切顺利\n\n- 下周继续跟进"
        );
        assert_eq!(app_res["result"]["structuredContent"]["note"]["title"], "发布复盘");
        assert_eq!(app_res["result"]["structuredContent"]["note"]["pinned"], true);

        // 7. update_note strict Patch preserves untouched fields & clears nullable fields
        let (_, upd_res) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 211,
                "method": "tools/call",
                "params": {
                    "name": "update_note",
                    "arguments": { "noteId": note1_id, "tag": null, "linkedDate": "" }
                }
            }),
        )
        .await;
        assert_eq!(upd_res["result"]["isError"], false);
        assert_eq!(upd_res["result"]["structuredContent"]["note"]["tagId"], "");
        assert_eq!(upd_res["result"]["structuredContent"]["note"]["linkedDate"], "");
        assert_eq!(upd_res["result"]["structuredContent"]["note"]["groupName"], "周报与复盘");
        assert_eq!(upd_res["result"]["structuredContent"]["note"]["pinned"], true);

        // 8. list_notes filtering + get_note
        let (_, filtered) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 212,
                "method": "tools/call",
                "params": {
                    "name": "list_notes",
                    "arguments": { "group": "周报与复盘", "query": "跟进" }
                }
            }),
        )
        .await;
        assert_eq!(filtered["result"]["structuredContent"]["totalNotes"], 1);
        assert_eq!(filtered["result"]["structuredContent"]["notes"][0]["id"], note1_id);

        let (_, fetched) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 213,
                "method": "tools/call",
                "params": { "name": "get_note", "arguments": { "noteId": note2_id } }
            }),
        )
        .await;
        assert_eq!(fetched["result"]["structuredContent"]["note"]["content"], "随手记一条灵感");

        // 9. Soft delete note -> blocked from update -> visible with includeDeleted -> restore
        let (_, del_n) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 214,
                "method": "tools/call",
                "params": { "name": "delete_note", "arguments": { "noteId": note2_id } }
            }),
        )
        .await;
        assert_eq!(del_n["result"]["isError"], false);
        assert_eq!(del_n["result"]["structuredContent"]["recoverable"], true);

        let (_, edit_del) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 215,
                "method": "tools/call",
                "params": { "name": "update_note", "arguments": { "noteId": note2_id, "title": "不应成功" } }
            }),
        )
        .await;
        assert_eq!(edit_del["result"]["isError"], true);

        let (_, with_deleted) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 216,
                "method": "tools/call",
                "params": { "name": "list_notes", "arguments": { "includeDeleted": true } }
            }),
        )
        .await;
        assert_eq!(with_deleted["result"]["structuredContent"]["totalNotes"], 2);

        let (_, rest_n) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 217,
                "method": "tools/call",
                "params": { "name": "restore_note", "arguments": { "noteId": note2_id } }
            }),
        )
        .await;
        assert_eq!(rest_n["result"]["isError"], false);
        assert_eq!(rest_n["result"]["structuredContent"]["restored"], true);

        // 10. Deleting a group preserves notes as ungrouped
        let emits_before = emits.load(Ordering::SeqCst);
        let (_, del_g) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 218,
                "method": "tools/call",
                "params": { "name": "delete_note_group", "arguments": { "groupId": group_id } }
            }),
        )
        .await;
        assert_eq!(del_g["result"]["isError"], false);
        assert_eq!(emits.load(Ordering::SeqCst), emits_before + 1);

        let (_, after_del_g) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 219,
                "method": "tools/call",
                "params": { "name": "get_note", "arguments": { "noteId": note1_id } }
            }),
        )
        .await;
        assert_eq!(after_del_g["result"]["structuredContent"]["note"]["groupId"], "");
        assert_eq!(after_del_g["result"]["structuredContent"]["note"]["groupName"], "");

        handle.stop().await;
    });
}

#[test]
fn end_to_end_recurring_rules_management_subtasks_and_reschedule() {
    let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
    rt.block_on(async {
        let (backend, _emits) = test_backend();
        let token_str = generate_token();
        let token = Arc::new(RwLock::new(token_str.clone()));
        let (addr, handle) = start_server(0, token, backend).await.expect("start server");

        // 1. Validation checks on create_recurring_rule
        let (_, bad_pool) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 301,
                "method": "tools/call",
                "params": {
                    "name": "create_recurring_rule",
                    "arguments": { "title": "无效形态", "frequency": "daily", "mode": "pool" }
                }
            }),
        )
        .await;
        assert_eq!(bad_pool["result"]["isError"], true);

        let (_, bad_weekdays_iv) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 302,
                "method": "tools/call",
                "params": {
                    "name": "create_recurring_rule",
                    "arguments": { "title": "工作日非法间隔", "frequency": "weekdays", "interval": 2 }
                }
            }),
        )
        .await;
        assert_eq!(bad_weekdays_iv["result"]["isError"], true);

        // 2. Create a daily timeline recurring rule with subtasks
        let (_, created) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 303,
                "method": "tools/call",
                "params": {
                    "name": "create_recurring_rule",
                    "arguments": {
                        "title": "晨间例会",
                        "frequency": "daily",
                        "startTime": "09:00",
                        "duration": 30,
                        "startsOn": "2026-12-20",
                        "tag": "工作",
                        "priority": "P1",
                        "note": "同步重点",
                        "subtasks": ["检查昨日指标", "确认今日阻塞"]
                    }
                }
            }),
        )
        .await;
        assert_eq!(created["result"]["isError"], false);
        let rule_id = created["result"]["structuredContent"]["rule"]["id"]
            .as_str()
            .unwrap()
            .to_string();
        let sub0_id = created["result"]["structuredContent"]["rule"]["subtasks"][0]["id"]
            .as_str()
            .unwrap()
            .to_string();
        assert_eq!(created["result"]["structuredContent"]["rule"]["mode"], "timeline");
        assert_eq!(created["result"]["structuredContent"]["rule"]["startTime"], "09:00");
        assert_eq!(created["result"]["structuredContent"]["rule"]["tagName"], "工作");

        // 3. Patch update_recurring_rule preserves subtasks, tag, priority, startTime
        let (_, patched) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 304,
                "method": "tools/call",
                "params": {
                    "name": "update_recurring_rule",
                    "arguments": { "ruleId": rule_id, "title": "团队早会" }
                }
            }),
        )
        .await;
        assert_eq!(patched["result"]["isError"], false);
        assert_eq!(patched["result"]["structuredContent"]["rule"]["title"], "团队早会");
        assert_eq!(patched["result"]["structuredContent"]["rule"]["startTime"], "09:00");
        assert_eq!(
            patched["result"]["structuredContent"]["rule"]["subtasks"][0]["id"],
            sub0_id
        );

        // 4. Toggle single-occurrence subtask done without affecting adjacent day
        let (_, sub_done) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 305,
                "method": "tools/call",
                "params": {
                    "name": "set_recurring_occurrence_subtask_done",
                    "arguments": {
                        "ruleId": rule_id,
                        "occurrenceDate": "2026-12-22",
                        "subtaskId": sub0_id,
                        "done": true
                    }
                }
            }),
        )
        .await;
        assert_eq!(sub_done["result"]["isError"], false);
        assert_eq!(sub_done["result"]["structuredContent"]["occurrence"]["subtasks"][0]["done"], true);
        assert_eq!(sub_done["result"]["structuredContent"]["occurrence"]["subtasks"][1]["done"], false);

        // 5. Reschedule single occurrence (omitting duration inherits 30m)
        let (_, resched_single) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 306,
                "method": "tools/call",
                "params": {
                    "name": "reschedule_recurring_occurrence",
                    "arguments": {
                        "ruleId": rule_id,
                        "occurrenceDate": "2026-12-22",
                        "startTime": "10:00",
                        "scope": "single"
                    }
                }
            }),
        )
        .await;
        assert_eq!(resched_single["result"]["isError"], false);
        assert_eq!(resched_single["result"]["structuredContent"]["occurrence"]["startTime"], "10:00");
        assert_eq!(resched_single["result"]["structuredContent"]["occurrence"]["duration"], 30);
        assert_eq!(resched_single["result"]["structuredContent"]["rule"]["startTime"], "09:00");

        // 6. Reschedule this_and_future from 2026-12-24 freezes past dates and moves rule forward
        let (_, resched_future) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 307,
                "method": "tools/call",
                "params": {
                    "name": "reschedule_recurring_occurrence",
                    "arguments": {
                        "ruleId": rule_id,
                        "occurrenceDate": "2026-12-24",
                        "startTime": "11:00",
                        "duration": 45,
                        "scope": "this_and_future"
                    }
                }
            }),
        )
        .await;
        assert_eq!(resched_future["result"]["isError"], false);
        assert_eq!(resched_future["result"]["structuredContent"]["rule"]["startTime"], "11:00");
        assert_eq!(resched_future["result"]["structuredContent"]["rule"]["duration"], 45);

        let (_, verify_range) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 308,
                "method": "tools/call",
                "params": {
                    "name": "list_tasks",
                    "arguments": { "dateFrom": "2026-12-23", "dateTo": "2026-12-25" }
                }
            }),
        )
        .await;
        let occs = verify_range["result"]["structuredContent"]["recurringOccurrences"]
            .as_array()
            .unwrap();
        assert_eq!(occs.len(), 3);
        assert_eq!(occs[0]["startTime"], "09:00"); // 12-23 frozen at old schedule
        assert_eq!(occs[1]["startTime"], "11:00"); // 12-24 updated
        assert_eq!(occs[2]["startTime"], "11:00"); // 12-25 updated

        // 7. toggle_recurring_rule (pause) -> archive -> reject edit -> restore
        let (_, paused) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 309,
                "method": "tools/call",
                "params": { "name": "toggle_recurring_rule", "arguments": { "ruleId": rule_id, "active": false } }
            }),
        )
        .await;
        assert_eq!(paused["result"]["structuredContent"]["rule"]["active"], false);

        let (_, archived) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 310,
                "method": "tools/call",
                "params": { "name": "archive_recurring_rule", "arguments": { "ruleId": rule_id } }
            }),
        )
        .await;
        assert_eq!(archived["result"]["structuredContent"]["archived"], true);

        let (_, edit_archived) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 311,
                "method": "tools/call",
                "params": { "name": "update_recurring_rule", "arguments": { "ruleId": rule_id, "title": "不可编辑" } }
            }),
        )
        .await;
        assert_eq!(edit_archived["result"]["isError"], true);
        assert!(edit_archived["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("归档"));

        let (_, restored) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 312,
                "method": "tools/call",
                "params": { "name": "restore_recurring_rule", "arguments": { "ruleId": rule_id } }
            }),
        )
        .await;
        assert_eq!(restored["result"]["structuredContent"]["restored"], true);
        assert_eq!(restored["result"]["structuredContent"]["rule"]["active"], true);

        // 8. Create & update weekly_last_workday recurring rule with custom interval
        let (_, created_lw) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 313,
                "method": "tools/call",
                "params": {
                    "name": "create_recurring_rule",
                    "arguments": {
                        "title": "每周总结",
                        "frequency": "weekly_last_workday",
                        "interval": 2,
                        "startsOn": "2026-06-08"
                    }
                }
            }),
        )
        .await;
        assert_eq!(created_lw["result"]["isError"], false);
        let lw_rule = &created_lw["result"]["structuredContent"]["rule"];
        assert_eq!(lw_rule["frequency"], "weekly_last_workday");
        assert_eq!(lw_rule["interval"], 2);
        assert_eq!(lw_rule["weekdays"], json!([]));

        let lw_id = lw_rule["id"].as_str().unwrap().to_string();
        let (_, switched_back) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 314,
                "method": "tools/call",
                "params": {
                    "name": "update_recurring_rule",
                    "arguments": {
                        "ruleId": lw_id,
                        "frequency": "weekly",
                        "interval": 1
                    }
                }
            }),
        )
        .await;
        assert_eq!(switched_back["result"]["isError"], false);
        assert_eq!(switched_back["result"]["structuredContent"]["rule"]["frequency"], "weekly");
        assert_eq!(switched_back["result"]["structuredContent"]["rule"]["weekdays"], json!([1]));

        handle.stop().await;
    });
}

#[test]
fn end_to_end_cancel_restart_overdue_and_free_slots() {
    let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
    rt.block_on(async {
        let bound_task_id = Arc::new(Mutex::new(Option::<String>::None));
        let bound_guard_ref = bound_task_id.clone();
        let (base_backend, _emits) = test_backend();
        let backend = base_backend.with_pomodoro_guard(Arc::new(move |task_id| {
            bound_guard_ref
                .lock()
                .ok()
                .and_then(|g| g.clone())
                .is_some_and(|id| id == task_id)
        }));

        // Seed a recurring timeline rule on 2026-12-30 (11:00-11:30) and a skipped one (13:00-14:00)
        backend
            .with_db_mut(|db| {
                db.create_recurring_rule(RecurringRuleInput {
                    title: "固定站会".into(),
                    note: String::new(),
                    tag_id: String::new(),
                    priority: String::new(),
                    frequency: "daily".into(),
                    interval: 1,
                    weekdays: vec![],
                    month_day: None,
                    mode: "timeline".into(),
                    start_min: Some(11 * 60),
                    duration: 30,
                    starts_on: "2026-12-30".into(),
                    ends_on: None,
                    active: true,
                    subtasks: vec![],
                })?;
                let skip_rule = db.create_recurring_rule(RecurringRuleInput {
                    title: "跳过例会".into(),
                    note: String::new(),
                    tag_id: String::new(),
                    priority: String::new(),
                    frequency: "daily".into(),
                    interval: 1,
                    weekdays: vec![],
                    month_day: None,
                    mode: "timeline".into(),
                    start_min: Some(13 * 60),
                    duration: 60,
                    starts_on: "2026-12-30".into(),
                    ends_on: None,
                    active: true,
                    subtasks: vec![],
                })?;
                db.set_recurring_occurrence_state(crate::database::RecurringOccurrenceStateInput {
                    rule_id: skip_rule.id,
                    occurrence_date: "2026-12-30".into(),
                    done: None,
                    skipped: Some(true),
                    override_start_min: None,
                    override_duration: None,
                    override_note: None,
                })?;
                Ok(())
            })
            .expect("seed recurring");

        let token_str = generate_token();
        let token = Arc::new(RwLock::new(token_str.clone()));
        let (addr, handle) = start_server(0, token, backend).await.expect("start server");

        // 1. Create tasks for cancel/restart, overdue, and free slots
        let (_, batch) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 401,
                "method": "tools/call",
                "params": {
                    "name": "batch_create_tasks",
                    "arguments": {
                        "tasks": [
                            { "title": "过去未完成时间轴", "date": "2020-01-02", "startTime": "09:00", "duration": 60, "priority": "P1" },
                            { "title": "更早未完成跨日", "dateStart": "2020-01-01", "dateEnd": "2020-01-01", "tag": "工作" },
                            { "title": "未来可取消任务", "date": "2099-12-30", "startTime": "14:00", "duration": 60 },
                            { "title": "空档日-上午开发", "date": "2026-12-30", "startTime": "09:00", "duration": 90 },
                            { "title": "空档日-跨日子任务母任务", "dateStart": "2026-12-30", "dateEnd": "2026-12-31", "subtasks": ["子任务块"] },
                            { "title": "空档日-已取消不占位", "date": "2026-12-30", "startTime": "14:00", "duration": 60 }
                        ]
                    }
                }
            }),
        )
        .await;
        assert_eq!(batch["result"]["isError"], false);
        let items = batch["result"]["structuredContent"]["items"].as_array().unwrap();
        let past_timeline_id = items[0]["task"]["id"].as_str().unwrap().to_string();
        let past_flex_id = items[1]["task"]["id"].as_str().unwrap().to_string();
        let future_cancel_id = items[2]["task"]["id"].as_str().unwrap().to_string();
        let flex_parent_id = items[4]["task"]["id"].as_str().unwrap().to_string();
        let flex_sub_id = items[4]["task"]["subtasks"][0]["id"].as_str().unwrap().to_string();
        let cancelled_day_id = items[5]["task"]["id"].as_str().unwrap().to_string();

        // Schedule flex subtask on 2026-12-30 10:15-11:00 (overlaps 09:00-10:30 morning dev!)
        let (_, sub_sched) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 402,
                "method": "tools/call",
                "params": {
                    "name": "set_subtask_schedule",
                    "arguments": {
                        "taskId": flex_parent_id,
                        "subtaskId": flex_sub_id,
                        "schedule": { "date": "2026-12-30", "startTime": "10:15", "duration": 45 }
                    }
                }
            }),
        )
        .await;
        assert_eq!(sub_sched["result"]["isError"], false);

        // 2. Pomodoro guard blocks cancel_task when bound
        *bound_task_id.lock().unwrap() = Some(future_cancel_id.clone());
        let (_, blocked_cancel) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 403,
                "method": "tools/call",
                "params": { "name": "cancel_task", "arguments": { "taskId": future_cancel_id } }
            }),
        )
        .await;
        assert_eq!(blocked_cancel["result"]["isError"], true);
        assert!(blocked_cancel["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("番茄专注中"));

        // Unbind -> cancel succeeds
        *bound_task_id.lock().unwrap() = None;
        let (_, ok_cancel) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 404,
                "method": "tools/call",
                "params": { "name": "cancel_task", "arguments": { "taskId": future_cancel_id } }
            }),
        )
        .await;
        assert_eq!(ok_cancel["result"]["isError"], false);
        assert_eq!(ok_cancel["result"]["structuredContent"]["cancelled"], true);

        // list_tasks respects includeCancelled
        let (_, hide_cancelled) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 405,
                "method": "tools/call",
                "params": { "name": "list_tasks", "arguments": { "date": "2099-12-30", "includeRecurring": false } }
            }),
        )
        .await;
        assert_eq!(hide_cancelled["result"]["structuredContent"]["totalTasks"], 0);

        let (_, show_cancelled) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 406,
                "method": "tools/call",
                "params": {
                    "name": "list_tasks",
                    "arguments": { "date": "2099-12-30", "includeCancelled": true, "includeRecurring": false }
                }
            }),
        )
        .await;
        assert_eq!(show_cancelled["result"]["structuredContent"]["totalTasks"], 1);

        // Restart future cancelled task -> keeps original mode/date (movedToPool = false)
        let (_, restarted_future) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 407,
                "method": "tools/call",
                "params": { "name": "restart_task", "arguments": { "taskId": future_cancel_id } }
            }),
        )
        .await;
        assert_eq!(restarted_future["result"]["isError"], false);
        assert_eq!(restarted_future["result"]["structuredContent"]["movedToPool"], false);
        assert_eq!(restarted_future["result"]["structuredContent"]["task"]["mode"], "timeline");

        // Cancel & restart expired past task -> moves into pool (movedToPool = true)
        let (_, cancel_past) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 408,
                "method": "tools/call",
                "params": { "name": "cancel_task", "arguments": { "taskId": past_flex_id } }
            }),
        )
        .await;
        assert_eq!(cancel_past["result"]["isError"], false);

        // 3. list_overdue_tasks excludes cancelled task and includes past_timeline_id
        let (_, overdue_res) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 409,
                "method": "tools/call",
                "params": {
                    "name": "list_overdue_tasks",
                    "arguments": { "asOfDate": "2020-01-05" }
                }
            }),
        )
        .await;
        assert_eq!(overdue_res["result"]["isError"], false);
        assert_eq!(overdue_res["result"]["structuredContent"]["totalOverdue"], 1);
        assert_eq!(overdue_res["result"]["structuredContent"]["tasks"][0]["id"], past_timeline_id);
        assert_eq!(overdue_res["result"]["structuredContent"]["tasks"][0]["overdueDate"], "2020-01-02");
        assert_eq!(overdue_res["result"]["structuredContent"]["tasks"][0]["overdueDays"], 3);

        let (_, restarted_past) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 410,
                "method": "tools/call",
                "params": { "name": "restart_task", "arguments": { "taskId": past_flex_id } }
            }),
        )
        .await;
        assert_eq!(restarted_past["result"]["isError"], false);
        assert_eq!(restarted_past["result"]["structuredContent"]["movedToPool"], true);
        assert_eq!(restarted_past["result"]["structuredContent"]["task"]["mode"], "pool");

        // Cancel the 14:00 task on 2026-12-30 so it must NOT occupy free slots
        let (_, cancel_day) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 411,
                "method": "tools/call",
                "params": { "name": "cancel_task", "arguments": { "taskId": cancelled_day_id } }
            }),
        )
        .await;
        assert_eq!(cancel_day["result"]["isError"], false);

        // 4. find_free_slots on 2026-12-30 window 08:00-16:00 (excludePast: false)
        // Busy blocks: 09:00-10:30 (timeline) + 10:15-11:00 (flex subtask) + 11:00-11:30 (recurring)
        // Merged busy: 09:00-11:30 (150 min). Skipped recurring (13:00-14:00) & cancelled (14:00-15:00) do not block!
        // Expected free slots: 08:00-09:00 (60m) and 11:30-16:00 (270m).
        let (_, slots_res) = post_rpc(
            addr,
            &token_str,
            &json!({
                "jsonrpc": "2.0",
                "id": 412,
                "method": "tools/call",
                "params": {
                    "name": "find_free_slots",
                    "arguments": {
                        "date": "2026-12-30",
                        "windowStart": "08:00",
                        "windowEnd": "16:00",
                        "minDuration": 30,
                        "excludePast": false
                    }
                }
            }),
        )
        .await;
        assert_eq!(slots_res["result"]["isError"], false);
        let day0 = &slots_res["result"]["structuredContent"]["days"][0];
        assert_eq!(day0["busyCount"], 3);
        assert_eq!(day0["busyMinutes"], 150);
        assert_eq!(day0["freeMinutes"], 330);
        let slots = day0["slots"].as_array().unwrap();
        assert_eq!(slots.len(), 2);
        assert_eq!(slots[0]["startTime"], "08:00");
        assert_eq!(slots[0]["endTime"], "09:00");
        assert_eq!(slots[0]["duration"], 60);
        assert_eq!(slots[1]["startTime"], "11:30");
        assert_eq!(slots[1]["endTime"], "16:00");
        assert_eq!(slots[1]["duration"], 270);

        handle.stop().await;
    });
}

#[test]
fn secondary_tags_creation_resolution_and_parent_inclusive_filtering() {
    let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
    rt.block_on(async {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(dir.path().join("dayweave.sqlite3")).unwrap();
        let backend = McpBackend::new(Arc::new(Mutex::new(db)), Arc::new(|| {}));
        let token = Arc::new(RwLock::new("sec-tag-tok".to_string()));
        let (addr, handle) = start_server(0, Arc::clone(&token), backend).await.unwrap();

        // 1. Create a secondary tag under "工作"; color inherits parent's "blue"
        let (_, sub_res) = post_rpc(
            addr,
            "sec-tag-tok",
            &json!({
                "jsonrpc": "2.0",
                "id": 501,
                "method": "tools/call",
                "params": {
                    "name": "create_tag",
                    "arguments": { "name": "核心项目", "color": "rose", "parent": "工作" }
                }
            }),
        )
        .await;
        assert_eq!(sub_res["result"]["isError"], false);
        let sub_tag = &sub_res["result"]["structuredContent"]["tag"];
        assert_eq!(sub_tag["parentId"], "work");
        assert_eq!(sub_tag["color"], "blue");
        let sub_id = sub_tag["id"].as_str().unwrap().to_string();

        // 2. Reject creating a 3rd-level tag under a secondary tag
        let (_, nested_err) = post_rpc(
            addr,
            "sec-tag-tok",
            &json!({
                "jsonrpc": "2.0",
                "id": 502,
                "method": "tools/call",
                "params": {
                    "name": "create_tag",
                    "arguments": { "name": "三级标签", "parent": "核心项目" }
                }
            }),
        )
        .await;
        assert_eq!(nested_err["result"]["isError"], true);

        // 3. Create tasks on parent "工作", child via "工作/核心项目" path, and unrelated "学习"
        let (_, t1) = post_rpc(
            addr,
            "sec-tag-tok",
            &json!({
                "jsonrpc": "2.0",
                "id": 503,
                "method": "tools/call",
                "params": { "name": "create_task", "arguments": { "title": "工作通用事项", "tag": "工作" } }
            }),
        )
        .await;
        assert_eq!(t1["result"]["isError"], false);

        let (_, t2) = post_rpc(
            addr,
            "sec-tag-tok",
            &json!({
                "jsonrpc": "2.0",
                "id": 504,
                "method": "tools/call",
                "params": { "name": "create_task", "arguments": { "title": "核心项目排期", "tag": "工作/核心项目" } }
            }),
        )
        .await;
        assert_eq!(t2["result"]["isError"], false);
        assert_eq!(t2["result"]["structuredContent"]["task"]["tagId"], sub_id);

        let (_, t3) = post_rpc(
            addr,
            "sec-tag-tok",
            &json!({
                "jsonrpc": "2.0",
                "id": 505,
                "method": "tools/call",
                "params": { "name": "create_task", "arguments": { "title": "读书笔记", "tag": "学习" } }
            }),
        )
        .await;
        assert_eq!(t3["result"]["isError"], false);

        // 4. Filtering by parent "工作" includes both direct "工作" and child "核心项目"
        let (_, list_parent) = post_rpc(
            addr,
            "sec-tag-tok",
            &json!({
                "jsonrpc": "2.0",
                "id": 506,
                "method": "tools/call",
                "params": { "name": "list_tasks", "arguments": { "tag": "工作" } }
            }),
        )
        .await;
        assert_eq!(list_parent["result"]["isError"], false);
        assert_eq!(list_parent["result"]["structuredContent"]["totalTasks"], 2);

        // 5. Filtering by child "核心项目" returns only child tasks
        let (_, list_child) = post_rpc(
            addr,
            "sec-tag-tok",
            &json!({
                "jsonrpc": "2.0",
                "id": 507,
                "method": "tools/call",
                "params": { "name": "list_tasks", "arguments": { "tag": "核心项目" } }
            }),
        )
        .await;
        assert_eq!(list_child["result"]["isError"], false);
        assert_eq!(list_child["result"]["structuredContent"]["totalTasks"], 1);
        assert_eq!(
            list_child["result"]["structuredContent"]["tasks"][0]["title"],
            "核心项目排期"
        );

        handle.stop().await;
    });
}
