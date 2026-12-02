use crate::manager::{
    CompareSessionsParams, CreateSessionParams, DaemonState, ForkSessionParams,
};
use crate::mcp::{handle_mcp_rpc, JsonRpcRequest};
use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Path, Query, State,
    },
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use baton_protocol::{ApprovalDecision, PromptAttachment, ReviewComment};
use futures::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;
use tower_http::cors::{Any, CorsLayer};

pub fn build_router(state: Arc<DaemonState>) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    Router::new()
        .route("/api/v1/health", get(health_handler))
        .route("/api/v1/agents", get(list_agents_handler))
        .route("/api/v1/agents/probe", post(probe_agents_handler))
        .route(
            "/api/v1/workspaces",
            get(list_workspaces_handler).post(add_workspace_handler),
        )
        .route(
            "/api/v1/sessions",
            get(list_sessions_handler).post(create_session_handler),
        )
        .route("/api/v1/sessions/compare", post(compare_sessions_handler))
        .route(
            "/api/v1/sessions/:id",
            get(get_session_handler)
                .patch(rename_session_handler)
                .delete(delete_session_handler),
        )
        .route("/api/v1/sessions/:id/messages", post(send_message_handler))
        .route("/api/v1/sessions/:id/stop", post(stop_session_handler))
        .route("/api/v1/sessions/:id/fork", post(fork_session_handler))
        .route(
            "/api/v1/sessions/:id/approvals/:approval_id",
            post(resolve_approval_handler),
        )
        .route("/api/v1/sessions/:id/diff", get(session_diff_handler))
        .route("/api/v1/sessions/:id/review", post(submit_review_handler))
        .route("/api/v1/sessions/:id/verify", post(verify_session_handler))
        .route("/api/v1/sessions/:id/merge", post(merge_session_handler))
        .route("/api/v1/conflicts", get(conflicts_handler))
        .route("/api/v1/voice/start", post(voice_start_handler))
        .route("/api/v1/voice/stop", post(voice_stop_handler))
        .route("/api/v1/voice/status", get(voice_status_handler))
        .route("/api/v1/ws", get(ws_handler))
        .route("/mcp/:session_token", post(mcp_http_handler))
        .with_state(state)
        .layer(cors)
}

struct ApiError(StatusCode, String);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (
            self.0,
            Json(json!({
                "ok": false,
                "error": self.1
            })),
        )
            .into_response()
    }
}

fn bad_req(err: impl std::fmt::Display) -> ApiError {
    let msg = err.to_string();
    if msg.contains("not found") {
        ApiError(StatusCode::NOT_FOUND, msg)
    } else {
        ApiError(StatusCode::BAD_REQUEST, msg)
    }
}

async fn health_handler(State(state): State<Arc<DaemonState>>) -> Json<Value> {
    let active = state.active_session_count().await;
    let latest_seq = state.store.latest_seq().unwrap_or(0);
    Json(json!({
        "ok": true,
        "status": "ok",
        "version": env!("CARGO_PKG_VERSION"),
        "port": state.current_port(),
        "pid": std::process::id(),
        "uptimeMs": state.started_at.elapsed().as_millis() as u64,
        "activeSessions": active,
        "latestSeq": latest_seq,
    }))
}

async fn list_agents_handler(State(state): State<Arc<DaemonState>>) -> Json<Value> {
    let agents = state.list_agents().await;
    Json(json!({ "agents": agents }))
}

async fn probe_agents_handler(State(state): State<Arc<DaemonState>>) -> Json<Value> {
    let agents = state.probe_agents().await;
    Json(json!({ "agents": agents }))
}

async fn list_workspaces_handler(
    State(state): State<Arc<DaemonState>>,
) -> Result<Json<Value>, ApiError> {
    let workspaces = state.list_workspaces().await.map_err(bad_req)?;
    Ok(Json(json!({ "workspaces": workspaces })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AddWorkspaceBody {
    path: String,
}

async fn add_workspace_handler(
    State(state): State<Arc<DaemonState>>,
    Json(body): Json<AddWorkspaceBody>,
) -> Result<Json<baton_protocol::WorkspaceEntry>, ApiError> {
    let ws = state.add_workspace(&body.path).await.map_err(bad_req)?;
    Ok(Json(ws))
}

async fn list_sessions_handler(
    State(state): State<Arc<DaemonState>>,
) -> Result<Json<Value>, ApiError> {
    let sessions = state.list_sessions().map_err(bad_req)?;
    Ok(Json(json!({ "sessions": sessions })))
}

async fn create_session_handler(
    State(state): State<Arc<DaemonState>>,
    Json(params): Json<CreateSessionParams>,
) -> Result<Json<crate::manager::SessionDetail>, ApiError> {
    let detail = state.create_session(params).await.map_err(bad_req)?;
    Ok(Json(detail))
}

async fn compare_sessions_handler(
    State(state): State<Arc<DaemonState>>,
    Json(params): Json<CompareSessionsParams>,
) -> Result<Json<Value>, ApiError> {
    let sessions = state.compare_sessions(params).await.map_err(bad_req)?;
    let group_id = sessions.first().and_then(|s| s.compare_group_id.clone());
    Ok(Json(json!({
        "compareGroupId": group_id,
        "sessions": sessions
    })))
}

async fn get_session_handler(
    State(state): State<Arc<DaemonState>>,
    Path(id): Path<String>,
) -> Result<Json<crate::manager::SessionDetail>, ApiError> {
    let detail = state.get_session_detail(&id).map_err(bad_req)?;
    Ok(Json(detail))
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct DeleteSessionQuery {
    #[serde(default)]
    cleanup_worktree: Option<bool>,
}

async fn delete_session_handler(
    State(state): State<Arc<DaemonState>>,
    Path(id): Path<String>,
    Query(query): Query<DeleteSessionQuery>,
) -> Result<Json<Value>, ApiError> {
    let cleanup = query.cleanup_worktree.unwrap_or(false);
    state.delete_session(&id, cleanup).await.map_err(bad_req)?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SendMessageBody {
    text: String,
    #[serde(default)]
    attachments: Vec<PromptAttachment>,
    #[serde(default)]
    steer: bool,
}

async fn send_message_handler(
    State(state): State<Arc<DaemonState>>,
    Path(id): Path<String>,
    Json(body): Json<SendMessageBody>,
) -> Result<Json<Value>, ApiError> {
    let (turn_id, item, _) = state
        .send_message(&id, body.text, body.attachments, body.steer)
        .await
        .map_err(bad_req)?;
    Ok(Json(json!({
        "ok": true,
        "turnId": turn_id,
        "item": item
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RenameSessionBody {
    title: String,
}

async fn rename_session_handler(
    State(state): State<Arc<DaemonState>>,
    Path(id): Path<String>,
    Json(body): Json<RenameSessionBody>,
) -> Result<Json<Value>, ApiError> {
    let session = state.rename_session(&id, body.title).await.map_err(bad_req)?;
    Ok(Json(json!({ "ok": true, "session": session })))
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct StopSessionBody {
    #[serde(default)]
    force: bool,
}

async fn stop_session_handler(
    State(state): State<Arc<DaemonState>>,
    Path(id): Path<String>,
    body: Option<Json<StopSessionBody>>,
) -> Result<Json<Value>, ApiError> {
    let force = body.map(|b| b.force).unwrap_or(false);
    let session = state.stop_session(&id, force).await.map_err(bad_req)?;
    Ok(Json(json!({ "ok": true, "session": session })))
}

async fn fork_session_handler(
    State(state): State<Arc<DaemonState>>,
    Path(id): Path<String>,
    Json(params): Json<ForkSessionParams>,
) -> Result<Json<baton_protocol::SessionSummary>, ApiError> {
    let forked = state.fork_session(&id, params).await.map_err(bad_req)?;
    Ok(Json(forked))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResolveApprovalBody {
    decision: ApprovalDecision,
    #[serde(default)]
    reason: Option<String>,
}

async fn resolve_approval_handler(
    State(state): State<Arc<DaemonState>>,
    Path((id, approval_id)): Path<(String, String)>,
    Json(body): Json<ResolveApprovalBody>,
) -> Result<Json<Value>, ApiError> {
    state
        .resolve_approval(&id, &approval_id, body.decision, body.reason)
        .await
        .map_err(bad_req)?;
    Ok(Json(json!({ "ok": true })))
}

async fn session_diff_handler(
    State(state): State<Arc<DaemonState>>,
    Path(id): Path<String>,
) -> Result<Json<baton_protocol::SessionDiff>, ApiError> {
    let diff = state.session_diff(&id).await.map_err(bad_req)?;
    Ok(Json(diff))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SubmitReviewBody {
    #[serde(default)]
    comments: Vec<ReviewComment>,
    #[serde(default)]
    summary: Option<String>,
}

async fn submit_review_handler(
    State(state): State<Arc<DaemonState>>,
    Path(id): Path<String>,
    Json(body): Json<SubmitReviewBody>,
) -> Result<Json<Value>, ApiError> {
    let item = state
        .submit_review(&id, body.comments, body.summary)
        .await
        .map_err(bad_req)?;
    Ok(Json(json!({ "ok": true, "item": item })))
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct VerifySessionBody {
    #[serde(default)]
    commands: Option<Vec<String>>,
}

async fn verify_session_handler(
    State(state): State<Arc<DaemonState>>,
    Path(id): Path<String>,
    body: Option<Json<VerifySessionBody>>,
) -> Result<Json<baton_protocol::VerificationResult>, ApiError> {
    let cmds = body.and_then(|b| b.0.commands);
    let result = state.verify_session(&id, cmds).await.map_err(bad_req)?;
    Ok(Json(result))
}

async fn merge_session_handler(
    State(state): State<Arc<DaemonState>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let res = state.merge_session(&id).await.map_err(bad_req)?;
    Ok(Json(json!({
        "ok": res.merged,
        "merged": res.merged,
        "branch": res.branch,
        "commit": res.commit,
        "message": res.summary,
        "filesChanged": res.files_changed
    })))
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct ConflictsQuery {
    #[serde(default)]
    workspace_path: Option<String>,
}

async fn conflicts_handler(
    State(state): State<Arc<DaemonState>>,
    Query(query): Query<ConflictsQuery>,
) -> Result<Json<Value>, ApiError> {
    let conflicts = state
        .get_conflicts(query.workspace_path.as_deref())
        .await
        .map_err(bad_req)?;
    Ok(Json(json!({ "conflicts": conflicts })))
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct VoiceStartBody {
    #[serde(default)]
    locale: Option<String>,
}

async fn voice_start_handler(
    State(state): State<Arc<DaemonState>>,
    body: Option<Json<VoiceStartBody>>,
) -> Result<Json<baton_protocol::VoiceStatus>, ApiError> {
    let locale = body.and_then(|b| b.0.locale);
    let status = state.voice.start(locale).await.map_err(bad_req)?;
    Ok(Json(status))
}

async fn voice_stop_handler(
    State(state): State<Arc<DaemonState>>,
) -> Result<Json<baton_protocol::VoiceStatus>, ApiError> {
    let status = state.voice.stop().await.map_err(bad_req)?;
    Ok(Json(status))
}

async fn voice_status_handler(
    State(state): State<Arc<DaemonState>>,
) -> Json<baton_protocol::VoiceStatus> {
    Json(state.voice.get_status().await)
}

#[derive(Debug, Deserialize, Default)]
struct WsQuery {
    since: Option<u64>,
}

async fn ws_handler(
    ws: WebSocketUpgrade,
    State(state): State<Arc<DaemonState>>,
    Query(query): Query<WsQuery>,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_ws_connection(socket, state, query.since))
}

async fn handle_ws_connection(
    socket: WebSocket,
    state: Arc<DaemonState>,
    since: Option<u64>,
) {
    // Subscribe before querying replay history so zero events are missed in the gap!
    let mut rx = state.event_tx.subscribe();
    let (mut sender, mut receiver) = socket.split();

    let mut highest_sent: u64 = 0;

    if let Some(since_seq) = since {
        if let Ok(replayed) = state.store.events_since(since_seq, 5000) {
            for env in replayed {
                highest_sent = highest_sent.max(env.seq);
                if let Ok(txt) = serde_json::to_string(&env) {
                    if sender.send(Message::Text(txt.into())).await.is_err() {
                        return;
                    }
                }
            }
        }
    } else {
        highest_sent = state.store.latest_seq().unwrap_or(0);
    }

    loop {
        tokio::select! {
            ev = rx.recv() => {
                match ev {
                    Ok(env) => {
                        if env.seq <= highest_sent {
                            continue;
                        }
                        highest_sent = env.seq;
                        if let Ok(txt) = serde_json::to_string(&env) {
                            if sender.send(Message::Text(txt.into())).await.is_err() {
                                break;
                            }
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                        if let Ok(catchup) = state.store.events_since(highest_sent, 2000) {
                            for env in catchup {
                                highest_sent = highest_sent.max(env.seq);
                                if let Ok(txt) = serde_json::to_string(&env) {
                                    if sender.send(Message::Text(txt.into())).await.is_err() {
                                        return;
                                    }
                                }
                            }
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
            incoming = receiver.next() => {
                match incoming {
                    Some(Ok(Message::Ping(payload))) => {
                        if sender.send(Message::Pong(payload)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Err(_)) => break,
                    _ => {}
                }
            }
        }
    }
}

async fn mcp_http_handler(
    State(state): State<Arc<DaemonState>>,
    Path(session_token): Path<String>,
    Json(req): Json<JsonRpcRequest>,
) -> Response {
    match handle_mcp_rpc(&state, &session_token, req).await {
        Some(resp) => (StatusCode::OK, Json(resp)).into_response(),
        None => StatusCode::NO_CONTENT.into_response(),
    }
}
