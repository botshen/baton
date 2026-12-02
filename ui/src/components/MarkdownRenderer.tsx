import React, { useMemo, useState } from 'react';
import { Check, Copy } from 'lucide-react';

interface Block {
  type: 'code' | 'heading' | 'list' | 'blockquote' | 'paragraph';
  lang?: string;
  content: string;
  level?: number;
  items?: string[];
}

function parseBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.trim().startsWith('```')) {
      const lang = line.trim().slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: 'code', lang, content: codeLines.join('\n') });
      continue;
    }

    if (!line.trim()) {
      i += 1;
      continue;
    }

    const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length,
        content: headingMatch[2],
      });
      i += 1;
      continue;
    }

    if (/^\s*[-*]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (
        i < lines.length &&
        (/^\s*[-*]\s+/.test(lines[i]) || /^\s*\d+\.\s+/.test(lines[i]))
      ) {
        items.push(lines[i].replace(/^\s*(?:[-*]|\d+\.)\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'list', content: '', items });
      continue;
    }

    if (line.trim().startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'blockquote', content: quoteLines.join('\n') });
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trim().startsWith('```') &&
      !/^#{1,3}\s+/.test(lines[i]) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !lines[i].trim().startsWith('>')
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', content: paraLines.join('\n') });
    }
  }

  return blocks;
}

function renderInline(text: string): React.ReactNode[] {
  const tokenRegex = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g;
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={key++}
          className="rounded-[4px] bg-[var(--secondary)] px-1.5 py-[1px] font-mono text-[0.88em] text-[var(--foreground)]"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={key++} className="font-semibold text-[var(--foreground)]">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('[')) {
      const linkMatch = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (linkMatch) {
        parts.push(
          <a
            key={key++}
            href={linkMatch[2]}
            target="_blank"
            rel="noreferrer"
            className="text-[var(--brand-text)] underline decoration-[var(--brand-text)]/35 underline-offset-2 hover:decoration-[var(--brand-text)]"
          >
            {linkMatch[1]}
          </a>
        );
      } else {
        parts.push(token);
      }
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

function highlightCodeLine(line: string): React.ReactNode {
  if (/^\s*(\/\/|#|--)/.test(line)) {
    return <span style={{ color: 'var(--syn-comment)' }}>{line}</span>;
  }
  const regex =
    /("(?:\\.|[^"])*"|'(?:\\.|[^'])*'|`(?:\\.|[^`])*`|\b(?:pub|fn|async|await|let|mut|const|struct|enum|impl|use|return|if|else|match|for|while|import|export|from|type|interface|class|def|try|catch|throw|new|true|false|null|None|Some|Ok|Err|Self|Result|Vec|Arc|String)\b|\b\d+(?:\.\d+)?\b)/g;
  const nodes: React.ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let idx = 0;
  while ((m = regex.exec(line)) !== null) {
    if (m.index > last) {
      nodes.push(line.slice(last, m.index));
    }
    const tok = m[0];
    if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith('`')) {
      nodes.push(
        <span key={idx++} style={{ color: 'var(--syn-string)' }}>
          {tok}
        </span>
      );
    } else if (/^\d/.test(tok)) {
      nodes.push(
        <span key={idx++} style={{ color: 'var(--syn-number)' }}>
          {tok}
        </span>
      );
    } else if (/^[A-Z]/.test(tok)) {
      nodes.push(
        <span key={idx++} style={{ color: 'var(--syn-type)' }}>
          {tok}
        </span>
      );
    } else {
      nodes.push(
        <span key={idx++} style={{ color: 'var(--syn-keyword)' }}>
          {tok}
        </span>
      );
    }
    last = m.index + tok.length;
  }
  if (last < line.length) {
    nodes.push(line.slice(last));
  }
  return nodes.length > 0 ? nodes : ' ';
}

/** Sunken quiet code card matching pipi chat-zh-dark.png / chat-zh.png */
function CodeBlock({ lang, content }: { lang?: string; content: string }) {
  const [copied, setCopied] = useState(false);

  const onCopy = () => {
    void navigator.clipboard?.writeText(content).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const lines = content.split('\n');

  return (
    <div className="group/code relative my-2.5 overflow-hidden rounded-[10px] border-[0.5px] border-[var(--border)] bg-[var(--sunken)]">
      <button
        type="button"
        onClick={onCopy}
        aria-label="Copy code"
        title="Copy"
        className="press-feedback absolute right-2 top-2 z-10 flex h-6 items-center gap-1 rounded-[6px] border-[0.5px] border-[var(--hairline)] bg-[var(--popover)]/90 px-1.5 text-[11px] text-[var(--muted-foreground)] opacity-0 transition-opacity hover:text-[var(--foreground)] group-hover/code:opacity-100 focus-visible:opacity-100"
      >
        {copied ? (
          <Check className="h-3 w-3 text-[var(--success)]" />
        ) : (
          <Copy className="h-3 w-3" />
        )}
        {lang && !copied && <span className="font-mono text-[10px]">{lang}</span>}
      </button>
      <pre
        style={{ fontSize: 'var(--font-code)' }}
        className="overflow-x-auto px-4 py-3 font-mono leading-[1.6] text-[var(--foreground)]"
      >
        <code>
          {lines.map((line, i) => (
            <div key={i} className="whitespace-pre">
              {highlightCodeLine(line)}
            </div>
          ))}
        </code>
      </pre>
    </div>
  );
}

/**
 * Unboxed Markdown prose aligned with pipi's transcript typography.
 */
export function MarkdownRenderer({
  content,
  streaming = false,
}: {
  content: string;
  streaming?: boolean;
}) {
  const blocks = useMemo(() => parseBlocks(content), [content]);

  return (
    <div
      style={{ fontSize: 'var(--font-reading)' }}
      className="select-text space-y-2.5 leading-[1.65] text-[var(--foreground)]"
    >
      {blocks.map((block, idx) => {
        const isLast = idx === blocks.length - 1;
        if (block.type === 'code') {
          return <CodeBlock key={idx} lang={block.lang} content={block.content} />;
        }
        if (block.type === 'heading') {
          const cls =
            block.level === 1
              ? 'mt-5 text-[17px] font-semibold tracking-tight text-[var(--foreground)]'
              : block.level === 2
              ? 'mt-4 text-[15px] font-semibold tracking-tight text-[var(--foreground)]'
              : 'mt-3 text-[14px] font-semibold text-[var(--foreground)]';
          return (
            <div key={idx} className={cls}>
              {renderInline(block.content)}
            </div>
          );
        }
        if (block.type === 'list' && block.items) {
          return (
            <ul key={idx} className="space-y-1 pl-4 text-[var(--foreground)]">
              {block.items.map((item, j) => (
                <li key={j} className="list-disc marker:text-[var(--subtle)]">
                  {renderInline(item)}
                  {streaming && isLast && j === block.items!.length - 1 && (
                    <span className="streaming-caret" />
                  )}
                </li>
              ))}
            </ul>
          );
        }
        if (block.type === 'blockquote') {
          return (
            <blockquote
              key={idx}
              className="border-l-2 border-[var(--hairline-hover)] pl-3 text-[var(--muted-foreground)]"
            >
              {renderInline(block.content)}
            </blockquote>
          );
        }
        return (
          <p key={idx} className="whitespace-pre-wrap">
            {renderInline(block.content)}
            {streaming && isLast && <span className="streaming-caret" />}
          </p>
        );
      })}
      {blocks.length === 0 && streaming && <span className="streaming-caret" />}
    </div>
  );
}
