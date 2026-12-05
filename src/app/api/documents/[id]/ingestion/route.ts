import { NextResponse } from 'next/server';
import { getBackendReadiness } from '@/lib/config/env';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { requireServerSession } from '@/lib/auth/session';
import { enqueueDocumentEmbedding } from '@/lib/embeddings/pipeline';
import { saveDocumentIngestionForUser } from '@/lib/repositories/postgresRepository';
import type { DocumentPageSection, PdfErrorCode } from '@/types';

export const dynamic = 'force-dynamic';

interface IngestionPayload {
  status?: 'ready' | 'failed';
  pageCount?: number;
  summary?: string;
  processingStageLabel?: string;
  hasExtractableText?: boolean;
  requiresOcr?: boolean;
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

    if (!body || (body.status !== 'ready' && body.status !== 'failed')) {
      return NextResponse.json(
        { error: 'Valid ingestion status ("ready" or "failed") is required.', code: 'BAD_REQUEST' },
        { status: 400 },
      );
    }

    const pages = Array.isArray(body.pages)
      ? body.pages.map((p, idx) => ({
          pageNumber: Number.isFinite(p.pageNumber) ? Math.max(1, Math.trunc(p.pageNumber)) : idx + 1,
          heading: typeof p.heading === 'string' ? p.heading.slice(0, 300) : `Page ${idx + 1}`,
          content: typeof p.content === 'string' ? p.content : '',
          charCount: typeof p.charCount === 'number' ? p.charCount : (p.content ?? '').length,
          isEmpty: Boolean(p.isEmpty),
          highlights: Array.isArray(p.highlights) ? p.highlights : undefined,
        }))
      : [];

    const chunks = Array.isArray(body.chunks)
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

    const updated = await saveDocumentIngestionForUser({
      userId: session.user.id,
      documentId: id,
      status: body.status,
      pageCount: Math.max(0, Math.trunc(Number(body.pageCount) || pages.length)),
      summary:
        typeof body.summary === 'string'
          ? body.summary
          : body.status === 'failed'
            ? body.errorMessage ?? 'PDF processing failed.'
            : '',
      processingStageLabel:
        typeof body.processingStageLabel === 'string' ? body.processingStageLabel : undefined,
      hasExtractableText: Boolean(body.hasExtractableText),
      requiresOcr: Boolean(body.requiresOcr),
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
