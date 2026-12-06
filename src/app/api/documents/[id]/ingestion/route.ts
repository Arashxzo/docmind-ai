import { NextResponse } from 'next/server';
import { getBackendReadiness, getOcrLimitsConfig } from '@/lib/config/env';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { requireServerSession } from '@/lib/auth/session';
import { enqueueDocumentEmbedding } from '@/lib/embeddings/pipeline';
import { saveDocumentIngestionForUser } from '@/lib/repositories/postgresRepository';
import type {
  DocumentOcrStatus,
  DocumentPageExtractionSource,
  DocumentPageSection,
  PageOcrStatus,
  PdfErrorCode,
} from '@/types';

export const dynamic = 'force-dynamic';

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
    const { id } = await context.params;
    const body = (await request.json().catch(() => null)) as IngestionPayload | null;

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
          return {
            pageNumber: Number.isFinite(p.pageNumber) ? Math.max(1, Math.trunc(p.pageNumber)) : idx + 1,
            heading: typeof p.heading === 'string' ? p.heading.slice(0, 300) : `Page ${idx + 1}`,
            content: typeof p.content === 'string' ? p.content : '',
            charCount: typeof p.charCount === 'number' ? p.charCount : (p.content ?? '').length,
            isEmpty: Boolean(p.isEmpty),
            extractionSource: source,
            ocrStatus,
            ocrError: typeof p.ocrError === 'string' ? p.ocrError : undefined,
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
        ? body.chunks.map((c, idx) => ({
            id: typeof c.id === 'string' && c.id.trim() ? c.id.trim() : `chunk_${id}_${idx}`,
            pageNumber: Number.isFinite(c.pageNumber) ? Math.max(1, Math.trunc(c.pageNumber)) : 1,
            chunkIndex: Number.isFinite(c.chunkIndex) ? Math.max(0, Math.trunc(c.chunkIndex)) : idx,
            content: typeof c.content === 'string' ? c.content : '',
            charLength:
              typeof c.charLength === 'number'
                ? Math.max(0, Math.trunc(c.charLength))
                : (c.content ?? '').length,
            tokenEstimate:
              typeof c.tokenEstimate === 'number'
                ? Math.max(1, Math.trunc(c.tokenEstimate))
                : Math.max(1, Math.ceil((c.content ?? '').length / 4)),
          }))
        : [];

    const ocrRequiredPages = Array.isArray(body.ocrRequiredPages)
      ? body.ocrRequiredPages.filter((n) => Number.isInteger(n) && n >= 1)
      : pages.filter((p) => p.ocrStatus === 'pending' || p.ocrStatus === 'failed').map((p) => p.pageNumber);

    const updated = await saveDocumentIngestionForUser({
      userId: session.user.id,
      documentId: id,
      status: body.status,
      pageCount,
      summary:
        typeof body.summary === 'string'
          ? body.summary
          : body.status === 'failed' || body.status === 'ocr_failed'
            ? body.errorMessage ?? 'Document processing failed.'
            : '',
      processingStageLabel:
        typeof body.processingStageLabel === 'string' ? body.processingStageLabel : undefined,
      hasExtractableText: Boolean(body.hasExtractableText),
      requiresOcr: Boolean(body.requiresOcr),
      ocrStatus: body.ocrStatus,
      ocrPagesTotal: body.ocrPagesTotal,
      ocrPagesCompleted: body.ocrPagesCompleted,
      ocrPagesFailed: body.ocrPagesFailed,
      ocrRequiredPages,
      extractedCharCount: Math.max(0, Math.trunc(Number(body.extractedCharCount) || 0)),
      errorCode: body.errorCode,
      errorMessage: typeof body.errorMessage === 'string' ? body.errorMessage : undefined,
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
