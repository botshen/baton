import { useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  GitBranch,
  GitMerge,
  Loader2,
  MessageSquarePlus,
  Play,
  RefreshCw,
  Send,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type {
  DiffFile,
  DiffLine,
  ReviewComment,
  SessionDiff,
  SessionSummary,
  VerificationResult,
} from '../types/protocol';

interface DiffReviewDrawerProps {
  session: SessionSummary | null;
  diff: SessionDiff | null;
  loadingDiff: boolean;
  onRefreshDiff: () => void;
  comments: ReviewComment[];
  onAddComment: (comment: ReviewComment) => void;
  onRemoveComment: (id: string) => void;
  submittingReview: boolean;
  onSubmitReview: () => void;
  verifying: boolean;
  verification: VerificationResult | null;
  onRunVerify: () => void;
  merging: boolean;
  mergeStatus: string | null;
  onMergeWorktree: () => void;
  onClose: () => void;
}

function splitPath(fullPath: string): { dir: string; base: string } {
  const idx = fullPath.lastIndexOf('/');
  if (idx < 0) return { dir: '', base: fullPath };
  return { dir: `${fullPath.slice(0, idx + 1)}`, base: fullPath.slice(idx + 1) };
}

function ChangeRatioBar({ add, del }: { add: number; del: number }) {
  if (add === 0 && del === 0) {
    return (
      <span
        aria-hidden="true"
        className="inline-flex h-1.5 w-10 overflow-hidden rounded-full bg-[var(--bg-subtle)]"
      />
    );
  }
  const total = Math.max(1, add + del);
  const addPct = Math.round((add / total) * 100);
  return (
    <span
      aria-hidden="true"
      className="inline-flex h-1.5 w-10 overflow-hidden rounded-full bg-[var(--bg-subtle)]"
    >
      <span
        style={{ width: `${addPct}%` }}
        className="h-full bg-[var(--status-success)]"
      />
      <span
        style={{ width: `${100 - addPct}%` }}
        className="h-full bg-[var(--status-danger)]"
      />
    </span>
  );
}

export function DiffReviewDrawer({
  session,
  diff,
  loadingDiff,
  onRefreshDiff,
  comments,
  onAddComment,
  onRemoveComment,
  submittingReview,
  onSubmitReview,
  verifying,
  verification,
  onRunVerify,
  merging,
  mergeStatus,
  onMergeWorktree,
  onClose,
}: DiffReviewDrawerProps) {
  const [viewMode, setViewMode] = useState<'unified' | 'split'>('unified');
  const [collapsedFiles, setCollapsedFiles] = useState<Record<string, boolean>>({});
  const [activeCommentTarget, setActiveCommentTarget] = useState<{
    filePath: string;
    line: number;
    oldLine?: number | null;
    side: 'old' | 'new';
    hunkContext: string;
  } | null>(null);
  const [commentDraft, setCommentDraft] = useState('');
  const [verifyExpanded, setVerifyExpanded] = useState(true);

  const commentsByFileLine = useMemo(() => {
    const map = new Map<string, ReviewComment[]>();
    for (const c of comments) {
      const key = `${c.filePath}:${c.side || 'new'}:${c.line}`;
      const list = map.get(key) || [];
      list.push(c);
      map.set(key, list);
    }
    return map;
  }, [comments]);

  const handleSaveComment = () => {
    if (!activeCommentTarget || !commentDraft.trim()) return;
    onAddComment({
      id: `rc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      filePath: activeCommentTarget.filePath,
      line: activeCommentTarget.line,
      oldLine: activeCommentTarget.oldLine ?? null,
      side: activeCommentTarget.side,
      body: commentDraft.trim(),
      hunkContext: activeCommentTarget.hunkContext,
    });
    setCommentDraft('');
    setActiveCommentTarget(null);
  };

  const openLineComposer = (
    file: DiffFile,
    hunkHeader: string,
    line: DiffLine
  ) => {
    const lineNum = line.newLine ?? line.oldLine ?? 1;
    const side: 'old' | 'new' = line.kind === 'del' ? 'old' : 'new';
    setActiveCommentTarget({
      filePath: file.path,
      line: lineNum,
      oldLine: line.oldLine,
      side,
      hunkContext: `${hunkHeader}\n${line.content}`,
    });
    setCommentDraft('');
  };

  return (
    <aside
      aria-label="Git Worktree Diff and Code Review"
      className="flex h-full w-[480px] max-w-[52vw] shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-sidebar)]"
    >
      {/* Top Drawer Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3.5 py-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="font-display text-[14.5px] font-semibold text-[var(--text-primary)]">
              Worktree Diff & Review
            </h2>
            {diff && (
              <span className="font-mono text-[12px] tabular-nums text-[var(--text-muted)]">
                {diff.stats.filesChanged} {diff.stats.filesChanged === 1 ? 'file' : 'files'}
              </span>
            )}
          </div>
          {session?.branch && (
            <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[11.5px] text-[var(--text-secondary)]">
              <GitBranch className="h-3 w-3 text-[var(--status-success)]" strokeWidth={1.7} />
              <span className="truncate">{session.branch}</span>
              {session.baseBranch && (
                <span className="text-[var(--text-muted)]">→ {session.baseBranch}</span>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-1">
          {/* Unified / Split Segmented Switch */}
          <div
            role="group"
            aria-label="Diff layout mode"
            className="inline-flex h-[27px] items-center rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-0.5 text-[12px]"
          >
            <button
              type="button"
              onClick={() => setViewMode('unified')}
              className={`rounded-[4px] px-2 py-0.5 font-medium ${
                viewMode === 'unified'
                  ? 'bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)]'
              }`}
            >
              Unified
            </button>
            <button
              type="button"
              onClick={() => setViewMode('split')}
              className={`rounded-[4px] px-2 py-0.5 font-medium ${
                viewMode === 'split'
                  ? 'bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)]'
              }`}
            >
              Split
            </button>
          </div>

          <button
            type="button"
            onClick={onRefreshDiff}
            disabled={loadingDiff}
            title="Refresh Git diff"
            aria-label="Refresh Git diff"
            className="btn-press flex h-7 w-7 items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loadingDiff ? 'animate-spin' : ''}`}
              strokeWidth={1.7}
            />
          </button>

          <button
            type="button"
            onClick={onClose}
            title="Close Diff Drawer (⌘D)"
            aria-label="Close Diff Drawer"
            className="btn-press flex h-7 w-7 items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" strokeWidth={1.8} />
          </button>
        </div>
      </div>

      {/* Action Strip: Verify + Merge Worktree + Stats */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/65 px-3.5 py-2">
        <div className="flex items-center gap-2 font-mono text-[12px] tabular-nums">
          <span className="text-[var(--status-success)]">
            +{diff?.stats.additions ?? 0}
          </span>
          <span className="text-[var(--status-danger)]">
            -{diff?.stats.deletions ?? 0}
          </span>
          <ChangeRatioBar
            add={diff?.stats.additions ?? 0}
            del={diff?.stats.deletions ?? 0}
          />
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onRunVerify}
            disabled={!session || verifying}
            className="btn-press inline-flex h-[29px] items-center gap-1.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 text-[12.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-50"
          >
            {verifying ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-primary)]" />
            ) : (
              <Play className="h-3 w-3 text-[var(--status-success)] fill-current" />
            )}
            <span>Verify</span>
          </button>

          <button
            type="button"
            onClick={onMergeWorktree}
            disabled={!session || merging || !diff || diff.files.length === 0}
            className="btn-press inline-flex h-[29px] items-center gap-1.5 rounded-[6px] bg-[var(--accent-primary)] px-2.5 text-[12.5px] font-medium text-[var(--text-on-accent)] hover:bg-[var(--accent-primary-hover)] disabled:opacity-45"
          >
            {merging ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <GitMerge className="h-3.5 w-3.5" strokeWidth={1.8} />
            )}
            <span>Merge Worktree</span>
          </button>
        </div>
      </div>

      {/* Merge feedback banner */}
      {mergeStatus && (
        <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-success-soft)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--status-success)]">
          {mergeStatus}
        </div>
      )}

      {/* Expandable Build/Test Verification Output */}
      {verification && (
        <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2.5">
          <button
            type="button"
            onClick={() => setVerifyExpanded((v) => !v)}
            className="flex w-full items-center justify-between text-left"
          >
            <span className="inline-flex items-center gap-2 text-[13px] font-medium text-[var(--text-primary)]">
              {verification.passed ? (
                <CheckCircle2
                  className="h-4 w-4 text-[var(--status-success)]"
                  strokeWidth={1.9}
                />
              ) : (
                <XCircle
                  className="h-4 w-4 text-[var(--status-danger)]"
                  strokeWidth={1.9}
                />
              )}
              <span>{verification.passed ? 'Verification Passed' : 'Verification Failed'}</span>
            </span>
            <span className="inline-flex items-center gap-1.5 font-mono text-[11.5px] text-[var(--text-muted)] tabular-nums">
              <span>{(verification.durationMs / 1000).toFixed(2)}s</span>
              {verifyExpanded ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </span>
          </button>

          {verifyExpanded && (
            <div className="mt-2 space-y-2">
              <p className="text-[12.5px] text-[var(--text-secondary)]">
                {verification.summary}
              </p>
              {verification.commands.length > 0 && (
                <div className="space-y-1">
                  {verification.commands.map((cmd, idx) => (
                    <div
                      key={idx}
                      className="flex items-center justify-between rounded-[5px] bg-[var(--bg-stage)] px-2.5 py-1 font-mono text-[11.5px]"
                    >
                      <span className="truncate text-[var(--text-primary)]">
                        $ {cmd.command}
                      </span>
                      <span
                        className={`ml-2 shrink-0 tabular-nums ${
                          cmd.passed
                            ? 'text-[var(--status-success)]'
                            : 'text-[var(--status-danger)]'
                        }`}
                      >
                        {cmd.passed ? 'PASS' : `EXIT ${cmd.exitCode}`} · {cmd.durationMs}ms
                      </span>
                    </div>
                  ))}
                </div>
              )}
              {(verification.stdout || verification.stderr) && (
                <pre className="max-h-[120px] overflow-auto rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-code)] p-2.5 font-mono text-[11.5px] leading-[1.5] text-[var(--text-secondary)]">
                  {[verification.stdout, verification.stderr].filter(Boolean).join('\n')}
                </pre>
              )}
            </div>
          )}
        </div>
      )}

      {/* Main Scrollable Diff Body */}
      <div className="min-h-0 flex-1 overflow-y-auto p-3 space-y-3">
        {!session ? (
          <div className="rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-4 text-[13.5px] text-[var(--text-secondary)]">
            Select an active agent session to inspect its isolated Git worktree changes and add line-level review feedback.
          </div>
        ) : !diff || diff.files.length === 0 ? (
          <div className="rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-4 text-[13.5px] text-[var(--text-secondary)]">
            Working tree is clean on{' '}
            <code className="font-mono text-[12.5px] text-[var(--text-primary)]">
              {session.branch || 'HEAD'}
            </code>
            . Run a prompt or click <strong>Refresh</strong> after file edits.
          </div>
        ) : (
          diff.files.map((file) => {
            const collapsed = Boolean(collapsedFiles[file.path]);
            const { dir, base } = splitPath(file.path);
            const fileCommentCount = comments.filter(
              (c) => c.filePath === file.path
            ).length;

            return (
              <div
                key={file.path}
                className="overflow-hidden rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
              >
                {/* File Header */}
                <button
                  type="button"
                  onClick={() =>
                    setCollapsedFiles((prev) => ({
                      ...prev,
                      [file.path]: !prev[file.path],
                    }))
                  }
                  className="flex w-full items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 py-2 text-left hover:bg-[var(--bg-subtle)]"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    {collapsed ? (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                    )}
                    <span
                      className={`shrink-0 rounded-[4px] px-1.5 py-0.2 font-mono text-[11px] font-semibold uppercase ${
                        file.status === 'added'
                          ? 'bg-[var(--bg-success-soft)] text-[var(--status-success)]'
                          : file.status === 'deleted'
                            ? 'bg-[var(--bg-danger-soft)] text-[var(--status-danger)]'
                            : 'bg-[var(--bg-accent-soft)] text-[var(--accent-text)]'
                      }`}
                    >
                      {file.status.slice(0, 1)}
                    </span>
                    <span className="truncate font-mono text-[12.5px]">
                      <span className="text-[var(--text-muted)]">{dir}</span>
                      <span className="font-semibold text-[var(--text-primary)]">
                        {base}
                      </span>
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-2 font-mono text-[11.5px] tabular-nums">
                    {fileCommentCount > 0 && (
                      <span className="rounded-[4px] bg-[var(--bg-accent-soft)] px-1.5 py-0.2 text-[var(--accent-text)]">
                        {fileCommentCount} {fileCommentCount === 1 ? 'note' : 'notes'}
                      </span>
                    )}
                    <span className="text-[var(--status-success)]">+{file.additions}</span>
                    <span className="text-[var(--status-danger)]">-{file.deletions}</span>
                  </div>
                </button>

                {/* File Hunks */}
                {!collapsed && (
                  <div className="overflow-x-auto bg-[var(--bg-code)] font-mono text-[12px] leading-[1.52]">
                    {file.hunks.map((hunk, hIdx) => (
                      <div key={hIdx}>
                        <div className="border-y border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-3 py-1 text-[11.5px] text-[var(--text-muted)]">
                          {hunk.header}
                        </div>

                        {viewMode === 'unified' ? (
                          <div>
                            {hunk.lines.map((line, lIdx) => {
                              const lineNum = line.newLine ?? line.oldLine ?? 0;
                              const side: 'old' | 'new' =
                                line.kind === 'del' ? 'old' : 'new';
                              const key = `${file.path}:${side}:${lineNum}`;
                              const existingComments =
                                commentsByFileLine.get(key) || [];
                              const isCommenting =
                                activeCommentTarget?.filePath === file.path &&
                                activeCommentTarget?.line === lineNum &&
                                activeCommentTarget?.side === side;

                              const rowBg =
                                line.kind === 'add'
                                  ? 'var(--bg-diff-add)'
                                  : line.kind === 'del'
                                    ? 'var(--bg-diff-del)'
                                    : 'transparent';
                              const gutterBg =
                                line.kind === 'add'
                                  ? 'var(--bg-diff-add-gutter)'
                                  : line.kind === 'del'
                                    ? 'var(--bg-diff-del-gutter)'
                                    : 'transparent';

                              return (
                                <div key={lIdx}>
                                  <div
                                    onClick={() =>
                                      openLineComposer(file, hunk.header, line)
                                    }
                                    role="button"
                                    tabIndex={0}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter' || e.key === ' ') {
                                        e.preventDefault();
                                        openLineComposer(file, hunk.header, line);
                                      }
                                    }}
                                    title="Click line to add review comment"
                                    style={{ backgroundColor: rowBg }}
                                    className="group flex cursor-pointer items-stretch hover:brightness-110"
                                  >
                                    <span
                                      style={{ backgroundColor: gutterBg }}
                                      className="w-9 shrink-0 select-none px-1.5 py-0.5 text-right text-[11px] text-[var(--text-primary)]/85 tabular-nums"
                                    >
                                      {line.oldLine ?? ''}
                                    </span>
                                    <span
                                      style={{ backgroundColor: gutterBg }}
                                      className="w-9 shrink-0 select-none border-r border-[var(--border-subtle)] px-1.5 py-0.5 text-right text-[11px] text-[var(--text-primary)]/85 tabular-nums"
                                    >
                                      {line.newLine ?? ''}
                                    </span>
                                    <span className="flex w-6 shrink-0 items-center justify-center text-[var(--accent-text)] opacity-0 group-hover:opacity-100">
                                      <MessageSquarePlus className="h-3 w-3" />
                                    </span>
                                    <span className="w-4 shrink-0 select-none py-0.5 text-center text-[var(--text-muted)]">
                                      {line.kind === 'add'
                                        ? '+'
                                        : line.kind === 'del'
                                          ? '-'
                                          : ' '}
                                    </span>
                                    <span className="min-w-0 flex-1 whitespace-pre py-0.5 pr-3 text-[var(--text-primary)]">
                                      {line.content}
                                    </span>
                                  </div>

                                  {/* Saved Inline Review Comments */}
                                  {existingComments.map((c) => (
                                    <div
                                      key={c.id || `${c.line}-${c.body}`}
                                      className="mx-3 my-1.5 flex items-start justify-between gap-2 rounded-[7px] border border-[var(--accent-text)]/40 bg-[var(--bg-elevated)] p-2.5 font-sans text-[13px]"
                                    >
                                      <div>
                                        <div className="font-mono text-[11.5px] text-[var(--accent-text)]">
                                          Review comment · L{c.line}
                                        </div>
                                        <p className="mt-0.5 text-[var(--text-primary)]">
                                          {c.body}
                                        </p>
                                      </div>
                                      {c.id && (
                                        <button
                                          type="button"
                                          onClick={() => onRemoveComment(c.id!)}
                                          aria-label="Delete review comment"
                                          className="rounded-[4px] p-1 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--status-danger)]"
                                        >
                                          <Trash2 className="h-3.5 w-3.5" />
                                        </button>
                                      )}
                                    </div>
                                  ))}

                                  {/* Active Line Review Input */}
                                  {isCommenting && (
                                    <div className="mx-3 my-2 rounded-[8px] border border-[var(--accent-primary)] bg-[var(--bg-elevated)] p-2.5 font-sans">
                                      <div className="mb-1.5 flex items-center justify-between text-[12px] text-[var(--text-secondary)]">
                                        <span className="font-medium">
                                          Comment on{' '}
                                          <code className="font-mono">
                                            {base}:{lineNum}
                                          </code>
                                        </span>
                                        <span className="text-[11.5px] text-[var(--text-muted)]">
                                          ⌘Enter to add
                                        </span>
                                      </div>
                                      <textarea
                                        value={commentDraft}
                                        onChange={(e) =>
                                          setCommentDraft(e.target.value)
                                        }
                                        onKeyDown={(e) => {
                                          if (
                                            e.key === 'Enter' &&
                                            (e.metaKey || e.ctrlKey)
                                          ) {
                                            e.preventDefault();
                                            handleSaveComment();
                                          } else if (e.key === 'Escape') {
                                            setActiveCommentTarget(null);
                                          }
                                        }}
                                        rows={2}
                                        autoFocus
                                        placeholder="Explain what the agent should change on this line…"
                                        className="w-full resize-none rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg-stage)] p-2 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                                      />
                                      <div className="mt-2 flex justify-end gap-1.5">
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setActiveCommentTarget(null)
                                          }
                                          className="btn-press rounded-[5px] px-2.5 py-1 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                                        >
                                          Cancel
                                        </button>
                                        <button
                                          type="button"
                                          onClick={handleSaveComment}
                                          disabled={!commentDraft.trim()}
                                          className="btn-press rounded-[5px] bg-[var(--accent-primary)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-on-accent)] disabled:opacity-40"
                                        >
                                          Add Comment
                                        </button>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        ) : (
                          /* Split Side-by-Side Diff View */
                          <div className="grid grid-cols-2 divide-x divide-[var(--border-subtle)]">
                            <div>
                              {hunk.lines
                                .filter((l) => l.kind !== 'add')
                                .map((line, idx) => (
                                  <div
                                    key={idx}
                                    onClick={() =>
                                      openLineComposer(file, hunk.header, line)
                                    }
                                    style={{
                                      backgroundColor:
                                        line.kind === 'del'
                                          ? 'var(--bg-diff-del)'
                                          : 'transparent',
                                    }}
                                    className="flex cursor-pointer items-stretch hover:brightness-110"
                                  >
                                    <span className="w-8 shrink-0 select-none px-1 py-0.5 text-right text-[10.5px] text-[var(--text-muted)] tabular-nums">
                                      {line.oldLine ?? ''}
                                    </span>
                                    <span className="min-w-0 flex-1 truncate py-0.5 pr-2 text-[var(--text-primary)]">
                                      {line.content}
                                    </span>
                                  </div>
                                ))}
                            </div>
                            <div>
                              {hunk.lines
                                .filter((l) => l.kind !== 'del')
                                .map((line, idx) => (
                                  <div
                                    key={idx}
                                    onClick={() =>
                                      openLineComposer(file, hunk.header, line)
                                    }
                                    style={{
                                      backgroundColor:
                                        line.kind === 'add'
                                          ? 'var(--bg-diff-add)'
                                          : 'transparent',
                                    }}
                                    className="flex cursor-pointer items-stretch hover:brightness-110"
                                  >
                                    <span className="w-8 shrink-0 select-none px-1 py-0.5 text-right text-[10.5px] text-[var(--text-muted)] tabular-nums">
                                      {line.newLine ?? ''}
                                    </span>
                                    <span className="min-w-0 flex-1 truncate py-0.5 pr-2 text-[var(--text-primary)]">
                                      {line.content}
                                    </span>
                                  </div>
                                ))}
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Bottom Sticky Review Dispatch Bar */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2.5">
        <span className="text-[12.5px] text-[var(--text-secondary)] tabular-nums">
          {comments.length === 0
            ? 'Click any diff line to attach review notes'
            : `${comments.length} line comment${comments.length > 1 ? 's' : ''} queued`}
        </span>

        <button
          type="button"
          onClick={onSubmitReview}
          disabled={comments.length === 0 || submittingReview}
          className="btn-press inline-flex h-[32px] items-center gap-1.5 rounded-[7px] bg-[var(--accent-primary)] px-3 text-[13px] font-medium text-[var(--text-on-accent)] hover:bg-[var(--accent-primary-hover)] disabled:opacity-40"
        >
          {submittingReview ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Send className="h-3.5 w-3.5" strokeWidth={1.8} />
          )}
          <span>
            Send Review to Agent
            {comments.length > 0 ? ` (${comments.length})` : ''}
          </span>
        </button>
      </div>
    </aside>
  );
}
