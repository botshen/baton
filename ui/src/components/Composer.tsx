import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUp,
  CornerDownLeft,
  Loader2,
  Mic,
  MicOff,
  OctagonX,
  Square,
  X,
} from 'lucide-react';
import type { RuntimeMode } from '../types/protocol';
import { RuntimeModeLabel } from './EngineIdentity';

export interface SlashCommandItem {
  command: string;
  label: string;
  description: string;
}

const SLASH_COMMANDS: SlashCommandItem[] = [
  {
    command: '/compare',
    label: 'Multi-Agent Compare',
    description: 'Dispatch prompt to Antigravity (AGY) + Pi in isolated worktrees',
  },
  {
    command: '/fork',
    label: 'Fork / Handoff Session',
    description: 'Branch conversation context into another coding engine',
  },
  {
    command: '/verify',
    label: 'Run Build & Test Verification',
    description: 'Execute workspace checks and record stdout/stderr in transcript',
  },
  {
    command: '/worktree',
    label: 'Inspect Git Worktree Diff',
    description: 'Open right-hand diff & line-level review drawer',
  },
  {
    command: '/clear',
    label: 'New Clean Session',
    description: 'Open a fresh launchpad tab in the current workspace',
  },
];

interface ComposerProps {
  draft: string;
  onDraftChange: (next: string) => void;
  onSubmit: (text: string, steer: boolean) => Promise<boolean | void> | boolean | void;
  isSubmitting?: boolean;
  submitError?: string | null;
  onDismissSubmitError?: () => void;
  isRunning?: boolean;
  onStop?: (force: boolean) => void;
  placeholder?: string;
  runtimeMode: RuntimeMode;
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
  onSlashCommand?: (cmd: string) => void;
  autoFocus?: boolean;
}

export function Composer({
  draft,
  onDraftChange,
  onSubmit,
  isSubmitting = false,
  submitError = null,
  onDismissSubmitError,
  isRunning = false,
  onStop,
  placeholder = 'Describe a coding task, paste an error trace, or press ⌘⇧M to dictate…',
  runtimeMode,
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
  autoFocus = false,
}: ComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [midRunMode, setMidRunMode] = useState<'steer' | 'queue'>('steer');
  const [selectedSlashIdx, setSelectedSlashIdx] = useState(0);

  useEffect(() => {
    if (autoFocus) {
      textareaRef.current?.focus();
    }
  }, [autoFocus]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(Math.max(el.scrollHeight, 52), 200);
    el.style.height = `${nextHeight}px`;
  }, [draft]);

  const matchingSlash = useMemo(() => {
    const trimmed = draft.trimStart();
    if (!trimmed.startsWith('/') || trimmed.includes(' ') || trimmed.includes('\n')) {
      return [];
    }
    const q = trimmed.toLowerCase();
    return SLASH_COMMANDS.filter((item) => item.command.startsWith(q));
  }, [draft]);

  useEffect(() => {
    setSelectedSlashIdx(0);
  }, [matchingSlash.length]);

  const executeSlash = (cmd: SlashCommandItem) => {
    onDraftChange('');
    onSlashCommand?.(cmd.command);
  };

  const [sendingLocal, setSendingLocal] = useState(false);
  const busySubmitting = isSubmitting || sendingLocal;

  const handleSend = async () => {
    const text = draft.trim();
    if (!text || busySubmitting) return;
    if (matchingSlash.length === 1 && text === matchingSlash[0].command) {
      executeSlash(matchingSlash[0]);
      return;
    }
    setSendingLocal(true);
    try {
      const ok = await onSubmit(text, isRunning ? midRunMode === 'steer' : false);
      if (ok !== false) {
        onDraftChange('');
      }
    } catch {
      // Draft preserved on failure per oil-ui-pro interaction-and-state.md
    } finally {
      setSendingLocal(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (matchingSlash.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedSlashIdx((idx) => (idx + 1) % matchingSlash.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedSlashIdx((idx) => (idx - 1 + matchingSlash.length) % matchingSlash.length);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        executeSlash(matchingSlash[selectedSlashIdx] || matchingSlash[0]);
        return;
      }
    }

    if (e.key === 'Enter' && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void handleSend();
    }
  };

  return (
    <div className="relative w-full">
      {/* Slash Command Menu */}
      {matchingSlash.length > 0 && (
        <div
          role="listbox"
          aria-label="Slash commands"
          className="mb-2 overflow-hidden rounded-[10px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1.5"
          style={{ boxShadow: 'var(--shadow-floating)' }}
        >
          {matchingSlash.map((item, idx) => {
            const active = idx === selectedSlashIdx;
            return (
              <button
                key={item.command}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => executeSlash(item)}
                className={`flex w-full items-center justify-between gap-3 rounded-[7px] px-2.5 py-2 text-left transition-colors ${
                  active
                    ? 'bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]/60'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <code className="font-mono text-[12.5px] font-semibold text-[var(--accent-text)]">
                    {item.command}
                  </code>
                  <span className="text-[13px] font-medium text-[var(--text-primary)]">
                    {item.label}
                  </span>
                  <span className="hidden truncate text-[12.5px] text-[var(--text-muted)] sm:inline">
                    — {item.description}
                  </span>
                </div>
                <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              </button>
            );
          })}
        </div>
      )}

      {/* Inline Submit / Launch Error Notice (preserves draft at trigger site) */}
      {submitError && (
        <div
          role="alert"
          className="mb-2 flex items-center justify-between gap-2 rounded-[8px] border border-[var(--status-danger)]/40 bg-[var(--bg-danger-soft)] px-3 py-2 text-[13px] text-[var(--status-danger)]"
        >
          <span className="inline-flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" strokeWidth={1.8} />
            <span>{submitError}</span>
          </span>
          {onDismissSubmitError && (
            <button
              type="button"
              onClick={onDismissSubmitError}
              aria-label="Dismiss error"
              className="rounded-[5px] p-1 hover:bg-black/10"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Inline Voice Error Notice (stays at trigger site per oil-ui-pro rules) */}
      {voiceError && (
        <div
          role="alert"
          className="mb-2 flex items-center justify-between gap-2 rounded-[8px] border border-[var(--status-danger)]/40 bg-[var(--bg-danger-soft)] px-3 py-2 text-[13px] text-[var(--status-danger)]"
        >
          <span className="inline-flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" strokeWidth={1.8} />
            <span>{voiceError}</span>
          </span>
          <button
            type="button"
            onClick={onDismissVoiceError}
            aria-label="Dismiss microphone error"
            className="rounded-[5px] p-1 hover:bg-black/10"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Main Concentric Composer Container (12px outer -> 7px inner controls) */}
      <div
        className={`rounded-[12px] border bg-[var(--bg-elevated)] p-2.5 transition-colors ${
          voiceActive
            ? 'border-[var(--accent-primary)]'
            : 'border-[var(--border-strong)] focus-within:border-[var(--accent-primary)]'
        }`}
        style={{ boxShadow: 'var(--shadow-card)' }}
      >
        {/* Live Voice Dictation Meter Bar */}
        {voiceActive && (
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[var(--accent-primary)]/30 bg-[var(--bg-accent-soft)] px-3 py-1.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="relative flex h-2 w-2 shrink-0">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--accent-primary)] opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-[var(--accent-primary)]" />
              </span>
              <span className="text-[13px] font-medium text-[var(--text-primary)]">
                Listening…
              </span>
              {voiceDevice && (
                <span className="hidden truncate font-mono text-[11.5px] text-[var(--text-secondary)] md:inline">
                  {voiceDevice}
                </span>
              )}

              {/* 16-bar Live Audio Waveform */}
              <div
                aria-hidden="true"
                className="flex h-4 items-center gap-[2px] px-1"
              >
                {voiceBars.map((val, idx) => (
                  <span
                    key={idx}
                    className="w-[2.5px] rounded-full bg-[var(--accent-primary)] transition-[height] duration-75"
                    style={{ height: `${Math.max(3, Math.round(val * 16))}px` }}
                  />
                ))}
              </div>

              {voicePartial && (
                <span className="truncate text-[13px] italic text-[var(--text-secondary)]">
                  “{voicePartial}”
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onToggleVoiceLocale}
                className="btn-press rounded-[5px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2 py-0.5 font-mono text-[11.5px] font-medium text-[var(--text-primary)]"
                title="Switch speech recognition language (Chinese / English)"
              >
                {voiceLocale === 'zh-CN' ? '中文 · EN' : 'EN · 中文'}
              </button>
              <button
                type="button"
                onClick={onToggleVoice}
                className="btn-press rounded-[5px] bg-[var(--accent-primary)] px-2.5 py-0.5 text-[12px] font-medium text-[var(--text-on-accent)]"
              >
                Done
              </button>
            </div>
          </div>
        )}

        <textarea
          ref={textareaRef}
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          onKeyDown={handleKeyDown}
          rows={2}
          placeholder={placeholder}
          aria-label="Prompt composer"
          className="w-full resize-none bg-transparent px-1.5 py-1 text-[14px] leading-[1.58] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
        />

        {/* Bottom Controls Bar */}
        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2">
          {/* Left: Permission Mode + Slash Hint */}
          <div className="flex items-center gap-2">
            {onChangeRuntimeMode ? (
              <button
                type="button"
                onClick={() => {
                  const order: RuntimeMode[] = [
                    'approval-required',
                    'auto-accept-edits',
                    'full-access',
                  ];
                  const next = order[(order.indexOf(runtimeMode) + 1) % order.length];
                  onChangeRuntimeMode(next);
                }}
                title="Cycle Runtime Permission Ceiling"
                className="btn-press inline-flex h-[28px] items-center rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-2.5 hover:border-[var(--border-strong)]"
              >
                <RuntimeModeLabel mode={runtimeMode} compact />
              </button>
            ) : (
              <div className="inline-flex h-[28px] items-center rounded-[7px] bg-[var(--bg-subtle)]/50 px-2.5">
                <RuntimeModeLabel mode={runtimeMode} compact />
              </div>
            )}

            <span className="hidden text-[12px] text-[var(--text-muted)] sm:inline">
              Type <code className="font-mono text-[11.5px]">/</code> for commands
            </span>
          </div>

          {/* Right: Mid-run Steer/Queue + Mic Dictation + Stop/Send */}
          <div className="flex items-center gap-1.5">
            {isRunning && (
              <div
                role="group"
                aria-label="Mid-run message delivery mode"
                className="inline-flex h-[28px] items-center rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-0.5 text-[12px]"
              >
                <button
                  type="button"
                  onClick={() => setMidRunMode('steer')}
                  className={`rounded-[5px] px-2 py-0.5 font-medium transition-colors ${
                    midRunMode === 'steer'
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  Steer
                </button>
                <button
                  type="button"
                  onClick={() => setMidRunMode('queue')}
                  className={`rounded-[5px] px-2 py-0.5 font-medium transition-colors ${
                    midRunMode === 'queue'
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  Queue
                </button>
              </div>
            )}

            {/* Real Microphone Voice Dictation Button */}
            <button
              type="button"
              onClick={onToggleVoice}
              title={
                voiceActive
                  ? 'Stop Microphone Dictation (⌘⇧M)'
                  : 'Start Microphone Voice Dictation — Chinese & English (⌘⇧M)'
              }
              aria-label={voiceActive ? 'Stop voice dictation' : 'Start voice dictation'}
              aria-pressed={voiceActive}
              className={`btn-press inline-flex h-[30px] items-center gap-1.5 rounded-[7px] border px-2.5 text-[12.5px] font-medium ${
                voiceActive
                  ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--text-on-accent)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]/75 text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
              }`}
            >
              {voiceActive ? (
                <>
                  <MicOff className="h-3.5 w-3.5" strokeWidth={1.8} />
                  <span>Stop Mic</span>
                </>
              ) : (
                <>
                  <Mic className="h-3.5 w-3.5" strokeWidth={1.8} />
                  <span className="hidden sm:inline">Voice</span>
                  <kbd className="hidden rounded-[4px] bg-[var(--bg-elevated)] px-1 py-0.2 text-[10.5px] text-[var(--text-muted)] md:inline">
                    ⌘⇧M
                  </kbd>
                </>
              )}
            </button>

            {isRunning && onStop && (
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onStop(false)}
                  title="Gracefully stop current turn"
                  className="btn-press inline-flex h-[30px] items-center gap-1.5 rounded-[7px] border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-2.5 text-[12.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Square className="h-3 w-3 fill-current" />
                  <span>Stop</span>
                </button>
                <button
                  type="button"
                  onClick={() => onStop(true)}
                  title="Force terminate agent process"
                  aria-label="Force stop agent"
                  className="btn-press flex h-[30px] w-[30px] items-center justify-center rounded-[7px] border border-[var(--status-danger)]/40 bg-[var(--bg-danger-soft)] text-[var(--status-danger)] hover:border-[var(--status-danger)]"
                >
                  <OctagonX className="h-3.5 w-3.5" strokeWidth={1.8} />
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={() => void handleSend()}
              disabled={!draft.trim() || busySubmitting}
              aria-label={isRunning ? `${midRunMode === 'steer' ? 'Steer' : 'Queue'} prompt` : 'Send prompt'}
              className="btn-press inline-flex h-[30px] items-center gap-1.5 rounded-[7px] bg-[var(--accent-primary)] px-3 text-[12.5px] font-medium text-[var(--text-on-accent)] hover:bg-[var(--accent-primary-hover)] disabled:opacity-40"
            >
              {busySubmitting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
                  <span>Starting…</span>
                </>
              ) : (
                <>
                  <span>{isRunning ? (midRunMode === 'steer' ? 'Steer' : 'Queue') : 'Send'}</span>
                  <ArrowUp className="h-3.5 w-3.5" strokeWidth={2} />
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
