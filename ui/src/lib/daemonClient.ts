import type {
  AgentCatalogEntry,
  ApprovalDecision,
  CompareSessionsRequest,
  ConflictEntry,
  CreateSessionRequest,
  DaemonEnvelope,
  DaemonEvent,
  ForkSessionRequest,
  ReviewComment,
  SessionDetailResponse,
  SessionDiff,
  SessionSummary,
  VerificationResult,
  VoiceStatus,
  WorkspaceEntry,
} from '../types/protocol';

const DEFAULT_DAEMON_URL = 'http://127.0.0.1:19420';

export function resolveDaemonBaseUrl(): string {
  if (typeof window !== 'undefined' && window.__BATON_DAEMON_URL__) {
    return window.__BATON_DAEMON_URL__.replace(/\/+$/, '');
  }
  const envUrl = import.meta.env.VITE_DAEMON_URL as string | undefined;
  if (envUrl && envUrl.trim()) {
    return envUrl.trim().replace(/\/+$/, '');
  }
  return DEFAULT_DAEMON_URL;
}

export function resolveDaemonWsUrl(baseUrl: string, sinceSeq: number): string {
  const wsBase = baseUrl.replace(/^http/i, 'ws');
  const query = sinceSeq > 0 ? `?since=${sinceSeq}` : '';
  return `${wsBase}/api/v1/ws${query}`;
}

function unwrapArray<T>(data: unknown, key: string): T[] {
  if (Array.isArray(data)) return data as T[];
  if (data && typeof data === 'object' && Array.isArray((data as Record<string, unknown>)[key])) {
    return (data as Record<string, unknown>)[key] as T[];
  }
  return [];
}

async function requestJson<T>(
  baseUrl: string,
  path: string,
  init?: RequestInit,
  timeoutMs = 12000
): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers || {}),
      },
      signal: controller.signal,
    });
    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(errText || `HTTP ${response.status}`);
    }
    if (response.status === 204) {
      return undefined as T;
    }
    return (await response.json()) as T;
  } finally {
    window.clearTimeout(timer);
  }
}

export class BatonDaemonClient {
  private baseUrl: string;

  constructor(baseUrl = resolveDaemonBaseUrl()) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  getUrl(): string {
    return this.baseUrl;
  }

  setUrl(url: string): void {
    this.baseUrl = url.replace(/\/+$/, '');
  }

  async health(): Promise<{ ok: boolean; version?: string }> {
    const res = await requestJson<Record<string, unknown>>(
      this.baseUrl,
      '/api/v1/health',
      undefined,
      2500
    );
    return {
      ok: Boolean(res?.ok ?? (res?.status ? res.status === 'ok' : true)),
      version: typeof res?.version === 'string' ? res.version : undefined,
    };
  }

  async listAgents(): Promise<AgentCatalogEntry[]> {
    const raw = await requestJson<unknown>(this.baseUrl, '/api/v1/agents');
    return unwrapArray<AgentCatalogEntry>(raw, 'agents');
  }

  async probeAgents(): Promise<AgentCatalogEntry[]> {
    const raw = await requestJson<unknown>(
      this.baseUrl,
      '/api/v1/agents/probe',
      { method: 'POST', body: '{}' },
      25000
    );
    return unwrapArray<AgentCatalogEntry>(raw, 'agents');
  }

  async listWorkspaces(): Promise<WorkspaceEntry[]> {
    const raw = await requestJson<unknown>(this.baseUrl, '/api/v1/workspaces');
    return unwrapArray<WorkspaceEntry>(raw, 'workspaces');
  }

  async addWorkspace(path: string): Promise<WorkspaceEntry> {
    const raw = await requestJson<WorkspaceEntry | { workspace: WorkspaceEntry }>(
      this.baseUrl,
      '/api/v1/workspaces',
      {
        method: 'POST',
        body: JSON.stringify({ path }),
      }
    );
    if (raw && typeof raw === 'object' && 'workspace' in raw) {
      return raw.workspace;
    }
    return raw;
  }

  async listSessions(): Promise<SessionSummary[]> {
    const raw = await requestJson<unknown>(this.baseUrl, '/api/v1/sessions');
    return unwrapArray<SessionSummary>(raw, 'sessions');
  }

  async getSession(sessionId: string): Promise<SessionDetailResponse> {
    const raw = await requestJson<
      SessionDetailResponse & { items?: SessionDetailResponse['messages']; transcript?: SessionDetailResponse['messages'] }
    >(this.baseUrl, `/api/v1/sessions/${encodeURIComponent(sessionId)}`);
    return {
      session: raw.session,
      messages: raw.messages || raw.items || raw.transcript || [],
      pendingApprovals: raw.pendingApprovals || [],
    };
  }

  async createSession(req: CreateSessionRequest): Promise<SessionDetailResponse> {
    const raw = await requestJson<
      | SessionDetailResponse
      | SessionSummary
    >(
      this.baseUrl,
      '/api/v1/sessions',
      {
        method: 'POST',
        body: JSON.stringify(req),
      },
      25000
    );
    if ('session' in raw) {
      return {
        session: raw.session,
        messages: raw.messages || [],
        pendingApprovals: raw.pendingApprovals || [],
      };
    }
    return {
      session: raw,
      messages: [],
      pendingApprovals: [],
    };
  }

  async compareSessions(req: CompareSessionsRequest): Promise<SessionSummary[]> {
    const raw = await requestJson<unknown>(
      this.baseUrl,
      '/api/v1/sessions/compare',
      {
        method: 'POST',
        body: JSON.stringify(req),
      },
      30000
    );
    return unwrapArray<SessionSummary>(raw, 'sessions');
  }

  async sendMessage(
    sessionId: string,
    text: string,
    steer = false
  ): Promise<void> {
    await requestJson(
      this.baseUrl,
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({ text, attachments: [], steer }),
      },
      20000
    );
  }

  async stopSession(sessionId: string, force = false): Promise<void> {
    await requestJson(
      this.baseUrl,
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/stop`,
      {
        method: 'POST',
        body: JSON.stringify({ force }),
      }
    );
  }

  async forkSession(
    sessionId: string,
    req: ForkSessionRequest
  ): Promise<SessionSummary> {
    const raw = await requestJson<SessionSummary | { session: SessionSummary }>(
      this.baseUrl,
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/fork`,
      {
        method: 'POST',
        body: JSON.stringify(req),
      },
      20000
    );
    if (raw && typeof raw === 'object' && 'session' in raw) {
      return raw.session;
    }
    return raw;
  }

  async renameSession(sessionId: string, title: string): Promise<SessionSummary> {
    const raw = await requestJson<SessionSummary | { session: SessionSummary }>(
      this.baseUrl,
      `/api/v1/sessions/${encodeURIComponent(sessionId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ title }),
      }
    );
    if (raw && typeof raw === 'object' && 'session' in raw) {
      return raw.session;
    }
    return raw;
  }

  async deleteSession(sessionId: string, cleanupWorktree = true): Promise<void> {
    const qs = cleanupWorktree ? '?cleanupWorktree=true' : '';
    await requestJson(
      this.baseUrl,
      `/api/v1/sessions/${encodeURIComponent(sessionId)}${qs}`,
      { method: 'DELETE' }
    );
  }

  async resolveApproval(
    sessionId: string,
    approvalId: string,
    decision: ApprovalDecision,
    reason?: string
  ): Promise<void> {
    await requestJson(
      this.baseUrl,
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/approvals/${encodeURIComponent(
        approvalId
      )}`,
      {
        method: 'POST',
        body: JSON.stringify({ decision, reason }),
      }
    );
  }

  async getSessionDiff(sessionId: string): Promise<SessionDiff> {
    return requestJson<SessionDiff>(
      this.baseUrl,
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/diff`
    );
  }

  async submitReview(
    sessionId: string,
    comments: ReviewComment[],
    summary?: string
  ): Promise<void> {
    await requestJson(
      this.baseUrl,
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/review`,
      {
        method: 'POST',
        body: JSON.stringify({ comments, summary }),
      },
      20000
    );
  }

  async verifySession(
    sessionId: string,
    commands?: string[]
  ): Promise<VerificationResult> {
    const raw = await requestJson<
      | VerificationResult
      | { result: VerificationResult }
      | { verification: VerificationResult }
    >(
      this.baseUrl,
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/verify`,
      {
        method: 'POST',
        body: JSON.stringify(commands?.length ? { commands } : {}),
      },
      60000
    );
    if (raw && typeof raw === 'object' && 'result' in raw) {
      return raw.result;
    }
    if (raw && typeof raw === 'object' && 'verification' in raw) {
      return raw.verification;
    }
    return raw as VerificationResult;
  }

  async mergeSession(sessionId: string): Promise<{ ok: boolean; message?: string }> {
    const raw = await requestJson<Record<string, unknown>>(
      this.baseUrl,
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/merge`,
      {
        method: 'POST',
        body: '{}',
      },
      30000
    );
    return {
      ok: Boolean(raw?.ok ?? raw?.merged ?? true),
      message: typeof raw?.message === 'string' ? raw.message : undefined,
    };
  }

  async getConflicts(workspacePath?: string): Promise<ConflictEntry[]> {
    const qs = workspacePath
      ? `?workspacePath=${encodeURIComponent(workspacePath)}`
      : '';
    const raw = await requestJson<unknown>(this.baseUrl, `/api/v1/conflicts${qs}`);
    return unwrapArray<ConflictEntry>(raw, 'conflicts');
  }

  async voiceStart(locale = 'zh-CN'): Promise<VoiceStatus> {
    return requestJson<VoiceStatus>(this.baseUrl, '/api/v1/voice/start', {
      method: 'POST',
      body: JSON.stringify({ locale }),
    });
  }

  async voiceStop(): Promise<VoiceStatus> {
    return requestJson<VoiceStatus>(this.baseUrl, '/api/v1/voice/stop', {
      method: 'POST',
      body: '{}',
    });
  }

  async voiceStatus(): Promise<VoiceStatus> {
    return requestJson<VoiceStatus>(this.baseUrl, '/api/v1/voice/status');
  }
}

export type ConnectionState = 'connected' | 'connecting' | 'reconnecting' | 'offline';

export function connectDaemonSocket(options: {
  baseUrl: string;
  getLastSeq: () => number;
  onStatusChange: (state: ConnectionState) => void;
  onEvent: (envelope: DaemonEnvelope) => void;
}): () => void {
  let ws: WebSocket | null = null;
  let closedByCaller = false;
  let retryAttempt = 0;
  let retryTimer: number | null = null;

  const scheduleReconnect = () => {
    if (closedByCaller) return;
    const delay = Math.min(1000 * Math.pow(1.6, retryAttempt), 8000);
    retryAttempt += 1;
    options.onStatusChange(retryAttempt > 2 ? 'offline' : 'reconnecting');
    retryTimer = window.setTimeout(open, delay);
  };

  const open = () => {
    if (closedByCaller) return;
    try {
      const wsUrl = resolveDaemonWsUrl(options.baseUrl, options.getLastSeq());
      ws = new WebSocket(wsUrl);

      ws.onopen = () => {
        retryAttempt = 0;
        options.onStatusChange('connected');
      };

      ws.onmessage = (msg) => {
        try {
          const parsed = JSON.parse(String(msg.data)) as
            | DaemonEnvelope
            | DaemonEvent;
          if (parsed && typeof parsed === 'object' && 'event' in parsed) {
            options.onEvent(parsed);
          } else if (parsed && typeof parsed === 'object' && 'type' in parsed) {
            options.onEvent({
              seq: options.getLastSeq() + 1,
              timestamp: Date.now(),
              event: parsed,
            });
          }
        } catch {
          // Ignore malformed keepalive frames
        }
      };

      ws.onerror = () => {
        ws?.close();
      };

      ws.onclose = () => {
        if (!closedByCaller) {
          scheduleReconnect();
        }
      };
    } catch {
      scheduleReconnect();
    }
  };

  open();

  return () => {
    closedByCaller = true;
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer);
    }
    if (ws) {
      ws.onclose = null;
      ws.close();
    }
  };
}
