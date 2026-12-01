import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  FileDiff,
  GitBranch,
  GitFork,
  Loader2,
  ShieldAlert,
  Terminal,
  XCircle,
} from 'lucide-react';
import type {
  AgentCatalogEntry,
  ApprovalDecision,
  ApprovalRequest,
  RuntimeMode,
  SessionSummary,
  TranscriptItem,
} from '../types/protocol';
import { Composer } from './Composer';
import {
  EngineMark,
  RuntimeModeLabel,
  SessionStatusIndicator,
} from './EngineIdentity';
import { MarkdownRenderer } from './MarkdownRenderer';

interface SessionPaneProps {
  session: SessionSummary;
  agents: AgentCatalogEntry[];
  sessionsById: Map<string, SessionSummary>;
  items: TranscriptItem[];
  pendingApprovals: ApprovalRequest[];
  draft: string;
  onDraftChange: (next: string) => void;
  onSendMessage: (sessionId: string, text: string, steer: boolean) => Promise<boolean>;
  sendError?: string | null;
  onDismissSendError?: () => void;
  onStopSession: (sessionId: string, force: boolean) => void;
  onResolveApproval: (
    sessionId: string,
    approvalId: string,
    decision: ApprovalDecision
  ) => void;
  onJumpToSession: (sessionId: string) => void;
  onOpenForkModal: (sessionId: string, upToItemId?: string) => void;
  onOpenDiffDrawer: () => void;
  onChangeRuntimeMode?: (mode: RuntimeMode) => void;
  voiceActive: boolean;
  voiceDevice?: string;
  voiceBars: number[];
  voicePartial: string;
  voiceError: string | null;
  voiceLocale: 'zh-CN' | 'en-US';
  onToggleVoiceLocale: () => void;
  onToggleVoice: () => void;
  onDismissVoiceError: () => void;
  onSlashCommand: (cmd: string) => void;
  isFocusedPane?: boolean;
  onFocusPane?: () => void;
}

function formatClockTime(ts: number): string {
  try {
    const d = new Date(ts);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function CollapsibleTraceBlock({
  label,
  monoMeta,
  statusIcon,
  children,
  defaultOpen = false,
}: {
  label: string;
  monoMeta?: string;
  statusIcon: React.ReactNode;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="my-2 max-w-[72ch] rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/65">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
      >
        <span className="inline-flex min-w-0 items-center gap-2">
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          )}
          {statusIcon}
          <span className="truncate font-medium text-[var(--text-primary)]">{label}</span>
        </span>
        {monoMeta && (
          <span className="shrink-0 font-mono text-[11.5px] text-[var(--text-muted)] tabular-nums">
            {monoMeta}
          </span>
        )}
      </button>
      {open && (
        <div className="border-t border-[var(--border-subtle)] px-3.5 py-2.5 text-[13px] leading-[1.6] text-[var(--text-secondary)]">
          {children}
        </div>
      )}
    </div>
  );
}

function TurnCopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        } catch {
          // Ignore
        }
      }}
      className="btn-press inline-flex items-center gap-1 rounded-[5px] px-2 py-0.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
    >
      {copied ? (
        <>
          <Check className="h-3 w-3 text-[var(--status-success)]" strokeWidth={1.9} />
          <span className="text-[var(--status-success)]">Copied</span>
        </>
      ) : (
        <>
          <Copy className="h-3 w-3" strokeWidth={1.6} />
          <span>Copy</span>
        </>
      )}
    </button>
  );
}

export function SessionPane({
  session,
  agents,
  sessionsById,
  items,
  pendingApprovals,
  draft,
  onDraftChange,
  onSendMessage,
  sendError = null,
  onDismissSendError,
  onStopSession,
  onResolveApproval,
  onJumpToSession,
  onOpenForkModal,
  onOpenDiffDrawer,
  onChangeRuntimeMode,
  voiceActive,
  voiceDevice,
  voiceBars,
  voicePartial,
  voiceError,
  voiceLocale,
  onToggleVoiceLocale,
  onToggleVoice,
  onDismissVoiceError,
  onSlashCommand,
  isFocusedPane = true,
  onFocusPane,
}: SessionPaneProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const agentInfo = agents.find((a) => a.id === session.agentId);
  const isRunning = session.status === 'running' || session.status === 'starting';

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (pendingApprovals.length > 0 || isRunning) {
      el.scrollTop = el.scrollHeight;
      return;
    }
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 180;
    if (nearBottom) {
      el.scrollTop = el.scrollHeight;
    }
  }, [session.id, items, pendingApprovals.length, isRunning]);

  const totalTokens =
    (session.usage?.inputTokens || 0) + (session.usage?.outputTokens || 0);

  return (
    <section
      aria-label={session.title}
      onMouseDown={onFocusPane}
      className={`flex h-full min-w-0 flex-1 flex-col bg-[var(--bg-stage)] ${
        !isFocusedPane ? 'opacity-95' : ''
      }`}
    >
      {/* Session Context Header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-stage)] px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <EngineMark agentId={session.agentId} size={20} />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate font-display text-[15px] font-semibold text-[var(--text-primary)]">
                {session.title}
              </h2>
              <SessionStatusIndicator status={session.status} />
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[12px] text-[var(--text-muted)]">
              <span className="font-medium text-[var(--text-secondary)]">
                {agentInfo?.name || session.agentId}
              </span>
              {session.modelId && (
                <span className="font-mono text-[11.5px]">{session.modelId}</span>
              )}
              {session.branch && (
                <span className="inline-flex items-center gap-1 rounded-[4px] bg-[var(--bg-subtle)] px-1.5 py-0.2 font-mono text-[11.5px] text-[var(--text-secondary)]">
                  <GitBranch className="h-3 w-3" strokeWidth={1.7} />
                  <span>{session.branch}</span>
                </span>
              )}
              {session.parentSessionId && (
                <button
                  type="button"
                  onClick={() => onJumpToSession(session.parentSessionId!)}
                  className="inline-flex items-center gap-1 rounded-[4px] bg-[var(--bg-accent-soft)] px-1.5 py-0.2 text-[11.5px] font-medium text-[var(--accent-text)] hover:underline"
                >
                  <span>Child of parent session</span>
                  <ArrowUpRight className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Right Metrics & Handoff Actions */}
        <div className="flex shrink-0 items-center gap-2">
          {totalTokens > 0 && (
            <span className="hidden font-mono text-[12px] text-[var(--text-muted)] tabular-nums xl:inline">
              {totalTokens.toLocaleString()} tok
              {session.usage?.costUsd > 0
                ? ` · $${session.usage.costUsd.toFixed(3)}`
                : ''}
            </span>
          )}

          <button
            type="button"
            onClick={() => onOpenForkModal(session.id)}
            title="Fork or hand off session context to another engine"
            className="btn-press inline-flex h-[28px] items-center gap-1.5 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-[12.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
          >
            <GitFork className="h-3.5 w-3.5" strokeWidth={1.7} />
            <span>Fork / Handoff</span>
          </button>

          <button
            type="button"
            onClick={onOpenDiffDrawer}
            title="Inspect Git Worktree Diff & Review (⌘D)"
            className="btn-press inline-flex h-[28px] items-center gap-1.5 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-[12.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
          >
            <FileDiff className="h-3.5 w-3.5" strokeWidth={1.7} />
            <span>Review Diff</span>
          </button>
        </div>
      </div>

      {/* Streaming Transcript Scroll Container */}
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto px-5 py-5"
      >
        <div className="mx-auto max-w-[780px] space-y-5">
          {items.map((item) => {
            // 1. User Prompt Turn
            if (item.role === 'user') {
              return (
                <div key={item.id} className="group">
                  <div className="max-w-[70ch] rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 py-3">
                    <p className="whitespace-pre-wrap text-[14.5px] leading-[1.62] text-[var(--text-primary)]">
                      {item.text}
                    </p>
                  </div>
                  <div className="mt-1 flex items-center gap-2 px-1 text-[12px] text-[var(--text-muted)]">
                    <span className="tabular-nums">{formatClockTime(item.createdAt)}</span>
                    <button
                      type="button"
                      onClick={() => onOpenForkModal(session.id, item.id)}
                      className="inline-flex items-center gap-1 rounded-[4px] px-1.5 py-0.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                    >
                      <GitFork className="h-3 w-3" strokeWidth={1.7} />
                      <span>Fork from here</span>
                    </button>
                  </div>
                </div>
              );
            }

            // 2. Collapsible Thinking Trace
            if (item.kind === 'thinking') {
              return (
                <CollapsibleTraceBlock
                  key={item.id}
                  label={item.streaming ? 'Reasoning…' : 'Reasoning trace'}
                  monoMeta={item.streaming ? 'live' : undefined}
                  statusIcon={
                    item.streaming ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-primary)]" />
                    ) : (
                      <span className="h-2 w-2 rounded-full bg-[var(--text-muted)]" />
                    )
                  }
                >
                  <p className="whitespace-pre-wrap text-[13.5px] leading-[1.62] text-[var(--text-secondary)]">
                    {item.text}
                  </p>
                </CollapsibleTraceBlock>
              );
            }

            // 3. Sub-Agent MCP Delegation Card
            if (item.kind === 'subagent') {
              const childSession = item.childSessionId
                ? sessionsById.get(item.childSessionId)
                : undefined;
              const childAgentId =
                childSession?.agentId ||
                (typeof item.toolArgs === 'object' &&
                item.toolArgs &&
                'agentId' in item.toolArgs
                  ? String((item.toolArgs as Record<string, unknown>).agentId)
                  : 'pi');

              return (
                <div
                  key={item.id}
                  className="my-2.5 max-w-[72ch] rounded-[10px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <EngineMark agentId={childAgentId} size={20} />
                      <div className="min-w-0">
                        <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                          {childSession?.title || 'Delegated Child Agent Session'}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[12px] text-[var(--text-secondary)]">
                          <span className="font-mono text-[11.5px] text-[var(--text-muted)]">
                            MCP session_start
                          </span>
                          {childSession?.branch && (
                            <span className="inline-flex items-center gap-1 font-mono text-[11.5px]">
                              <GitBranch className="h-3 w-3" />
                              {childSession.branch}
                            </span>
                          )}
                          {childSession && (
                            <RuntimeModeLabel mode={childSession.runtimeMode} compact />
                          )}
                        </div>
                      </div>
                    </div>

                    {item.childSessionId && (
                      <button
                        type="button"
                        onClick={() => onJumpToSession(item.childSessionId!)}
                        className="btn-press inline-flex items-center gap-1 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[12.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <span>Open Child Session</span>
                        <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={1.8} />
                      </button>
                    )}
                  </div>
                  {item.text && (
                    <p className="mt-2 text-[13.5px] leading-[1.58] text-[var(--text-secondary)]">
                      {item.text}
                    </p>
                  )}
                </div>
              );
            }

            // 4. Collapsible Tool Call Trace
            if (item.kind === 'tool_call') {
              const statusIcon =
                item.toolStatus === 'running' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-primary)]" />
                ) : item.toolStatus === 'error' || item.toolStatus === 'denied' ? (
                  <XCircle className="h-3.5 w-3.5 text-[var(--status-danger)]" />
                ) : (
                  <Terminal className="h-3.5 w-3.5 text-[var(--status-success)]" />
                );

              return (
                <CollapsibleTraceBlock
                  key={item.id}
                  label={item.text || item.toolName || 'Tool execution'}
                  monoMeta={item.toolName || undefined}
                  statusIcon={statusIcon}
                >
                  {item.toolArgs !== undefined && item.toolArgs !== null && (
                    <pre className="overflow-x-auto rounded-[6px] bg-[var(--bg-code)] p-2.5 font-mono text-[12px] text-[var(--text-primary)]">
                      {typeof item.toolArgs === 'string'
                        ? item.toolArgs
                        : JSON.stringify(item.toolArgs, null, 2)}
                    </pre>
                  )}
                  {item.toolOutput && (
                    <pre className="mt-2 overflow-x-auto rounded-[6px] bg-[var(--bg-code)] p-2.5 font-mono text-[12px] text-[var(--text-secondary)]">
                      {item.toolOutput}
                    </pre>
                  )}
                </CollapsibleTraceBlock>
              );
            }

            // 5. Verification / Review Record
            if (item.kind === 'verification' || item.kind === 'review') {
              return (
                <div
                  key={item.id}
                  className="my-2.5 max-w-[72ch] rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3.5"
                >
                  <div className="flex items-center gap-2 text-[13.5px] font-medium text-[var(--text-primary)]">
                    <CheckCircle2
                      className="h-4 w-4 text-[var(--status-success)]"
                      strokeWidth={1.8}
                    />
                    <span>
                      {item.kind === 'verification'
                        ? 'Workspace Verification'
                        : 'Line Review Sent to Agent'}
                    </span>
                  </div>
                  <p className="mt-1.5 whitespace-pre-wrap text-[13.5px] leading-[1.6] text-[var(--text-secondary)]">
                    {item.text}
                  </p>
                </div>
              );
            }

            // 6. Error Notice
            if (item.kind === 'error') {
              return (
                <div
                  key={item.id}
                  role="alert"
                  className="my-2.5 max-w-[72ch] rounded-[9px] border border-[var(--status-danger)]/40 bg-[var(--bg-danger-soft)] p-3.5 text-[13.5px] text-[var(--status-danger)]"
                >
                  <div className="flex items-center gap-2 font-medium">
                    <AlertTriangle className="h-4 w-4 shrink-0" strokeWidth={1.8} />
                    <span>Execution error</span>
                  </div>
                  <p className="mt-1 whitespace-pre-wrap text-[var(--text-primary)]">
                    {item.text}
                  </p>
                </div>
              );
            }

            // 7. Unboxed Assistant Markdown Prose
            return (
              <article key={item.id} className="group py-0.5">
                <div className="mb-1.5 flex items-center gap-2">
                  <EngineMark agentId={session.agentId} size={15} />
                  <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                    {agentInfo?.name || session.agentId}
                  </span>
                  <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
                    {formatClockTime(item.createdAt)}
                  </span>
                </div>

                <MarkdownRenderer content={item.text} streaming={item.streaming} />

                {!item.streaming && (
                  <div className="mt-1.5 flex items-center gap-1.5">
                    <TurnCopyButton text={item.text} />
                    <button
                      type="button"
                      onClick={() => onOpenForkModal(session.id, item.id)}
                      className="btn-press inline-flex items-center gap-1 rounded-[5px] px-2 py-0.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                    >
                      <GitFork className="h-3 w-3" strokeWidth={1.7} />
                      <span>Fork / Handoff from here</span>
                    </button>
                  </div>
                )}
              </article>
            );
          })}

          {/* Session-level Error Banner when status === 'error' or lastError is set */}
          {(session.status === 'error' || session.lastError) && (
            <div
              role="alert"
              className="max-w-[72ch] rounded-[9px] border border-[var(--status-danger)]/45 bg-[var(--bg-danger-soft)] p-3.5 text-[13.5px] text-[var(--status-danger)]"
            >
              <div className="flex items-center gap-2 font-semibold">
                <AlertTriangle className="h-4 w-4 shrink-0" strokeWidth={1.8} />
                <span>Agent session reported an error</span>
              </div>
              {session.lastError && (
                <p className="mt-1 whitespace-pre-wrap text-[var(--text-primary)]">
                  {session.lastError}
                </p>
              )}
            </div>
          )}

          {/* Inline Human-in-the-Loop Approval Cards */}
          {pendingApprovals.map((approval) => (
            <div
              key={approval.id}
              role="region"
              aria-label={`Tool approval required: ${approval.title}`}
              className="max-w-[72ch] rounded-[10px] border border-[var(--status-warning)]/55 bg-[var(--bg-elevated)] p-4"
              style={{ boxShadow: 'var(--shadow-card)' }}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ShieldAlert
                    className="h-4 w-4 shrink-0 text-[var(--status-warning)]"
                    strokeWidth={1.9}
                  />
                  <span className="font-display text-[14.5px] font-semibold text-[var(--text-primary)]">
                    {approval.title}
                  </span>
                </div>
                <span className="rounded-[5px] bg-[var(--bg-warning-soft)] px-2 py-0.5 font-mono text-[11.5px] font-medium text-[var(--status-warning)]">
                  {approval.toolName} · {approval.risk} risk
                </span>
              </div>

              {approval.description && (
                <p className="mt-1.5 text-[13.5px] leading-[1.58] text-[var(--text-secondary)]">
                  {approval.description}
                </p>
              )}

              {approval.inputPreview && (
                <pre className="mt-2.5 overflow-x-auto rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-code)] p-3 font-mono text-[12.5px] text-[var(--text-primary)]">
                  {approval.inputPreview}
                </pre>
              )}

              <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => onResolveApproval(session.id, approval.id, 'deny')}
                  className="btn-press h-[31px] rounded-[7px] border border-[var(--status-danger)]/40 bg-[var(--bg-danger-soft)] px-3 text-[13px] font-medium text-[var(--status-danger)] hover:border-[var(--status-danger)]"
                >
                  Deny
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onResolveApproval(session.id, approval.id, 'allow_session')
                  }
                  className="btn-press h-[31px] rounded-[7px] border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-3 text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  Allow for Session
                </button>
                <button
                  type="button"
                  onClick={() => onResolveApproval(session.id, approval.id, 'allow')}
                  className="btn-press h-[31px] rounded-[7px] bg-[var(--accent-primary)] px-3.5 text-[13px] font-medium text-[var(--text-on-accent)] hover:bg-[var(--accent-primary-hover)]"
                >
                  Allow Once
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Docked Session Composer */}
      <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-stage)] px-4 py-3">
        <div className="mx-auto max-w-[780px]">
          <Composer
            draft={draft}
            onDraftChange={onDraftChange}
            onSubmit={(text, steer) => onSendMessage(session.id, text, steer)}
            submitError={sendError}
            onDismissSubmitError={onDismissSendError}
            isRunning={isRunning}
            onStop={(force) => onStopSession(session.id, force)}
            runtimeMode={session.runtimeMode}
            onChangeRuntimeMode={onChangeRuntimeMode}
            voiceActive={voiceActive && isFocusedPane}
            voiceDevice={voiceDevice}
            voiceBars={voiceBars}
            voicePartial={voicePartial}
            voiceError={isFocusedPane ? voiceError : null}
            voiceLocale={voiceLocale}
            onToggleVoiceLocale={onToggleVoiceLocale}
            onToggleVoice={onToggleVoice}
            onDismissVoiceError={onDismissVoiceError}
            onSlashCommand={onSlashCommand}
          />
        </div>
      </div>
    </section>
  );
}
