import type { DocumentPageSection } from '../../types';

export interface PdfTextItemLike {
  str?: string;
  transform?: number[];
  width?: number;
  height?: number;
  hasEOL?: boolean;
}

interface PositionedSpan {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  hasEOL: boolean;
  seq: number;
}

interface VisualLine {
  y: number;
  height: number;
  spans: PositionedSpan[];
}

/**
 * Cleans control characters and excessive horizontal whitespace while strictly
 * preserving paragraph breaks (`\n\n`) and intentional line boundaries (`\n`).
 */
export function normalizeExtractedText(raw: string): string {
  if (!raw) return '';

  // Normalize line endings and strip null/control bytes (keep \n and \t)
  const sanitized = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');

  const cleanedLines = sanitized.split('\n').map((line) =>
    line
      .replace(/\t+/g, ' ')
      .replace(/ {2,}/g, ' ')
      .trim(),
  );

  // Collapse 3+ consecutive newlines to double newline (paragraph boundary)
  return cleanedLines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Reconstructs natural reading order and paragraph boundaries from PDF.js text items.
 * Uses PDF baseline coordinates (`transform[4]` = x, `transform[5]` = y) when present,
 * falling back cleanly to stream order + `hasEOL` when coordinates are absent.
 */
export function reconstructPageTextFromItems(items: PdfTextItemLike[]): string {
  if (!items || items.length === 0) return '';

  const hasCoordinates = items.some(
    (item) => Array.isArray(item.transform) && item.transform.length >= 6,
  );

  if (!hasCoordinates) {
    let raw = '';
    for (const item of items) {
      const text = item.str ?? '';
      if (text.length > 0) {
        if (raw.length > 0 && !raw.endsWith('\n') && !raw.endsWith(' ') && !text.startsWith(' ')) {
          raw += ' ';
        }
        raw += text;
      }
      if (item.hasEOL) {
        raw += '\n';
      }
    }
    return normalizeExtractedText(raw);
  }

  const spans: PositionedSpan[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const text = item.str ?? '';
    if (text.length === 0 && !item.hasEOL) continue;

    const transform = item.transform ?? [1, 0, 0, 1, 0, 0];
    const x = Number.isFinite(transform[4]) ? transform[4] : 0;
    const y = Number.isFinite(transform[5]) ? transform[5] : 0;
    const fontScaleY = Math.hypot(transform[2] ?? 0, transform[3] ?? 0);
    const height =
      typeof item.height === 'number' && item.height > 0
        ? item.height
        : fontScaleY > 0
          ? fontScaleY
          : 12;

    spans.push({
      str: text,
      x,
      y,
      width: typeof item.width === 'number' && item.width >= 0 ? item.width : 0,
      height,
      hasEOL: Boolean(item.hasEOL),
      seq: i,
    });
  }

  if (spans.length === 0) return '';

  // Cluster spans into visual lines by baseline Y (PDF coordinate Y increases upward)
  const sortedByY = [...spans].sort((a, b) => {
    if (Math.abs(b.y - a.y) > 2.5) {
      return b.y - a.y;
    }
    return a.x - b.x || a.seq - b.seq;
  });

  const lines: VisualLine[] = [];
  for (const span of sortedByY) {
    if (span.str.trim() === '' && span.hasEOL && lines.length > 0) {
      continue;
    }
    const lastLine = lines[lines.length - 1];
    const lineTolerance = Math.max(2.5, (lastLine?.height ?? span.height) * 0.45);
    if (lastLine && Math.abs(lastLine.y - span.y) <= lineTolerance) {
      lastLine.spans.push(span);
      lastLine.height = Math.max(lastLine.height, span.height);
    } else {
      lines.push({
        y: span.y,
        height: span.height,
        spans: [span],
      });
    }
  }

  // Sort spans left-to-right on each line and reconstruct spacing
  const lineTexts: Array<{ text: string; y: number; height: number }> = [];
  for (const line of lines) {
    line.spans.sort((a, b) => a.x - b.x || a.seq - b.seq);
    let buffer = '';
    let prevEndX: number | null = null;

    for (const span of line.spans) {
      const piece = span.str;
      if (piece.length === 0) continue;

      if (buffer.length > 0 && prevEndX !== null) {
        const gap = span.x - prevEndX;
        const spaceThreshold = Math.max(1.5, span.height * 0.18);
        if (
          gap > spaceThreshold &&
          !buffer.endsWith(' ') &&
          !piece.startsWith(' ')
        ) {
          buffer += ' ';
        }
      }
      buffer += piece;
      prevEndX = span.x + span.width;
    }

    const trimmed = buffer.trim();
    if (trimmed.length > 0) {
      lineTexts.push({ text: trimmed, y: line.y, height: line.height });
    }
  }

  if (lineTexts.length === 0) return '';

  // Estimate single-line spacing without letting paragraph gaps skew short pages
  const deltas: number[] = [];
  for (let i = 1; i < lineTexts.length; i += 1) {
    const dy = lineTexts[i - 1].y - lineTexts[i].y;
    if (dy > 0) deltas.push(dy);
  }
  deltas.sort((a, b) => a - b);
  const typicalDelta =
    deltas.length > 0 ? deltas[Math.floor((deltas.length - 1) * 0.3)] : 14;

  let output = lineTexts[0].text;
  for (let i = 1; i < lineTexts.length; i += 1) {
    const prev = lineTexts[i - 1];
    const curr = lineTexts[i];
    const dy = prev.y - curr.y;
    const maxLineHeight = Math.max(prev.height, curr.height);
    const baseLineSpacing = Math.min(typicalDelta, maxLineHeight * 1.55);
    const paragraphGapThreshold = Math.max(
      baseLineSpacing * 1.45,
      maxLineHeight * 1.85,
    );

    if (dy > paragraphGapThreshold) {
      output += `\n\n${curr.text}`;
    } else {
      output += `\n${curr.text}`;
    }
  }

  return normalizeExtractedText(output);
}

export interface TextLayerAssessment {
  hasExtractableText: boolean;
  requiresOcr: boolean;
  totalChars: number;
  nonEmptyPageCount: number;
}

/**
 * Determines whether a PDF has usable text content or appears to be a scanned/image-only
 * document requiring OCR. Never guesses or fabricates text.
 */
export function assessDocumentTextLayer(
  pages: Array<{ pageNumber: number; content: string }>,
): TextLayerAssessment {
  let totalChars = 0;
  let nonEmptyPageCount = 0;
  let meaningfulChars = 0;

  for (const page of pages) {
    const trimmed = page.content.trim();
    totalChars += trimmed.length;
    const alphaNum = trimmed.replace(/[^a-zA-Z0-9\u00C0-\u024F]/g, '');
    if (alphaNum.length > 0) {
      nonEmptyPageCount += 1;
      meaningfulChars += alphaNum.length;
    }
  }

  const hasExtractableText = meaningfulChars >= 3;
  return {
    hasExtractableText,
    requiresOcr: !hasExtractableText,
    totalChars,
    nonEmptyPageCount,
  };
}

export function buildDocumentSummaryFromPages(
  pages: DocumentPageSection[],
  requiresOcr: boolean,
  pageCount: number,
): string {
  if (requiresOcr) {
    return `No extractable text layer detected across ${pageCount} ${
      pageCount === 1 ? 'page' : 'pages'
    }. This PDF appears to be scanned or image-only and requires OCR.`;
  }

  const firstContentPage = pages.find((p) => p.content.trim().length > 0);
  if (!firstContentPage) {
    return `Processed ${pageCount} ${pageCount === 1 ? 'page' : 'pages'} with no extractable text.`;
  }

  const flattened = firstContentPage.content.replace(/\s+/g, ' ').trim();
  const maxLen = 240;
  if (flattened.length <= maxLen) {
    return flattened;
  }

  const slice = flattened.slice(0, maxLen);
  const lastSpace = slice.lastIndexOf(' ');
  const cutoff = lastSpace > 140 ? lastSpace : maxLen;
  return `${slice.slice(0, cutoff).trim()}…`;
}
