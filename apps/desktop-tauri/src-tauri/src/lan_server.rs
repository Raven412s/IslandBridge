use crate::config_store::ConfigStore;
use crate::models::{
    PairedDevice, PairRequest, TransferCompleteRequest, TransferEvent, TransferOfferRequest,
    TransferRecord, PROTOCOL_VERSION,
};
use crate::tls_manager::TlsIdentity;
use crate::transfer_mgr::{TransferError, TransferManager};
use axum::body::Body;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, Path as AxumPath, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{get, head, post};
use axum::{Json, Router};
use axum_server::tls_rustls::RustlsConfig;
use axum_server::Handle;
use futures_util::{SinkExt, StreamExt};
use regex::Regex;
use serde::Deserialize;
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, Mutex};

const PAIR_MAX_FAILURES: u32 = 5;
const PAIR_COOLDOWN: Duration = Duration::from_secs(30);
const SEND_PAGE_HTML: &str = include_str!("send_page.html");

struct PairAttempt {
    failures: u32,
    locked_until: Option<Instant>,
}

type WsSender = mpsc::UnboundedSender<String>;

#[derive(Clone)]
pub struct LanServerState {
    pub config_store: ConfigStore,
    pub transfer_mgr: TransferManager,
    pub laptop_name: String,
    pub port: u16,
    pub on_device_paired: Arc<dyn Fn(PairedDevice) + Send + Sync>,
    pair_attempts: Arc<Mutex<HashMap<String, PairAttempt>>>,
    ws_clients: Arc<Mutex<HashMap<String, Vec<(u64, WsSender)>>>>,
    next_ws_id: Arc<std::sync::atomic::AtomicU64>,
}

impl LanServerState {
    pub fn new(
        config_store: ConfigStore,
        transfer_mgr: TransferManager,
        laptop_name: String,
        port: u16,
        on_device_paired: Arc<dyn Fn(PairedDevice) + Send + Sync>,
    ) -> Self {
        Self {
            config_store,
            transfer_mgr,
            laptop_name,
            port,
            on_device_paired,
            pair_attempts: Arc::new(Mutex::new(HashMap::new())),
            ws_clients: Arc::new(Mutex::new(HashMap::new())),
            next_ws_id: Arc::new(std::sync::atomic::AtomicU64::new(1)),
        }
    }

    pub async fn send_event_to_device(&self, device_id: &str, payload: serde_json::Value) {
        let Ok(text) = serde_json::to_string(&payload) else {
            return;
        };
        let mut clients = self.ws_clients.lock().await;
        if let Some(list) = clients.get_mut(device_id) {
            list.retain(|(_, tx)| tx.send(text.clone()).is_ok());
        }
    }

    pub async fn disconnect_device(&self, device_id: &str) {
        self.ws_clients.lock().await.remove(device_id);
    }

    pub async fn forward_transfer_event(&self, event: TransferEvent) {
        let (device_id, payload) = match event {
            TransferEvent::Offer { transfer } => (
                transfer.device_id.clone(),
                serde_json::json!({ "type": "offer", "transfer": strip_transfer(&transfer) }),
            ),
            TransferEvent::Accepted { transfer } => (
                transfer.device_id.clone(),
                serde_json::json!({ "type": "accepted", "transfer": strip_transfer(&transfer) }),
            ),
            TransferEvent::Completed { transfer } => (
                transfer.device_id.clone(),
                serde_json::json!({ "type": "completed", "transfer": strip_transfer(&transfer) }),
            ),
            TransferEvent::Status {
                transfer_id,
                status,
                error,
                transfer,
            } => {
                let dev_id = match &transfer {
                    Some(t) => Some(t.device_id.clone()),
                    None => self.transfer_mgr.resolve_device_id(&transfer_id).await,
                };
                let Some(id) = dev_id else { return };
                let mut obj = serde_json::json!({
                    "type": "status",
                    "transferId": transfer_id,
                    "status": status,
                });
                if let Some(e) = error {
                    obj["error"] = serde_json::json!(e);
                }
                if let Some(t) = transfer {
                    obj["transfer"] = strip_transfer(&t);
                }
                (id, obj)
            }
            TransferEvent::Failed {
                transfer_id,
                error,
                transfer,
            } => {
                let dev_id = match &transfer {
                    Some(t) => Some(t.device_id.clone()),
                    None => self.transfer_mgr.resolve_device_id(&transfer_id).await,
                };
                let Some(id) = dev_id else { return };
                let mut obj = serde_json::json!({
                    "type": "failed",
                    "transferId": transfer_id,
                    "error": error,
                });
                if let Some(t) = transfer {
                    obj["transfer"] = strip_transfer(&t);
                }
                (id, obj)
            }
            TransferEvent::Progress {
                transfer_id,
                file_id,
                file_bytes_received,
                total_bytes_received,
                total_bytes,
            } => {
                let Some(id) = self.transfer_mgr.resolve_device_id(&transfer_id).await else {
                    return;
                };
                (
                    id,
                    serde_json::json!({
                        "type": "progress",
                        "transferId": transfer_id,
                        "fileId": file_id,
                        "fileBytesReceived": file_bytes_received,
                        "totalBytesReceived": total_bytes_received,
                        "totalBytes": total_bytes,
                    }),
                )
            }
            TransferEvent::Dismissed { .. } => return,
        };
        self.send_event_to_device(&device_id, payload).await;
    }
}

fn strip_transfer(record: &TransferRecord) -> serde_json::Value {
    let mut val = serde_json::to_value(record).unwrap_or(serde_json::Value::Null);
    if let Some(obj) = val.as_object_mut() {
        obj.remove("destDir");
        if let Some(files) = obj.get_mut("files").and_then(|v| v.as_array_mut()) {
            for f in files {
                if let Some(fo) = f.as_object_mut() {
                    fo.remove("finalPath");
                }
            }
        }
    }
    val
}

fn extract_bearer(headers: &HeaderMap) -> Option<String> {
    let raw = headers.get(header::AUTHORIZATION)?.to_str().ok()?.trim();
    let mut parts = raw.splitn(2, char::is_whitespace);
    let scheme = parts.next()?;
    let token = parts.next()?.trim();
    if scheme.eq_ignore_ascii_case("Bearer") && !token.is_empty() {
        Some(token.to_string())
    } else {
        None
    }
}

async fn authenticate(state: &LanServerState, headers: &HeaderMap) -> Result<PairedDevice, Response> {
    let Some(token) = extract_bearer(headers) else {
        return Err((
            StatusCode::UNAUTHORIZED,
            [(header::WWW_AUTHENTICATE, "Bearer")],
            Json(serde_json::json!({ "error": "Unauthorized" })),
        )
            .into_response());
    };
    state.config_store.verify_token(&token).await.ok_or_else(|| {
        (
            StatusCode::UNAUTHORIZED,
            [(header::WWW_AUTHENTICATE, "Bearer")],
            Json(serde_json::json!({ "error": "Unauthorized" })),
        )
            .into_response()
    })
}

fn error_response(err: TransferError) -> Response {
    let status = StatusCode::from_u16(err.status_code).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    (status, Json(serde_json::json!({ "error": err.message }))).into_response()
}

fn content_range_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^bytes\s+(\d+)-(\d+)/(\d+)$").unwrap())
}

fn parse_content_range(headers: &HeaderMap) -> Result<(u64, u64), TransferError> {
    let content_length = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u64>().ok());

    let Some(raw) = headers.get(header::CONTENT_RANGE).and_then(|v| v.to_str().ok()) else {
        return Err(TransferError::new(400, "Missing Content-Range header"));
    };
    let trimmed = raw.trim();
    if trimmed == "bytes */0" {
        if let Some(len) = content_length {
            if len != 0 {
                return Err(TransferError::new(400, "Content-Length must be 0 for empty file"));
            }
        }
        return Ok((0, 0));
    }

    let caps = content_range_re()
        .captures(trimmed)
        .ok_or_else(|| TransferError::new(400, "Invalid Content-Range header"))?;
    let start: u64 = caps[1].parse().map_err(|_| TransferError::new(400, "Invalid range start"))?;
    let end: u64 = caps[2].parse().map_err(|_| TransferError::new(400, "Invalid range end"))?;
    let total: u64 = caps[3].parse().map_err(|_| TransferError::new(400, "Invalid range total"))?;

    let expected_len = if total == 0 {
        if start != 0 || end != 0 {
            return Err(TransferError::new(400, "Invalid range for zero-byte file"));
        }
        0
    } else {
        if start > end || end >= total {
            return Err(TransferError::new(400, "Content-Range bounds out of range"));
        }
        end - start + 1
    };

    if let Some(len) = content_length {
        if len != expected_len {
            return Err(TransferError::new(400, "Content-Length mismatch"));
        }
    }
    Ok((start, total))
}

async fn handle_send_page() -> Response {
    let mut res = Html(SEND_PAGE_HTML).into_response();
    res.headers_mut().insert(
        header::CACHE_CONTROL,
        "no-store".parse().unwrap(),
    );
    res
}

async fn handle_pair(
    State(state): State<LanServerState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Json(req): Json<PairRequest>,
) -> Response {
    let ip = addr.ip().to_string();
    let now = Instant::now();

    {
        let mut attempts = state.pair_attempts.lock().await;
        if let Some(entry) = attempts.get(&ip) {
            if let Some(until) = entry.locked_until {
                if until > now {
                    let retry_secs = (until - now).as_secs().max(1);
                    return (
                        StatusCode::TOO_MANY_REQUESTS,
                        [(header::RETRY_AFTER, retry_secs.to_string())],
                        Json(serde_json::json!({
                            "error": "Too many failed pairing attempts. Please try again later."
                        })),
                    )
                        .into_response();
                }
                attempts.remove(&ip);
            }
        }
    }

    if req.pin.len() != 6 || !req.pin.chars().all(|c| c.is_ascii_digit()) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "PIN must be exactly 6 digits" })),
        )
            .into_response();
    }

    if !state.config_store.verify_pin(&req.pin).await {
        let mut attempts = state.pair_attempts.lock().await;
        let entry = attempts.entry(ip).or_insert(PairAttempt {
            failures: 0,
            locked_until: None,
        });
        entry.failures += 1;
        if entry.failures >= PAIR_MAX_FAILURES {
            entry.failures = 0;
            entry.locked_until = Some(Instant::now() + PAIR_COOLDOWN);
        }
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "Invalid pairing PIN" })),
        )
            .into_response();
    }

    state.pair_attempts.lock().await.remove(&ip);
    let (device, token) = match state
        .config_store
        .add_paired_device(&req.device_name, req.device_type, crate::models::DeviceEdge::Right)
        .await
    {
        Ok(res) => res,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    state.disconnect_device(&device.id).await;
    (state.on_device_paired)(device.clone());

    (
        StatusCode::OK,
        Json(serde_json::json!({
            "deviceId": device.id,
            "token": token,
            "assignedEdge": device.edge,
            "laptopName": state.laptop_name,
            "protocolVersion": PROTOCOL_VERSION,
        })),
    )
        .into_response()
}

async fn handle_status(State(state): State<LanServerState>, headers: HeaderMap) -> Response {
    let device = match authenticate(&state, &headers).await {
        Ok(d) => d,
        Err(r) => return r,
    };
    (
        StatusCode::OK,
        Json(serde_json::json!({
            "laptopName": state.laptop_name,
            "assignedEdge": device.edge,
            "protocolVersion": PROTOCOL_VERSION,
            "serverPort": state.port,
        })),
    )
        .into_response()
}

async fn handle_offer(
    State(state): State<LanServerState>,
    headers: HeaderMap,
    Json(req): Json<TransferOfferRequest>,
) -> Response {
    let device = match authenticate(&state, &headers).await {
        Ok(d) => d,
        Err(r) => return r,
    };
    match state
        .transfer_mgr
        .create_offer(&device.id, &device.name, device.edge, req)
        .await
    {
        Ok(res) => (StatusCode::CREATED, Json(res)).into_response(),
        Err(err) => error_response(err),
    }
}

async fn handle_head_file(
    State(state): State<LanServerState>,
    headers: HeaderMap,
    AxumPath((tid, fid)): AxumPath<(String, String)>,
) -> Response {
    let device = match authenticate(&state, &headers).await {
        Ok(d) => d,
        Err(r) => return r,
    };
    let owner = state.transfer_mgr.resolve_device_id(&tid).await;
    if owner.as_deref() != Some(device.id.as_str()) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let Some((bytes_received, file_size)) = state.transfer_mgr.get_file_status(&tid, &fid).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    (
        StatusCode::OK,
        [
            ("X-Bytes-Received", bytes_received.to_string()),
            ("X-File-Size", file_size.to_string()),
        ],
        Body::empty(),
    )
        .into_response()
}

async fn handle_put_chunk(
    State(state): State<LanServerState>,
    headers: HeaderMap,
    AxumPath((tid, fid)): AxumPath<(String, String)>,
    body: Body,
) -> Response {
    let device = match authenticate(&state, &headers).await {
        Ok(d) => d,
        Err(r) => return r,
    };
    let owner = state.transfer_mgr.resolve_device_id(&tid).await;
    if owner.as_deref() != Some(device.id.as_str()) {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Transfer not found" })),
        )
            .into_response();
    }
    let (offset, total_size) = match parse_content_range(&headers) {
        Ok(v) => v,
        Err(err) => return error_response(err),
    };
    match state
        .transfer_mgr
        .write_file_chunk(&tid, &fid, offset, total_size, body)
        .await
    {
        Ok(bytes_received) => (
            StatusCode::OK,
            Json(serde_json::json!({ "bytesReceived": bytes_received })),
        )
            .into_response(),
        Err(err) => error_response(err),
    }
}

async fn handle_complete(
    State(state): State<LanServerState>,
    headers: HeaderMap,
    AxumPath(tid): AxumPath<String>,
    Json(req): Json<TransferCompleteRequest>,
) -> Response {
    let device = match authenticate(&state, &headers).await {
        Ok(d) => d,
        Err(r) => return r,
    };
    let owner = state.transfer_mgr.resolve_device_id(&tid).await;
    if owner.as_deref() != Some(device.id.as_str()) {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Transfer not found" })),
        )
            .into_response();
    }
    match state.transfer_mgr.complete_transfer(&tid, req).await {
        Ok(record) => (StatusCode::OK, Json(strip_transfer(&record))).into_response(),
        Err(err) => error_response(err),
    }
}

async fn handle_cancel(
    State(state): State<LanServerState>,
    headers: HeaderMap,
    AxumPath(tid): AxumPath<String>,
) -> Response {
    let device = match authenticate(&state, &headers).await {
        Ok(d) => d,
        Err(r) => return r,
    };
    let owner = state.transfer_mgr.resolve_device_id(&tid).await;
    if owner.as_deref() != Some(device.id.as_str()) {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Transfer not found" })),
        )
            .into_response();
    }
    let _ = state.transfer_mgr.cancel_transfer(&tid).await;
    (StatusCode::OK, Json(serde_json::json!({ "ok": true }))).into_response()
}

#[derive(Deserialize)]
struct WsQuery {
    token: Option<String>,
}

async fn handle_ws(
    State(state): State<LanServerState>,
    headers: HeaderMap,
    Query(query): Query<WsQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    let token = extract_bearer(&headers).or(query.token);
    let Some(tok) = token else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let Some(device) = state.config_store.verify_token(&tok).await else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let dev_id = device.id.clone();
    ws.on_upgrade(move |socket| ws_session(state, dev_id, socket))
}

async fn ws_session(state: LanServerState, device_id: String, socket: WebSocket) {
    let (mut sink, mut stream) = socket.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    let ws_id = state
        .next_ws_id
        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);

    state
        .ws_clients
        .lock()
        .await
        .entry(device_id.clone())
        .or_default()
        .push((ws_id, tx));

    let write_task = tokio::spawn(async move {
        while let Some(msg) = rx.recv().await {
            if sink.send(Message::Text(msg)).await.is_err() {
                break;
            }
        }
    });

    while let Some(Ok(_)) = stream.next().await {
        // Client messages are ignored; server pushes events only.
    }

    write_task.abort();
    let mut clients = state.ws_clients.lock().await;
    if let Some(list) = clients.get_mut(&device_id) {
        list.retain(|(id, _)| *id != ws_id);
        if list.is_empty() {
            clients.remove(&device_id);
        }
    }
}

pub async fn start_lan_server(
    state: LanServerState,
    tls: &TlsIdentity,
    port: u16,
) -> Result<Handle, String> {
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();

    let tls_config = RustlsConfig::from_pem(
        tls.cert_pem.as_bytes().to_vec(),
        tls.key_pem.as_bytes().to_vec(),
    )
    .await
    .map_err(|e| format!("Failed to load TLS config: {e}"))?;

    let app = Router::new()
        .route("/send", get(handle_send_page).head(handle_send_page))
        .route("/api/pair", post(handle_pair))
        .route("/api/status", get(handle_status))
        .route("/api/transfers/offer", post(handle_offer))
        .route(
            "/api/transfers/:tid/files/:fid",
            head(handle_head_file).put(handle_put_chunk),
        )
        .route("/api/transfers/:tid/complete", post(handle_complete))
        .route("/api/transfers/:tid/cancel", post(handle_cancel))
        .route("/ws", get(handle_ws))
        .with_state(state);

    let addr: SocketAddr = format!("0.0.0.0:{port}")
        .parse()
        .map_err(|e| format!("Invalid bind address: {e}"))?;
    let handle = Handle::new();
    let server_handle = handle.clone();

    tokio::spawn(async move {
        let _ = axum_server::bind_rustls(addr, tls_config)
            .handle(server_handle)
            .serve(app.into_make_service_with_connect_info::<SocketAddr>())
            .await;
    });

    Ok(handle)
}
