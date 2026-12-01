import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';

interface TokenSpan {
  kind: 'plain' | 'keyword' | 'string' | 'number' | 'comment' | 'type' | 'fn';
  value: string;
}

const KEYWORDS = new Set([
  'fn',
  'pub',
  'async',
  'await',
  'let',
  'mut',
  'const',
  'struct',
  'enum',
  'impl',
  'trait',
  'use',
  'mod',
  'match',
  'if',
  'else',
  'for',
  'while',
  'loop',
  'return',
  'where',
  'type',
  'interface',
  'export',
  'import',
  'from',
  'function',
  'class',
  'new',
  'try',
  'catch',
  'throw',
  'def',
  'in',
  'true',
  'false',
  'null',
  'None',
  'Some',
  'Ok',
  'Err',
]);

function tokenizeCodeLine(line: string): TokenSpan[] {
  const commentIdx = (() => {
    let inStr: string | null = null;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (inStr) {
        if (ch === '\\') {
          i += 1;
        } else if (ch === inStr) {
          inStr = null;
        }
      } else if (ch === '"' || ch === "'" || ch === '`') {
        inStr = ch;
      } else if (ch === '/' && line[i + 1] === '/') {
        return i;
      } else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1])) && !line.trimStart().startsWith('#[')) {
        return i;
      }
    }
    return -1;
  })();

  const codePart = commentIdx >= 0 ? line.slice(0, commentIdx) : line;
  const commentPart = commentIdx >= 0 ? line.slice(commentIdx) : '';

  const spans: TokenSpan[] = [];
  const regex =
    /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Z][A-Za-z0-9_]*\b|\b[a-z_][A-Za-z0-9_]*(?=\s*\()|\b[a-zA-Z_][A-Za-z0-9_]*\b)/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(codePart)) !== null) {
    if (match.index > lastIndex) {
      spans.push({ kind: 'plain', value: codePart.slice(lastIndex, match.index) });
    }
    const token = match[0];
    if (token.startsWith('"') || token.startsWith("'") || token.startsWith('`')) {
      spans.push({ kind: 'string', value: token });
    } else if (/^\d/.test(token)) {
      spans.push({ kind: 'number', value: token });
    } else if (KEYWORDS.has(token)) {
      spans.push({ kind: 'keyword', value: token });
    } else if (/^[A-Z]/.test(token)) {
      spans.push({ kind: 'type', value: token });
    } else if (codePart[match.index + token.length] === '(') {
      spans.push({ kind: 'fn', value: token });
    } else {
      spans.push({ kind: 'plain', value: token });
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < codePart.length) {
    spans.push({ kind: 'plain', value: codePart.slice(lastIndex) });
  }
  if (commentPart) {
    spans.push({ kind: 'comment', value: commentPart });
  }
  return spans;
}

export function HighlightedCode({ code }: { code: string }) {
  const lines = code.split('\n');
  return (
    <code className="block font-mono text-[13px] leading-[1.58]">
      {lines.map((line, lineIdx) => (
        <React.Fragment key={lineIdx}>
          {tokenizeCodeLine(line).map((sp, idx) => {
            if (sp.kind === 'keyword') {
              return (
                <span key={idx} style={{ color: 'var(--syn-keyword)' }}>
                  {sp.value}
                </span>
              );
            }
            if (sp.kind === 'string') {
              return (
                <span key={idx} style={{ color: 'var(--syn-string)' }}>
                  {sp.value}
                </span>
              );
            }
            if (sp.kind === 'number') {
              return (
                <span key={idx} style={{ color: 'var(--syn-number)' }}>
                  {sp.value}
                </span>
              );
            }
            if (sp.kind === 'comment') {
              return (
                <span key={idx} style={{ color: 'var(--syn-comment)' }}>
                  {sp.value}
                </span>
              );
            }
            if (sp.kind === 'type') {
              return (
                <span key={idx} style={{ color: 'var(--syn-type)' }}>
                  {sp.value}
                </span>
              );
            }
            if (sp.kind === 'fn') {
              return (
                <span key={idx} style={{ color: 'var(--syn-fn)' }}>
                  {sp.value}
                </span>
              );
            }
            return <React.Fragment key={idx}>{sp.value}</React.Fragment>;
          })}
          {lineIdx < lines.length - 1 ? '\n' : null}
        </React.Fragment>
      ))}
    </code>
  );
}

function CodeBlockCard({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <div className="my-3 overflow-hidden rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-code)]">
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 px-3 py-1.5">
        <span className="font-mono text-[12px] text-[var(--text-secondary)]">
          {lang || 'text'}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="btn-press inline-flex items-center gap-1.5 rounded-[5px] px-2 py-0.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          aria-label="Copy code block"
        >
          {copied ? (
            <>
              <Check
                className="h-3.5 w-3.5 text-[var(--status-success)]"
                strokeWidth={1.8}
              />
              <span className="text-[var(--status-success)]">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" strokeWidth={1.6} />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-3.5 text-[var(--text-primary)]">
        <HighlightedCode code={code} />
      </pre>
    </div>
  );
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) {
      nodes.push(text.slice(last, match.index));
    }
    const token = match[0];
    if (token.startsWith('`')) {
      nodes.push(
        <code
          key={`c-${key++}`}
          className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[12.5px] text-[var(--text-primary)]"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('**')) {
      nodes.push(
        <strong key={`b-${key++}`} className="font-semibold text-[var(--text-primary)]">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('[')) {
      const m = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (m) {
        nodes.push(
          <a
            key={`a-${key++}`}
            href={m[2]}
            target="_blank"
            rel="noreferrer"
            className="text-[var(--accent-text)] underline decoration-[var(--accent-text)]/40 underline-offset-3 hover:decoration-[var(--accent-text)]"
          >
            {m[1]}
          </a>
        );
      } else {
        nodes.push(token);
      }
    }
    last = match.index + token.length;
  }
  if (last < text.length) {
    nodes.push(text.slice(last));
  }
  return nodes;
}

export function MarkdownRenderer({
  content,
  streaming = false,
}: {
  content: string;
  streaming?: boolean;
}) {
  const blocks: Array<
    | { type: 'code'; lang: string; code: string }
    | { type: 'prose'; text: string }
  > = [];

  const fenceRegex = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)(?:```|$)/g;
  let lastIdx = 0;
  let m: RegExpExecArray | null;

  while ((m = fenceRegex.exec(content)) !== null) {
    if (m.index > lastIdx) {
      blocks.push({ type: 'prose', text: content.slice(lastIdx, m.index) });
    }
    blocks.push({
      type: 'code',
      lang: m[1] || 'code',
      code: m[2].replace(/\n$/, ''),
    });
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < content.length) {
    blocks.push({ type: 'prose', text: content.slice(lastIdx) });
  }

  return (
    <div className="max-w-[72ch] text-[14.5px] leading-[1.68] text-[var(--text-primary)]">
      {blocks.map((blk, blkIdx) => {
        if (blk.type === 'code') {
          return <CodeBlockCard key={blkIdx} lang={blk.lang} code={blk.code} />;
        }

        const lines = blk.text.split('\n');
        const elements: React.ReactNode[] = [];
        let listItems: string[] = [];
        let paragraphLines: string[] = [];

        const flushParagraph = (k: string) => {
          if (!paragraphLines.length) return;
          const joined = paragraphLines.join(' ');
          paragraphLines = [];
          const isLastBlock =
            blkIdx === blocks.length - 1 && streaming && listItems.length === 0;
          elements.push(
            <p key={k} className="my-2.5 text-[14.5px] leading-[1.68] text-[var(--text-primary)]">
              {renderInlineMarkdown(joined)}
              {isLastBlock && <span className="streaming-caret" />}
            </p>
          );
        };

        const flushList = (k: string) => {
          if (!listItems.length) return;
          const items = [...listItems];
          listItems = [];
          elements.push(
            <ul key={k} className="my-2.5 list-disc space-y-1.5 pl-5 text-[14.5px] leading-[1.65]">
              {items.map((item, idx) => (
                <li key={idx} className="text-[var(--text-primary)]">
                  {renderInlineMarkdown(item)}
                </li>
              ))}
            </ul>
          );
        };

        lines.forEach((rawLine, lineIdx) => {
          const trimmed = rawLine.trim();
          if (!trimmed) {
            flushParagraph(`p-${blkIdx}-${lineIdx}`);
            flushList(`ul-${blkIdx}-${lineIdx}`);
            return;
          }
          if (trimmed.startsWith('### ')) {
            flushParagraph(`p-${blkIdx}-${lineIdx}`);
            flushList(`ul-${blkIdx}-${lineIdx}`);
            elements.push(
              <h3
                key={`h3-${blkIdx}-${lineIdx}`}
                className="mt-4 mb-1.5 font-display text-[16px] font-semibold leading-[1.35] text-[var(--text-primary)]"
              >
                {renderInlineMarkdown(trimmed.slice(4))}
              </h3>
            );
            return;
          }
          if (trimmed.startsWith('## ')) {
            flushParagraph(`p-${blkIdx}-${lineIdx}`);
            flushList(`ul-${blkIdx}-${lineIdx}`);
            elements.push(
              <h2
                key={`h2-${blkIdx}-${lineIdx}`}
                className="mt-5 mb-2 font-display text-[18px] font-semibold leading-[1.32] text-[var(--text-primary)]"
              >
                {renderInlineMarkdown(trimmed.slice(3))}
              </h2>
            );
            return;
          }
          if (/^[-*]\s+/.test(trimmed)) {
            flushParagraph(`p-${blkIdx}-${lineIdx}`);
            listItems.push(trimmed.replace(/^[-*]\s+/, ''));
            return;
          }
          flushList(`ul-${blkIdx}-${lineIdx}`);
          paragraphLines.push(trimmed);
        });

        flushParagraph(`p-end-${blkIdx}`);
        flushList(`ul-end-${blkIdx}`);

        return <React.Fragment key={blkIdx}>{elements}</React.Fragment>;
      })}
      {blocks.length === 0 && streaming && <span className="streaming-caret" />}
    </div>
  );
}
