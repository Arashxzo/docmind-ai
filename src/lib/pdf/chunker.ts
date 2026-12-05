import type { DocumentPageSection, PdfChunk } from '../../types';

export interface ChunkingOptions {
  documentId: string;
  workspaceId: string;
  pages: DocumentPageSection[];
  chunkSize?: number;
  overlap?: number;
  createdAt?: string;
}

export const DEFAULT_CHUNK_SIZE = 1000;
export const DEFAULT_CHUNK_OVERLAP = 150;

function findSplitEnd(text: string, start: number, targetEnd: number): number {
  if (targetEnd >= text.length) return text.length;

  const minSearchStart = start + Math.floor((targetEnd - start) * 0.55);

  // Prefer paragraph break near targetEnd
  const paraIdx = text.lastIndexOf('\n\n', targetEnd);
  if (paraIdx >= minSearchStart) {
    return paraIdx;
  }

  // Next prefer newline
  const lineIdx = text.lastIndexOf('\n', targetEnd);
  if (lineIdx >= minSearchStart) {
    return lineIdx;
  }

  // Next prefer sentence end or whitespace so words stay intact
  for (let i = targetEnd; i >= minSearchStart; i -= 1) {
    const ch = text[i];
    if (ch === ' ' || ch === '\t') {
      return i;
    }
  }

  return targetEnd;
}

/**
 * Splits page-level extracted PDF text into overlapping chunks while preserving
 * page numbers, sequential chunk indices, and word boundaries.
 */
export function chunkDocumentPages(options: ChunkingOptions): PdfChunk[] {
  const chunkSize = Math.max(100, options.chunkSize ?? DEFAULT_CHUNK_SIZE);
  const overlap = Math.min(Math.max(0, options.overlap ?? DEFAULT_CHUNK_OVERLAP), chunkSize - 25);
  const createdAt = options.createdAt ?? new Date().toISOString();

  const chunks: PdfChunk[] = [];
  let globalIndex = 0;

  for (const page of options.pages) {
    const text = page.content.trim();
    if (!text) continue;

    let start = 0;
    while (start < text.length) {
      const targetEnd = Math.min(text.length, start + chunkSize);
      let end = findSplitEnd(text, start, targetEnd);
      if (end <= start) {
        end = targetEnd;
      }

      const slice = text.slice(start, end).trim();
      if (slice.length > 0) {
        chunks.push({
          id: `${options.documentId}_chunk_${globalIndex}`,
          documentId: options.documentId,
          workspaceId: options.workspaceId,
          pageNumber: page.pageNumber,
          chunkIndex: globalIndex,
          content: slice,
          charLength: slice.length,
          tokenEstimate: Math.max(1, Math.ceil(slice.length / 4)),
          createdAt,
        });
        globalIndex += 1;
      }

      if (end >= text.length) {
        break;
      }

      // Compute next start with overlap, snapped forward to whitespace boundary if mid-word
      let nextStart = Math.max(start + 1, end - overlap);
      if (nextStart > 0 && nextStart < text.length && !/\s/.test(text[nextStart - 1])) {
        const nextSpace = text.indexOf(' ', nextStart);
        if (nextSpace !== -1 && nextSpace < end) {
          nextStart = nextSpace + 1;
        }
      }
      while (nextStart < text.length && /\s/.test(text[nextStart])) {
        nextStart += 1;
      }

      if (nextStart <= start) {
        nextStart = end;
      }
      start = nextStart;
    }
  }

  return chunks;
}
