import { useEffect, useMemo, useState } from 'react';
import { Check, Columns2, GitBranch, GitFork, Search, X } from 'lucide-react';
import { tr, type AppLanguage } from '../lib/i18n';
import type {
  AgentCatalogEntry,
  CompareTarget,
  RuntimeMode,
  SessionSummary,
  WorkspaceEntry,
} from '../types/protocol';
import { AgentLogo, engineDisplayName } from './EngineIdentity';

export interface PaletteCommand {
  id: string;
  label: string;
  group: string;
  shortcut?: string;
  onExecute: () => void;
}

export function CommandPaletteModal({
  open,
  lang,
  commands,
  sessions,
  onSelectSession,
  onClose,
}: {
  open: boolean;
  lang: AppLanguage;
  commands: PaletteCommand[];
  sessions: SessionSummary[];
  onSelectSession: (sessionId: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelectedIdx(0);
    }
  }, [open]);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    const out: Array<{
      id: string;
      label: string;
      meta?: string;
      shortcut?: string;
      agentId?: string;
      run: () => void;
    }> = [];

    for (const cmd of commands) {
      if (!q || cmd.label.toLowerCase().includes(q) || cmd.group.toLowerCase().includes(q)) {
        out.push({
          id: `cmd:${cmd.id}`,
          label: cmd.label,
          meta: cmd.group,
          shortcut: cmd.shortcut,
          run: () => {
            cmd.onExecute();
            onClose();
          },
        });
      }
    }

    for (const s of sessions) {
      const title = s.title || tr('New session', '新会话', lang);
      if (
        !q ||
        title.toLowerCase().includes(q) ||
        s.agentId.toLowerCase().includes(q) ||
        (s.branch || '').toLowerCase().includes(q)
      ) {
        out.push({
          id: `sess:${s.id}`,
          label: title,
          meta: engineDisplayName(s.agentId),
          agentId: s.agentId,
          run: () => {
            onSelectSession(s.id);
            onClose();
          },
        });
      }
    }
    return out;
  }, [commands, sessions, query, lang, onSelectSession, onClose]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIdx((i) => (items.length ? (i + 1) % items.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIdx((i) => (items.length ? (i - 1 + items.length) % items.length : 0));
      } else if (e.key === 'Enter' && items[selectedIdx]) {
        e.preventDefault();
        items[selectedIdx].run();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, items, selectedIdx, onClose]);

  if (!open) return null;

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-start justify-center bg-[var(--scrim)] pt-[14vh]"
    >
      <div className="popup-surface animate-popup-in w-[min(560px,calc(100vw-32px))] overflow-hidden rounded-[14px]">
        <div className="flex items-center gap-2.5 border-b border-[var(--border)] px-3.5 py-2.5">
          <Search className="h-4 w-4 text-[var(--subtle)]" />
          <input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIdx(0);
            }}
            placeholder={tr('Search sessions or commands…', '搜索会话或命令…', lang)}
            className="w-full bg-transparent text-[13.5px] text-[var(--foreground)] placeholder:text-[var(--subtle)] outline-none"
          />
          <kbd className="rounded bg-[var(--muted)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--subtle)]">
            ESC
          </kbd>
        </div>

        <div className="max-h-[360px] overflow-y-auto p-1.5">
          {items.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              onMouseEnter={() => setSelectedIdx(idx)}
              onClick={item.run}
              className={`flex h-9 w-full items-center justify-between gap-3 rounded-[8px] px-2.5 text-left text-[13px] ${
                idx === selectedIdx
                  ? 'bg-[var(--accent)] text-[var(--foreground)]'
                  : 'text-[var(--muted-foreground)] hover:bg-[var(--accent)]'
              }`}
            >
              <div className="flex min-w-0 items-center gap-2">
                {item.agentId && <AgentLogo agentId={item.agentId} size={14} />}
                <span className="truncate text-[var(--foreground)]">{item.label}</span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {item.meta && (
                  <span className="text-[11px] text-[var(--subtle)]">{item.meta}</span>
                )}
                {item.shortcut && (
                  <kbd className="rounded bg-[var(--muted)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--muted-foreground)]">
                    {item.shortcut}
                  </kbd>
                )}
              </div>
            </button>
          ))}
          {items.length === 0 && (
            <div className="py-8 text-center text-[12.5px] text-[var(--subtle)]">
              {tr('No matching commands or sessions', '未找到匹配的命令或会话', lang)}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function MultiAgentCompareModal({
  open,
  lang,
  agents,
  workspaces,
  defaultWorkspace,
  onDispatch,
  onClose,
}: {
  open: boolean;
  lang: AppLanguage;
  agents: AgentCatalogEntry[];
  workspaces: WorkspaceEntry[];
  defaultWorkspace: string;
  onDispatch: (req: {
    prompt: string;
    workspacePath: string;
    targets: CompareTarget[];
    useWorktree: boolean;
  }) => Promise<void> | void;
  onClose: () => void;
}) {
  const available = useMemo(() => agents.filter((a) => a.available), [agents]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [workspacePath, setWorkspacePath] = useState(defaultWorkspace);
  const [prompt, setPrompt] = useState('');
  const [useWorktree, setUseWorktree] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setWorkspacePath(defaultWorkspace);
    const defaults = available
      .filter((a) => a.id === 'antigravity' || a.id === 'pi')
      .map((a) => a.id);
    setSelectedIds(defaults.length >= 2 ? defaults : available.slice(0, 2).map((a) => a.id));
    setSubmitting(false);
  }, [open, available, defaultWorkspace]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const toggleId = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleRun = async () => {
    if (!prompt.trim() || selectedIds.length < 2 || submitting) return;
    setSubmitting(true);
    try {
      const targets: CompareTarget[] = selectedIds.map((agentId) => {
        const ag = agents.find((a) => a.id === agentId);
        return {
          agentId,
          modelId: ag?.models[0]?.id,
          effort: 'high',
          runtimeMode: 'approval-required' as RuntimeMode,
        };
      });
      await onDispatch({
        prompt: prompt.trim(),
        workspacePath,
        targets,
        useWorktree,
      });
      setPrompt('');
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)] p-4"
    >
      <div className="popup-surface animate-popup-in w-[min(560px,calc(100vw-32px))] rounded-[16px] p-5">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Columns2 className="h-4 w-4 text-[var(--muted-foreground)]" />
            <h3 className="text-[15px] font-semibold text-[var(--foreground)]">
              {tr('Compare Multiple Agents', '多智能体并行对比', lang)}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--subtle)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4">
          <div>
            <div className="mb-1.5 text-[12px] text-[var(--subtle)]">
              {tr('Select 2 or more installed engines', '选择 2 个及以上已安装引擎', lang)}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {available.map((ag) => {
                const active = selectedIds.includes(ag.id);
                return (
                  <button
                    key={ag.id}
                    type="button"
                    onClick={() => toggleId(ag.id)}
                    className={`press-feedback inline-flex h-8 items-center gap-2 rounded-[8px] border px-2.5 text-[12.5px] ${
                      active
                        ? 'border-[var(--brand)] bg-[var(--brand-soft)] font-medium text-[var(--foreground)]'
                        : 'border-[var(--border)] bg-[var(--card)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                    }`}
                  >
                    <AgentLogo agentId={ag.id} size={14} available />
                    <span>{engineDisplayName(ag.id, ag.name)}</span>
                    {active && <Check className="h-3.5 w-3.5 text-[var(--brand-text)]" />}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center justify-between gap-3">
            <select
              value={workspacePath}
              onChange={(e) => setWorkspacePath(e.target.value)}
              className="h-8 flex-1 rounded-[8px] border-[0.5px] border-[var(--hairline)] bg-[var(--card)] px-2.5 text-[12.5px] text-[var(--foreground)] outline-none"
            >
              {workspaces.map((ws) => (
                <option key={ws.path} value={ws.path}>
                  {ws.name} — {ws.path}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setUseWorktree((v) => !v)}
              className={`press-feedback inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[8px] border-[0.5px] px-2.5 text-[12px] ${
                useWorktree
                  ? 'border-[var(--brand)]/40 bg-[var(--brand-soft)] text-[var(--brand-text)]'
                  : 'border-[var(--border)] bg-[var(--card)] text-[var(--muted-foreground)]'
              }`}
            >
              <GitBranch className="h-3.5 w-3.5" />
              <span>Worktree</span>
            </button>
          </div>

          <textarea
            rows={4}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={tr(
              'Describe the task to dispatch simultaneously across the selected engines…',
              '输入要同时派发给这些智能体的任务描述…',
              lang
            )}
            className="w-full resize-none rounded-[10px] border-[0.5px] border-[var(--hairline)] bg-[var(--card)] px-3 py-2.5 text-[13.5px] text-[var(--foreground)] placeholder:text-[var(--subtle)] outline-none focus:border-[var(--hairline-focus)]"
          />

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="press-feedback h-8 rounded-[8px] px-3 text-[12.5px] text-[var(--muted-foreground)] hover:bg-[var(--accent)]"
            >
              {tr('Cancel', '取消', lang)}
            </button>
            <button
              type="button"
              disabled={!prompt.trim() || selectedIds.length < 2 || submitting}
              onClick={() => void handleRun()}
              className="press-feedback h-8 rounded-[8px] bg-[var(--brand)] px-4 text-[12.5px] font-medium text-[var(--brand-foreground)] hover:opacity-90 disabled:opacity-45"
            >
              {submitting
                ? tr('Starting…', '启动中…', lang)
                : tr(
                    `Compare (${selectedIds.length})`,
                    `开始并行对比 (${selectedIds.length})`,
                    lang
                  )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function ForkSessionModal({
  open,
  lang,
  sourceSession,
  agents,
  onConfirm,
  onClose,
}: {
  open: boolean;
  lang: AppLanguage;
  sourceSession: SessionSummary | null;
  agents: AgentCatalogEntry[];
  onConfirm: (targetAgentId: string, targetModelId: string | undefined, title: string) => void;
  onClose: () => void;
}) {
  const available = useMemo(() => agents.filter((a) => a.available), [agents]);
  const [targetAgentId, setTargetAgentId] = useState('pi');
  const [targetModelId, setTargetModelId] = useState('');
  const [title, setTitle] = useState('');

  useEffect(() => {
    if (!open || !sourceSession) return;
    const alt = available.find((a) => a.id !== sourceSession.agentId) ?? available[0];
    if (alt) {
      setTargetAgentId(alt.id);
      setTargetModelId(alt.models[0]?.id ?? '');
    }
    setTitle(`${sourceSession.title} (Fork)`);
  }, [open, sourceSession, available]);

  if (!open || !sourceSession) return null;

  const targetAgent = available.find((a) => a.id === targetAgentId) ?? available[0];

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)] p-4"
    >
      <div className="popup-surface animate-popup-in w-[min(460px,calc(100vw-32px))] rounded-[16px] p-5">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <GitFork className="h-4 w-4 text-[var(--muted-foreground)]" />
            <h3 className="text-[15px] font-semibold text-[var(--foreground)]">
              {tr('Fork & Handoff Session', '分叉并交接会话', lang)}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--subtle)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3.5">
          <div>
            <div className="mb-1.5 text-[12px] text-[var(--subtle)]">
              {tr('Target engine', '目标智能体', lang)}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {available.map((ag) => {
                const active = ag.id === targetAgentId;
                return (
                  <button
                    key={ag.id}
                    type="button"
                    onClick={() => {
                      setTargetAgentId(ag.id);
                      setTargetModelId(ag.models[0]?.id ?? '');
                    }}
                    className={`press-feedback inline-flex h-8 items-center gap-2 rounded-[8px] border px-2.5 text-[12.5px] ${
                      active
                        ? 'border-[var(--brand)] bg-[var(--brand-soft)] font-medium text-[var(--foreground)]'
                        : 'border-[var(--border)] bg-[var(--card)] text-[var(--muted-foreground)]'
                    }`}
                  >
                    <AgentLogo agentId={ag.id} size={14} available />
                    <span>{engineDisplayName(ag.id, ag.name)}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {targetAgent && targetAgent.models.length > 0 && (
            <div>
              <div className="mb-1 text-[12px] text-[var(--subtle)]">
                {tr('Model', '模型', lang)}
              </div>
              <select
                value={targetModelId}
                onChange={(e) => setTargetModelId(e.target.value)}
                className="h-8 w-full rounded-[8px] border-[0.5px] border-[var(--hairline)] bg-[var(--card)] px-2.5 text-[12.5px] text-[var(--foreground)] outline-none"
              >
                {targetAgent.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <div className="mb-1 text-[12px] text-[var(--subtle)]">
              {tr('Session title', '新会话标题', lang)}
            </div>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="h-8 w-full rounded-[8px] border-[0.5px] border-[var(--hairline)] bg-[var(--card)] px-2.5 text-[13px] text-[var(--foreground)] outline-none focus:border-[var(--hairline-focus)]"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="press-feedback h-8 rounded-[8px] px-3 text-[12.5px] text-[var(--muted-foreground)] hover:bg-[var(--accent)]"
            >
              {tr('Cancel', '取消', lang)}
            </button>
            <button
              type="button"
              onClick={() => {
                onConfirm(targetAgentId, targetModelId || undefined, title.trim() || sourceSession.title);
                onClose();
              }}
              className="press-feedback h-8 rounded-[8px] bg-[var(--brand)] px-4 text-[12.5px] font-medium text-[var(--brand-foreground)] hover:opacity-90"
            >
              {tr('Create Fork', '确认分叉', lang)}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
