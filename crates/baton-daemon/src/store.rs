use anyhow::{Context, Result};
use baton_protocol::{
    now_ms, ApprovalDecision, ApprovalRequest, ApprovalRisk, DaemonEnvelope, DaemonEvent,
    RuntimeMode, SessionStatus, SessionSummary, ToolStatus, TranscriptItem, TranscriptKind,
    TranscriptRole, UsageStats, WorkspaceEntry,
};
use rusqlite::{params, Connection, OptionalExtension};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[derive(Debug, Clone)]
pub struct StoredSessionMeta {
    pub summary: SessionSummary,
    pub system_prompt: Option<String>,
    pub resume_token: Option<String>,
    pub mcp_token: String,
}

pub struct DaemonStore {
    conn: Mutex<Connection>,
    sessions_log_dir: PathBuf,
}

impl DaemonStore {
    pub fn open(data_dir: &Path) -> Result<Self> {
        fs::create_dir_all(data_dir)
            .with_context(|| format!("failed to create data dir {}", data_dir.display()))?;
        let sessions_log_dir = data_dir.join("sessions");
        fs::create_dir_all(&sessions_log_dir)?;

        let db_path = data_dir.join("baton.db");
        let conn = Connection::open(&db_path)
            .with_context(|| format!("failed to open sqlite db {}", db_path.display()))?;

        conn.execute_batch(
            r#"
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA busy_timeout = 5000;
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS workspaces (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                path TEXT NOT NULL UNIQUE,
                last_opened_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sessions (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                agent_id TEXT NOT NULL,
                model_id TEXT,
                effort TEXT,
                runtime_mode TEXT NOT NULL,
                status TEXT NOT NULL,
                workspace_path TEXT NOT NULL,
                worktree_path TEXT,
                branch TEXT,
                base_branch TEXT,
                use_worktree INTEGER NOT NULL DEFAULT 0,
                parent_session_id TEXT,
                forked_from_session_id TEXT,
                forked_up_to_item_id TEXT,
                compare_group_id TEXT,
                unread INTEGER NOT NULL DEFAULT 0,
                last_error TEXT,
                system_prompt TEXT,
                resume_token TEXT,
                mcp_token TEXT NOT NULL UNIQUE,
                usage_json TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS transcript_items (
                seq INTEGER PRIMARY KEY AUTOINCREMENT,
                id TEXT NOT NULL UNIQUE,
                session_id TEXT NOT NULL,
                turn_id TEXT,
                role TEXT NOT NULL,
                kind TEXT NOT NULL,
                text TEXT NOT NULL,
                tool_name TEXT,
                tool_args_json TEXT,
                tool_status TEXT,
                tool_output TEXT,
                child_session_id TEXT,
                streaming INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL,
                usage_json TEXT,
                FOREIGN KEY(session_id) REFERENCES sessions(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_transcript_session_seq ON transcript_items(session_id, seq);

            CREATE TABLE IF NOT EXISTS approvals (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                tool_name TEXT NOT NULL,
                title TEXT NOT NULL,
                description TEXT NOT NULL,
                input_preview TEXT NOT NULL,
                risk TEXT NOT NULL,
                status TEXT NOT NULL,
                decision TEXT,
                reason TEXT,
                created_at INTEGER NOT NULL,
                resolved_at INTEGER,
                FOREIGN KEY(session_id) REFERENCES sessions(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_approvals_session_status ON approvals(session_id, status);

            CREATE TABLE IF NOT EXISTS event_log (
                seq INTEGER PRIMARY KEY AUTOINCREMENT,
                timestamp INTEGER NOT NULL,
                payload_json TEXT NOT NULL
            );
            "#,
        )?;

        // Reset transient active statuses from any previous daemon instance (preserve waiting_approval only if rehydrated, or mark idle if orphaned).
        conn.execute(
            "UPDATE sessions SET status = 'idle' WHERE status IN ('starting', 'running')",
            [],
        )?;
        conn.execute(
            "UPDATE transcript_items SET streaming = 0 WHERE streaming != 0",
            [],
        )?;

        Ok(Self {
            conn: Mutex::new(conn),
            sessions_log_dir,
        })
    }

    pub fn append_session_jsonl(&self, session_id: &str, record: &serde_json::Value) {
        let log_path = self.sessions_log_dir.join(format!("{session_id}.jsonl"));
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(log_path) {
            if let Ok(line) = serde_json::to_string(record) {
                let _ = writeln!(file, "{line}");
            }
        }
    }

    pub fn record_event(&self, event: DaemonEvent) -> Result<DaemonEnvelope> {
        let timestamp = now_ms();
        let event_json = serde_json::to_string(&event)?;
        let session_id_for_log = match &event {
            DaemonEvent::SessionUpsert { session } => Some(session.id.clone()),
            DaemonEvent::SessionDeleted { session_id } => Some(session_id.clone()),
            DaemonEvent::TranscriptUpsert { session_id, .. } => Some(session_id.clone()),
            DaemonEvent::TranscriptDelta { session_id, .. } => Some(session_id.clone()),
            DaemonEvent::ApprovalRequested { session_id, .. } => Some(session_id.clone()),
            DaemonEvent::ApprovalResolved { session_id, .. } => Some(session_id.clone()),
            _ => None,
        };

        let seq = {
            let conn = self.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO event_log (timestamp, payload_json) VALUES (?1, ?2)",
                params![timestamp, event_json],
            )?;
            conn.last_insert_rowid() as u64
        };

        let envelope = DaemonEnvelope {
            seq,
            timestamp,
            event,
        };

        if let Some(sid) = session_id_for_log {
            if let Ok(val) = serde_json::to_value(&envelope) {
                self.append_session_jsonl(&sid, &val);
            }
        }

        Ok(envelope)
    }

    pub fn events_since(&self, since_seq: u64, limit: usize) -> Result<Vec<DaemonEnvelope>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT seq, timestamp, payload_json FROM event_log WHERE seq > ?1 ORDER BY seq ASC LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![since_seq as i64, limit as i64], |row| {
            let seq: i64 = row.get(0)?;
            let timestamp: i64 = row.get(1)?;
            let payload_json: String = row.get(2)?;
            Ok((seq as u64, timestamp, payload_json))
        })?;

        let mut out = Vec::new();
        for row in rows {
            let (seq, timestamp, payload_json) = row?;
            if let Ok(event) = serde_json::from_str::<DaemonEvent>(&payload_json) {
                out.push(DaemonEnvelope {
                    seq,
                    timestamp,
                    event,
                });
            }
        }
        Ok(out)
    }

    pub fn latest_seq(&self) -> Result<u64> {
        let conn = self.conn.lock().unwrap();
        let seq: Option<i64> = conn
            .query_row("SELECT MAX(seq) FROM event_log", [], |r| r.get(0))
            .optional()?
            .flatten();
        Ok(seq.unwrap_or(0) as u64)
    }

    // ── Workspaces ──────────────────────────────────────────────────────────

    pub fn upsert_workspace(&self, id: &str, name: &str, path: &str) -> Result<i64> {
        let ts = now_ms();
        let conn = self.conn.lock().unwrap();
        conn.execute(
            r#"
            INSERT INTO workspaces (id, name, path, last_opened_at)
            VALUES (?1, ?2, ?3, ?4)
            ON CONFLICT(path) DO UPDATE SET
                name = excluded.name,
                last_opened_at = excluded.last_opened_at
            "#,
            params![id, name, path, ts],
        )?;
        Ok(ts)
    }

    pub fn list_raw_workspaces(&self) -> Result<Vec<(String, String, String, i64)>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, name, path, last_opened_at FROM workspaces ORDER BY last_opened_at DESC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    // ── Sessions ────────────────────────────────────────────────────────────

    pub fn insert_session(&self, meta: &StoredSessionMeta) -> Result<()> {
        let s = &meta.summary;
        let runtime_mode = serde_json::to_string(&s.runtime_mode)?;
        let status = serde_json::to_string(&s.status)?;
        let usage_json = serde_json::to_string(&s.usage)?;
        let conn = self.conn.lock().unwrap();
        conn.execute(
            r#"
            INSERT INTO sessions (
                id, title, agent_id, model_id, effort, runtime_mode, status,
                workspace_path, worktree_path, branch, base_branch, use_worktree,
                parent_session_id, forked_from_session_id, forked_up_to_item_id,
                compare_group_id, unread, last_error, system_prompt, resume_token,
                mcp_token, usage_json, created_at, updated_at
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7,
                ?8, ?9, ?10, ?11, ?12,
                ?13, ?14, ?15,
                ?16, ?17, ?18, ?19, ?20,
                ?21, ?22, ?23, ?24
            )
            "#,
            params![
                s.id,
                s.title,
                s.agent_id,
                s.model_id,
                s.effort,
                runtime_mode,
                status,
                s.workspace_path,
                s.worktree_path,
                s.branch,
                s.base_branch,
                s.use_worktree as i32,
                s.parent_session_id,
                s.forked_from_session_id,
                s.forked_up_to_item_id,
                s.compare_group_id,
                s.unread as i32,
                s.last_error,
                meta.system_prompt,
                meta.resume_token,
                meta.mcp_token,
                usage_json,
                s.created_at,
                s.updated_at,
            ],
        )?;
        Ok(())
    }

    pub fn update_session_summary(&self, s: &SessionSummary) -> Result<()> {
        let runtime_mode = serde_json::to_string(&s.runtime_mode)?;
        let status = serde_json::to_string(&s.status)?;
        let usage_json = serde_json::to_string(&s.usage)?;
        let conn = self.conn.lock().unwrap();
        conn.execute(
            r#"
            UPDATE sessions SET
                title = ?2,
                model_id = ?3,
                effort = ?4,
                runtime_mode = ?5,
                status = ?6,
                worktree_path = ?7,
                branch = ?8,
                base_branch = ?9,
                use_worktree = ?10,
                unread = ?11,
                last_error = ?12,
                usage_json = ?13,
                updated_at = ?14
            WHERE id = ?1
            "#,
            params![
                s.id,
                s.title,
                s.model_id,
                s.effort,
                runtime_mode,
                status,
                s.worktree_path,
                s.branch,
                s.base_branch,
                s.use_worktree as i32,
                s.unread as i32,
                s.last_error,
                usage_json,
                s.updated_at,
            ],
        )?;
        Ok(())
    }

    pub fn update_resume_token(&self, session_id: &str, token: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE sessions SET resume_token = ?2, updated_at = ?3 WHERE id = ?1",
            params![session_id, token, now_ms()],
        )?;
        Ok(())
    }

    pub fn delete_session(&self, session_id: &str) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let affected = conn.execute("DELETE FROM sessions WHERE id = ?1", params![session_id])?;
        Ok(affected > 0)
    }

    fn row_to_session_meta(row: &rusqlite::Row<'_>) -> rusqlite::Result<StoredSessionMeta> {
        let runtime_mode_str: String = row.get(5)?;
        let status_str: String = row.get(6)?;
        let usage_json: String = row.get(21)?;
        let pending_approval_count: i64 = row.get(24)?;

        let runtime_mode: RuntimeMode =
            serde_json::from_str(&runtime_mode_str).unwrap_or_default();
        let status: SessionStatus = serde_json::from_str(&status_str).unwrap_or_default();
        let usage: UsageStats = serde_json::from_str(&usage_json).unwrap_or_default();

        Ok(StoredSessionMeta {
            summary: SessionSummary {
                id: row.get(0)?,
                title: row.get(1)?,
                agent_id: row.get(2)?,
                model_id: row.get(3)?,
                effort: row.get(4)?,
                runtime_mode,
                status,
                workspace_path: row.get(7)?,
                worktree_path: row.get(8)?,
                branch: row.get(9)?,
                base_branch: row.get(10)?,
                use_worktree: row.get::<_, i32>(11)? != 0,
                parent_session_id: row.get(12)?,
                forked_from_session_id: row.get(13)?,
                forked_up_to_item_id: row.get(14)?,
                compare_group_id: row.get(15)?,
                unread: row.get::<_, i32>(16)? != 0,
                last_error: row.get(17)?,
                pending_approval_count: pending_approval_count.max(0) as usize,
                created_at: row.get(22)?,
                updated_at: row.get(23)?,
                usage,
            },
            system_prompt: row.get(18)?,
            resume_token: row.get(19)?,
            mcp_token: row.get(20)?,
        })
    }

    const SESSION_SELECT: &'static str = r#"
        SELECT
            s.id, s.title, s.agent_id, s.model_id, s.effort, s.runtime_mode, s.status,
            s.workspace_path, s.worktree_path, s.branch, s.base_branch, s.use_worktree,
            s.parent_session_id, s.forked_from_session_id, s.forked_up_to_item_id,
            s.compare_group_id, s.unread, s.last_error, s.system_prompt, s.resume_token,
            s.mcp_token, s.usage_json, s.created_at, s.updated_at,
            (SELECT COUNT(*) FROM approvals a WHERE a.session_id = s.id AND a.status = 'pending') AS pending_cnt
        FROM sessions s
    "#;

    pub fn get_session_meta(&self, session_id: &str) -> Result<Option<StoredSessionMeta>> {
        let conn = self.conn.lock().unwrap();
        let sql = format!("{} WHERE s.id = ?1", Self::SESSION_SELECT);
        let meta = conn
            .query_row(&sql, params![session_id], Self::row_to_session_meta)
            .optional()?;
        Ok(meta)
    }

    pub fn get_session_by_mcp_token(&self, mcp_token: &str) -> Result<Option<StoredSessionMeta>> {
        let conn = self.conn.lock().unwrap();
        let sql = format!("{} WHERE s.mcp_token = ?1", Self::SESSION_SELECT);
        let meta = conn
            .query_row(&sql, params![mcp_token], Self::row_to_session_meta)
            .optional()?;
        Ok(meta)
    }

    pub fn list_sessions(&self) -> Result<Vec<SessionSummary>> {
        let conn = self.conn.lock().unwrap();
        let sql = format!("{} ORDER BY s.updated_at DESC", Self::SESSION_SELECT);
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([], Self::row_to_session_meta)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?.summary);
        }
        Ok(out)
    }

    // ── Transcript Items ────────────────────────────────────────────────────

    pub fn upsert_transcript_item(&self, item: &TranscriptItem) -> Result<()> {
        let role = serde_json::to_string(&item.role)?;
        let kind = serde_json::to_string(&item.kind)?;
        let tool_args_json = item
            .tool_args
            .as_ref()
            .map(serde_json::to_string)
            .transpose()?;
        let tool_status = item
            .tool_status
            .as_ref()
            .map(serde_json::to_string)
            .transpose()?;
        let usage_json = item.usage.as_ref().map(serde_json::to_string).transpose()?;

        let conn = self.conn.lock().unwrap();
        conn.execute(
            r#"
            INSERT INTO transcript_items (
                id, session_id, turn_id, role, kind, text,
                tool_name, tool_args_json, tool_status, tool_output,
                child_session_id, streaming, created_at, usage_json
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6,
                ?7, ?8, ?9, ?10,
                ?11, ?12, ?13, ?14
            )
            ON CONFLICT(id) DO UPDATE SET
                text = excluded.text,
                tool_name = COALESCE(excluded.tool_name, transcript_items.tool_name),
                tool_args_json = COALESCE(excluded.tool_args_json, transcript_items.tool_args_json),
                tool_status = COALESCE(excluded.tool_status, transcript_items.tool_status),
                tool_output = COALESCE(excluded.tool_output, transcript_items.tool_output),
                child_session_id = COALESCE(excluded.child_session_id, transcript_items.child_session_id),
                streaming = excluded.streaming,
                usage_json = COALESCE(excluded.usage_json, transcript_items.usage_json)
            "#,
            params![
                item.id,
                item.session_id,
                item.turn_id,
                role,
                kind,
                item.text,
                item.tool_name,
                tool_args_json,
                tool_status,
                item.tool_output,
                item.child_session_id,
                item.streaming as i32,
                item.created_at,
                usage_json,
            ],
        )?;
        Ok(())
    }

    pub fn append_transcript_delta(
        &self,
        session_id: &str,
        item_id: &str,
        turn_id: Option<&str>,
        role: TranscriptRole,
        kind: TranscriptKind,
        delta: &str,
    ) -> Result<TranscriptItem> {
        let existing = self.get_transcript_item(item_id)?;
        let updated = match existing {
            Some(mut item) => {
                item.text.push_str(delta);
                item.streaming = true;
                item
            }
            None => TranscriptItem {
                id: item_id.to_string(),
                session_id: session_id.to_string(),
                turn_id: turn_id.map(ToString::to_string),
                role,
                kind,
                text: delta.to_string(),
                tool_name: None,
                tool_args: None,
                tool_status: None,
                tool_output: None,
                child_session_id: None,
                streaming: true,
                created_at: now_ms(),
                usage: None,
            },
        };
        self.upsert_transcript_item(&updated)?;
        Ok(updated)
    }

    pub fn complete_transcript_item(
        &self,
        item_id: &str,
        usage: Option<UsageStats>,
    ) -> Result<Option<TranscriptItem>> {
        let Some(mut item) = self.get_transcript_item(item_id)? else {
            return Ok(None);
        };
        item.streaming = false;
        if usage.is_some() {
            item.usage = usage;
        }
        self.upsert_transcript_item(&item)?;
        Ok(Some(item))
    }

    fn row_to_transcript_item(row: &rusqlite::Row<'_>) -> rusqlite::Result<TranscriptItem> {
        let role_str: String = row.get(3)?;
        let kind_str: String = row.get(4)?;
        let tool_args_json: Option<String> = row.get(7)?;
        let tool_status_str: Option<String> = row.get(8)?;
        let usage_json: Option<String> = row.get(13)?;

        Ok(TranscriptItem {
            id: row.get(0)?,
            session_id: row.get(1)?,
            turn_id: row.get(2)?,
            role: serde_json::from_str(&role_str).unwrap_or_default(),
            kind: serde_json::from_str(&kind_str).unwrap_or_default(),
            text: row.get(5)?,
            tool_name: row.get(6)?,
            tool_args: tool_args_json.and_then(|s| serde_json::from_str(&s).ok()),
            tool_status: tool_status_str
                .and_then(|s| serde_json::from_str::<ToolStatus>(&s).ok()),
            tool_output: row.get(9)?,
            child_session_id: row.get(10)?,
            streaming: row.get::<_, i32>(11)? != 0,
            created_at: row.get(12)?,
            usage: usage_json.and_then(|s| serde_json::from_str(&s).ok()),
        })
    }

    pub fn get_transcript_item(&self, item_id: &str) -> Result<Option<TranscriptItem>> {
        let conn = self.conn.lock().unwrap();
        let item = conn
            .query_row(
                r#"
                SELECT id, session_id, turn_id, role, kind, text,
                       tool_name, tool_args_json, tool_status, tool_output,
                       child_session_id, streaming, created_at, usage_json
                FROM transcript_items
                WHERE id = ?1
                "#,
                params![item_id],
                Self::row_to_transcript_item,
            )
            .optional()?;
        Ok(item)
    }

    pub fn list_transcript_items(&self, session_id: &str) -> Result<Vec<TranscriptItem>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            r#"
            SELECT id, session_id, turn_id, role, kind, text,
                   tool_name, tool_args_json, tool_status, tool_output,
                   child_session_id, streaming, created_at, usage_json
            FROM transcript_items
            WHERE session_id = ?1
            ORDER BY seq ASC
            "#,
        )?;
        let rows = stmt.query_map(params![session_id], Self::row_to_transcript_item)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    // ── Approvals ───────────────────────────────────────────────────────────

    pub fn insert_approval(&self, req: &ApprovalRequest) -> Result<()> {
        let risk = serde_json::to_string(&req.risk)?;
        let conn = self.conn.lock().unwrap();
        conn.execute(
            r#"
            INSERT OR REPLACE INTO approvals (
                id, session_id, tool_name, title, description,
                input_preview, risk, status, created_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'pending', ?8)
            "#,
            params![
                req.id,
                req.session_id,
                req.tool_name,
                req.title,
                req.description,
                req.input_preview,
                risk,
                req.created_at,
            ],
        )?;
        Ok(())
    }

    pub fn resolve_approval(
        &self,
        approval_id: &str,
        decision: ApprovalDecision,
        reason: Option<&str>,
    ) -> Result<bool> {
        let dec = serde_json::to_string(&decision)?;
        let conn = self.conn.lock().unwrap();
        let rows = conn.execute(
            r#"
            UPDATE approvals
            SET status = 'resolved', decision = ?2, reason = ?3, resolved_at = ?4
            WHERE id = ?1 AND status = 'pending'
            "#,
            params![approval_id, dec, reason, now_ms()],
        )?;
        Ok(rows > 0)
    }

    pub fn list_pending_approvals(&self, session_id: &str) -> Result<Vec<ApprovalRequest>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            r#"
            SELECT id, session_id, tool_name, title, description, input_preview, risk, created_at
            FROM approvals
            WHERE session_id = ?1 AND status = 'pending'
            ORDER BY created_at ASC
            "#,
        )?;
        let rows = stmt.query_map(params![session_id], |row| {
            let risk_str: String = row.get(6)?;
            let risk: ApprovalRisk = serde_json::from_str(&risk_str).unwrap_or_default();
            Ok(ApprovalRequest {
                id: row.get(0)?,
                session_id: row.get(1)?,
                tool_name: row.get(2)?,
                title: row.get(3)?,
                description: row.get(4)?,
                input_preview: row.get(5)?,
                risk,
                created_at: row.get(7)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn hydrate_workspace_entry(
        id: String,
        name: String,
        path: String,
        is_git_repo: bool,
        branch: Option<String>,
        dirty_files: usize,
        last_opened_at: i64,
    ) -> WorkspaceEntry {
        WorkspaceEntry {
            id,
            name,
            path,
            is_git_repo,
            branch,
            dirty_files,
            last_opened_at,
        }
    }
}
