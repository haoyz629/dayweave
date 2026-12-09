use std::convert::Infallible;
use std::net::SocketAddr;
use std::sync::{Arc, RwLock};

use bytes::Bytes;
use http::{header, HeaderValue, Method, Request, Response, StatusCode};
use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Incoming;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper_util::rt::TokioIo;
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

use super::config::constant_time_eq;
use super::protocol::{handle_jsonrpc, RpcHttpOutcome};
use super::McpBackend;

pub const MAX_BODY_BYTES: usize = 1024 * 1024; // 1 MiB

pub struct ServerHandle {
    shutdown_tx: Option<oneshot::Sender<()>>,
    join_handle: JoinHandle<()>,
}

impl ServerHandle {
    pub async fn stop(mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
        let _ = self.join_handle.await;
    }
}

pub async fn start_server(
    port: u16,
    token: Arc<RwLock<String>>,
    backend: McpBackend,
) -> Result<(SocketAddr, ServerHandle), String> {
    let listener = TcpListener::bind(("127.0.0.1", port))
        .await
        .map_err(|error| {
            if error.kind() == std::io::ErrorKind::AddrInUse {
                format!("端口 {port} 已被占用，请更换端口后重试")
            } else {
                format!("无法监听本地端口 {port}：{error}")
            }
        })?;
    let local_addr = listener
        .local_addr()
        .map_err(|error| format!("无法获取本地监听地址：{error}"))?;
    let bound_port = local_addr.port();

    let (shutdown_tx, mut shutdown_rx) = oneshot::channel::<()>();
    let join_handle = tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = &mut shutdown_rx => {
                    break;
                }
                accepted = listener.accept() => {
                    let Ok((stream, _peer)) = accepted else {
                        continue;
                    };
                    let token_ref = token.clone();
                    let backend_ref = backend.clone();
                    tokio::spawn(async move {
                        let io = TokioIo::new(stream);
                        let service = service_fn(move |req| {
                            let token_inner = token_ref.clone();
                            let backend_inner = backend_ref.clone();
                            async move {
                                Ok::<_, Infallible>(
                                    handle_http_request(req, bound_port, token_inner, backend_inner).await,
                                )
                            }
                        });
                        let _ = http1::Builder::new()
                            .keep_alive(false)
                            .half_close(true)
                            .serve_connection(io, service)
                            .await;
                    });
                }
            }
        }
    });

    Ok((
        local_addr,
        ServerHandle {
            shutdown_tx: Some(shutdown_tx),
            join_handle,
        },
    ))
}

fn response_text(status: StatusCode, body: &str) -> Response<Full<Bytes>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Full::new(Bytes::from(body.to_string())))
        .unwrap()
}

fn response_json(status: StatusCode, body: Vec<u8>) -> Response<Full<Bytes>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Full::new(Bytes::from(body)))
        .unwrap()
}

fn is_allowed_host(host: &str, port: u16) -> bool {
    let trimmed = host.trim().to_ascii_lowercase();
    trimmed == format!("127.0.0.1:{port}")
        || trimmed == format!("localhost:{port}")
        || trimmed == format!("[::1]:{port}")
}

fn check_bearer_auth(auth_header: Option<&HeaderValue>, expected_token: &str) -> bool {
    if expected_token.is_empty() {
        return false;
    }
    let Some(raw) = auth_header.and_then(|v| v.to_str().ok()) else {
        return false;
    };
    let Some((scheme, provided)) = raw.trim().split_once(char::is_whitespace) else {
        return false;
    };
    if !scheme.eq_ignore_ascii_case("bearer") {
        return false;
    }
    let provided = provided.trim();
    constant_time_eq(provided.as_bytes(), expected_token.as_bytes())
}

async fn handle_http_request(
    req: Request<Incoming>,
    bound_port: u16,
    token: Arc<RwLock<String>>,
    backend: McpBackend,
) -> Response<Full<Bytes>> {
    // 1. Validate Host header to prevent DNS rebinding.
    let host_ok = req
        .headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|h| is_allowed_host(h, bound_port));
    if !host_ok {
        return response_text(StatusCode::FORBIDDEN, "Forbidden: invalid Host header");
    }

    // 2. Reject any browser-originated request carrying an Origin header.
    if req.headers().contains_key(header::ORIGIN) {
        return response_text(StatusCode::FORBIDDEN, "Forbidden: Origin header is not allowed");
    }

    // 3. Enforce Bearer Token authentication.
    let expected_token = token
        .read()
        .map(|guard| guard.clone())
        .unwrap_or_default();
    if !check_bearer_auth(req.headers().get(header::AUTHORIZATION), &expected_token) {
        return Response::builder()
            .status(StatusCode::UNAUTHORIZED)
            .header(header::WWW_AUTHENTICATE, r#"Bearer realm="dayweave-mcp""#)
            .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
            .header(header::CACHE_CONTROL, "no-store")
            .body(Full::new(Bytes::from_static(b"Unauthorized: valid Bearer token required")))
            .unwrap();
    }

    // 4. Route validation.
    if req.uri().path() != "/mcp" {
        return response_text(StatusCode::NOT_FOUND, "Not Found");
    }

    match *req.method() {
        Method::DELETE => Response::builder()
            .status(StatusCode::NO_CONTENT)
            .header(header::CACHE_CONTROL, "no-store")
            .body(Full::new(Bytes::new()))
            .unwrap(),
        Method::GET => Response::builder()
            .status(StatusCode::METHOD_NOT_ALLOWED)
            .header(header::ALLOW, "POST, DELETE")
            .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
            .header(header::CACHE_CONTROL, "no-store")
            .body(Full::new(Bytes::from_static(
                b"Method Not Allowed: Dayweave MCP uses stateless POST /mcp",
            )))
            .unwrap(),
        Method::POST => {
            let content_type_ok = req
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .is_some_and(|ct| {
                    ct.split(';')
                        .next()
                        .map(str::trim)
                        .is_some_and(|mime| mime.eq_ignore_ascii_case("application/json"))
                });
            if !content_type_ok {
                return response_text(
                    StatusCode::UNSUPPORTED_MEDIA_TYPE,
                    "Unsupported Media Type: Content-Type must be application/json",
                );
            }

            let limited = Limited::new(req.into_body(), MAX_BODY_BYTES);
            let collected = match limited.collect().await {
                Ok(body) => body.to_bytes(),
                Err(error) => {
                    if error.is::<http_body_util::LengthLimitError>() {
                        return response_text(
                            StatusCode::PAYLOAD_TOO_LARGE,
                            "Payload Too Large: request body exceeds 1 MiB",
                        );
                    }
                    return response_text(StatusCode::BAD_REQUEST, "Bad Request: failed to read body");
                }
            };

            let outcome = tokio::task::spawn_blocking(move || handle_jsonrpc(&collected, &backend))
                .await
                .unwrap_or_else(|_| {
                    RpcHttpOutcome::Json(serde_json::json!({
                        "jsonrpc": "2.0",
                        "id": null,
                        "error": { "code": -32603, "message": "内部执行任务异常中止" }
                    }))
                });

            match outcome {
                RpcHttpOutcome::Accepted => Response::builder()
                    .status(StatusCode::ACCEPTED)
                    .header(header::CACHE_CONTROL, "no-store")
                    .body(Full::new(Bytes::new()))
                    .unwrap(),
                RpcHttpOutcome::Json(value) => {
                    let bytes = serde_json::to_vec(&value).unwrap_or_else(|_| b"{}".to_vec());
                    response_json(StatusCode::OK, bytes)
                }
            }
        }
        _ => Response::builder()
            .status(StatusCode::METHOD_NOT_ALLOWED)
            .header(header::ALLOW, "POST, DELETE")
            .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
            .header(header::CACHE_CONTROL, "no-store")
            .body(Full::new(Bytes::from_static(b"Method Not Allowed")))
            .unwrap(),
    }
}
