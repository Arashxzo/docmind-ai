import { NextResponse } from 'next/server';
import { getBackendReadiness, getOcrLimitsConfig } from '@/lib/config/env';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { requireServerSession } from '@/lib/auth/session';
import { enqueueDocumentEmbedding } from '@/lib/embeddings/pipeline';
import { saveDocumentIngestionForUser } from '@/lib/repositories/postgresRepository';
import {
  assertSafeEntityId,
  readBoundedJsonBody,
  stripNullBytes,
} from '@/lib/security/http';
import { enforceRateLimit } from '@/lib/security/rateLimiter';
import type {
  DocumentOcrStatus,
  DocumentPageExtractionSource,
  DocumentPageSection,
  PageOcrStatus,
  PdfErrorCode,
} from '@/types';

export const dynamic = 'force-dynamic';

const MAX_INGESTION_BODY_BYTES = 16 * 1024 * 1024;
const MAX_CHUNKS_PER_DOCUMENT = 5_000;

interface IngestionPayload {
  status?: 'ready' | 'ocr_required' | 'failed' | 'ocr_failed';
  pageCount?: number;
  summary?: string;
  processingStageLabel?: string;
  hasExtractableText?: boolean;
  requiresOcr?: boolean;
  ocrStatus?: DocumentOcrStatus;
  ocrPagesTotal?: number;
  ocrPagesCompleted?: number;
  ocrPagesFailed?: number;
  ocrRequiredPages?: number[];
  extractedCharCount?: number;
  errorCode?: PdfErrorCode;
  errorMessage?: string;
  pages?: DocumentPageSection[];
  chunks?: Array<{
    id: string;
    pageNumber: number;
    chunkIndex: number;
    content: string;
    charLength: number;
    tokenEstimate: number;
  }>;
}

const VALID_INGESTION_STATUSES = new Set([
  'ready',
  'ocr_required',
  'failed',
  'ocr_failed',
]);

export async function PUT(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const csrfError = assertSameOriginMutation(request);
  if (csrfError) return csrfError;

  const readiness = getBackendReadiness();
  if (!readiness.databaseConfigured || !readiness.authConfigured) {
    return NextResponse.json(
      {
        error: 'Backend database is not configured.',
        code: 'BACKEND_NOT_CONFIGURED',
        missingEnvVars: readiness.missingEnvVars,
      },
      { status: 503 },
    );
  }

  try {
    const session = await requireServerSession();
    await enforceRateLimit({
      request,
      scope: 'ingestion',
      userId: session.user.id,
    });

    const { id } = await context.params;
    const safeId = assertSafeEntityId(id, 'document ID');
    const body = (await readBoundedJsonBody<Record<string, unknown>>(
      request,
      MAX_INGESTION_BODY_BYTES,
    )) as IngestionPayload;

    if (!body || !body.status || !VALID_INGESTION_STATUSES.has(body.status)) {
      return NextResponse.json(
        {
          error:
            'Valid ingestion status ("ready", "ocr_required", "failed", or "ocr_failed") is required.',
          code: 'BAD_REQUEST',
        },
        { status: 400 },
      );
    }

    const limits = getOcrLimitsConfig();
    if (Array.isArray(body.pages) && body.pages.length > limits.maxPagesPerDocument) {
      return NextResponse.json(
        {
          error: `Document contains ${body.pages.length} pages, exceeding the limit of ${limits.maxPagesPerDocument}.`,
          code: 'PAGE_LIMIT_EXCEEDED',
        },
        { status: 400 },
      );
    }

    if (Array.isArray(body.chunks) && body.chunks.length > MAX_CHUNKS_PER_DOCUMENT) {
      return NextResponse.json(
        {
          error: `Document chunk count (${body.chunks.length}) exceeds maximum allowed (${MAX_CHUNKS_PER_DOCUMENT}).`,
          code: 'BAD_REQUEST',
        },
        { status: 400 },
      );
    }

    const pages = Array.isArray(body.pages)
      ? body.pages.map((p, idx) => {
          const source: DocumentPageExtractionSource =
            p.extractionSource === 'ocr' || p.extractionSource === 'empty'
              ? p.extractionSource
              : p.isEmpty
                ? 'empty'
                : 'native';
          const ocrStatus: PageOcrStatus =
            p.ocrStatus === 'pending' ||
            p.ocrStatus === 'processing' ||
            p.ocrStatus === 'completed' ||
            p.ocrStatus === 'failed'
              ? p.ocrStatus
              : source === 'empty' && body.requiresOcr
                ? 'pending'
                : 'not_required';
          const cleanContent = typeof p.content === 'string' ? stripNullBytes(p.content) : '';
          return {
            pageNumber: Number.isFinite(p.pageNumber) ? Math.max(1, Math.trunc(p.pageNumber)) : idx + 1,
            heading:
              typeof p.heading === 'string'
                ? stripNullBytes(p.heading).slice(0, 300)
                : `Page ${idx + 1}`,
            content: cleanContent,
            charCount: typeof p.charCount === 'number' ? p.charCount : cleanContent.length,
            isEmpty: Boolean(p.isEmpty),
            extractionSource: source,
            ocrStatus,
            ocrError: typeof p.ocrError === 'string' ? stripNullBytes(p.ocrError).slice(0, 600) : undefined,
            highlights: Array.isArray(p.highlights) ? p.highlights : undefined,
          };
        })
      : [];

    const pageCount = Math.max(0, Math.trunc(Number(body.pageCount) || pages.length));
    if (
      (body.status === 'ready' || body.status === 'ocr_required') &&
      pageCount > limits.maxPagesPerDocument
    ) {
      return NextResponse.json(
        {
          error: `Document has ${pageCount} pages, exceeding the configured limit of ${limits.maxPagesPerDocument} pages.`,
          code: 'PAGE_LIMIT_EXCEEDED',
        },
        { status: 400 },
      );
    }

    const chunks =
      body.status === 'ready' && Array.isArray(body.chunks)
        ? body.chunks.map((c, idx) => {
            const cleanChunkContent = typeof c.content === 'string' ? stripNullBytes(c.content) : '';
            const rawChunkId = typeof c.id === 'string' && c.id.trim() ? c.id.trim() : `chunk_${safeId}_${idx}`;
            return {
              id: assertSafeEntityId(rawChunkId, 'chunk ID'),
              pageNumber: Number.isFinite(c.pageNumber) ? Math.max(1, Math.trunc(c.pageNumber)) : 1,
              chunkIndex: Number.isFinite(c.chunkIndex) ? Math.max(0, Math.trunc(c.chunkIndex)) : idx,
              content: cleanChunkContent,
              charLength:
                typeof c.charLength === 'number'
                  ? Math.max(0, Math.trunc(c.charLength))
                  : cleanChunkContent.length,
              tokenEstimate:
                typeof c.tokenEstimate === 'number'
                  ? Math.max(1, Math.trunc(c.tokenEstimate))
                  : Math.max(1, Math.ceil(cleanChunkContent.length / 4)),
            };
          })
        : [];

    const ocrRequiredPages = Array.isArray(body.ocrRequiredPages)
      ? body.ocrRequiredPages.filter((n) => Number.isInteger(n) && n >= 1)
      : pages.filter((p) => p.ocrStatus === 'pending' || p.ocrStatus === 'failed').map((p) => p.pageNumber);

    const updated = await saveDocumentIngestionForUser({
      userId: session.user.id,
      documentId: safeId,
      status: body.status,
      pageCount,
      summary:
        typeof body.summary === 'string'
          ? stripNullBytes(body.summary).slice(0, 4_000)
          : body.status === 'failed' || body.status === 'ocr_failed'
            ? stripNullBytes(body.errorMessage ?? 'Document processing failed.').slice(0, 1_000)
            : '',
      processingStageLabel:
        typeof body.processingStageLabel === 'string'
          ? stripNullBytes(body.processingStageLabel).slice(0, 300)
          : undefined,
      hasExtractableText: Boolean(body.hasExtractableText),
      requiresOcr: Boolean(body.requiresOcr),
      ocrStatus: body.ocrStatus,
      ocrPagesTotal: body.ocrPagesTotal,
      ocrPagesCompleted: body.ocrPagesCompleted,
      ocrPagesFailed: body.ocrPagesFailed,
      ocrRequiredPages,
      extractedCharCount: Math.max(0, Math.trunc(Number(body.extractedCharCount) || 0)),
      errorCode: body.errorCode,
      errorMessage:
        typeof body.errorMessage === 'string'
          ? stripNullBytes(body.errorMessage).slice(0, 1_000)
          : undefined,
      pages,
      chunks,
    });

    if (!updated) {
      return NextResponse.json(
        { error: 'Document not found.', code: 'NOT_FOUND' },
        { status: 404 },
      );
    }

    // Only enqueue RAG embeddings once document is genuinely ready (never prematurely during ocr_required)
    if (body.status === 'ready' && chunks.length > 0) {
      enqueueDocumentEmbedding({
        userId: session.user.id,
        workspaceId: updated.workspaceId,
        documentId: updated.id,
      });
    }

    return NextResponse.json({ document: updated });
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to save document extraction results.');
  }
}
