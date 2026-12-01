import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Columns2,
  FileDiff,
  GitBranch,
  Loader2,
  Moon,
  PanelLeft,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Sun,
  X,
} from 'lucide-react';
import type { ConnectionState } from '../lib/daemonClient';
import { isMacDesktop, isTauriRuntime } from '../lib/tauri';
import type { ConflictEntry, DiffStats, SessionSummary } from '../types/protocol';
import { BatonLogoMark, EngineMark, engineShortLabel } from './EngineIdentity';

interface TitlebarChromeProps {
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  openTabs: string[];
  activeTabId: string;
  sessionsById: Map<string, SessionSummary>;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onNewTab: () => void;
  splitMode: boolean;
  onToggleSplitMode: () => void;
  diffDrawerOpen: boolean;
  onToggleDiffDrawer: () => void;
  activeDiffStats?: DiffStats | null;
  conflicts: ConflictEntry[];
  onOpenConflictCompare: (conflict: ConflictEntry) => void;
  connectionState: ConnectionState;
  onReconnectDaemon: () => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onOpenCommandPalette: () => void;
}

export function TitlebarChrome({
  sidebarOpen,
  onToggleSidebar,
  openTabs,
  activeTabId,
  sessionsById,
  onSelectTab,
  onCloseTab,
  onNewTab,
  splitMode,
  onToggleSplitMode,
  diffDrawerOpen,
  onToggleDiffDrawer,
  activeDiffStats,
  conflicts,
  onOpenConflictCompare,
  connectionState,
  onReconnectDaemon,
  theme,
  onToggleTheme,
  onOpenCommandPalette,
}: TitlebarChromeProps) {
  const [conflictMenuOpen, setConflictMenuOpen] = useState(false);
  const conflictRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!conflictMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (conflictRef.current && !conflictRef.current.contains(e.target as Node)) {
        setConflictMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setConflictMenuOpen(false);
    };
    window.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [conflictMenuOpen]);

  const hasHardConflict = conflicts.some((c) => c.severity === 'conflict');
  const macOverlayInset = isTauriRuntime() && isMacDesktop();

  return (
    <header
      data-tauri-drag-region
      className="relative z-30 flex h-[44px] w-full shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-app)] pr-2.5 select-none"
      style={{ paddingLeft: macOverlayInset ? 76 : 12 }}
    >
      {/* Left: Brand + Sidebar Toggle + Session Tabs */}
      <div className="flex min-w-0 flex-1 items-center gap-1.5" data-tauri-drag-region>
        <div className="flex items-center gap-2 pr-1">
          <BatonLogoMark size={18} />
          <span className="font-display text-[14px] font-semibold tracking-tight text-[var(--text-primary)]">
            Baton
          </span>
        </div>

        <button
          type="button"
          onClick={onToggleSidebar}
          title="Toggle Sidebar (⌘B)"
          aria-label="Toggle Sidebar"
          className={`btn-press flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] ${
            sidebarOpen
              ? 'bg-[var(--bg-subtle)] text-[var(--text-primary)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
          }`}
        >
          <PanelLeft className="h-4 w-4" strokeWidth={1.65} />
        </button>

        <div className="mx-1 h-4 w-[1px] shrink-0 bg-[var(--border-subtle)]" />

        {/* Multi-session Tab Strip */}
        <div
          role="tablist"
          aria-label="Open sessions"
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1 no-scrollbar"
        >
          {openTabs.map((tabId) => {
            const isNew = tabId === 'new';
            const session = isNew ? null : sessionsById.get(tabId);
            if (!isNew && !session) return null;
            const active = activeTabId === tabId;

            return (
              <div
                key={tabId}
                role="tab"
                aria-selected={active}
                tabIndex={0}
                onClick={() => onSelectTab(tabId)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectTab(tabId);
                  }
                }}
                className={`group relative flex h-[30px] max-w-[220px] min-w-[116px] shrink-0 cursor-pointer items-center gap-2 rounded-[7px] border px-2.5 text-[13px] transition-colors ${
                  active
                    ? 'border-[var(--border-strong)] bg-[var(--bg-elevated)] font-medium text-[var(--text-primary)]'
                    : 'border-transparent bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]/70 hover:text-[var(--text-primary)]'
                }`}
              >
                {session ? (
                  <EngineMark agentId={session.agentId} size={14} />
                ) : (
                  <Plus className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" strokeWidth={1.8} />
                )}

                <span className="truncate">
                  {isNew ? 'New Session' : session?.title || 'Session'}
                </span>

                {session?.status === 'running' || session?.status === 'starting' ? (
                  <Loader2
                    className="ml-auto h-3 w-3 shrink-0 animate-spin text-[var(--accent-primary)]"
                    strokeWidth={2}
                  />
                ) : session?.status === 'waiting_approval' ||
                  (session?.pendingApprovalCount ?? 0) > 0 ? (
                  <ShieldAlert
                    className="ml-auto h-3.5 w-3.5 shrink-0 text-[var(--status-warning)]"
                    strokeWidth={1.9}
                  />
                ) : session?.status === 'error' ? (
                  <AlertCircle
                    className="ml-auto h-3.5 w-3.5 shrink-0 text-[var(--status-danger)]"
                    strokeWidth={1.9}
                  />
                ) : null}

                {openTabs.length > 1 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseTab(tabId);
                    }}
                    aria-label={`Close ${isNew ? 'New Session' : session?.title || 'tab'}`}
                    className="ml-auto flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] text-[var(--text-muted)] opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-3 w-3" strokeWidth={1.8} />
                  </button>
                )}
              </div>
            );
          })}

          <button
            type="button"
            onClick={onNewTab}
            title="New Session Tab (⌘T)"
            aria-label="New Session Tab"
            className="btn-press flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={1.8} />
          </button>
        </div>
      </div>

      {/* Right: Search/CmdK, Conflict Radar, Split Compare, Daemon Health, Theme, Diff Drawer */}
      <div className="flex shrink-0 items-center gap-1.5 pl-2">
        {/* Command Palette Trigger */}
        <button
          type="button"
          onClick={onOpenCommandPalette}
          title="Command Palette (⌘K)"
          className="btn-press hidden h-[28px] items-center gap-2 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-[12.5px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] lg:inline-flex"
        >
          <Search className="h-3.5 w-3.5" strokeWidth={1.7} />
          <span>Jump or run</span>
          <kbd className="rounded-[4px] bg-[var(--bg-subtle)] px-1.5 py-0.2 text-[11px] text-[var(--text-muted)]">
            ⌘K
          </kbd>
        </button>

        {/* Live Conflict Radar Pill */}
        <div ref={conflictRef} className="relative">
          <button
            type="button"
            onClick={() => setConflictMenuOpen((v) => !v)}
            title="Live Worktree Conflict Radar"
            className={`btn-press inline-flex h-[28px] items-center gap-1.5 rounded-[6px] border px-2.5 text-[12.5px] font-medium tabular-nums ${
              conflicts.length === 0
                ? 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                : hasHardConflict
                  ? 'border-[var(--status-danger)]/45 bg-[var(--bg-danger-soft)] text-[var(--status-danger)]'
                  : 'border-[var(--status-warning)]/45 bg-[var(--bg-warning-soft)] text-[var(--status-warning)]'
            }`}
          >
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
            <span>
              {conflicts.length === 0
                ? '0 Conflicts'
                : `${conflicts.length} ${conflicts.length === 1 ? 'Conflict' : 'Conflicts'}`}
            </span>
          </button>

          {conflictMenuOpen && (
            <div
              role="dialog"
              aria-label="Live Conflict Radar"
              className="absolute right-0 top-[36px] z-50 w-[390px] rounded-[10px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-3"
              style={{ boxShadow: 'var(--shadow-floating)' }}
            >
              <div className="flex items-center justify-between pb-2">
                <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                  Worktree Conflict Radar
                </span>
                <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
                  {conflicts.length === 0
                    ? 'All parallel worktrees isolated'
                    : `${conflicts.length} overlapping file${conflicts.length > 1 ? 's' : ''}`}
                </span>
              </div>

              {conflicts.length === 0 ? (
                <p className="rounded-[7px] bg-[var(--bg-subtle)]/60 p-3 text-[13px] leading-[1.55] text-[var(--text-secondary)]">
                  No concurrent Git worktrees modify overlapping file paths or line spans right now.
                </p>
              ) : (
                <div className="space-y-2">
                  {conflicts.map((conflict, idx) => (
                    <div
                      key={`${conflict.filePath}-${idx}`}
                      className="rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-stage)] p-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-mono text-[12.5px] font-medium text-[var(--text-primary)]">
                          {conflict.filePath}
                        </span>
                        <span
                          className={`shrink-0 rounded-[4px] px-1.5 py-0.5 font-mono text-[11.5px] tabular-nums ${
                            conflict.severity === 'conflict'
                              ? 'bg-[var(--bg-danger-soft)] text-[var(--status-danger)]'
                              : 'bg-[var(--bg-warning-soft)] text-[var(--status-warning)]'
                          }`}
                        >
                          {conflict.overlappingLines.length > 0
                            ? `L${conflict.overlappingLines[0].start}–L${conflict.overlappingLines[0].end}`
                            : 'Same file'}
                        </span>
                      </div>

                      <div className="mt-2 space-y-1">
                        {conflict.sessions.map((s) => (
                          <div
                            key={s.sessionId}
                            className="flex items-center justify-between text-[12.5px] text-[var(--text-secondary)]"
                          >
                            <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                              <EngineMark agentId={s.agentId} size={13} />
                              <span className="font-medium text-[var(--text-primary)]">
                                {engineShortLabel(s.agentId)}
                              </span>
                              <span className="truncate">{s.sessionTitle}</span>
                            </span>
                            {s.branch && (
                              <span className="ml-2 shrink-0 inline-flex items-center gap-1 font-mono text-[11.5px] text-[var(--text-muted)]">
                                <GitBranch className="h-3 w-3" strokeWidth={1.6} />
                                {s.branch}
                              </span>
                            )}
                          </div>
                        ))}
                      </div>

                      <div className="mt-2.5 flex justify-end">
                        <button
                          type="button"
                          onClick={() => {
                            onOpenConflictCompare(conflict);
                            setConflictMenuOpen(false);
                          }}
                          className="btn-press rounded-[6px] bg-[var(--accent-primary)] px-2.5 py-1 text-[12.5px] font-medium text-[var(--text-on-accent)] hover:bg-[var(--accent-primary-hover)]"
                        >
                          Compare Side-by-Side
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Split / Compare View Toggle */}
        <button
          type="button"
          onClick={onToggleSplitMode}
          title="Split / Compare View (⌘\)"
          aria-pressed={splitMode}
          className={`btn-press inline-flex h-[28px] items-center gap-1.5 rounded-[6px] border px-2.5 text-[12.5px] font-medium ${
            splitMode
              ? 'border-[var(--accent-text)]/50 bg-[var(--bg-accent-soft)] text-[var(--accent-text)]'
              : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Columns2 className="h-3.5 w-3.5" strokeWidth={1.7} />
          <span className="hidden sm:inline">Split</span>
        </button>

        {/* Review / Diff Drawer Toggle */}
        <button
          type="button"
          onClick={onToggleDiffDrawer}
          title="Git Worktree Diff & Review (⌘D)"
          aria-pressed={diffDrawerOpen}
          className={`btn-press inline-flex h-[28px] items-center gap-1.5 rounded-[6px] border px-2.5 text-[12.5px] font-medium tabular-nums ${
            diffDrawerOpen
              ? 'border-[var(--accent-text)]/50 bg-[var(--bg-accent-soft)] text-[var(--accent-text)]'
              : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
          }`}
        >
          <FileDiff className="h-3.5 w-3.5" strokeWidth={1.7} />
          <span>Diff</span>
          {activeDiffStats && activeDiffStats.filesChanged > 0 && (
            <span className="ml-0.5 inline-flex items-center gap-1 font-mono text-[11.5px]">
              <span className="text-[var(--status-success)]">+{activeDiffStats.additions}</span>
              <span className="text-[var(--status-danger)]">-{activeDiffStats.deletions}</span>
            </span>
          )}
        </button>

        {/* Daemon Connection Pill */}
        <button
          type="button"
          onClick={onReconnectDaemon}
          title={
            connectionState === 'connected'
              ? 'Connected to baton-daemon (click to refresh)'
              : 'Reconnect to baton-daemon (127.0.0.1:19420)'
          }
          className="btn-press inline-flex h-[28px] items-center gap-1.5 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 text-[12px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
        >
          <span
            className={`h-2 w-2 rounded-full ${
              connectionState === 'connected'
                ? 'bg-[var(--status-success)]'
                : connectionState === 'reconnecting' || connectionState === 'connecting'
                  ? 'bg-[var(--status-warning)]'
                  : 'bg-[var(--text-muted)]'
            }`}
          />
          <span className="hidden xl:inline font-mono text-[11.5px]">
            {connectionState === 'connected' ? ':19420' : 'Local'}
          </span>
          {connectionState !== 'connected' && (
            <RefreshCw className="h-3 w-3 text-[var(--text-muted)]" strokeWidth={1.7} />
          )}
        </button>

        {/* Theme Switch */}
        <button
          type="button"
          onClick={onToggleTheme}
          title={`Switch to ${theme === 'dark' ? 'Paper Light' : 'Obsidian Dark'} theme (⌘⇧L)`}
          aria-label="Toggle color theme"
          className="btn-press flex h-[28px] w-[28px] items-center justify-center rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
        >
          {theme === 'dark' ? (
            <Sun className="h-3.5 w-3.5" strokeWidth={1.7} />
          ) : (
            <Moon className="h-3.5 w-3.5" strokeWidth={1.7} />
          )}
        </button>
      </div>
    </header>
  );
}
