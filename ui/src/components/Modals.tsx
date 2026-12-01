import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  CornerDownLeft,
  GitBranch,
  GitFork,
  Loader2,
  Search,
  X,
} from 'lucide-react';
import type {
  AgentCatalogEntry,
  CompareTarget,
  RuntimeMode,
  SessionSummary,
} from '../types/protocol';
import { EngineMark } from './EngineIdentity';

/* ── 1. Multi-Agent Compare Modal (⌘⇧O) ──────────────────────────────────── */

interface CompareModalProps {
  open: boolean;
  agents: AgentCatalogEntry[];
  defaultWorkspacePath: string;
  onClose: () => void;
  onDispatchCompare: (params: {
    prompt: string;
    workspacePath: string;
    targets: CompareTarget[];
    useWorktree: boolean;
  }) => Promise<void>;
}

export function MultiAgentCompareModal({
  open,
  agents,
  defaultWorkspacePath,
  onClose,
  onDispatchCompare,
}: CompareModalProps) {
  const [selectedIds, setSelectedIds] = useState<string[]>(['antigravity', 'pi']);
  const [workspacePath, setWorkspacePath] = useState(defaultWorkspacePath);
  const [useWorktree, setUseWorktree] = useState(true);
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>('auto-accept-edits');
  const [prompt, setPrompt] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showUnavailablePresets, setShowUnavailablePresets] = useState(false);

  const availableAgents = useMemo(
    () => agents.filter((a) => a.available),
    [agents]
  );
  const unavailableAgents = useMemo(
    () => agents.filter((a) => !a.available),
    [agents]
  );
  const visibleAgents = showUnavailablePresets ? agents : availableAgents;

  useEffect(() => {
    setWorkspacePath(defaultWorkspacePath);
  }, [defaultWorkspacePath]);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const toggleEngine = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedIds.length < 2 || !prompt.trim()) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const targets: CompareTarget[] = selectedIds.map((id) => {
        const ag = agents.find((a) => a.id === id);
        return {
          agentId: id,
          modelId: ag?.models[0]?.id,
          effort: 'high',
          runtimeMode,
        };
      });
      await onDispatchCompare({
        prompt: prompt.trim(),
        workspacePath: workspacePath.trim() || '/Users/bot/code/baton',
        targets,
        useWorktree,
      });
      setPrompt('');
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed to start parallel compare sessions'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Multi-Agent Compare"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {/* 3-section modal per oil-ui-pro layout-surfaces.md */}
      <form
        onSubmit={handleSubmit}
        className="flex max-h-[88vh] w-full max-w-[620px] flex-col overflow-hidden rounded-[12px] border border-[var(--border-strong)] bg-[var(--bg-elevated)]"
        style={{ boxShadow: 'var(--shadow-floating)' }}
      >
        {/* 1. Fixed Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Columns2 className="h-4 w-4 text-[var(--accent-primary)]" strokeWidth={1.8} />
            <h2 className="font-display text-[16px] font-semibold text-[var(--text-primary)]">
              Multi-Agent Compare
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-[6px] p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 2. Scrollable Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-5 space-y-4">
          {errorMsg && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-[8px] border border-[var(--status-danger)]/40 bg-[var(--bg-danger-soft)] px-3 py-2 text-[13px] text-[var(--status-danger)]"
            >
              <AlertCircle className="h-4 w-4 shrink-0" strokeWidth={1.8} />
              <span>{errorMsg}</span>
            </div>
          )}

          <div>
            <div className="mb-2 flex items-center justify-between">
              <label className="block text-[13px] font-medium text-[var(--text-primary)]">
                Select 2 or more coding engines to run in parallel
              </label>
              {unavailableAgents.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowUnavailablePresets((v) => !v)}
                  className="inline-flex items-center gap-1 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  {showUnavailablePresets ? (
                    <ChevronDown className="h-3 w-3" />
                  ) : (
                    <ChevronRight className="h-3 w-3" />
                  )}
                  <span>
                    {showUnavailablePresets
                      ? 'Hide presets'
                      : `+ ${unavailableAgents.length} ACP presets`}
                  </span>
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {visibleAgents.map((engine) => {
                const checked = selectedIds.includes(engine.id);
                return (
                  <button
                    key={engine.id}
                    type="button"
                    onClick={() => toggleEngine(engine.id)}
                    className={`btn-press flex items-center justify-between gap-2 rounded-[8px] border p-2.5 text-left ${
                      checked
                        ? 'border-[var(--accent-primary)] bg-[var(--bg-accent-soft)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-stage)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <EngineMark agentId={engine.id} size={18} />
                      <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                        {engine.id === 'antigravity' ? 'Antigravity' : engine.name}
                      </span>
                    </span>
                    {checked && (
                      <Check
                        className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]"
                        strokeWidth={2.2}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="compare-ws-input"
                className="mb-1 block text-[12.5px] font-medium text-[var(--text-secondary)]"
              >
                Workspace Repository
              </label>
              <input
                id="compare-ws-input"
                type="text"
                value={workspacePath}
                onChange={(e) => setWorkspacePath(e.target.value)}
                className="h-[34px] w-full rounded-[7px] border border-[var(--border-strong)] bg-[var(--bg-stage)] px-3 font-mono text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="compare-mode-select"
                className="mb-1 block text-[12.5px] font-medium text-[var(--text-secondary)]"
              >
                Permission Ceiling
              </label>
              <select
                id="compare-mode-select"
                value={runtimeMode}
                onChange={(e) => setRuntimeMode(e.target.value as RuntimeMode)}
                className="h-[34px] w-full rounded-[7px] border border-[var(--border-strong)] bg-[var(--bg-stage)] px-2.5 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              >
                <option value="approval-required">Approval Required</option>
                <option value="auto-accept-edits">Auto-Accept Edits</option>
                <option value="full-access">Full Access</option>
              </select>
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={useWorktree}
            onClick={() => setUseWorktree(!useWorktree)}
            className="flex w-full items-center justify-between rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-stage)] px-3.5 py-2.5 text-left"
          >
            <span className="inline-flex items-center gap-2 text-[13px] text-[var(--text-primary)]">
              <GitBranch className="h-4 w-4 text-[var(--status-success)]" strokeWidth={1.8} />
              <span>
                Isolate each agent in its own Git worktree (<code className="font-mono text-[12px]">wt/&lt;engine&gt;-*</code>)
              </span>
            </span>
            <span
              className={`rounded-[4px] px-2 py-0.5 text-[11.5px] font-medium ${
                useWorktree
                  ? 'bg-[var(--bg-success-soft)] text-[var(--status-success)]'
                  : 'bg-[var(--bg-subtle)] text-[var(--text-muted)]'
              }`}
            >
              {useWorktree ? 'Enabled' : 'Shared'}
            </span>
          </button>

          <div>
            <label
              htmlFor="compare-prompt-input"
              className="mb-1 block text-[12.5px] font-medium text-[var(--text-secondary)]"
            >
              Shared Engineering Prompt
            </label>
            <textarea
              id="compare-prompt-input"
              rows={4}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              autoFocus
              placeholder="Implement rate-limited WebSocket reconnection with replay cursor tests…"
              className="w-full resize-none rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg-stage)] p-3 text-[13.5px] leading-[1.58] text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>
        </div>

        {/* 3. Fixed Footer */}
        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-stage)] px-5 py-3">
          <span className="text-[12.5px] text-[var(--text-secondary)] tabular-nums">
            {selectedIds.length} engines selected
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="btn-press h-[32px] rounded-[7px] px-3 text-[13px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={selectedIds.length < 2 || !prompt.trim() || submitting}
              className="btn-press inline-flex h-[32px] items-center gap-1.5 rounded-[7px] bg-[var(--accent-primary)] px-3.5 text-[13px] font-medium text-[var(--text-on-accent)] hover:bg-[var(--accent-primary-hover)] disabled:opacity-40"
            >
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{submitting ? 'Starting…' : 'Launch Parallel Compare'}</span>
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

/* ── 2. Fork / Handoff Session Modal ─────────────────────────────────────── */

interface ForkModalProps {
  open: boolean;
  sourceSession: SessionSummary | null;
  upToItemId?: string;
  agents: AgentCatalogEntry[];
  onClose: () => void;
  onConfirmFork: (params: {
    sessionId: string;
    upToItemId?: string;
    targetAgentId: string;
    targetModelId?: string;
    title?: string;
  }) => Promise<void>;
}

export function ForkSessionModal({
  open,
  sourceSession,
  upToItemId,
  agents,
  onClose,
  onConfirmFork,
}: ForkModalProps) {
  const defaultTarget =
    sourceSession?.agentId === 'antigravity' ? 'pi' : 'antigravity';
  const [targetAgentId, setTargetAgentId] = useState(defaultTarget);
  const [title, setTitle] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (sourceSession) {
      const nextAgent =
        sourceSession.agentId === 'antigravity' ? 'pi' : 'antigravity';
      setTargetAgentId(nextAgent);
      setTitle(`Handoff: ${sourceSession.title}`);
    }
  }, [sourceSession]);

  if (!open || !sourceSession) return null;

  const targetAgent = agents.find((a) => a.id === targetAgentId);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await onConfirmFork({
        sessionId: sourceSession.id,
        upToItemId,
        targetAgentId,
        targetModelId: targetAgent?.models[0]?.id,
        title: title.trim() || undefined,
      });
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Fork and Handoff Session"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        onSubmit={handleSubmit}
        className="flex w-full max-w-[500px] flex-col overflow-hidden rounded-[12px] border border-[var(--border-strong)] bg-[var(--bg-elevated)]"
        style={{ boxShadow: 'var(--shadow-floating)' }}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <GitFork className="h-4 w-4 text-[var(--accent-primary)]" strokeWidth={1.8} />
            <h2 className="font-display text-[16px] font-semibold text-[var(--text-primary)]">
              Fork / Handoff Session
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-[6px] p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <p className="text-[13.5px] leading-[1.58] text-[var(--text-secondary)]">
            Create an event-sourced branch from{' '}
            <strong className="text-[var(--text-primary)]">
              {sourceSession.title}
            </strong>{' '}
            with a structured context handoff summary into another coding engine.
          </p>

          <div>
            <label className="mb-2 block text-[12.5px] font-medium text-[var(--text-secondary)]">
              Target Coding Engine
            </label>
            <div className="grid grid-cols-2 gap-2">
              {agents.map((ag) => (
                <button
                  key={ag.id}
                  type="button"
                  onClick={() => setTargetAgentId(ag.id)}
                  className={`btn-press flex items-center gap-2 rounded-[8px] border p-2.5 text-left ${
                    targetAgentId === ag.id
                      ? 'border-[var(--accent-primary)] bg-[var(--bg-accent-soft)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-stage)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  <EngineMark agentId={ag.id} size={18} />
                  <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                    {ag.name}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <label
              htmlFor="fork-title-input"
              className="mb-1 block text-[12.5px] font-medium text-[var(--text-secondary)]"
            >
              New Session Title
            </label>
            <input
              id="fork-title-input"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="h-[34px] w-full rounded-[7px] border border-[var(--border-strong)] bg-[var(--bg-stage)] px-3 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-stage)] px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="btn-press h-[32px] rounded-[7px] px-3 text-[13px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="btn-press inline-flex h-[32px] items-center gap-1.5 rounded-[7px] bg-[var(--accent-primary)] px-3.5 text-[13px] font-medium text-[var(--text-on-accent)] hover:bg-[var(--accent-primary-hover)]"
          >
            {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>Fork to {targetAgent?.name || targetAgentId}</span>
          </button>
        </div>
      </form>
    </div>
  );
}

/* ── 3. Command Palette (⌘K) ─────────────────────────────────────────────── */

export interface PaletteCommand {
  id: string;
  title: string;
  subtitle?: string;
  shortcut?: string;
  agentId?: string;
  onSelect: () => void;
}

export function CommandPaletteModal({
  open,
  commands,
  onClose,
}: {
  open: boolean;
  commands: PaletteCommand[];
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
    }
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        (c.subtitle && c.subtitle.toLowerCase().includes(q))
    );
  }, [commands, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [filtered.length]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Command Palette"
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 pt-[12vh] px-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="w-full max-w-[540px] overflow-hidden rounded-[12px] border border-[var(--border-strong)] bg-[var(--bg-elevated)]"
        style={{ boxShadow: 'var(--shadow-floating)' }}
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--border-subtle)] px-4 py-3">
          <Search className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.8} />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (filtered.length > 0) {
                  setActiveIndex((i) => (i + 1) % filtered.length);
                }
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (filtered.length > 0) {
                  setActiveIndex((i) => (i - 1 + filtered.length) % filtered.length);
                }
              } else if (e.key === 'Enter' && filtered[activeIndex]) {
                e.preventDefault();
                filtered[activeIndex].onSelect();
                onClose();
              }
            }}
            autoFocus
            placeholder="Switch session, launch engine, or run workspace action…"
            className="w-full bg-transparent text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          <kbd className="rounded-[4px] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
            ESC
          </kbd>
        </div>

        <div className="max-h-[340px] overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <div className="flex items-center justify-between px-3 py-4 text-[13px] text-[var(--text-secondary)]">
              <span>No matching commands or sessions for “{query}”</span>
              <button
                type="button"
                onClick={() => setQuery('')}
                className="text-[var(--accent-text)] hover:underline"
              >
                Clear filter
              </button>
            </div>
          ) : (
            filtered.map((cmd, idx) => {
              const active = idx === activeIndex;
              return (
                <button
                  key={cmd.id}
                  type="button"
                  onClick={() => {
                    cmd.onSelect();
                    onClose();
                  }}
                  onMouseEnter={() => setActiveIndex(idx)}
                  className={`flex w-full items-center justify-between gap-3 rounded-[7px] px-3 py-2 text-left ${
                    active
                      ? 'bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    {cmd.agentId && <EngineMark agentId={cmd.agentId} size={16} />}
                    <span className="truncate text-[13.5px] font-medium text-[var(--text-primary)]">
                      {cmd.title}
                    </span>
                    {cmd.subtitle && (
                      <span className="truncate text-[12px] text-[var(--text-muted)]">
                        {cmd.subtitle}
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {cmd.shortcut && (
                      <kbd className="rounded-[4px] bg-[var(--bg-stage)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                        {cmd.shortcut}
                      </kbd>
                    )}
                    {active && (
                      <CornerDownLeft className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
