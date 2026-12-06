import { NextResponse } from 'next/server';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { requireServerSession } from '@/lib/auth/session';
import { checkUserRateLimit } from '@/lib/chat/rateLimit';
import { getBackendReadiness, getOcrLimitsConfig } from '@/lib/config/env';
import { resolveEffectiveOcrConfig } from '@/lib/ocr/configResolver';
import {
  cancelDocumentOcrForUser,
  canProviderProcessPdfDirectly,
  finalizeOcrDocumentForUser,
  getActiveOcrJobIds,
  processSingleOcrPageSubmission,
  runDocumentOcrJob,
} from '@/lib/ocr/pipeline';
import { getOcrProviderRegistry } from '@/lib/ocr/registry';
import { PostgresOcrPipelineRepository } from '@/lib/ocr/repository';
import { getUserDocumentById } from '@/lib/repositories/postgresRepository';

export const dynamic = 'force-dynamic';

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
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
    const repo = new PostgresOcrPipelineRepository();
    const plan = await repo.getDocumentOcrPlan({
      userId: session.user.id,
      documentId: id,
      activeJobIds: getActiveOcrJobIds(),
    });

    if (!plan) {
      return NextResponse.json(
        { error: 'Document not found.', code: 'NOT_FOUND' },
        { status: 404 },
      );
    }

    let ocrConfigured = false;
    let providerId: string | null = null;
    let supportsPdfDirect = false;

    try {
      const resolved = await resolveEffectiveOcrConfig(
        session.user.id,
        plan.document.workspaceId,
      );
      ocrConfigured = true;
      providerId = resolved.config.providerId;
      const adapter = getOcrProviderRegistry().get(resolved.config.providerId);
      supportsPdfDirect = canProviderProcessPdfDirectly(resolved.config, adapter);
    } catch {
      ocrConfigured = false;
    }

    return NextResponse.json(
      {
        documentId: plan.document.id,
        mimeType: plan.document.mimeType,
        documentStatus: plan.document.status,
        ocrStatus: plan.document.ocrStatus,
        ocrConfigured,
        providerId,
        supportsPdfDirect,
        targetPageNumbers: plan.targetPageNumbers,
        completedPageNumbers: plan.completedPageNumbers,
        failedPageNumbers: plan.failedPageNumbers,
        pendingPageNumbers: plan.pendingPageNumbers,
        nativePageNumbers: plan.nativePageNumbers,
        job: plan.job,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to load document OCR status.');
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const csrfError = assertSameOriginMutation(request);
  if (csrfError) return csrfError;

  const readiness = getBackendReadiness();
  if (!readiness.backendConfigured) {
    return NextResponse.json(
      {
        error: 'Document OCR backend requires PostgreSQL, Auth, and Object Storage.',
        code: 'BACKEND_NOT_CONFIGURED',
        missingEnvVars: readiness.missingEnvVars,
      },
      { status: 503 },
    );
  }

  try {
    const session = await requireServerSession();
    const rate = checkUserRateLimit({
      key: `ocr_run:${session.user.id}`,
      limit: 120,
      windowMs: 60_000,
    });
    if (!rate.allowed) {
      return NextResponse.json(
        {
          error: `OCR rate limit reached. Try again in ${rate.retryAfterSeconds}s.`,
          code: 'RATE_LIMITED',
        },
        {
          status: 429,
          headers: { 'Retry-After': String(rate.retryAfterSeconds) },
        },
      );
    }

    const { id } = await context.params;
    const found = await getUserDocumentById(session.user.id, id);
    if (!found) {
      return NextResponse.json(
        { error: 'Document not found.', code: 'NOT_FOUND' },
        { status: 404 },
      );
    }

    const contentType = request.headers.get('content-type') || '';

    if (contentType.includes('multipart/form-data')) {
      const formData = await request.formData();
      const fileEntry = formData.get('file');
      const pageNumberRaw = formData.get('pageNumber');
      const languageHintRaw = formData.get('languageHint');
      const retryFailedOnlyRaw = formData.get('retryFailedOnly');
      const finalizeIfCompleteRaw = formData.get('finalizeIfComplete');

      if (!(fileEntry instanceof File)) {
        return NextResponse.json(
          { error: 'Rendered page image file ("file") is required.', code: 'BAD_REQUEST' },
          { status: 400 },
        );
      }

      const limits = getOcrLimitsConfig();
      if (fileEntry.size <= 0 || fileEntry.size > limits.maxFileSizeBytes) {
        return NextResponse.json(
          {
            error: `Rendered page image size must be between 1 byte and ${Math.round(limits.maxFileSizeBytes / (1024 * 1024))} MB.`,
            code: 'INVALID_SIZE',
          },
          { status: 400 },
        );
      }

      const pageNumber = Number.parseInt(String(pageNumberRaw ?? ''), 10);
      if (!Number.isInteger(pageNumber) || pageNumber < 1) {
        return NextResponse.json(
          { error: 'Valid positive integer "pageNumber" is required.', code: 'BAD_REQUEST' },
          { status: 400 },
        );
      }

      const bytes = new Uint8Array(await fileEntry.arrayBuffer());
      const result = await processSingleOcrPageSubmission({
        userId: session.user.id,
        documentId: id,
        pageNumber,
        imageBytes: bytes,
        fileName: fileEntry.name || `page-${pageNumber}.png`,
        languageHint:
          typeof languageHintRaw === 'string' && languageHintRaw.trim()
            ? languageHintRaw.trim()
            : undefined,
        retryFailedOnly: retryFailedOnlyRaw === 'true',
        finalizeIfComplete: finalizeIfCompleteRaw !== 'false',
      });

      const refreshed = await getUserDocumentById(session.user.id, id);
      return NextResponse.json({
        result,
        document: refreshed?.document ?? null,
      });
    }

    const body = (await request.json().catch(() => ({}))) as {
      mode?: 'auto' | 'finalize';
      retryFailedOnly?: boolean;
      languageHint?: string;
      cancelled?: boolean;
    };

    if (body?.mode === 'finalize') {
      const result = await finalizeOcrDocumentForUser({
        userId: session.user.id,
        documentId: id,
        cancelled: Boolean(body.cancelled),
      });
      const refreshed = await getUserDocumentById(session.user.id, id);
      return NextResponse.json({
        result,
        document: refreshed?.document ?? null,
      });
    }

    const result = await runDocumentOcrJob({
      userId: session.user.id,
      workspaceId: found.document.workspaceId,
      documentId: id,
      retryFailedOnly: Boolean(body?.retryFailedOnly),
      languageHint:
        typeof body?.languageHint === 'string' && body.languageHint.trim()
          ? body.languageHint.trim()
          : undefined,
    });

    const refreshed = await getUserDocumentById(session.user.id, id);
    return NextResponse.json({
      result,
      document: refreshed?.document ?? null,
    });
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to process document OCR.');
  }
}

export async function DELETE(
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
    const found = await getUserDocumentById(session.user.id, id);

    if (!found) {
      return NextResponse.json(
        { error: 'Document not found.', code: 'NOT_FOUND' },
        { status: 404 },
      );
    }

    const cancelled = await cancelDocumentOcrForUser({
      userId: session.user.id,
      documentId: id,
    });

    await finalizeOcrDocumentForUser({
      userId: session.user.id,
      documentId: id,
      cancelled: true,
    }).catch(() => undefined);

    const refreshed = await getUserDocumentById(session.user.id, id);
    return NextResponse.json({
      cancelled,
      document: refreshed?.document ?? null,
    });
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to cancel OCR job.');
  }
}
