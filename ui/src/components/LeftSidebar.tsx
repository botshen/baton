import { useMemo, useState } from 'react';
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  Columns2,
  FolderGit2,
  GitBranch,
  Loader2,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import type { AgentCatalogEntry, SessionSummary, WorkspaceEntry } from '../types/protocol';
import { EngineMark } from './EngineIdentity';

interface LeftSidebarProps {
  agents: AgentCatalogEntry[];
  probingAgents: boolean;
  onProbeAgents: () => void;
  onQuickLaunchAgent: (agentId: string) => void;
  workspaces: WorkspaceEntry[];
  sessions: SessionSummary[];
  activeSessionId: string | null;
  secondarySessionId: string | null;
  splitMode: boolean;
  onNewSession: () => void;
  onOpenCompareModal: () => void;
  onSelectSession: (sessionId: string) => void;
  onDeleteSession: (sessionId: string) => void;
}

function basenameOf(path: string): string {
  const parts = path.replace(/\/+$/, '').split('/');
  return parts[parts.length - 1] || path;
}

export function LeftSidebar({
  agents,
  probingAgents,
  onProbeAgents,
  onQuickLaunchAgent,
  workspaces,
  sessions,
  activeSessionId,
  secondarySessionId,
  splitMode,
  onNewSession,
  onOpenCompareModal,
  onSelectSession,
  onDeleteSession,
}: LeftSidebarProps) {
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

  const groupedWorkspaces = useMemo(() => {
    const map = new Map<
      string,
      {
        path: string;
        name: string;
        branch?: string | null;
        roots: SessionSummary[];
        childrenByParent: Map<string, SessionSummary[]>;
      }
    >();

    for (const ws of workspaces) {
      map.set(ws.path, {
        path: ws.path,
        name: ws.name || basenameOf(ws.path),
        branch: ws.branch,
        roots: [],
        childrenByParent: new Map(),
      });
    }

    const sessionIds = new Set(sessions.map((s) => s.id));

    for (const ses of sessions) {
      let group = map.get(ses.workspacePath);
      if (!group) {
        group = {
          path: ses.workspacePath,
          name: basenameOf(ses.workspacePath),
          branch: ses.baseBranch || null,
          roots: [],
          childrenByParent: new Map(),
        };
        map.set(ses.workspacePath, group);
      }
      if (ses.parentSessionId && sessionIds.has(ses.parentSessionId)) {
        const list = group.childrenByParent.get(ses.parentSessionId) || [];
        list.push(ses);
        group.childrenByParent.set(ses.parentSessionId, list);
      } else {
        group.roots.push(ses);
      }
    }

    for (const g of map.values()) {
      g.roots.sort((a, b) => b.updatedAt - a.updatedAt);
      for (const list of g.childrenByParent.values()) {
        list.sort((a, b) => a.createdAt - b.createdAt);
      }
    }

    return Array.from(map.values());
  }, [workspaces, sessions]);

  const renderSessionRow = (session: SessionSummary, isChild = false) => {
    const isPrimary = activeSessionId === session.id;
    const isSecondary = splitMode && secondarySessionId === session.id;
    const isSelected = isPrimary || isSecondary;

    return (
      <div
        key={session.id}
        className={`group relative flex items-start gap-2 rounded-[7px] px-2 py-1.5 transition-colors ${
          isChild ? 'ml-4' : ''
        } ${
          isSelected
            ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] ring-1 ring-[var(--border-strong)]'
            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]/75 hover:text-[var(--text-primary)]'
        }`}
      >
        {isChild && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -left-2.5 top-0 h-4 w-2.5 rounded-bl-[5px] border-b border-l border-[var(--border-strong)]"
          />
        )}

        <button
          type="button"
          onClick={() => onSelectSession(session.id)}
          className="flex min-w-0 flex-1 items-start gap-2 text-left"
        >
          <div className="mt-0.5 relative">
            <EngineMark agentId={session.agentId} size={16} />
            {session.unread && !isSelected && (
              <span
                aria-label="Unread activity"
                className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-[var(--accent-primary)]"
              />
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span
                className={`truncate text-[13px] leading-[1.35] ${
                  isSelected || session.unread ? 'font-medium text-[var(--text-primary)]' : ''
                }`}
              >
                {session.title}
              </span>
            </div>

            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
              {session.branch && (
                <span className="inline-flex max-w-[138px] items-center gap-1 truncate rounded-[4px] bg-[var(--bg-subtle)] px-1.5 py-0.2 font-mono">
                  <GitBranch className="h-2.5 w-2.5 shrink-0" strokeWidth={1.7} />
                  <span className="truncate">{session.branch}</span>
                </span>
              )}

              {(session.status === 'running' || session.status === 'starting') && (
                <span className="inline-flex items-center gap-1 text-[var(--accent-text)]">
                  <Loader2 className="h-3 w-3 animate-spin" strokeWidth={1.9} />
                  <span>Live</span>
                </span>
              )}

              {(session.status === 'waiting_approval' ||
                session.pendingApprovalCount > 0) && (
                <span className="inline-flex items-center gap-1 rounded-[4px] bg-[var(--bg-warning-soft)] px-1.5 py-0.2 font-medium text-[var(--status-warning)] tabular-nums">
                  <ShieldAlert className="h-3 w-3" strokeWidth={1.8} />
                  <span>
                    {session.pendingApprovalCount > 0
                      ? `${session.pendingApprovalCount} Approval`
                      : 'Approval'}
                  </span>
                </span>
              )}

              {session.status === 'error' && (
                <span className="inline-flex items-center gap-1 rounded-[4px] bg-[var(--bg-danger-soft)] px-1.5 py-0.2 font-medium text-[var(--status-danger)]">
                  <AlertCircle className="h-3 w-3" strokeWidth={1.8} />
                  <span>Error</span>
                </span>
              )}
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onDeleteSession(session.id);
          }}
          title="Archive session"
          aria-label={`Delete session ${session.title}`}
          className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] text-[var(--text-muted)] opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)]"
        >
          <Trash2 className="h-3 w-3" strokeWidth={1.7} />
        </button>
      </div>
    );
  };

  return (
    <aside
      aria-label="Workspace navigation"
      className="flex h-full w-[260px] shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] select-none"
    >
      {/* Top Creation Actions */}
      <div className="space-y-1.5 border-b border-[var(--border-subtle)] p-2.5">
        <button
          type="button"
          onClick={onNewSession}
          className="btn-press flex h-[34px] w-full items-center justify-between rounded-[7px] bg-[var(--accent-primary)] px-3 text-[13px] font-medium text-[var(--text-on-accent)] hover:bg-[var(--accent-primary-hover)]"
        >
          <span className="inline-flex items-center gap-2">
            <Plus className="h-4 w-4" strokeWidth={1.9} />
            <span>New Session</span>
          </span>
          <kbd className="rounded-[4px] bg-black/20 px-1.5 py-0.5 text-[11px] text-white/90">
            ⌘N
          </kbd>
        </button>

        <button
          type="button"
          onClick={onOpenCompareModal}
          className="btn-press flex h-[33px] w-full items-center justify-between rounded-[7px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
        >
          <span className="inline-flex items-center gap-2">
            <Columns2 className="h-3.5 w-3.5 text-[var(--accent-primary)]" strokeWidth={1.8} />
            <span>Multi-Agent Compare</span>
          </span>
          <kbd className="rounded-[4px] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
            ⌘⇧O
          </kbd>
        </button>
      </div>

      {/* Installed Engine Status Strip */}
      <div className="border-b border-[var(--border-subtle)] px-3 py-2.5">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[12.5px] font-medium text-[var(--text-secondary)]">
            Installed Engines
          </span>
          <button
            type="button"
            onClick={onProbeAgents}
            disabled={probingAgents}
            title="Re-probe local agent binaries"
            className="btn-press inline-flex items-center gap-1 rounded-[5px] px-1.5 py-0.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] disabled:opacity-60"
          >
            <RefreshCw
              className={`h-3 w-3 ${probingAgents ? 'animate-spin text-[var(--accent-primary)]' : ''}`}
              strokeWidth={1.7}
            />
            <span>Probe</span>
          </button>
        </div>

        <div className="grid grid-cols-2 gap-1">
          {visibleAgents.map((agent) => (
            <button
              key={agent.id}
              type="button"
              onClick={() => onQuickLaunchAgent(agent.id)}
              title={`${agent.name} — ${agent.statusText}${agent.version ? ` (v${agent.version})` : ''}`}
              className="btn-press flex items-center gap-1.5 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/80 px-2 py-1.5 text-left hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]"
            >
              <EngineMark agentId={agent.id} size={14} />
              <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                {agent.id === 'antigravity' ? 'Antigravity' : agent.name.replace(/\s+CLI$/i, '')}
              </span>
              <span
                aria-label={agent.available ? 'Available' : 'Not detected'}
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  agent.available ? 'bg-[var(--status-success)]' : 'bg-[var(--text-muted)]/50'
                }`}
              />
            </button>
          ))}
        </div>

        {unavailableAgents.length > 0 && (
          <button
            type="button"
            onClick={() => setShowUnavailablePresets((v) => !v)}
            className="mt-1.5 inline-flex w-full items-center justify-between rounded-[5px] px-1.5 py-1 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          >
            <span>
              {showUnavailablePresets
                ? 'Hide unconfigured ACP presets'
                : `+ ${unavailableAgents.length} more ACP preset${unavailableAgents.length > 1 ? 's' : ''}`}
            </span>
            {showUnavailablePresets ? (
              <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
            ) : (
              <ChevronRight className="h-3 w-3 text-[var(--text-muted)]" />
            )}
          </button>
        )}
      </div>

      {/* Workspaces & Session Tree */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2.5 space-y-3.5">
        {groupedWorkspaces.map((group) => (
          <section key={group.path} aria-label={`Workspace ${group.name}`}>
            <div className="mb-1 flex items-center justify-between px-1.5">
              <span className="inline-flex min-w-0 items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-secondary)]">
                <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" strokeWidth={1.7} />
                <span className="truncate">{group.name}</span>
              </span>
              {group.branch && (
                <span className="font-mono text-[11.5px] text-[var(--text-muted)]">
                  {group.branch}
                </span>
              )}
            </div>

            {group.roots.length === 0 ? (
              <p className="px-2 py-1.5 text-[12.5px] text-[var(--text-muted)]">
                No active sessions in {group.name}
              </p>
            ) : (
              <div className="space-y-0.5">
                {group.roots.map((root) => {
                  const children = group.childrenByParent.get(root.id) || [];
                  return (
                    <div key={root.id} className="space-y-0.5">
                      {renderSessionRow(root, false)}
                      {children.map((child) => renderSessionRow(child, true))}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        ))}
      </div>
    </aside>
  );
}
