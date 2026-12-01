export type RuntimeMode = 'approval-required' | 'auto-accept-edits' | 'full-access';

export type AgentProtocol = 'rpc' | 'acp' | 'cli' | 'fake';
export type AgentCategory = 'featured' | 'acp' | 'custom';

export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  supportsReasoning: boolean;
  supportsImages: boolean;
}

export interface AgentCatalogEntry {
  id: string;
  name: string;
  protocol: AgentProtocol;
  binary: string;
  binaryPath?: string | null;
  available: boolean;
  statusText: string;
  version?: string | null;
  models: ModelInfo[];
  supportedModes: RuntimeMode[];
  supportsResume: boolean;
  supportsWorktree: boolean;
  category: AgentCategory;
}

export interface WorkspaceEntry {
  id: string;
  name: string;
  path: string;
  isGitRepo: boolean;
  branch?: string | null;
  dirtyFiles: number;
  lastOpenedAt: number;
}

export type SessionStatus =
  | 'idle'
  | 'starting'
  | 'running'
  | 'waiting_approval'
  | 'error'
  | 'stopped';

export interface UsageStats {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
}

export interface SessionSummary {
  id: string;
  title: string;
  agentId: string;
  modelId?: string | null;
  effort?: string | null;
  runtimeMode: RuntimeMode;
  status: SessionStatus;
  workspacePath: string;
  worktreePath?: string | null;
  branch?: string | null;
  baseBranch?: string | null;
  useWorktree: boolean;
  parentSessionId?: string | null;
  forkedFromSessionId?: string | null;
  forkedUpToItemId?: string | null;
  compareGroupId?: string | null;
  pendingApprovalCount: number;
  unread: boolean;
  lastError?: string | null;
  createdAt: number;
  updatedAt: number;
  usage: UsageStats;
}

export type TranscriptRole = 'user' | 'assistant' | 'system' | 'tool';
export type TranscriptKind =
  | 'message'
  | 'thinking'
  | 'tool_call'
  | 'subagent'
  | 'verification'
  | 'review'
  | 'error';

export type ToolStatus =
  | 'running'
  | 'completed'
  | 'error'
  | 'pending_approval'
  | 'denied';

export interface TranscriptItem {
  id: string;
  sessionId: string;
  turnId?: string | null;
  role: TranscriptRole;
  kind: TranscriptKind;
  text: string;
  toolName?: string | null;
  toolArgs?: unknown;
  toolStatus?: ToolStatus | null;
  toolOutput?: string | null;
  childSessionId?: string | null;
  streaming: boolean;
  createdAt: number;
  usage?: UsageStats | null;
}

export type ApprovalRisk = 'low' | 'medium' | 'high';
export type ApprovalDecision = 'allow' | 'allow_session' | 'deny';

export interface ApprovalRequest {
  id: string;
  sessionId: string;
  toolName: string;
  title: string;
  description: string;
  inputPreview: string;
  risk: ApprovalRisk;
  createdAt: number;
}

export type DiffLineKind = 'context' | 'add' | 'del';

export interface DiffLine {
  kind: DiffLineKind;
  oldLine?: number | null;
  newLine?: number | null;
  content: string;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export type DiffFileStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked';

export interface DiffFile {
  path: string;
  oldPath?: string | null;
  status: DiffFileStatus;
  additions: number;
  deletions: number;
  patch: string;
  hunks: DiffHunk[];
}

export interface DiffStats {
  filesChanged: number;
  additions: number;
  deletions: number;
}

export interface SessionDiff {
  sessionId: string;
  workspacePath: string;
  branch?: string | null;
  files: DiffFile[];
  stats: DiffStats;
}

export interface ReviewComment {
  id?: string;
  filePath: string;
  line: number;
  oldLine?: number | null;
  side?: 'old' | 'new';
  body: string;
  hunkContext?: string;
}

export interface VerificationCommandResult {
  command: string;
  exitCode: number;
  passed: boolean;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export interface VerificationResult {
  id: string;
  sessionId: string;
  passed: boolean;
  summary: string;
  commands: VerificationCommandResult[];
  stdout: string;
  stderr: string;
  exitCode: number;
  durationMs: number;
  createdAt: number;
}

export interface LineRange {
  start: number;
  end: number;
}

export interface ConflictSessionRef {
  sessionId: string;
  sessionTitle: string;
  agentId: string;
  branch?: string | null;
  ranges: LineRange[];
}

export type ConflictSeverity = 'warning' | 'conflict';

export interface ConflictEntry {
  workspacePath: string;
  filePath: string;
  severity: ConflictSeverity;
  overlappingLines: LineRange[];
  sessions: ConflictSessionRef[];
}

export interface VoiceStatus {
  active: boolean;
  available: boolean;
  device?: string | null;
  locale: string;
  rmsLevel: number;
  partialText: string;
  finalText: string;
  lastError?: string | null;
}

export type VoiceEventKind = 'ready' | 'level' | 'partial' | 'final' | 'stopped' | 'error';

export type DaemonEvent =
  | { type: 'session.upsert'; session: SessionSummary }
  | { type: 'session.deleted'; sessionId: string }
  | { type: 'transcript.upsert'; sessionId: string; item: TranscriptItem }
  | {
      type: 'transcript.delta';
      sessionId: string;
      itemId: string;
      turnId?: string | null;
      role: TranscriptRole;
      kind: TranscriptKind;
      delta: string;
    }
  | { type: 'approval.requested'; sessionId: string; approval: ApprovalRequest }
  | {
      type: 'approval.resolved';
      sessionId: string;
      approvalId: string;
      decision: ApprovalDecision;
      reason?: string | null;
    }
  | { type: 'conflicts.updated'; workspacePath: string; conflicts: ConflictEntry[] }
  | {
      type: 'voice.transcript';
      kind: VoiceEventKind;
      text: string;
      rms?: number;
      device?: string;
      message?: string;
    };

export interface DaemonEnvelope {
  seq: number;
  timestamp: number;
  event: DaemonEvent;
}

export interface SessionDetailResponse {
  session: SessionSummary;
  messages: TranscriptItem[];
  pendingApprovals: ApprovalRequest[];
}

export interface CreateSessionRequest {
  title?: string;
  agentId: string;
  modelId?: string;
  effort?: string;
  runtimeMode: RuntimeMode;
  workspacePath: string;
  useWorktree: boolean;
  parentSessionId?: string;
  systemPrompt?: string;
  initialPrompt?: string;
}

export interface CompareTarget {
  agentId: string;
  modelId?: string;
  effort?: string;
  runtimeMode?: RuntimeMode;
}

export interface CompareSessionsRequest {
  prompt: string;
  workspacePath: string;
  targets: CompareTarget[];
  useWorktree: boolean;
}

export interface ForkSessionRequest {
  upToItemId?: string;
  targetAgentId: string;
  targetModelId?: string;
  title?: string;
}

declare global {
  interface Window {
    __BATON_DAEMON_URL__?: string;
    __TAURI_INTERNALS__?: {
      invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
    };
    __TAURI__?: {
      core?: {
        invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
      };
      event?: {
        listen?: <T = unknown>(
          event: string,
          handler: (payload: { payload: T }) => void
        ) => Promise<() => void>;
      };
    };
  }
}
