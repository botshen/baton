import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  FileDiff,
  GitFork,
  ShieldAlert,
  Terminal,
  X,
} from 'lucide-react';
import { formatDuration, tr, type AppLanguage } from '../lib/i18n';
import type { MascotCoatId, SendBehavior } from '../lib/prefs';
import type {
  AgentCatalogEntry,
  ApprovalDecision,
  ApprovalRequest,
  SessionSummary,
  TranscriptItem,
} from '../types/protocol';
import { Composer } from './Composer';
import { AgentLogo, DotMatrixSpinner, engineDisplayName } from './EngineIdentity';
import { MarkdownRenderer } from './MarkdownRenderer';
import { Mascot, type MascotMood } from './Mascot';

interface SessionPaneProps {
  lang: AppLanguage;
  mascotCoat: MascotCoatId;
  session: SessionSummary;
  agents: AgentCatalogEntry[];
  messages: TranscriptItem[];
  pendingApprovals: ApprovalRequest[];
  sessionsById: Map<string, SessionSummary>;
  isSecondary?: boolean;
  onCloseSplit?: () => void;
  draft: string;
  onDraftChange: (v: string) => void;
  onSendMessage: (sessionId: string, text: string, steer: boolean) => void;
  onStopSession: (sessionId: string, force: boolean) => void;
  onResolveApproval: (
    sessionId: string,
    approvalId: string,
    decision: ApprovalDecision
  ) => void;
  onOpenForkModal: (sessionId: string, upToItemId?: string) => void;
  onJumpToSession: (sessionId: string) => void;
  onOpenDiffForSession: (sessionId: string) => void;
  onSlashCommand: (cmdId: string) => void;
  onOpenAgentSettings: () => void;
  sendBehavior: SendBehavior;
  onChangeSendBehavior: (mode: SendBehavior) => void;
  // Voice dictation
  voiceActive: boolean;
  voiceDeviceLabel: string;
  voiceBars: number[];
  voicePartial: string;
  voiceLocale: 'zh-CN' | 'en-US';
  voiceError: string | null;
  onToggleVoice: () => void;
  onToggleVoiceLocale: () => void;
  onDismissVoiceError: () => void;
}

interface TurnBlock {
  id: string;
  userItem?: TranscriptItem;
  processItems: TranscriptItem[];
  replyItems: TranscriptItem[];
  subagentItems: TranscriptItem[];
  verificationItems: TranscriptItem[];
  errorItems: TranscriptItem[];
  startedAt: number;
  endedAt: number;
  isLive: boolean;
}

/**
 * Groups linear TranscriptItems into clean pipi-style conversational turns:
 * Each turn has at most one User bubble, one collapsible Process group
 * (Thinking + Tool calls, open while running and auto-folded once settled),
 * and unboxed Assistant prose directly on the page background.
 */
function groupIntoTurns(items: TranscriptItem[], sessionRunning: boolean): TurnBlock[] {
  const turns: TurnBlock[] = [];
  let current: TurnBlock | null = null;

  const ensureTurn = (seed: TranscriptItem) => {
    if (!current) {
      current = {
        id: seed.turnId || seed.id,
        processItems: [],
        replyItems: [],
        subagentItems: [],
        verificationItems: [],
        errorItems: [],
        startedAt: seed.createdAt,
        endedAt: seed.createdAt,
        isLive: false,
      };
      turns.push(current);
    }
    return current;
  };

  for (const item of items) {
    if (item.role === 'user') {
      current = {
        id: item.turnId || item.id,
        userItem: item,
        processItems: [],
        replyItems: [],
        subagentItems: [],
        verificationItems: [],
        errorItems: [],
        startedAt: item.createdAt,
        endedAt: item.createdAt,
        isLive: false,
      };
      turns.push(current);
      continue;
    }

    const turn = ensureTurn(item);
    turn.endedAt = Math.max(turn.endedAt, item.createdAt);

    if (item.kind === 'thinking' || item.kind === 'tool_call') {
      turn.processItems.push(item);
    } else if (item.kind === 'subagent') {
      turn.subagentItems.push(item);
    } else if (item.kind === 'verification') {
      turn.verificationItems.push(item);
    } else if (item.kind === 'error') {
      turn.errorItems.push(item);
    } else {
      turn.replyItems.push(item);
    }
  }

  if (turns.length > 0 && sessionRunning) {
    turns[turns.length - 1].isLive = true;
  }

  return turns;
}

function UserBubble({
  item,
  lang,
}: {
  item: TranscriptItem;
  lang: AppLanguage;
}) {
  const [expanded, setExpanded] = useState(false);
  const lineCount = item.text.split('\n').length;
  const isLong = lineCount > 6 || item.text.length > 460;

  return (
    <div className="flex justify-end">
      <div className="relative max-w-[72%] rounded-[16px] bg-[var(--secondary)] px-4 py-2.5 text-[var(--foreground)]">
        <div
          style={{ fontSize: 'var(--font-reading)' }}
          className={`select-text whitespace-pre-wrap leading-[1.6] ${
            isLong && !expanded ? 'max-h-[138px] overflow-hidden' : ''
          }`}
        >
          {item.text}
        </div>
        {isLong && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="mt-1 flex w-full items-center justify-center gap-1 text-[11px] text-[var(--subtle)] hover:text-[var(--foreground)]"
          >
            <ChevronDown
              className={`h-3.5 w-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`}
            />
            <span>{expanded ? tr('Collapse', '收起', lang) : tr('Expand', '展开', lang)}</span>
          </button>
        )}
      </div>
    </div>
  );
}

function ToolCallLine({ item }: { item: TranscriptItem }) {
  const [open, setOpen] = useState(false);
  const isRunning = item.toolStatus === 'running' || item.streaming;
  const isErr = item.toolStatus === 'error' || item.toolStatus === 'denied';
  const hasOutput = Boolean(item.toolOutput?.trim() || item.toolArgs);

  return (
    <div className="text-[12.5px]">
      <button
        type="button"
        onClick={() => hasOutput && setOpen((v) => !v)}
        className={`flex w-full items-center gap-2 rounded-[6px] py-1 text-left transition-colors ${
          hasOutput ? 'hover:text-[var(--foreground)]' : 'cursor-default'
        } text-[var(--muted-foreground)]`}
      >
        <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
          {isRunning ? (
            <DotMatrixSpinner size={12} />
          ) : isErr ? (
            <AlertCircle className="h-3 w-3 text-[var(--destructive)]" />
          ) : (
            <Terminal className="h-3 w-3 text-[var(--subtle)]" />
          )}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-[12px]">
          {item.text || item.toolName || 'tool'}
        </span>
        {hasOutput && (
          <ChevronRight
            className={`h-3 w-3 shrink-0 text-[var(--subtle)] transition-transform ${
              open ? 'rotate-90' : ''
            }`}
          />
        )}
      </button>

      {open && hasOutput && (
        <div className="mt-1 mb-1.5 ml-5 max-h-[240px] overflow-auto rounded-[8px] border-[0.5px] border-[var(--border)] bg-[var(--sunken)] p-2.5 font-mono text-[11.5px] leading-[1.5] text-[var(--muted-foreground)]">
          {item.toolOutput?.trim() ||
            (typeof item.toolArgs === 'string'
              ? item.toolArgs
              : JSON.stringify(item.toolArgs, null, 2))}
        </div>
      )}
    </div>
  );
}

function ApprovalCard({
  approval,
  lang,
  onResolve,
}: {
  approval: ApprovalRequest;
  lang: AppLanguage;
  onResolve: (decision: ApprovalDecision) => void;
}) {
  return (
    <div className="my-3 rounded-[12px] border-[0.5px] border-[var(--hairline-hover)] bg-[var(--card)] p-3.5 shadow-[var(--shadow-field)]">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warning)]" strokeWidth={1.8} />
          <div className="min-w-0">
            <div className="text-[13px] font-medium text-[var(--foreground)]">
              {approval.title}
            </div>
            {approval.description && (
              <div className="mt-0.5 text-[13px] text-[var(--muted-foreground)]">
                {approval.description}
              </div>
            )}
          </div>
        </div>
        <span className="shrink-0 font-mono text-[11px] text-[var(--subtle)]">
          {approval.toolName}
        </span>
      </div>

      {approval.inputPreview && (
        <pre className="mt-2.5 max-h-32 overflow-auto rounded-[8px] border-[0.5px] border-[var(--border)] bg-[var(--sunken)] px-3 py-2 font-mono text-[11.5px] text-[var(--foreground)]">
          {approval.inputPreview}
        </pre>
      )}

      <div className="mt-3 flex items-center justify-end gap-1.5">
        <button
          type="button"
          onClick={() => onResolve('deny')}
          className="press-feedback h-7 rounded-[7px] border-[0.5px] border-[var(--hairline)] px-2.5 text-[12px] text-[var(--destructive)] hover:bg-[var(--accent)]"
        >
          {tr('Deny', '拒绝', lang)}
        </button>
        <button
          type="button"
          onClick={() => onResolve('allow_session')}
          className="press-feedback h-7 rounded-[7px] border-[0.5px] border-[var(--hairline)] bg-[var(--secondary)] px-2.5 text-[12px] text-[var(--foreground)] hover:bg-[var(--accent)]"
        >
          {tr('Allow for Session', '本会话允许', lang)}
        </button>
        <button
          type="button"
          onClick={() => onResolve('allow')}
          className="press-feedback h-7 rounded-[7px] bg-[var(--brand)] px-3 text-[12px] font-medium text-[var(--brand-foreground)] hover:opacity-90"
        >
          {tr('Allow Once', '允许一次', lang)}
        </button>
      </div>
    </div>
  );
}

/**
 * Clean unboxed pipi-style Conversation Surface.
 */
export function SessionPane({
  lang,
  mascotCoat,
  session,
  agents,
  messages,
  pendingApprovals,
  sessionsById,
  isSecondary = false,
  onCloseSplit,
  draft,
  onDraftChange,
  onSendMessage,
  onStopSession,
  onResolveApproval,
  onOpenForkModal,
  onJumpToSession,
  onOpenDiffForSession,
  onSlashCommand,
  onOpenAgentSettings,
  sendBehavior,
  onChangeSendBehavior,
  voiceActive,
  voiceDeviceLabel,
  voiceBars,
  voicePartial,
  voiceLocale,
  voiceError,
  onToggleVoice,
  onToggleVoiceLocale,
  onDismissVoiceError,
}: SessionPaneProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [autoFollow, setAutoFollow] = useState(true);
  const [manualFoldChoice, setManualFoldChoice] = useState<Record<string, boolean>>({});
  const [copiedReplyId, setCopiedReplyId] = useState<string | null>(null);

  const isRunning = session.status === 'running' || session.status === 'starting';
  const turns = useMemo(() => groupIntoTurns(messages, isRunning), [messages, isRunning]);

  // Natural scroll follow — immediately cancels if user scrolls upward
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !autoFollow) return;
    el.scrollTop = el.scrollHeight;
  }, [messages, pendingApprovals.length, autoFollow]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    setAutoFollow(dist < 48);
  };

  const jumpToLatest = () => {
    setAutoFollow(true);
    if (scrollRef.current) {
      scrollRef.current.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
    }
  };

  const handleCopy = (id: string, text: string) => {
    void navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedReplyId(id);
    window.setTimeout(() => setCopiedReplyId((prev) => (prev === id ? null : prev)), 1500);
  };

  const mood: MascotMood = useMemo(() => {
    if (session.status === 'error') return 'error';
    if (session.status === 'starting') return 'sleep';
    if (!isRunning) return 'idle';
    const last = messages[messages.length - 1];
    if (last?.kind === 'tool_call') return 'work';
    if (last?.kind === 'thinking') return 'think';
    if (last?.role === 'assistant' && last.streaming) return 'write';
    return 'think';
  }, [session.status, isRunning, messages]);

  const activityText = useMemo(() => {
    if (session.status === 'waiting_approval' || pendingApprovals.length > 0) {
      return tr('Waiting for confirmation', '等待确认', lang);
    }
    if (session.status === 'starting') return tr('Waking up…', '正在唤醒…', lang);
    if (!isRunning) return '';
    const last = messages[messages.length - 1];
    if (last?.kind === 'tool_call') return '';
    if (last?.role === 'assistant' && last.streaming && last.text.trim()) return '';
    return tr('Thinking', '正在思考', lang);
  }, [session.status, pendingApprovals.length, isRunning, messages, lang]);

  return (
    <div className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-transparent">
      {/* Compact secondary pane header ONLY when in Split Compare mode */}
      {isSecondary && (
        <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b-[0.5px] border-[var(--border)] px-3">
          <div className="flex min-w-0 items-center gap-2">
            <AgentLogo agentId={session.agentId} size={13} />
            <span className="truncate text-[12.5px] font-medium text-[var(--foreground)]">
              {session.title || tr('Session', '会话', lang)}
            </span>
            {session.branch && (
              <span className="truncate font-mono text-[11px] text-[var(--subtle)]">
                {session.branch}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => onOpenDiffForSession(session.id)}
              title={tr('View Diff', '查看变更', lang)}
              className="press-feedback flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
            >
              <FileDiff className="h-3.5 w-3.5" />
            </button>
            {onCloseSplit && (
              <button
                type="button"
                onClick={onCloseSplit}
                title={tr('Close split pane', '关闭分屏', lang)}
                className="press-feedback flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Scrollable Unboxed Transcript */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="transcript-scroll-mask relative flex-1 overflow-y-auto px-6 pb-36 pt-6"
      >
        <div className="mx-auto w-full max-w-[720px] space-y-7">
          {turns.map((turn) => {
            const hasProcess = turn.processItems.length > 0;
            const userChoice = manualFoldChoice[turn.id];
            const processOpen = userChoice !== undefined ? userChoice : turn.isLive;
            const elapsedMs = Math.max(1000, turn.endedAt - turn.startedAt);
            const combinedReply = turn.replyItems.map((r) => r.text).join('\n\n');
            const lastReplyItem = turn.replyItems[turn.replyItems.length - 1];

            return (
              <div key={turn.id} className="space-y-4">
                {turn.userItem && <UserBubble item={turn.userItem} lang={lang} />}

                {/* Collapsed Turn Process Header + Hairline (exact match to pipi chat-zh-dark.png) */}
                {hasProcess && (
                  <div>
                    <button
                      type="button"
                      onClick={() =>
                        setManualFoldChoice((prev) => ({
                          ...prev,
                          [turn.id]: !processOpen,
                        }))
                      }
                      className="group flex items-center gap-1.5 py-1 text-[12px] text-[var(--subtle)] transition-colors hover:text-[var(--muted-foreground)]"
                    >
                      <span className={turn.isLive ? 'animate-breath text-[var(--muted-foreground)]' : ''}>
                        {turn.isLive
                          ? tr('Working…', '正在处理…', lang)
                          : lang === 'zh'
                          ? `用时 ${formatDuration(elapsedMs, 'zh')}`
                          : `Worked for ${formatDuration(elapsedMs, 'en')}`}
                      </span>
                      <ChevronRight
                        className={`h-3 w-3 transition-transform duration-150 ${
                          processOpen ? 'rotate-90' : ''
                        }`}
                        strokeWidth={1.8}
                      />
                    </button>
                    <div className="h-[0.5px] w-full bg-[var(--border)]" />

                    {processOpen && (
                      <div className="mt-2 max-h-[320px] space-y-1.5 overflow-y-auto pl-3">
                        {turn.processItems.map((p) =>
                          p.kind === 'thinking' ? (
                            <div
                              key={p.id}
                              className="border-l border-[var(--border)] pl-3 text-[12.5px] leading-[1.55] text-[var(--muted-foreground)] whitespace-pre-wrap"
                            >
                              {p.text}
                            </div>
                          ) : (
                            <ToolCallLine key={p.id} item={p} />
                          )
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Unboxed Assistant Markdown Prose */}
                {turn.replyItems.length > 0 && (
                  <div>
                    <MarkdownRenderer
                      content={combinedReply}
                      streaming={Boolean(lastReplyItem?.streaming && isRunning)}
                    />

                    {/* Quiet single-line icons below finished reply (matching pipi chat-zh-dark.png) */}
                    {!(lastReplyItem?.streaming && isRunning) && combinedReply.trim() && (
                      <div className="mt-2 flex items-center gap-0.5 text-[var(--subtle)]">
                        <button
                          type="button"
                          onClick={() => handleCopy(lastReplyItem.id, combinedReply)}
                          title={tr('Copy reply', '复制回复', lang)}
                          className="press-feedback flex h-6 w-6 items-center justify-center rounded-[5px] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
                        >
                          {copiedReplyId === lastReplyItem.id ? (
                            <Check className="h-3.5 w-3.5 text-[var(--success)]" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" strokeWidth={1.65} />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenForkModal(session.id, lastReplyItem.id)}
                          title={tr('Fork / Handoff from here', '从此处分叉或切换引擎', lang)}
                          className="press-feedback flex h-6 w-6 items-center justify-center rounded-[5px] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
                        >
                          <GitFork className="h-3.5 w-3.5" strokeWidth={1.65} />
                        </button>
                        {session.branch && (
                          <button
                            type="button"
                            onClick={() => onOpenDiffForSession(session.id)}
                            title={tr('Inspect worktree diff', '查看工作树变更', lang)}
                            className="press-feedback flex h-6 w-6 items-center justify-center rounded-[5px] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
                          >
                            <FileDiff className="h-3.5 w-3.5" strokeWidth={1.65} />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Sub-agent delegation chips (matching pip-zh-dark.png) */}
                {turn.subagentItems.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {turn.subagentItems.map((sub) => {
                      const child = sub.childSessionId
                        ? sessionsById.get(sub.childSessionId)
                        : undefined;
                      const childDone = child?.status === 'idle';
                      return (
                        <button
                          key={sub.id}
                          type="button"
                          onClick={() => sub.childSessionId && onJumpToSession(sub.childSessionId)}
                          className="press-feedback inline-flex h-8 items-center gap-2 rounded-[8px] border-[0.5px] border-[var(--hairline)] bg-[var(--card)] px-2.5 text-[12px] text-[var(--foreground)] hover:bg-[var(--accent)]"
                        >
                          {child ? (
                            <AgentLogo agentId={child.agentId} size={13} />
                          ) : (
                            <CheckCircle2 className="h-3.5 w-3.5 text-[var(--subtle)]" />
                          )}
                          <span className="max-w-[200px] truncate font-medium">
                            {child?.title || sub.text}
                          </span>
                          {child && (
                            <span className="text-[11px] text-[var(--subtle)]">
                              {engineDisplayName(child.agentId)}
                            </span>
                          )}
                          <span
                            className={`text-[11px] ${
                              childDone ? 'text-[var(--success)]' : 'text-[var(--brand-text)]'
                            }`}
                          >
                            {childDone
                              ? tr('Done', '已完成', lang)
                              : tr('Running', '运行中', lang)}
                          </span>
                          <ExternalLink className="h-3 w-3 text-[var(--subtle)]" />
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Verification notices */}
                {turn.verificationItems.map((v) => (
                  <div
                    key={v.id}
                    className="flex items-center gap-2 rounded-[8px] border-[0.5px] border-[var(--border)] bg-[var(--sunken)] px-3 py-2 text-[12px] text-[var(--muted-foreground)]"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--success)]" />
                    <span className="truncate">{v.text}</span>
                  </div>
                ))}

                {/* Inline Error notices */}
                {turn.errorItems.map((err) => (
                  <div
                    key={err.id}
                    className="flex items-start gap-2 rounded-[10px] border-[0.5px] border-[var(--destructive)]/30 bg-[var(--destructive)]/8 px-3.5 py-2.5 text-[12.5px] text-[var(--destructive)]"
                  >
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span className="whitespace-pre-wrap">{err.text}</span>
                  </div>
                ))}
              </div>
            );
          })}

          {/* Pending HITL Approvals */}
          {pendingApprovals.map((app) => (
            <ApprovalCard
              key={app.id}
              approval={app}
              lang={lang}
              onResolve={(decision) => onResolveApproval(session.id, app.id, decision)}
            />
          ))}

          {/* Session-level error banner */}
          {session.status === 'error' && session.lastError && (
            <div className="flex items-start gap-2 rounded-[10px] border-[0.5px] border-[var(--destructive)]/30 bg-[var(--destructive)]/8 px-3.5 py-2.5 text-[12.5px] text-[var(--destructive)]">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="whitespace-pre-wrap">{session.lastError}</span>
            </div>
          )}

          {/* Fixed-height 36px ActivityLine slot with 22px animated Mascot (exact pipi Chat.tsx:185) */}
          <div className="flex h-9 items-center gap-2.5">
            {(isRunning || pendingApprovals.length > 0) && (
              <>
                <Mascot size={22} coat={mascotCoat} mood={mood} />
                {activityText && (
                  <span className="animate-breath text-[12px] text-[var(--muted-foreground)]">
                    {activityText}
                  </span>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {/* Scroll-to-latest pill */}
      {!autoFollow && (
        <button
          type="button"
          onClick={jumpToLatest}
          className="popup-surface press-feedback absolute bottom-[126px] left-1/2 z-20 flex h-7 -translate-x-1/2 items-center gap-1.5 rounded-full px-3 text-[12px] text-[var(--foreground)]"
        >
          <ArrowDown className="h-3.5 w-3.5" />
          <span>{tr('Jump to latest', '回到最新', lang)}</span>
        </button>
      )}

      {/* Docked Floating Composer */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-6 pb-5 pt-2">
        <Composer
          lang={lang}
          draft={draft}
          onDraftChange={onDraftChange}
          onSend={(steer) => onSendMessage(session.id, draft, steer)}
          onStop={(force) => onStopSession(session.id, force)}
          isRunning={isRunning}
          sessionLocked
          agents={agents}
          selectedAgentId={session.agentId}
          selectedModelId={session.modelId || ''}
          selectedEffort={session.effort || 'high'}
          runtimeMode={session.runtimeMode}
          sendBehavior={sendBehavior}
          onChangeSendBehavior={onChangeSendBehavior}
          onSlashCommand={onSlashCommand}
          onOpenAgentSettings={onOpenAgentSettings}
          onForkFromEnginePicker={() => onOpenForkModal(session.id)}
          voiceActive={voiceActive}
          voiceDeviceLabel={voiceDeviceLabel}
          voiceBars={voiceBars}
          voicePartial={voicePartial}
          voiceLocale={voiceLocale}
          voiceError={voiceError}
          onToggleVoice={onToggleVoice}
          onToggleVoiceLocale={onToggleVoiceLocale}
          onDismissVoiceError={onDismissVoiceError}
        />
      </div>
    </div>
  );
}
