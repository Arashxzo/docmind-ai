import { NextResponse } from 'next/server';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { requireServerSession } from '@/lib/auth/session';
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
import {
  assertSafeEntityId,
  BadRequestError,
  PayloadTooLargeError,
  readBoundedJsonBody,
  stripNullBytes,
} from '@/lib/security/http';
import { enforceRateLimit } from '@/lib/security/rateLimiter';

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
    const safeId = assertSafeEntityId(id, 'document ID');
    const repo = new PostgresOcrPipelineRepository();
    const plan = await repo.getDocumentOcrPlan({
      userId: session.user.id,
      documentId: safeId,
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
    await enforceRateLimit({
      request,
      scope: 'ocr',
      userId: session.user.id,
    });

    const { id } = await context.params;
    const safeId = assertSafeEntityId(id, 'document ID');
    const found = await getUserDocumentById(session.user.id, safeId);
    if (!found) {
      return NextResponse.json(
        { error: 'Document not found.', code: 'NOT_FOUND' },
        { status: 404 },
      );
    }

    const contentType = request.headers.get('content-type') || '';
    const limits = getOcrLimitsConfig();

    if (contentType.includes('multipart/form-data')) {
      const contentLengthHeader = request.headers.get('content-length');
      if (contentLengthHeader) {
        const declaredLength = Number.parseInt(contentLengthHeader, 10);
        if (Number.isFinite(declaredLength) && declaredLength > limits.maxFileSizeBytes + 128 * 1024) {
          throw new PayloadTooLargeError(limits.maxFileSizeBytes);
        }
      }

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

      if (fileEntry.size <= 0 || fileEntry.size > limits.maxFileSizeBytes) {
        return NextResponse.json(
          {
            error: `Rendered page image size must be between 1 byte and ${Math.round(limits.maxFileSizeBytes / (1024 * 1024))} MB.`,
            code: 'INVALID_SIZE',
          },
          { status: fileEntry.size > limits.maxFileSizeBytes ? 413 : 400 },
        );
      }

      const pageNumber = Number.parseInt(String(pageNumberRaw ?? ''), 10);
      if (!Number.isInteger(pageNumber) || pageNumber < 1) {
        return NextResponse.json(
          { error: 'Valid positive integer "pageNumber" is required.', code: 'BAD_REQUEST' },
          { status: 400 },
        );
      }

      const buffer = await fileEntry.arrayBuffer();
      if (buffer.byteLength > limits.maxFileSizeBytes) {
        throw new PayloadTooLargeError(limits.maxFileSizeBytes);
      }
      const bytes = new Uint8Array(buffer);
      const result = await processSingleOcrPageSubmission({
        userId: session.user.id,
        documentId: safeId,
        pageNumber,
        imageBytes: bytes,
        fileName: stripNullBytes(fileEntry.name || `page-${pageNumber}.png`).slice(0, 200),
        languageHint:
          typeof languageHintRaw === 'string' && stripNullBytes(languageHintRaw).trim()
            ? stripNullBytes(languageHintRaw).trim().slice(0, 32)
            : undefined,
        retryFailedOnly: retryFailedOnlyRaw === 'true',
        finalizeIfComplete: finalizeIfCompleteRaw !== 'false',
      });

      const refreshed = await getUserDocumentById(session.user.id, safeId);
      return NextResponse.json({
        result,
        document: refreshed?.document ?? null,
      });
    }

    let body: {
      mode?: 'auto' | 'finalize';
      retryFailedOnly?: boolean;
      languageHint?: string;
      cancelled?: boolean;
    } = {};
    try {
      body = await readBoundedJsonBody(request, 32 * 1024);
    } catch (err) {
      if (!(err instanceof BadRequestError && err.message === 'Request body must not be empty.')) {
        throw err;
      }
    }

    if (body?.mode === 'finalize') {
      const result = await finalizeOcrDocumentForUser({
        userId: session.user.id,
        documentId: safeId,
        cancelled: Boolean(body.cancelled),
      });
      const refreshed = await getUserDocumentById(session.user.id, safeId);
      return NextResponse.json({
        result,
        document: refreshed?.document ?? null,
      });
    }

    const result = await runDocumentOcrJob({
      userId: session.user.id,
      workspaceId: found.document.workspaceId,
      documentId: safeId,
      retryFailedOnly: Boolean(body?.retryFailedOnly),
      languageHint:
        typeof body?.languageHint === 'string' && stripNullBytes(body.languageHint).trim()
          ? stripNullBytes(body.languageHint).trim().slice(0, 32)
          : undefined,
    });

    const refreshed = await getUserDocumentById(session.user.id, safeId);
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
    const safeId = assertSafeEntityId(id, 'document ID');
    const found = await getUserDocumentById(session.user.id, safeId);

    if (!found) {
      return NextResponse.json(
        { error: 'Document not found.', code: 'NOT_FOUND' },
        { status: 404 },
      );
    }

    const cancelled = await cancelDocumentOcrForUser({
      userId: session.user.id,
      documentId: safeId,
    });

    await finalizeOcrDocumentForUser({
      userId: session.user.id,
      documentId: safeId,
      cancelled: true,
    }).catch(() => undefined);

    const refreshed = await getUserDocumentById(session.user.id, safeId);
    return NextResponse.json({
      cancelled,
      document: refreshed?.document ?? null,
    });
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to cancel OCR job.');
  }
}
