import { useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  FolderOpen,
  GitBranch,
  SlidersHorizontal,
} from 'lucide-react';
import { isTauriRuntime, pickNativeFolder } from '../lib/tauri';
import type {
  AgentCatalogEntry,
  RuntimeMode,
  WorkspaceEntry,
} from '../types/protocol';
import { Composer } from './Composer';
import { EngineMark } from './EngineIdentity';

interface EmptyLaunchpadProps {
  agents: AgentCatalogEntry[];
  selectedAgentId: string;
  onSelectAgentId: (id: string) => void;
  selectedModelId: string;
  onSelectModelId: (id: string) => void;
  effort: string;
  onSelectEffort: (effort: string) => void;
  runtimeMode: RuntimeMode;
  onSelectRuntimeMode: (mode: RuntimeMode) => void;
  workspacePath: string;
  onChangeWorkspacePath: (path: string) => void;
  workspaces: WorkspaceEntry[];
  useWorktree: boolean;
  onToggleUseWorktree: (next: boolean) => void;
  draft: string;
  onDraftChange: (next: string) => void;
  onLaunchSession: (prompt: string) => Promise<boolean>;
  isLaunching?: boolean;
  launchError?: string | null;
  onDismissLaunchError?: () => void;
  onOpenCompareModal: () => void;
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
}

const STARTER_TASKS = [
  'Audit crates/baton-daemon/src/mcp.rs for token permission ceiling edge cases and add unit tests',
  'Implement streaming JSONL backpressure handling in the RPC adapter without dropping delta frames',
  'Review uncommitted changes across active Git worktrees and flag overlapping line ranges',
];

export function EmptyLaunchpad({
  agents,
  selectedAgentId,
  onSelectAgentId,
  selectedModelId,
  onSelectModelId,
  effort,
  onSelectEffort,
  runtimeMode,
  onSelectRuntimeMode,
  workspacePath,
  onChangeWorkspacePath,
  workspaces,
  useWorktree,
  onToggleUseWorktree,
  draft,
  onDraftChange,
  onLaunchSession,
  isLaunching = false,
  launchError = null,
  onDismissLaunchError,
  onOpenCompareModal,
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
}: EmptyLaunchpadProps) {
  const [showUnavailablePresets, setShowUnavailablePresets] = useState(false);

  const primaryEngines = useMemo(
    () =>
      agents.filter(
        (a) => a.id === 'antigravity' || a.id === 'pi'
      ),
    [agents]
  );

  const availableSecondaryEngines = useMemo(
    () =>
      agents.filter(
        (a) => a.id !== 'antigravity' && a.id !== 'pi' && a.available
      ),
    [agents]
  );

  const unavailableSecondaryEngines = useMemo(
    () =>
      agents.filter(
        (a) => a.id !== 'antigravity' && a.id !== 'pi' && !a.available
      ),
    [agents]
  );

  const secondaryEngines = useMemo(() => {
    if (
      showUnavailablePresets ||
      unavailableSecondaryEngines.some((a) => a.id === selectedAgentId)
    ) {
      return [...availableSecondaryEngines, ...unavailableSecondaryEngines];
    }
    return availableSecondaryEngines;
  }, [
    availableSecondaryEngines,
    unavailableSecondaryEngines,
    showUnavailablePresets,
    selectedAgentId,
  ]);

  const activeAgent = useMemo(
    () => agents.find((a) => a.id === selectedAgentId) || agents[0],
    [agents, selectedAgentId]
  );

  const handleBrowseFolder = async () => {
    const chosen = await pickNativeFolder();
    if (chosen) {
      onChangeWorkspacePath(chosen);
    }
  };

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col overflow-y-auto bg-[var(--bg-stage)]">
      <div className="mx-auto flex w-full max-w-[820px] flex-1 flex-col justify-center px-6 py-8">
        {/* Direct Workspace Heading (compact, zero filler slogans) */}
        <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-display text-[24px] font-semibold leading-[1.25] text-[var(--text-primary)]">
              Start an Agent Session
            </h1>
            <p className="mt-1 text-[14px] text-[var(--text-secondary)]">
              Choose a local coding engine, bind a repository worktree, and dispatch your prompt.
            </p>
          </div>

          <button
            type="button"
            onClick={onOpenCompareModal}
            className="btn-press inline-flex h-[32px] items-center gap-2 rounded-[7px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
          >
            <Columns2 className="h-3.5 w-3.5 text-[var(--accent-primary)]" strokeWidth={1.8} />
            <span>Compare AGY + Pi</span>
            <kbd className="rounded-[4px] bg-[var(--bg-subtle)] px-1.5 py-0.2 text-[11px] text-[var(--text-muted)]">
              ⌘⇧O
            </kbd>
          </button>
        </div>

        {/* Featured Engines: Antigravity (AGY) & Pi First */}
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {primaryEngines.map((engine) => {
            const selected = engine.id === selectedAgentId;
            return (
              <button
                key={engine.id}
                type="button"
                onClick={() => {
                  onSelectAgentId(engine.id);
                  if (engine.models[0]) {
                    onSelectModelId(engine.models[0].id);
                  }
                }}
                className={`btn-press flex items-start gap-3 rounded-[10px] border p-3.5 text-left transition-colors ${
                  selected
                    ? 'border-[var(--accent-primary)] bg-[var(--bg-elevated)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70 hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]'
                }`}
              >
                <EngineMark agentId={engine.id} size={28} className="mt-0.5" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-display text-[15px] font-semibold text-[var(--text-primary)]">
                      {engine.name}
                    </span>
                    <span className="inline-flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)]">
                      <span
                        className={`h-2 w-2 rounded-full ${
                          engine.available
                            ? 'bg-[var(--status-success)]'
                            : 'bg-[var(--text-muted)]'
                        }`}
                      />
                      <span>{engine.available ? 'Ready' : 'Offline'}</span>
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[12px] text-[var(--text-muted)]">
                    <span>{engine.protocol.toUpperCase()}</span>
                    {engine.version && <span>v{engine.version}</span>}
                    <span>· {engine.models.length} models</span>
                  </div>
                </div>
                {selected && (
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary)] text-white">
                    <Check className="h-3 w-3" strokeWidth={2.4} />
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Secondary Installed CLI / ACP Engines */}
        {secondaryEngines.length > 0 && (
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {secondaryEngines.map((engine) => {
              const selected = engine.id === selectedAgentId;
              return (
                <button
                  key={engine.id}
                  type="button"
                  onClick={() => {
                    onSelectAgentId(engine.id);
                    if (engine.models[0]) {
                      onSelectModelId(engine.models[0].id);
                    }
                  }}
                  className={`btn-press flex items-center gap-2 rounded-[8px] border px-3 py-2 text-left ${
                    selected
                      ? 'border-[var(--accent-primary)] bg-[var(--bg-elevated)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)]/55 hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]'
                  }`}
                >
                  <EngineMark agentId={engine.id} size={18} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                      {engine.name}
                    </div>
                    <div className="truncate font-mono text-[11px] text-[var(--text-muted)]">
                      {engine.available ? engine.protocol.toUpperCase() : 'Configure'}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {unavailableSecondaryEngines.length > 0 && (
          <div className="mt-1.5 flex justify-end">
            <button
              type="button"
              onClick={() => setShowUnavailablePresets((v) => !v)}
              className="inline-flex items-center gap-1 rounded-[5px] px-2 py-0.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
            >
              {showUnavailablePresets ? (
                <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
              ) : (
                <ChevronRight className="h-3 w-3 text-[var(--text-muted)]" />
              )}
              <span>
                {showUnavailablePresets
                  ? 'Hide unconfigured ACP presets'
                  : `+ ${unavailableSecondaryEngines.length} more ACP preset${unavailableSecondaryEngines.length > 1 ? 's' : ''}`}
              </span>
            </button>
          </div>
        )}

        {/* Workspace, Git Worktree Isolation, Model & Permission Configuration Bar */}
        <div className="mt-4 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/85 p-3.5 space-y-3">
          {/* Row 1: Workspace Picker + Git Worktree Isolation Toggle */}
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1">
              <label
                htmlFor="workspace-path-input"
                className="mb-1 block text-[12.5px] font-medium text-[var(--text-secondary)]"
              >
                Workspace Repository
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  id="workspace-path-input"
                  type="text"
                  value={workspacePath}
                  onChange={(e) => onChangeWorkspacePath(e.target.value)}
                  placeholder="/Users/bot/code/baton"
                  className="h-[34px] min-w-0 flex-1 rounded-[7px] border border-[var(--border-strong)] bg-[var(--bg-stage)] px-3 font-mono text-[13px] text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
                {isTauriRuntime() && (
                  <button
                    type="button"
                    onClick={handleBrowseFolder}
                    className="btn-press inline-flex h-[34px] shrink-0 items-center gap-1.5 rounded-[7px] border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-3 text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <FolderOpen className="h-3.5 w-3.5" strokeWidth={1.7} />
                    <span>Browse…</span>
                  </button>
                )}
              </div>
              {workspaces.length > 0 && (
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  {workspaces.map((ws) => (
                    <button
                      key={ws.path}
                      type="button"
                      onClick={() => onChangeWorkspacePath(ws.path)}
                      className={`rounded-[5px] px-2 py-0.5 font-mono text-[11.5px] transition-colors ${
                        workspacePath === ws.path
                          ? 'bg-[var(--bg-accent-soft)] text-[var(--accent-text)] font-medium'
                          : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {ws.path}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Isolate in Git Worktree Switch */}
            <div className="sm:w-[228px] sm:pt-4">
              <button
                type="button"
                role="switch"
                aria-checked={useWorktree}
                onClick={() => onToggleUseWorktree(!useWorktree)}
                className={`btn-press flex h-[34px] w-full items-center justify-between rounded-[7px] border px-3 text-[13px] font-medium ${
                  useWorktree
                    ? 'border-[var(--status-success)]/45 bg-[var(--bg-success-soft)] text-[var(--text-primary)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-stage)] text-[var(--text-secondary)]'
                }`}
              >
                <span className="inline-flex items-center gap-1.5">
                  <GitBranch
                    className={`h-3.5 w-3.5 ${
                      useWorktree ? 'text-[var(--status-success)]' : 'text-[var(--text-muted)]'
                    }`}
                    strokeWidth={1.8}
                  />
                  <span>Isolate in Git Worktree</span>
                </span>
                <span
                  className={`h-2 w-2 rounded-full ${
                    useWorktree ? 'bg-[var(--status-success)]' : 'bg-[var(--text-muted)]/50'
                  }`}
                />
              </button>
            </div>
          </div>

          {/* Row 2: Model, Reasoning Effort, and Permission Mode */}
          <div className="grid grid-cols-1 gap-2.5 border-t border-[var(--border-subtle)] pt-3 sm:grid-cols-3">
            <div>
              <label
                htmlFor="launch-model-select"
                className="mb-1 block text-[12.5px] font-medium text-[var(--text-secondary)]"
              >
                Model
              </label>
              <select
                id="launch-model-select"
                value={selectedModelId}
                onChange={(e) => onSelectModelId(e.target.value)}
                className="h-[34px] w-full rounded-[7px] border border-[var(--border-strong)] bg-[var(--bg-stage)] px-2.5 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              >
                {(activeAgent?.models || []).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="launch-effort-select"
                className="mb-1 flex items-center gap-1 text-[12.5px] font-medium text-[var(--text-secondary)]"
              >
                <SlidersHorizontal className="h-3 w-3" strokeWidth={1.7} />
                <span>Reasoning Effort</span>
              </label>
              <select
                id="launch-effort-select"
                value={effort}
                onChange={(e) => onSelectEffort(e.target.value)}
                className="h-[34px] w-full rounded-[7px] border border-[var(--border-strong)] bg-[var(--bg-stage)] px-2.5 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              >
                <option value="low">Low — Fast edits</option>
                <option value="medium">Medium — Balanced</option>
                <option value="high">High — Deep architecture</option>
                <option value="max">Max — Exhaustive verification</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="launch-mode-select"
                className="mb-1 block text-[12.5px] font-medium text-[var(--text-secondary)]"
              >
                Permission Mode
              </label>
              <select
                id="launch-mode-select"
                value={runtimeMode}
                onChange={(e) => onSelectRuntimeMode(e.target.value as RuntimeMode)}
                className="h-[34px] w-full rounded-[7px] border border-[var(--border-strong)] bg-[var(--bg-stage)] px-2.5 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              >
                <option value="approval-required">Approval Required</option>
                <option value="auto-accept-edits">Auto-Accept Edits</option>
                <option value="full-access">Full Access</option>
              </select>
            </div>
          </div>
        </div>

        {/* Composer */}
        <div className="mt-4">
          <Composer
            draft={draft}
            onDraftChange={onDraftChange}
            onSubmit={(text) => onLaunchSession(text)}
            isSubmitting={isLaunching}
            submitError={launchError}
            onDismissSubmitError={onDismissLaunchError}
            runtimeMode={runtimeMode}
            onChangeRuntimeMode={onSelectRuntimeMode}
            voiceActive={voiceActive}
            voiceDevice={voiceDevice}
            voiceBars={voiceBars}
            voicePartial={voicePartial}
            voiceError={voiceError}
            voiceLocale={voiceLocale}
            onToggleVoiceLocale={onToggleVoiceLocale}
            onToggleVoice={onToggleVoice}
            onDismissVoiceError={onDismissVoiceError}
            onSlashCommand={onSlashCommand}
            autoFocus
          />
        </div>

        {/* Starter Engineering Tasks */}
        <div className="mt-3.5 flex flex-wrap items-center gap-1.5">
          {STARTER_TASKS.map((prompt, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => onDraftChange(prompt)}
              className="btn-press max-w-full truncate rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/65 px-2.5 py-1 text-left text-[12.5px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            >
              {prompt}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
