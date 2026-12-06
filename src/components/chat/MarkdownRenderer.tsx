'use client';

import React from 'react';
import Link from 'next/link';
import type { SourceCitation } from '@/types';

interface MarkdownRendererProps {
  content: string;
  citations?: SourceCitation[];
  onCitationClick?: (citation: SourceCitation) => void;
  className?: string;
}

function isSafeHref(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.startsWith('/')) {
    return !trimmed.startsWith('//') && !trimmed.startsWith('/\\');
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function renderInlineSegments(
  text: string,
  citations: SourceCitation[] | undefined,
  onCitationClick?: (citation: SourceCitation) => void,
  keyPrefix = 'seg',
): React.ReactNode[] {
  const tokens: React.ReactNode[] = [];
  // Matches: `code`, **bold**, *italic*, [link](url), or [1] citation index
  const pattern =
    /(`[^`\n]+`|\*\*[^*\n]+?\*\*|\*[^*\n]+?\*|\[([^\]]+)\]\(([^)\s]+)\)|\[(\d{1,2})\])/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let partIdx = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index));
    }

    const full = match[0];
    const key = `${keyPrefix}-${partIdx++}`;

    if (full.startsWith('`') && full.endsWith('`')) {
      tokens.push(
        <code
          key={key}
          className="rounded bg-[var(--dm-bg-elevated)] border border-[var(--dm-border)] px-1.5 py-0.5 font-mono-tabular text-[0.875em] text-zinc-900 dark:text-zinc-100"
        >
          {full.slice(1, -1)}
        </code>,
      );
    } else if (full.startsWith('**') && full.endsWith('**')) {
      tokens.push(
        <strong key={key} className="font-semibold text-zinc-900 dark:text-zinc-100">
          {renderInlineSegments(full.slice(2, -2), citations, onCitationClick, key)}
        </strong>,
      );
    } else if (full.startsWith('*') && full.endsWith('*')) {
      tokens.push(
        <em key={key} className="italic">
          {renderInlineSegments(full.slice(1, -1), citations, onCitationClick, key)}
        </em>,
      );
    } else if (match[2] !== undefined && match[3] !== undefined) {
      const label = match[2];
      const href = match[3];
      if (isSafeHref(href)) {
        tokens.push(
          <a
            key={key}
            href={href}
            target={href.startsWith('/') ? undefined : '_blank'}
            rel={href.startsWith('/') ? undefined : 'noopener noreferrer'}
            className="text-amber-700 dark:text-amber-400 underline underline-offset-2 hover:opacity-80"
          >
            {label}
          </a>,
        );
      } else {
        tokens.push(label);
      }
    } else if (match[4] !== undefined) {
      const refNum = Number.parseInt(match[4], 10);
      const citation = citations && refNum >= 1 ? citations[refNum - 1] : undefined;
      if (citation) {
        if (onCitationClick) {
          tokens.push(
            <button
              key={key}
              type="button"
              onClick={() => onCitationClick(citation)}
              title={`${citation.documentName} · Page ${citation.pageNumber}`}
              className="mx-0.5 inline-flex items-center rounded border border-amber-700/30 bg-amber-500/10 px-1.5 py-0.5 text-[11px] font-mono-tabular font-medium text-amber-800 dark:text-amber-300 hover:bg-amber-500/20 transition-colors cursor-pointer align-baseline"
            >
              [{refNum}]
            </button>,
          );
        } else {
          tokens.push(
            <Link
              key={key}
              href={`/documents/${encodeURIComponent(citation.documentId)}?page=${citation.pageNumber}${
                citation.highlightId ? `&highlight=${encodeURIComponent(citation.highlightId)}` : ''
              }`}
              title={`${citation.documentName} · Page ${citation.pageNumber}`}
              className="mx-0.5 inline-flex items-center rounded border border-amber-700/30 bg-amber-500/10 px-1.5 py-0.5 text-[11px] font-mono-tabular font-medium text-amber-800 dark:text-amber-300 hover:bg-amber-500/20 transition-colors align-baseline"
            >
              [{refNum}]
            </Link>,
          );
        }
      } else {
        tokens.push(
          <span
            key={key}
            className="font-mono-tabular text-[0.875em] text-zinc-500 dark:text-zinc-400"
          >
            {full}
          </span>,
        );
      }
    } else {
      tokens.push(full);
    }

    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    tokens.push(text.slice(lastIndex));
  }

  return tokens;
}

export function MarkdownRenderer({
  content,
  citations,
  onCitationClick,
  className = '',
}: MarkdownRendererProps) {
  const blocks: React.ReactNode[] = [];
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  let blockIdx = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Skip blank lines
    if (line.trim() === '') {
      i += 1;
      continue;
    }

    // Fenced code block
    if (line.trimStart().startsWith('```')) {
      const lang = line.trimStart().slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(
        <div
          key={`b-${blockIdx++}`}
          className="my-2 rounded-md border border-[var(--dm-border)] bg-[var(--dm-bg-elevated)] overflow-x-auto"
        >
          {lang && (
            <div className="px-3 py-1 border-b border-[var(--dm-border)] text-[11px] font-mono-tabular text-zinc-500 dark:text-zinc-400">
              {lang}
            </div>
          )}
          <pre className="p-3 text-xs font-mono-tabular leading-relaxed text-zinc-800 dark:text-zinc-200 whitespace-pre">
            <code>{codeLines.join('\n')}</code>
          </pre>
        </div>,
      );
      continue;
    }

    // Headings
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2];
      const sizeClass =
        level === 1
          ? 'text-base font-semibold mt-3 mb-1.5'
          : level === 2
            ? 'text-[15px] font-semibold mt-3 mb-1'
            : 'text-sm font-semibold mt-2.5 mb-1';
      blocks.push(
        <div
          key={`b-${blockIdx++}`}
          className={`font-display text-zinc-900 dark:text-zinc-100 ${sizeClass}`}
        >
          {renderInlineSegments(text, citations, onCitationClick, `h-${blockIdx}`)}
        </div>,
      );
      i += 1;
      continue;
    }

    // Blockquote
    if (line.trimStart().startsWith('> ')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trimStart().startsWith('> ')) {
        quoteLines.push(lines[i].trimStart().slice(2));
        i += 1;
      }
      blocks.push(
        <blockquote
          key={`b-${blockIdx++}`}
          className="my-2 border-l-2 border-amber-600/50 pl-3 text-zinc-600 dark:text-zinc-300 italic space-y-1"
        >
          {quoteLines.map((ql, idx) => (
            <p key={idx}>
              {renderInlineSegments(ql, citations, onCitationClick, `q-${blockIdx}-${idx}`)}
            </p>
          ))}
        </blockquote>,
      );
      continue;
    }

    // Unordered list
    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*•]\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ul key={`b-${blockIdx++}`} className="my-1.5 list-disc pl-5 space-y-1">
          {items.map((item, idx) => (
            <li key={idx} className="leading-relaxed">
              {renderInlineSegments(item, citations, onCitationClick, `ul-${blockIdx}-${idx}`)}
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+[.)]\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ol key={`b-${blockIdx++}`} className="my-1.5 list-decimal pl-5 space-y-1">
          {items.map((item, idx) => (
            <li key={idx} className="leading-relaxed">
              {renderInlineSegments(item, citations, onCitationClick, `ol-${blockIdx}-${idx}`)}
            </li>
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph (consume consecutive non-special lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trimStart().startsWith('```') &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !lines[i].trimStart().startsWith('> ') &&
      !/^\s*[-*•]\s+/.test(lines[i]) &&
      !/^\s*\d+[.)]\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push(
      <p key={`b-${blockIdx++}`} className="leading-relaxed">
        {renderInlineSegments(
          paraLines.join(' '),
          citations,
          onCitationClick,
          `p-${blockIdx}`,
        )}
      </p>,
    );
  }

  return <div className={`space-y-2 break-words ${className}`}>{blocks}</div>;
}
