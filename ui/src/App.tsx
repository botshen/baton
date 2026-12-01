import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DiffReviewDrawer } from './components/DiffReviewDrawer';
import { EmptyLaunchpad } from './components/EmptyLaunchpad';
import { LeftSidebar } from './components/LeftSidebar';
import {
  CommandPaletteModal,
  ForkSessionModal,
  MultiAgentCompareModal,
  type PaletteCommand,
} from './components/Modals';
import { SessionPane } from './components/SessionPane';
import { TitlebarChrome } from './components/TitlebarChrome';
import {
  BatonDaemonClient,
  connectDaemonSocket,
  type ConnectionState,
} from './lib/daemonClient';
import {
  buildLocalVerificationResult,
  INITIAL_AGENTS,
  INITIAL_APPROVALS,
  INITIAL_CONFLICTS,
  INITIAL_DIFFS,
  INITIAL_SESSIONS,
  INITIAL_TRANSCRIPTS,
  INITIAL_WORKSPACES,
} from './lib/sandboxData';
import { fetchTauriDaemonInfo, tauriListen } from './lib/tauri';
import {
  appendDictatedText,
  VoiceDictationController,
} from './lib/voiceController';
import type {
  AgentCatalogEntry,
  ApprovalDecision,
  ApprovalRequest,
  CompareTarget,
  ConflictEntry,
  DaemonEnvelope,
  ReviewComment,
  RuntimeMode,
  SessionDiff,
  SessionSummary,
  TranscriptItem,
  VerificationResult,
  WorkspaceEntry,
} from './types/protocol';

type InitialUrlScene = 'empty' | 'active' | 'compare' | 'review';

const LIVE_DEFAULT_WORKSPACES: WorkspaceEntry[] = [INITIAL_WORKSPACES[0]];

function isTransientActiveStatus(status: SessionSummary['status']): boolean {
  return status === 'starting' || status === 'running';
}

function chooseFresherSession(
  existing: SessionSummary,
  incoming: SessionSummary,
  source: 'ws' | 'http'
): SessionSummary {
  if (source === 'ws') {
    return incoming.updatedAt >= existing.updatedAt ? incoming : existing;
  }
  if (incoming.updatedAt < existing.updatedAt) {
    return existing;
  }
  if (
    !isTransientActiveStatus(existing.status) &&
    isTransientActiveStatus(incoming.status)
  ) {
    return existing;
  }
  return incoming;
}

function mergeSessionsById(
  existing: SessionSummary[],
  incoming: SessionSummary[],
  source: 'ws' | 'http' = 'http'
): SessionSummary[] {
  const map = new Map<string, SessionSummary>();
  for (const s of existing) {
    const prev = map.get(s.id);
    map.set(s.id, prev ? chooseFresherSession(prev, s, source) : s);
  }
  for (const inc of incoming) {
    const prev = map.get(inc.id);
    map.set(inc.id, prev ? chooseFresherSession(prev, inc, source) : inc);
  }
  return Array.from(map.values()).sort((a, b) => b.updatedAt - a.updatedAt);
}

function sortAndFilterAgents(
  rawAgents: AgentCatalogEntry[],
  allowFake: boolean
): AgentCatalogEntry[] {
  const filtered = allowFake
    ? rawAgents
    : rawAgents.filter((a) => a.protocol !== 'fake' && a.id !== 'fake');
  return [...filtered].sort((a, b) => {
    const featuredRank = (ag: AgentCatalogEntry) => {
      if (ag.id === 'antigravity') return 0;
      if (ag.id === 'pi') return 1;
      if (ag.available) return 2;
      return 3;
    };
    return featuredRank(a) - featuredRank(b);
  });
}

function readInitialUrlScene(): {
  scene: InitialUrlScene | null;
  initialTheme: 'dark' | 'light';
} {
  if (typeof window === 'undefined') {
    return { scene: null, initialTheme: 'dark' };
  }
  const params = new URLSearchParams(window.location.search);
  const rawState = (params.get('state') || params.get('scene') || '').toLowerCase();
  const rawTheme = (params.get('theme') || '').toLowerCase();
  const scene: InitialUrlScene | null =
    rawState === 'empty' ||
    rawState === 'active' ||
    rawState === 'compare' ||
    rawState === 'review'
      ? (rawState as InitialUrlScene)
      : null;
  return {
    scene,
    initialTheme: rawTheme === 'light' ? 'light' : 'dark',
  };
}

export function App() {
  const { scene: urlScene, initialTheme } = useMemo(readInitialUrlScene, []);

  const [theme, setTheme] = useState<'dark' | 'light'>(initialTheme);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [splitMode, setSplitMode] = useState(urlScene === 'compare');
  const [diffDrawerOpen, setDiffDrawerOpen] = useState(urlScene === 'review');

  const [connectionState, setConnectionState] =
    useState<ConnectionState>('connecting');
  const daemonOnlineRef = useRef(false);
  const lastSeqRef = useRef(0);
  const clientRef = useRef(new BatonDaemonClient());

  // Workspace Data State
  const [agents, setAgents] = useState<AgentCatalogEntry[]>(INITIAL_AGENTS);
  const [probingAgents, setProbingAgents] = useState(false);
  const [workspaces, setWorkspaces] = useState<WorkspaceEntry[]>(() =>
    urlScene ? INITIAL_WORKSPACES : LIVE_DEFAULT_WORKSPACES
  );
  const [sessions, setSessions] = useState<SessionSummary[]>(INITIAL_SESSIONS);
  const [transcriptsBySession, setTranscriptsBySession] = useState<
    Record<string, TranscriptItem[]>
  >(INITIAL_TRANSCRIPTS);
  const [approvalsBySession, setApprovalsBySession] = useState<
    Record<string, ApprovalRequest[]>
  >(INITIAL_APPROVALS);
  const [diffsBySession, setDiffsBySession] =
    useState<Record<string, SessionDiff>>(INITIAL_DIFFS);
  const [conflicts, setConflicts] =
    useState<ConflictEntry[]>(INITIAL_CONFLICTS);

  // Navigation & Tabs
  const [openTabs, setOpenTabs] = useState<string[]>(() => {
    if (urlScene === 'empty') return ['new', 'ses-agy-mcp', 'ses-pi-mcp'];
    if (urlScene === 'compare' || urlScene === 'active' || urlScene === 'review') {
      return ['ses-agy-mcp', 'ses-pi-mcp', 'new'];
    }
    return ['new', 'ses-agy-mcp', 'ses-pi-mcp'];
  });
  const [activeTabId, setActiveTabId] = useState<string>(() => {
    if (urlScene === 'active' || urlScene === 'compare' || urlScene === 'review') {
      return 'ses-agy-mcp';
    }
    return 'new';
  });
  const [secondarySessionId, setSecondarySessionId] = useState<string | null>(
    'ses-pi-mcp'
  );
  const [focusedPane, setFocusedPane] = useState<'primary' | 'secondary'>(
    'primary'
  );

  // New Session Launchpad State
  const [launchAgentId, setLaunchAgentId] = useState('antigravity');
  const [launchModelId, setLaunchModelId] = useState('gemini-4-carbon');
  const [launchEffort, setLaunchEffort] = useState('high');
  const [launchRuntimeMode, setLaunchRuntimeMode] =
    useState<RuntimeMode>('approval-required');
  const [launchWorkspacePath, setLaunchWorkspacePath] = useState(
    '/Users/bot/code/baton'
  );
  const [launchUseWorktree, setLaunchUseWorktree] = useState(true);

  // Per-tab composer drafts (preserved across tab switches per Workspace Contract)
  const [draftsByKey, setDraftsByKey] = useState<Record<string, string>>({});
  const [isLaunchingSession, setIsLaunchingSession] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [sendErrorBySession, setSendErrorBySession] = useState<
    Record<string, string>
  >({});

  // Diff, Review, Verify & Merge State
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [reviewCommentsBySession, setReviewCommentsBySession] = useState<
    Record<string, ReviewComment[]>
  >({});
  const [submittingReview, setSubmittingReview] = useState(false);
  const [verifyingSessionId, setVerifyingSessionId] = useState<string | null>(
    null
  );
  const [verificationBySession, setVerificationBySession] = useState<
    Record<string, VerificationResult>
  >({});
  const [mergingSessionId, setMergingSessionId] = useState<string | null>(null);
  const [mergeMessageBySession, setMergeMessageBySession] = useState<
    Record<string, string>
  >({});

  // Modals
  const [compareModalOpen, setCompareModalOpen] = useState(false);
  const [forkModalState, setForkModalState] = useState<{
    open: boolean;
    sessionId: string | null;
    upToItemId?: string;
  }>({ open: false, sessionId: null });
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);

  // Voice Dictation State
  const [voiceActive, setVoiceActive] = useState(false);
  const [voiceDevice, setVoiceDevice] = useState<string | undefined>(undefined);
  const [voiceBars, setVoiceBars] = useState<number[]>(
    Array.from({ length: 16 }, () => 0.08)
  );
  const [voicePartial, setVoicePartial] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voiceLocale, setVoiceLocale] = useState<'zh-CN' | 'en-US'>('zh-CN');

  const activeDraftTargetKey = useMemo(() => {
    if (activeTabId === 'new') return 'new';
    if (splitMode && focusedPane === 'secondary' && secondarySessionId) {
      return secondarySessionId;
    }
    return activeTabId;
  }, [activeTabId, splitMode, focusedPane, secondarySessionId]);

  const activeDraftKeyRef = useRef(activeDraftTargetKey);
  useEffect(() => {
    activeDraftKeyRef.current = activeDraftTargetKey;
  }, [activeDraftTargetKey]);

  const voiceControllerRef = useRef<VoiceDictationController | null>(null);
  if (!voiceControllerRef.current) {
    voiceControllerRef.current = new VoiceDictationController(
      clientRef.current,
      () => daemonOnlineRef.current,
      {
        onStateChange: (active, device) => {
          setVoiceActive(active);
          if (device) setVoiceDevice(device);
        },
        onBarsChange: (bars) => setVoiceBars(bars),
        onPartialTranscript: (partial) => setVoicePartial(partial),
        onFinalTranscript: (chunk) => {
          const targetKey = activeDraftKeyRef.current;
          setDraftsByKey((prev) => ({
            ...prev,
            [targetKey]: appendDictatedText(prev[targetKey] || '', chunk),
          }));
        },
        onError: (msg) => setVoiceError(msg),
      }
    );
  }

  // Apply theme attribute to <html>
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  const sessionsById = useMemo(() => {
    const map = new Map<string, SessionSummary>();
    for (const s of sessions) map.set(s.id, s);
    return map;
  }, [sessions]);

  const activeSession =
    activeTabId !== 'new' ? sessionsById.get(activeTabId) || null : null;
  const secondarySession =
    secondarySessionId && secondarySessionId !== activeTabId
      ? sessionsById.get(secondarySessionId) || null
      : sessions.find((s) => s.id !== activeTabId) || null;

  const inspectTargetSession = useMemo(() => {
    if (splitMode && focusedPane === 'secondary' && secondarySession) {
      return secondarySession;
    }
    return activeSession;
  }, [splitMode, focusedPane, secondarySession, activeSession]);

  const visibleSessionIdsRef = useRef<{
    activeTabId: string;
    secondarySessionId: string | null;
    inspectSessionId: string | null;
    diffDrawerOpen: boolean;
  }>({
    activeTabId,
    secondarySessionId,
    inspectSessionId: inspectTargetSession?.id || null,
    diffDrawerOpen,
  });

  useEffect(() => {
    visibleSessionIdsRef.current = {
      activeTabId,
      secondarySessionId,
      inspectSessionId: inspectTargetSession?.id || null,
      diffDrawerOpen,
    };
  }, [activeTabId, secondarySessionId, inspectTargetSession?.id, diffDrawerOpen]);

  const refreshSessionDiffOnly = useCallback(async (sessionId: string) => {
    if (!daemonOnlineRef.current || !sessionId || sessionId === 'new') return;
    try {
      const diff = await clientRef.current.getSessionDiff(sessionId);
      setDiffsBySession((prev) => ({ ...prev, [sessionId]: diff }));
    } catch {
      // Ignore if session has no git repository
    }
  }, []);

  // Hydrate live state from baton-daemon whenever reachable
  const hydrateFromDaemon = useCallback(async () => {
    const client = clientRef.current;
    try {
      const tauriInfo = await fetchTauriDaemonInfo();
      if (tauriInfo?.url) {
        client.setUrl(tauriInfo.url);
      }

      await client.health();
      daemonOnlineRef.current = true;
      setConnectionState('connected');

      const [liveAgents, liveWorkspaces, liveSessions, liveConflicts] =
        await Promise.all([
          client.listAgents().catch(() => []),
          client.listWorkspaces().catch(() => []),
          client.listSessions().catch(() => []),
          client.getConflicts().catch(() => []),
        ]);

      if (liveAgents.length > 0) {
        const sorted = sortAndFilterAgents(liveAgents, Boolean(urlScene));
        setAgents(sorted);
        const preferred =
          sorted.find((a) => a.id === 'antigravity' && a.available) ||
          sorted.find((a) => a.available) ||
          sorted[0];
        if (preferred) {
          setLaunchAgentId(preferred.id);
          if (preferred.models[0]) {
            setLaunchModelId(preferred.models[0].id);
          }
        }
      }

      if (!urlScene) {
        setWorkspaces(
          liveWorkspaces.length > 0 ? liveWorkspaces : LIVE_DEFAULT_WORKSPACES
        );
        const dedupedLive = mergeSessionsById([], liveSessions, 'ws');
        setSessions(dedupedLive);
        setConflicts(liveConflicts);
        if (dedupedLive.length > 0) {
          const firstIds = dedupedLive.slice(0, 2).map((s) => s.id);
          setOpenTabs((prev) => {
            const kept = prev.filter(
              (id) => id === 'new' || dedupedLive.some((s) => s.id === id)
            );
            return kept.length > 0 ? kept : ['new', ...firstIds];
          });
          if (dedupedLive[1]) {
            setSecondarySessionId((prev) =>
              prev && dedupedLive.some((s) => s.id === prev)
                ? prev
                : dedupedLive[1].id
            );
          }
        } else {
          setOpenTabs(['new']);
          setActiveTabId('new');
          setSecondarySessionId(null);
        }
      }
    } catch {
      daemonOnlineRef.current = false;
      setConnectionState('offline');
    }
  }, [urlScene]);

  // Handle real-time WebSocket envelopes from baton-daemon
  const handleDaemonEnvelope = useCallback(
    (envelope: DaemonEnvelope) => {
      if (envelope.seq > lastSeqRef.current) {
        lastSeqRef.current = envelope.seq;
      }
      const ev = envelope.event;

      switch (ev.type) {
        case 'session.upsert': {
          setSessions((prev) => mergeSessionsById(prev, [ev.session], 'ws'));
          const vis = visibleSessionIdsRef.current;
          const isVisible =
            ev.session.id === vis.activeTabId ||
            ev.session.id === vis.secondarySessionId ||
            ev.session.id === vis.inspectSessionId;
          if (
            isVisible &&
            (vis.diffDrawerOpen ||
              ev.session.status === 'idle' ||
              ev.session.status === 'waiting_approval')
          ) {
            void refreshSessionDiffOnly(ev.session.id);
          }
          if (ev.session.status === 'idle') {
            void clientRef.current
              .getConflicts()
              .then(setConflicts)
              .catch(() => {});
          }
          break;
        }
        case 'session.deleted': {
          setSessions((prev) => prev.filter((s) => s.id !== ev.sessionId));
          setOpenTabs((prev) => {
            const filtered = prev.filter((id) => id !== ev.sessionId);
            return filtered.length > 0 ? filtered : ['new'];
          });
          break;
        }
        case 'transcript.upsert': {
          setTranscriptsBySession((prev) => {
            const current = prev[ev.sessionId] || [];
            const idx = current.findIndex((m) => m.id === ev.item.id);
            const nextList =
              idx < 0
                ? [...current, ev.item]
                : current.map((m, i) => (i === idx ? ev.item : m));
            return { ...prev, [ev.sessionId]: nextList };
          });
          if (
            ev.item.kind === 'tool_call' &&
            ev.item.toolStatus === 'completed'
          ) {
            const vis = visibleSessionIdsRef.current;
            if (
              ev.sessionId === vis.activeTabId ||
              ev.sessionId === vis.secondarySessionId ||
              ev.sessionId === vis.inspectSessionId
            ) {
              void refreshSessionDiffOnly(ev.sessionId);
            }
          }
          break;
        }
      case 'transcript.delta': {
        setTranscriptsBySession((prev) => {
          const current = prev[ev.sessionId] || [];
          const idx = current.findIndex((m) => m.id === ev.itemId);
          if (idx < 0) {
            const created: TranscriptItem = {
              id: ev.itemId,
              sessionId: ev.sessionId,
              turnId: ev.turnId,
              role: ev.role,
              kind: ev.kind,
              text: ev.delta,
              streaming: true,
              createdAt: envelope.timestamp || Date.now(),
            };
            return { ...prev, [ev.sessionId]: [...current, created] };
          }
          const updated = [...current];
          updated[idx] = {
            ...updated[idx],
            text: `${updated[idx].text}${ev.delta}`,
            streaming: true,
          };
          return { ...prev, [ev.sessionId]: updated };
        });
        break;
      }
      case 'approval.requested': {
        setApprovalsBySession((prev) => {
          const current = prev[ev.sessionId] || [];
          if (current.some((a) => a.id === ev.approval.id)) return prev;
          return { ...prev, [ev.sessionId]: [...current, ev.approval] };
        });
        break;
      }
      case 'approval.resolved': {
        setApprovalsBySession((prev) => ({
          ...prev,
          [ev.sessionId]: (prev[ev.sessionId] || []).filter(
            (a) => a.id !== ev.approvalId
          ),
        }));
        break;
      }
      case 'conflicts.updated': {
        setConflicts(ev.conflicts);
        break;
      }
      case 'voice.transcript': {
        voiceControllerRef.current?.handleExternalVoiceEvent(ev);
        break;
      }
      default:
        break;
    }
  }, [refreshSessionDiffOnly]);

  const [wsEnabled, setWsEnabled] = useState(false);

  useEffect(() => {
    void hydrateFromDaemon().then(() => {
      if (daemonOnlineRef.current) {
        setWsEnabled(true);
      }
    });

    const healthPoll = window.setInterval(() => {
      if (!daemonOnlineRef.current) {
        void hydrateFromDaemon().then(() => {
          if (daemonOnlineRef.current) setWsEnabled(true);
        });
      }
    }, 6000);

    let unlistenTray = () => {};
    void tauriListen('baton://new-session', () => {
      setOpenTabs((prev) => (prev.includes('new') ? prev : ['new', ...prev]));
      setActiveTabId('new');
    }).then((fn) => {
      unlistenTray = fn;
    });

    return () => {
      window.clearInterval(healthPoll);
      unlistenTray();
      void voiceControllerRef.current?.stop();
    };
  }, [hydrateFromDaemon]);

  useEffect(() => {
    if (!wsEnabled) return;
    const disconnectWs = connectDaemonSocket({
      baseUrl: clientRef.current.getUrl(),
      getLastSeq: () => lastSeqRef.current,
      onStatusChange: (state) => {
        daemonOnlineRef.current = state === 'connected';
        setConnectionState(state);
        if (state === 'offline') {
          setWsEnabled(false);
        }
      },
      onEvent: handleDaemonEnvelope,
    });
    return () => disconnectWs();
  }, [wsEnabled, handleDaemonEnvelope]);

  // Load session transcript & diff when switching to a daemon session
  const fetchSessionDetailsAndDiff = useCallback(async (sessionId: string) => {
    if (!daemonOnlineRef.current || sessionId === 'new') return;
    try {
      const detail = await clientRef.current.getSession(sessionId);
      setSessions((prev) => mergeSessionsById(prev, [detail.session], 'ws'));
      setTranscriptsBySession((prev) => ({
        ...prev,
        [sessionId]: detail.messages,
      }));
      setApprovalsBySession((prev) => ({
        ...prev,
        [sessionId]: detail.pendingApprovals,
      }));
    } catch {
      // Keep cached transcript
    }
    try {
      const diff = await clientRef.current.getSessionDiff(sessionId);
      setDiffsBySession((prev) => ({ ...prev, [sessionId]: diff }));
    } catch {
      // Ignore if session has no git repo
    }
  }, []);

  useEffect(() => {
    if (activeTabId !== 'new') {
      void fetchSessionDetailsAndDiff(activeTabId);
    }
  }, [activeTabId, fetchSessionDetailsAndDiff]);

  useEffect(() => {
    if (splitMode && secondarySession?.id) {
      void fetchSessionDetailsAndDiff(secondarySession.id);
    }
  }, [splitMode, secondarySession?.id, fetchSessionDetailsAndDiff]);

  useEffect(() => {
    if (diffDrawerOpen && inspectTargetSession?.id) {
      void refreshSessionDiffOnly(inspectTargetSession.id);
    }
  }, [diffDrawerOpen, inspectTargetSession?.id, refreshSessionDiffOnly]);

  const openAndActivateSession = useCallback((sessionId: string) => {
    setOpenTabs((prev) =>
      prev.includes(sessionId) ? prev : [...prev, sessionId]
    );
    setActiveTabId(sessionId);
    setSessions((prev) =>
      prev.map((s) => (s.id === sessionId ? { ...s, unread: false } : s))
    );
  }, []);

  const handleCloseTab = useCallback(
    (tabId: string) => {
      setOpenTabs((prev) => {
        const next = prev.filter((id) => id !== tabId);
        const safe = next.length > 0 ? next : ['new'];
        if (activeTabId === tabId) {
          setActiveTabId(safe[safe.length - 1]);
        }
        return safe;
      });
    },
    [activeTabId]
  );

  // Local streaming helper when running standalone before daemon attaches
  const simulateLocalAgentTurn = useCallback(
    (sessionId: string, agentId: string, promptText: string) => {
      const replyId = `local-ast-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
      const fullText =
        agentId === 'pi'
          ? `Inspected the target module via JSONL RPC and prepared a minimal patch for:\n\n> ${promptText}\n\n\`\`\`rust\npub fn validate_worktree_scope(root: &Path, candidate: &Path) -> bool {\n    candidate.starts_with(root)\n}\n\`\`\`\n\nOpen **Review Diff** (\`⌘D\`) to add line-level comments or run **Verify**.`
          : `Analyzed workspace context over ACP and updated the target implementation for:\n\n> ${promptText}\n\n\`\`\`rust\nlet clamped = baton_protocol::clamp_child_mode(parent.runtime_mode, requested_mode);\n\`\`\`\n\nAll modified hunks are isolated inside the session Git worktree.`;

      setSessions((prev) =>
        prev.map((s) =>
          s.id === sessionId ? { ...s, status: 'running', updatedAt: Date.now() } : s
        )
      );

      let cursor = 0;
      const timer = window.setInterval(() => {
        cursor += 18;
        const slice = fullText.slice(0, cursor);
        const done = cursor >= fullText.length;

        setTranscriptsBySession((prev) => {
          const list = prev[sessionId] || [];
          const idx = list.findIndex((m) => m.id === replyId);
          const item: TranscriptItem = {
            id: replyId,
            sessionId,
            role: 'assistant',
            kind: 'message',
            text: slice,
            streaming: !done,
            createdAt: Date.now(),
          };
          const nextList =
            idx < 0 ? [...list, item] : list.map((m, i) => (i === idx ? item : m));
          return { ...prev, [sessionId]: nextList };
        });

        if (done) {
          window.clearInterval(timer);
          setSessions((prev) =>
            prev.map((s) =>
              s.id === sessionId ? { ...s, status: 'idle', updatedAt: Date.now() } : s
            )
          );
        }
      }, 24);
    },
    []
  );

  // Actions
  const handleProbeAgents = useCallback(async () => {
    setProbingAgents(true);
    try {
      if (daemonOnlineRef.current) {
        const probed = await clientRef.current.probeAgents();
        if (probed.length > 0) {
          setAgents(sortAndFilterAgents(probed, Boolean(urlScene)));
        }
      } else {
        await hydrateFromDaemon();
      }
    } finally {
      setProbingAgents(false);
    }
  }, [hydrateFromDaemon, urlScene]);

  const handleLaunchSession = useCallback(
    async (prompt: string): Promise<boolean> => {
      const title =
        prompt.length > 56 ? `${prompt.slice(0, 56).trim()}…` : prompt;
      setLaunchError(null);
      setIsLaunchingSession(true);

      try {
        if (daemonOnlineRef.current) {
          try {
            if (launchWorkspacePath.trim()) {
              await clientRef.current
                .addWorkspace(launchWorkspacePath.trim())
                .catch(() => null);
            }
            const created = await clientRef.current.createSession({
              title,
              agentId: launchAgentId,
              modelId: launchModelId || undefined,
              effort: launchEffort,
              runtimeMode: launchRuntimeMode,
              workspacePath:
                launchWorkspacePath.trim() || '/Users/bot/code/baton',
              useWorktree: launchUseWorktree,
              initialPrompt: prompt,
            });
            setSessions((prev) =>
              mergeSessionsById(prev, [created.session], 'http')
            );
            if (created.messages.length > 0) {
              setTranscriptsBySession((prev) => ({
                ...prev,
                [created.session.id]:
                  (prev[created.session.id]?.length ?? 0) >
                  created.messages.length
                    ? prev[created.session.id]
                    : created.messages,
              }));
            }
            openAndActivateSession(created.session.id);
            return true;
          } catch (err) {
            setLaunchError(
              err instanceof Error
                ? err.message
                : 'Failed to launch agent session on baton-daemon'
            );
            return false;
          }
        }

        const newId = `ses-${launchAgentId}-${Date.now().toString(36)}`;
        const short = Date.now().toString(36).slice(-4);
        const localSession: SessionSummary = {
          id: newId,
          title,
          agentId: launchAgentId,
          modelId: launchModelId,
          effort: launchEffort,
          runtimeMode: launchRuntimeMode,
          status: 'running',
          workspacePath: launchWorkspacePath.trim() || '/Users/bot/code/baton',
          worktreePath: launchUseWorktree
            ? `/Users/bot/.baton/worktrees/${newId}`
            : null,
          branch: launchUseWorktree ? `wt/${launchAgentId}-${short}` : 'main',
          baseBranch: 'main',
          useWorktree: launchUseWorktree,
          parentSessionId: null,
          pendingApprovalCount: 0,
          unread: false,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          usage: {
            inputTokens: 840,
            outputTokens: 0,
            cacheReadTokens: 0,
            costUsd: 0.002,
          },
        };

        const userTurn: TranscriptItem = {
          id: `usr-${Date.now()}`,
          sessionId: newId,
          role: 'user',
          kind: 'message',
          text: prompt,
          streaming: false,
          createdAt: Date.now(),
        };

        setSessions((prev) => mergeSessionsById(prev, [localSession], 'http'));
        setTranscriptsBySession((prev) => ({ ...prev, [newId]: [userTurn] }));
        openAndActivateSession(newId);
        simulateLocalAgentTurn(newId, launchAgentId, prompt);
        return true;
      } finally {
        setIsLaunchingSession(false);
      }
    },
    [
      launchAgentId,
      launchEffort,
      launchModelId,
      launchRuntimeMode,
      launchUseWorktree,
      launchWorkspacePath,
      openAndActivateSession,
      simulateLocalAgentTurn,
    ]
  );

  const handleSendMessage = useCallback(
    async (sessionId: string, text: string, steer: boolean): Promise<boolean> => {
      const target = sessionsById.get(sessionId);
      if (!target) return false;
      setSendErrorBySession((prev) => {
        const next = { ...prev };
        delete next[sessionId];
        return next;
      });

      if (daemonOnlineRef.current) {
        try {
          await clientRef.current.sendMessage(sessionId, text, steer);
          return true;
        } catch (err) {
          setSendErrorBySession((prev) => ({
            ...prev,
            [sessionId]:
              err instanceof Error
                ? err.message
                : 'Failed to send message to agent session',
          }));
          return false;
        }
      }

      const userItem: TranscriptItem = {
        id: `usr-${Date.now()}`,
        sessionId,
        role: 'user',
        kind: 'message',
        text,
        streaming: false,
        createdAt: Date.now(),
      };
      setTranscriptsBySession((prev) => ({
        ...prev,
        [sessionId]: [...(prev[sessionId] || []), userItem],
      }));
      simulateLocalAgentTurn(sessionId, target.agentId, text);
      return true;
    },
    [sessionsById, simulateLocalAgentTurn]
  );

  const handleStopSession = useCallback(
    async (sessionId: string, force: boolean) => {
      if (daemonOnlineRef.current) {
        await clientRef.current.stopSession(sessionId, force).catch(() => {});
      }
      setSessions((prev) =>
        prev.map((s) => (s.id === sessionId ? { ...s, status: 'stopped' } : s))
      );
    },
    []
  );

  const handleResolveApproval = useCallback(
    async (
      sessionId: string,
      approvalId: string,
      decision: ApprovalDecision
    ) => {
      if (daemonOnlineRef.current) {
        await clientRef.current
          .resolveApproval(sessionId, approvalId, decision)
          .catch(() => {});
      }
      setApprovalsBySession((prev) => ({
        ...prev,
        [sessionId]: (prev[sessionId] || []).filter((a) => a.id !== approvalId),
      }));
      setSessions((prev) =>
        prev.map((s) =>
          s.id === sessionId
            ? {
                ...s,
                pendingApprovalCount: Math.max(0, s.pendingApprovalCount - 1),
                status: decision === 'deny' ? 'idle' : 'idle',
              }
            : s
        )
      );
    },
    []
  );

  const handleDispatchCompare = useCallback(
    async (params: {
      prompt: string;
      workspacePath: string;
      targets: CompareTarget[];
      useWorktree: boolean;
    }) => {
      if (daemonOnlineRef.current) {
        const spawned = await clientRef.current.compareSessions(params);
        if (spawned.length >= 2) {
          setSessions((prev) => mergeSessionsById(prev, spawned, 'http'));
          setOpenTabs((prev) => [
            ...new Set([...prev, ...spawned.map((s) => s.id)]),
          ]);
          setActiveTabId(spawned[0].id);
          setSecondarySessionId(spawned[1].id);
          setSplitMode(true);
          void fetchSessionDetailsAndDiff(spawned[0].id);
          void fetchSessionDetailsAndDiff(spawned[1].id);
        }
        return;
      }

      const groupId = `cmp-${Date.now().toString(36)}`;
      const createdSessions: SessionSummary[] = params.targets.map((t, idx) => {
        const sid = `ses-${t.agentId}-cmp-${Date.now().toString(36)}-${idx}`;
        return {
          id: sid,
          title: `Compare: ${params.prompt.slice(0, 44)}`,
          agentId: t.agentId,
          modelId: t.modelId || null,
          effort: t.effort || 'high',
          runtimeMode: t.runtimeMode || 'auto-accept-edits',
          status: 'running',
          workspacePath: params.workspacePath,
          worktreePath: params.useWorktree
            ? `/Users/bot/.baton/worktrees/${sid}`
            : null,
          branch: params.useWorktree ? `wt/${t.agentId}-cmp` : 'main',
          baseBranch: 'main',
          useWorktree: params.useWorktree,
          compareGroupId: groupId,
          pendingApprovalCount: 0,
          unread: false,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          usage: { inputTokens: 920, outputTokens: 0, cacheReadTokens: 0, costUsd: 0.002 },
        };
      });

      setSessions((prev) => mergeSessionsById(prev, createdSessions, 'http'));
      for (const s of createdSessions) {
        setTranscriptsBySession((prev) => ({
          ...prev,
          [s.id]: [
            {
              id: `u-${s.id}`,
              sessionId: s.id,
              role: 'user',
              kind: 'message',
              text: params.prompt,
              streaming: false,
              createdAt: Date.now(),
            },
          ],
        }));
        simulateLocalAgentTurn(s.id, s.agentId, params.prompt);
      }

      if (createdSessions.length >= 2) {
        setOpenTabs((prev) => [
          ...new Set([...prev, createdSessions[0].id, createdSessions[1].id]),
        ]);
        setActiveTabId(createdSessions[0].id);
        setSecondarySessionId(createdSessions[1].id);
        setSplitMode(true);
      }
    },
    [fetchSessionDetailsAndDiff, simulateLocalAgentTurn]
  );

  const handleConfirmFork = useCallback(
    async (params: {
      sessionId: string;
      upToItemId?: string;
      targetAgentId: string;
      targetModelId?: string;
      title?: string;
    }) => {
      const src = sessionsById.get(params.sessionId);
      if (!src) return;

      if (daemonOnlineRef.current) {
        const forked = await clientRef.current.forkSession(params.sessionId, {
          upToItemId: params.upToItemId,
          targetAgentId: params.targetAgentId,
          targetModelId: params.targetModelId,
          title: params.title,
        });
        setSessions((prev) => mergeSessionsById(prev, [forked], 'http'));
        openAndActivateSession(forked.id);
        return;
      }

      const forkId = `ses-fork-${Date.now().toString(36)}`;
      const srcItems = transcriptsBySession[params.sessionId] || [];
      const cutIdx = params.upToItemId
        ? srcItems.findIndex((i) => i.id === params.upToItemId)
        : -1;
      const copiedItems =
        cutIdx >= 0 ? srcItems.slice(0, cutIdx + 1) : [...srcItems];

      const forkedSession: SessionSummary = {
        ...src,
        id: forkId,
        title: params.title || `Handoff: ${src.title}`,
        agentId: params.targetAgentId,
        modelId: params.targetModelId || null,
        branch: `wt/${params.targetAgentId}-fork`,
        forkedFromSessionId: src.id,
        forkedUpToItemId: params.upToItemId || null,
        status: 'idle',
        pendingApprovalCount: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };

      setSessions((prev) => mergeSessionsById(prev, [forkedSession], 'http'));
      setTranscriptsBySession((prev) => ({
        ...prev,
        [forkId]: [
          ...copiedItems,
          {
            id: `handoff-${Date.now()}`,
            sessionId: forkId,
            role: 'system',
            kind: 'review',
            text: `Forked conversation context from ${src.agentId} into ${params.targetAgentId}. Ready to continue.`,
            streaming: false,
            createdAt: Date.now(),
          },
        ],
      }));
      openAndActivateSession(forkId);
    },
    [openAndActivateSession, sessionsById, transcriptsBySession]
  );

  const handleDeleteSession = useCallback(
    async (sessionId: string) => {
      if (daemonOnlineRef.current) {
        await clientRef.current.deleteSession(sessionId, true).catch(() => {});
      }
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      handleCloseTab(sessionId);
    },
    [handleCloseTab]
  );

  const handleRefreshDiff = useCallback(async () => {
    const target = inspectTargetSession;
    if (!target || !daemonOnlineRef.current) return;
    setLoadingDiff(true);
    try {
      const d = await clientRef.current.getSessionDiff(target.id);
      setDiffsBySession((prev) => ({ ...prev, [target.id]: d }));
    } finally {
      setLoadingDiff(false);
    }
  }, [inspectTargetSession]);

  const handleSubmitReview = useCallback(async () => {
    const target = inspectTargetSession;
    if (!target) return;
    const queued = reviewCommentsBySession[target.id] || [];
    if (queued.length === 0) return;

    setSubmittingReview(true);
    try {
      if (daemonOnlineRef.current) {
        await clientRef.current.submitReview(target.id, queued);
      } else {
        const formatted = queued
          .map((c) => `• ${c.filePath}:L${c.line} — ${c.body}`)
          .join('\n');
        setTranscriptsBySession((prev) => ({
          ...prev,
          [target.id]: [
            ...(prev[target.id] || []),
            {
              id: `rev-${Date.now()}`,
              sessionId: target.id,
              role: 'user',
              kind: 'review',
              text: `Submitted ${queued.length} line-level review comment${queued.length > 1 ? 's' : ''}:\n${formatted}`,
              streaming: false,
              createdAt: Date.now(),
            },
          ],
        }));
        simulateLocalAgentTurn(
          target.id,
          target.agentId,
          `Address review comments:\n${formatted}`
        );
      }
      setReviewCommentsBySession((prev) => ({ ...prev, [target.id]: [] }));
    } finally {
      setSubmittingReview(false);
    }
  }, [inspectTargetSession, reviewCommentsBySession, simulateLocalAgentTurn]);

  const handleRunVerify = useCallback(async () => {
    const target = inspectTargetSession;
    if (!target) return;
    setVerifyingSessionId(target.id);
    try {
      if (daemonOnlineRef.current) {
        const res = await clientRef.current.verifySession(target.id);
        setVerificationBySession((prev) => ({ ...prev, [target.id]: res }));
      } else {
        await new Promise((r) => window.setTimeout(r, 420));
        const res = buildLocalVerificationResult(target.id);
        setVerificationBySession((prev) => ({ ...prev, [target.id]: res }));
        setTranscriptsBySession((prev) => ({
          ...prev,
          [target.id]: [
            ...(prev[target.id] || []),
            {
              id: res.id,
              sessionId: target.id,
              role: 'tool',
              kind: 'verification',
              text: res.summary,
              streaming: false,
              createdAt: Date.now(),
            },
          ],
        }));
      }
    } finally {
      setVerifyingSessionId(null);
    }
  }, [inspectTargetSession]);

  const handleMergeWorktree = useCallback(async () => {
    const target = inspectTargetSession;
    if (!target) return;
    setMergingSessionId(target.id);
    try {
      if (daemonOnlineRef.current) {
        const res = await clientRef.current.mergeSession(target.id);
        setMergeMessageBySession((prev) => ({
          ...prev,
          [target.id]:
            res.message ||
            `Merged ${target.branch || 'worktree'} cleanly into ${target.baseBranch || 'main'}.`,
        }));
      } else {
        await new Promise((r) => window.setTimeout(r, 320));
        setMergeMessageBySession((prev) => ({
          ...prev,
          [target.id]: `Merged ${target.branch || 'worktree'} cleanly into ${target.baseBranch || 'main'}.`,
        }));
      }
    } finally {
      setMergingSessionId(null);
    }
  }, [inspectTargetSession]);

  const handleToggleVoice = useCallback(() => {
    setVoiceError(null);
    void voiceControllerRef.current?.toggle();
  }, []);

  const handleToggleVoiceLocale = useCallback(() => {
    setVoiceLocale((prev) => {
      const next = prev === 'zh-CN' ? 'en-US' : 'zh-CN';
      voiceControllerRef.current?.setLocale(next);
      return next;
    });
  }, []);

  const handleSlashCommand = useCallback(
    (cmd: string) => {
      switch (cmd) {
        case '/compare':
          setCompareModalOpen(true);
          break;
        case '/fork':
          if (inspectTargetSession) {
            setForkModalState({
              open: true,
              sessionId: inspectTargetSession.id,
            });
          }
          break;
        case '/verify':
          setDiffDrawerOpen(true);
          void handleRunVerify();
          break;
        case '/worktree':
          setDiffDrawerOpen(true);
          break;
        case '/clear':
          setOpenTabs((prev) => (prev.includes('new') ? prev : ['new', ...prev]));
          setActiveTabId('new');
          break;
        default:
          break;
      }
    },
    [handleRunVerify, inspectTargetSession]
  );

  // Global Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const key = e.key.toLowerCase();

      if (key === 'b' && !e.shiftKey) {
        e.preventDefault();
        setSidebarOpen((v) => !v);
      } else if (key === 'd' && !e.shiftKey) {
        e.preventDefault();
        setDiffDrawerOpen((v) => !v);
      } else if (e.key === '\\') {
        e.preventDefault();
        setSplitMode((v) => !v);
      } else if ((key === 'n' || key === 't') && !e.shiftKey) {
        e.preventDefault();
        setOpenTabs((prev) => (prev.includes('new') ? prev : ['new', ...prev]));
        setActiveTabId('new');
      } else if (key === 'w' && !e.shiftKey) {
        e.preventDefault();
        handleCloseTab(activeTabId);
      } else if (key === 'o' && e.shiftKey) {
        e.preventDefault();
        setCompareModalOpen(true);
      } else if (key === 'm' && e.shiftKey) {
        e.preventDefault();
        handleToggleVoice();
      } else if (key === 'k' && !e.shiftKey) {
        e.preventDefault();
        setCommandPaletteOpen((v) => !v);
      } else if (key === 'l' && e.shiftKey) {
        e.preventDefault();
        setTheme((t) => (t === 'dark' ? 'light' : 'dark'));
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTabId, handleCloseTab, handleToggleVoice]);

  const paletteCommands: PaletteCommand[] = useMemo(() => {
    const base: PaletteCommand[] = [
      {
        id: 'act-new',
        title: 'New Agent Session',
        subtitle: 'Open launchpad',
        shortcut: '⌘N',
        onSelect: () => {
          setOpenTabs((prev) =>
            prev.includes('new') ? prev : ['new', ...prev]
          );
          setActiveTabId('new');
        },
      },
      {
        id: 'act-compare',
        title: 'Multi-Agent Compare (Antigravity + Pi)',
        subtitle: 'Spawn isolated parallel worktrees',
        shortcut: '⌘⇧O',
        onSelect: () => setCompareModalOpen(true),
      },
      {
        id: 'act-split',
        title: splitMode
          ? 'Exit Side-by-Side Split View'
          : 'Open Side-by-Side Split View',
        shortcut: '⌘\\',
        onSelect: () => setSplitMode((v) => !v),
      },
      {
        id: 'act-diff',
        title: diffDrawerOpen
          ? 'Hide Worktree Diff & Review Drawer'
          : 'Open Worktree Diff & Review Drawer',
        shortcut: '⌘D',
        onSelect: () => setDiffDrawerOpen((v) => !v),
      },
      {
        id: 'act-voice',
        title: voiceActive
          ? 'Stop Microphone Dictation'
          : 'Start Microphone Voice Dictation',
        subtitle: 'Chinese & English live transcription',
        shortcut: '⌘⇧M',
        onSelect: handleToggleVoice,
      },
      {
        id: 'act-verify',
        title: 'Run Workspace Build & Test Verification',
        onSelect: () => {
          setDiffDrawerOpen(true);
          void handleRunVerify();
        },
      },
      {
        id: 'act-probe',
        title: 'Re-probe Local Coding Agent Binaries',
        subtitle: 'Scan agy, pi, claude, codex, cursor-agent',
        onSelect: () => void handleProbeAgents(),
      },
      {
        id: 'act-theme',
        title: `Switch to ${theme === 'dark' ? 'Paper Light' : 'Obsidian Dark'} Theme`,
        shortcut: '⌘⇧L',
        onSelect: () => setTheme((t) => (t === 'dark' ? 'light' : 'dark')),
      },
    ];

    const sessionCmds: PaletteCommand[] = sessions.map((s) => ({
      id: `ses-${s.id}`,
      title: s.title,
      subtitle: s.branch || s.workspacePath,
      agentId: s.agentId,
      onSelect: () => openAndActivateSession(s.id),
    }));

    return [...base, ...sessionCmds];
  }, [
    diffDrawerOpen,
    handleProbeAgents,
    handleRunVerify,
    handleToggleVoice,
    openAndActivateSession,
    sessions,
    splitMode,
    theme,
    voiceActive,
  ]);

  const activeDiff = inspectTargetSession
    ? diffsBySession[inspectTargetSession.id] || null
    : null;

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg-app)] text-[var(--text-primary)]">
      {/* 1. Native-Grade Top Window Chrome (44px, 76px macOS inset in Tauri) */}
      <TitlebarChrome
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        openTabs={openTabs}
        activeTabId={activeTabId}
        sessionsById={sessionsById}
        onSelectTab={(tabId) => {
          setActiveTabId(tabId);
          setFocusedPane('primary');
        }}
        onCloseTab={handleCloseTab}
        onNewTab={() => {
          setOpenTabs((prev) =>
            prev.includes('new') ? prev : ['new', ...prev]
          );
          setActiveTabId('new');
        }}
        splitMode={splitMode}
        onToggleSplitMode={() => {
          setSplitMode((prev) => {
            const next = !prev;
            if (next && activeTabId === 'new' && sessions[0]) {
              setActiveTabId(sessions[0].id);
              if (sessions[1]) setSecondarySessionId(sessions[1].id);
            }
            return next;
          });
        }}
        diffDrawerOpen={diffDrawerOpen}
        onToggleDiffDrawer={() => setDiffDrawerOpen((v) => !v)}
        activeDiffStats={activeDiff?.stats}
        conflicts={conflicts}
        onOpenConflictCompare={(conflict) => {
          const [first, second] = conflict.sessions;
          if (first) openAndActivateSession(first.sessionId);
          if (second) {
            setSecondarySessionId(second.sessionId);
            setSplitMode(true);
          }
          setDiffDrawerOpen(true);
        }}
        connectionState={connectionState}
        onReconnectDaemon={() => void hydrateFromDaemon()}
        theme={theme}
        onToggleTheme={() =>
          setTheme((t) => (t === 'dark' ? 'light' : 'dark'))
        }
        onOpenCommandPalette={() => setCommandPaletteOpen(true)}
      />

      {/* 2. Main Multi-Pane Workspace Body */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {sidebarOpen && (
          <LeftSidebar
            agents={agents}
            probingAgents={probingAgents}
            onProbeAgents={() => void handleProbeAgents()}
            onQuickLaunchAgent={(agentId) => {
              setLaunchAgentId(agentId);
              const ag = agents.find((a) => a.id === agentId);
              if (ag?.models[0]) setLaunchModelId(ag.models[0].id);
              setOpenTabs((prev) =>
                prev.includes('new') ? prev : ['new', ...prev]
              );
              setActiveTabId('new');
            }}
            workspaces={workspaces}
            sessions={sessions}
            activeSessionId={activeSession?.id || null}
            secondarySessionId={secondarySession?.id || null}
            splitMode={splitMode}
            onNewSession={() => {
              setOpenTabs((prev) =>
                prev.includes('new') ? prev : ['new', ...prev]
              );
              setActiveTabId('new');
            }}
            onOpenCompareModal={() => setCompareModalOpen(true)}
            onSelectSession={(sessionId) => {
              if (splitMode && focusedPane === 'secondary') {
                setSecondarySessionId(sessionId);
              } else {
                openAndActivateSession(sessionId);
              }
            }}
            onDeleteSession={(sessionId) => void handleDeleteSession(sessionId)}
          />
        )}

        {/* 3. Center Stage: Empty Launchpad OR Single / Side-by-Side Streaming Panes */}
        <main className="flex min-w-0 flex-1 overflow-hidden">
          {activeTabId === 'new' || !activeSession ? (
            <EmptyLaunchpad
              agents={agents}
              selectedAgentId={launchAgentId}
              onSelectAgentId={setLaunchAgentId}
              selectedModelId={launchModelId}
              onSelectModelId={setLaunchModelId}
              effort={launchEffort}
              onSelectEffort={setLaunchEffort}
              runtimeMode={launchRuntimeMode}
              onSelectRuntimeMode={setLaunchRuntimeMode}
              workspacePath={launchWorkspacePath}
              onChangeWorkspacePath={setLaunchWorkspacePath}
              workspaces={workspaces}
              useWorktree={launchUseWorktree}
              onToggleUseWorktree={setLaunchUseWorktree}
              draft={draftsByKey['new'] || ''}
              onDraftChange={(next) =>
                setDraftsByKey((prev) => ({ ...prev, new: next }))
              }
              onLaunchSession={handleLaunchSession}
              isLaunching={isLaunchingSession}
              launchError={launchError}
              onDismissLaunchError={() => setLaunchError(null)}
              onOpenCompareModal={() => setCompareModalOpen(true)}
              voiceActive={voiceActive}
              voiceDevice={voiceDevice}
              voiceBars={voiceBars}
              voicePartial={voicePartial}
              voiceError={voiceError}
              voiceLocale={voiceLocale}
              onToggleVoiceLocale={handleToggleVoiceLocale}
              onToggleVoice={handleToggleVoice}
              onDismissVoiceError={() => setVoiceError(null)}
              onSlashCommand={handleSlashCommand}
            />
          ) : (
            <div className="flex min-w-0 flex-1 divide-x divide-[var(--border-subtle)] overflow-hidden">
              <SessionPane
                session={activeSession}
                agents={agents}
                sessionsById={sessionsById}
                items={transcriptsBySession[activeSession.id] || []}
                pendingApprovals={approvalsBySession[activeSession.id] || []}
                draft={draftsByKey[activeSession.id] || ''}
                onDraftChange={(next) =>
                  setDraftsByKey((prev) => ({
                    ...prev,
                    [activeSession.id]: next,
                  }))
                }
                onSendMessage={handleSendMessage}
                sendError={sendErrorBySession[activeSession.id] || null}
                onDismissSendError={() =>
                  setSendErrorBySession((prev) => {
                    const next = { ...prev };
                    delete next[activeSession.id];
                    return next;
                  })
                }
                onStopSession={(sid, force) => void handleStopSession(sid, force)}
                onResolveApproval={(sid, aid, dec) =>
                  void handleResolveApproval(sid, aid, dec)
                }
                onJumpToSession={openAndActivateSession}
                onOpenForkModal={(sid, upToItemId) =>
                  setForkModalState({ open: true, sessionId: sid, upToItemId })
                }
                onOpenDiffDrawer={() => {
                  setFocusedPane('primary');
                  setDiffDrawerOpen(true);
                }}
                onChangeRuntimeMode={(nextMode) =>
                  setSessions((prev) =>
                    prev.map((s) =>
                      s.id === activeSession.id
                        ? { ...s, runtimeMode: nextMode }
                        : s
                    )
                  )
                }
                voiceActive={voiceActive}
                voiceDevice={voiceDevice}
                voiceBars={voiceBars}
                voicePartial={voicePartial}
                voiceError={voiceError}
                voiceLocale={voiceLocale}
                onToggleVoiceLocale={handleToggleVoiceLocale}
                onToggleVoice={handleToggleVoice}
                onDismissVoiceError={() => setVoiceError(null)}
                onSlashCommand={handleSlashCommand}
                isFocusedPane={!splitMode || focusedPane === 'primary'}
                onFocusPane={() => setFocusedPane('primary')}
              />

              {splitMode && secondarySession && (
                <SessionPane
                  session={secondarySession}
                  agents={agents}
                  sessionsById={sessionsById}
                  items={transcriptsBySession[secondarySession.id] || []}
                  pendingApprovals={
                    approvalsBySession[secondarySession.id] || []
                  }
                  draft={draftsByKey[secondarySession.id] || ''}
                  onDraftChange={(next) =>
                    setDraftsByKey((prev) => ({
                      ...prev,
                      [secondarySession.id]: next,
                    }))
                  }
                  onSendMessage={handleSendMessage}
                  sendError={sendErrorBySession[secondarySession.id] || null}
                  onDismissSendError={() =>
                    setSendErrorBySession((prev) => {
                      const next = { ...prev };
                      delete next[secondarySession.id];
                      return next;
                    })
                  }
                  onStopSession={(sid, force) =>
                    void handleStopSession(sid, force)
                  }
                  onResolveApproval={(sid, aid, dec) =>
                    void handleResolveApproval(sid, aid, dec)
                  }
                  onJumpToSession={openAndActivateSession}
                  onOpenForkModal={(sid, upToItemId) =>
                    setForkModalState({
                      open: true,
                      sessionId: sid,
                      upToItemId,
                    })
                  }
                  onOpenDiffDrawer={() => {
                    setFocusedPane('secondary');
                    setDiffDrawerOpen(true);
                  }}
                  onChangeRuntimeMode={(nextMode) =>
                    setSessions((prev) =>
                      prev.map((s) =>
                        s.id === secondarySession.id
                          ? { ...s, runtimeMode: nextMode }
                          : s
                      )
                    )
                  }
                  voiceActive={voiceActive}
                  voiceDevice={voiceDevice}
                  voiceBars={voiceBars}
                  voicePartial={voicePartial}
                  voiceError={voiceError}
                  voiceLocale={voiceLocale}
                  onToggleVoiceLocale={handleToggleVoiceLocale}
                  onToggleVoice={handleToggleVoice}
                  onDismissVoiceError={() => setVoiceError(null)}
                  onSlashCommand={handleSlashCommand}
                  isFocusedPane={focusedPane === 'secondary'}
                  onFocusPane={() => setFocusedPane('secondary')}
                />
              )}
            </div>
          )}
        </main>

        {/* 4. Right Accompanying Drawer: Git Worktree Diff, Line Review & Auto-Verify */}
        {diffDrawerOpen && (
          <DiffReviewDrawer
            session={inspectTargetSession}
            diff={activeDiff}
            loadingDiff={loadingDiff}
            onRefreshDiff={() => void handleRefreshDiff()}
            comments={
              inspectTargetSession
                ? reviewCommentsBySession[inspectTargetSession.id] || []
                : []
            }
            onAddComment={(c) => {
              if (!inspectTargetSession) return;
              setReviewCommentsBySession((prev) => ({
                ...prev,
                [inspectTargetSession.id]: [
                  ...(prev[inspectTargetSession.id] || []),
                  c,
                ],
              }));
            }}
            onRemoveComment={(commentId) => {
              if (!inspectTargetSession) return;
              setReviewCommentsBySession((prev) => ({
                ...prev,
                [inspectTargetSession.id]: (
                  prev[inspectTargetSession.id] || []
                ).filter((c) => c.id !== commentId),
              }));
            }}
            submittingReview={submittingReview}
            onSubmitReview={() => void handleSubmitReview()}
            verifying={verifyingSessionId === inspectTargetSession?.id}
            verification={
              inspectTargetSession
                ? verificationBySession[inspectTargetSession.id] || null
                : null
            }
            onRunVerify={() => void handleRunVerify()}
            merging={mergingSessionId === inspectTargetSession?.id}
            mergeStatus={
              inspectTargetSession
                ? mergeMessageBySession[inspectTargetSession.id] || null
                : null
            }
            onMergeWorktree={() => void handleMergeWorktree()}
            onClose={() => setDiffDrawerOpen(false)}
          />
        )}
      </div>

      {/* Modals & Command Palette */}
      <MultiAgentCompareModal
        open={compareModalOpen}
        agents={agents}
        defaultWorkspacePath={launchWorkspacePath}
        onClose={() => setCompareModalOpen(false)}
        onDispatchCompare={handleDispatchCompare}
      />

      <ForkSessionModal
        open={forkModalState.open}
        sourceSession={
          forkModalState.sessionId
            ? sessionsById.get(forkModalState.sessionId) || null
            : null
        }
        upToItemId={forkModalState.upToItemId}
        agents={agents}
        onClose={() => setForkModalState({ open: false, sessionId: null })}
        onConfirmFork={handleConfirmFork}
      />

      <CommandPaletteModal
        open={commandPaletteOpen}
        commands={paletteCommands}
        onClose={() => setCommandPaletteOpen(false)}
      />
    </div>
  );
}
