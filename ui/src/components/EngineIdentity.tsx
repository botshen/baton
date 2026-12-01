import React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Loader2,
  PauseCircle,
  ShieldAlert,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import type { RuntimeMode, SessionStatus } from '../types/protocol';

export function BatonLogoMark({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect
        x="2"
        y="2"
        width="20"
        height="20"
        rx="5.5"
        fill="var(--bg-elevated)"
        stroke="var(--border-strong)"
        strokeWidth="1.5"
      />
      <path
        d="M7 16.5L14.5 7.5"
        stroke="var(--text-primary)"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <circle cx="16.2" cy="7.5" r="2" fill="var(--accent-primary)" />
      <path
        d="M10.5 16.8H17"
        stroke="var(--status-success)"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Bespoke geometric vector marks for each coding agent engine.
 * Follows oil-ui-pro Object Identity rules: distinct brand-authentic vector geometry,
 * never generic robot/sparkle icons or letter blocks.
 */
export function EngineMark({
  agentId,
  size = 18,
  className = '',
}: {
  agentId: string;
  size?: number;
  className?: string;
}) {
  const id = agentId.toLowerCase();

  if (id.includes('antigravity') || id === 'agy') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className={`shrink-0 ${className}`}
      >
        <rect
          x="2"
          y="2"
          width="20"
          height="20"
          rx="5.5"
          fill="rgba(56, 189, 248, 0.13)"
          stroke="rgba(56, 189, 248, 0.42)"
          strokeWidth="1.25"
        />
        <path
          d="M12 6.2L17.2 16.6H14.3L12 11.7L9.7 16.6H6.8L12 6.2Z"
          fill="#38BDF8"
        />
        <ellipse
          cx="12"
          cy="14.2"
          rx="6.6"
          ry="2.2"
          stroke="#7DD3FC"
          strokeWidth="1.2"
        />
      </svg>
    );
  }

  if (id === 'pi' || id.startsWith('pi-')) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className={`shrink-0 ${className}`}
      >
        <rect
          x="2"
          y="2"
          width="20"
          height="20"
          rx="5.5"
          fill="rgba(45, 212, 191, 0.13)"
          stroke="rgba(45, 212, 191, 0.42)"
          strokeWidth="1.25"
        />
        <path
          d="M7.2 8.5H16.8M10.1 8.5V16.2M14.2 8.5V14.8C14.2 15.7 14.7 16.2 15.6 16.2H16.4"
          stroke="#2DD4BF"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  if (id.includes('claude')) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className={`shrink-0 ${className}`}
      >
        <rect
          x="2"
          y="2"
          width="20"
          height="20"
          rx="5.5"
          fill="rgba(251, 146, 60, 0.13)"
          stroke="rgba(251, 146, 60, 0.4)"
          strokeWidth="1.25"
        />
        <path
          d="M12 6.5V17.5M6.5 12H17.5M8.1 8.1L15.9 15.9M15.9 8.1L8.1 15.9"
          stroke="#FB923C"
          strokeWidth="1.75"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  if (id.includes('codex') || id.includes('openai')) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className={`shrink-0 ${className}`}
      >
        <rect
          x="2"
          y="2"
          width="20"
          height="20"
          rx="5.5"
          fill="rgba(74, 222, 128, 0.12)"
          stroke="rgba(74, 222, 128, 0.4)"
          strokeWidth="1.25"
        />
        <polygon
          points="12,6.5 16.8,9.2 16.8,14.8 12,17.5 7.2,14.8 7.2,9.2"
          stroke="#4ADE80"
          strokeWidth="1.65"
          strokeLinejoin="round"
        />
        <circle cx="12" cy="12" r="1.7" fill="#4ADE80" />
      </svg>
    );
  }

  if (id.includes('cursor')) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className={`shrink-0 ${className}`}
      >
        <rect
          x="2"
          y="2"
          width="20"
          height="20"
          rx="5.5"
          fill="rgba(148, 163, 184, 0.14)"
          stroke="rgba(148, 163, 184, 0.42)"
          strokeWidth="1.25"
        />
        <path
          d="M8 7.2L16.6 11.6L12.5 13L10.9 17L8 7.2Z"
          stroke="var(--text-primary)"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <rect
        x="2"
        y="2"
        width="20"
        height="20"
        rx="5.5"
        fill="var(--bg-subtle)"
        stroke="var(--border-strong)"
        strokeWidth="1.25"
      />
      <circle cx="8.5" cy="12" r="2" stroke="var(--text-secondary)" strokeWidth="1.5" />
      <circle cx="15.5" cy="8.5" r="2" stroke="var(--text-secondary)" strokeWidth="1.5" />
      <circle cx="15.5" cy="15.5" r="2" stroke="var(--text-secondary)" strokeWidth="1.5" />
      <path
        d="M10.4 11.2L13.6 9.3M10.4 12.8L13.6 14.7"
        stroke="var(--text-secondary)"
        strokeWidth="1.4"
      />
    </svg>
  );
}

export function engineShortLabel(agentId: string): string {
  const id = agentId.toLowerCase();
  if (id.includes('antigravity') || id === 'agy') return 'AGY';
  if (id === 'pi' || id.startsWith('pi-')) return 'Pi';
  if (id.includes('claude')) return 'Claude';
  if (id.includes('codex')) return 'Codex';
  if (id.includes('cursor')) return 'Cursor';
  return agentId.toUpperCase().slice(0, 6);
}

export function SessionStatusIndicator({
  status,
  compact = false,
}: {
  status: SessionStatus;
  compact?: boolean;
}) {
  switch (status) {
    case 'running':
    case 'starting':
      return (
        <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--accent-text)]">
          <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" strokeWidth={1.8} />
          {!compact && <span>{status === 'starting' ? 'Starting' : 'Running'}</span>}
        </span>
      );
    case 'waiting_approval':
      return (
        <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--status-warning)]">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
          {!compact && <span>Needs Approval</span>}
        </span>
      );
    case 'error':
      return (
        <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--status-danger)]">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
          {!compact && <span>Failed</span>}
        </span>
      );
    case 'stopped':
      return (
        <span className="inline-flex items-center gap-1.5 text-[13px] text-[var(--text-muted)]">
          <PauseCircle className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} />
          {!compact && <span>Stopped</span>}
        </span>
      );
    case 'idle':
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-[13px] text-[var(--text-muted)]">
          <CheckCircle2
            className="h-3.5 w-3.5 shrink-0 text-[var(--status-success)]"
            strokeWidth={1.7}
          />
          {!compact && <span>Ready</span>}
        </span>
      );
  }
}

export function RuntimeModeLabel({
  mode,
  compact = false,
}: {
  mode: RuntimeMode;
  compact?: boolean;
}): React.ReactElement {
  if (mode === 'approval-required') {
    return (
      <span className="inline-flex items-center gap-1 text-[13px] text-[var(--text-secondary)]">
        <ShieldCheck className="h-3.5 w-3.5 text-[var(--status-success)]" strokeWidth={1.7} />
        <span>{compact ? 'Ask First' : 'Approval Required'}</span>
      </span>
    );
  }
  if (mode === 'auto-accept-edits') {
    return (
      <span className="inline-flex items-center gap-1 text-[13px] text-[var(--text-secondary)]">
        <Clock className="h-3.5 w-3.5 text-[var(--accent-primary)]" strokeWidth={1.7} />
        <span>{compact ? 'Auto Edits' : 'Auto-Accept Edits'}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-[13px] text-[var(--status-warning)]">
      <Zap className="h-3.5 w-3.5" strokeWidth={1.7} />
      <span>Full Access</span>
    </span>
  );
}
