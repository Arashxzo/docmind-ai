import { NextResponse } from 'next/server';
import { getBackendReadiness, getOcrLimitsConfig } from '@/lib/config/env';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { ensureUserWorkspace, requireServerSession } from '@/lib/auth/session';
import { validateSupportedDocumentMetadata } from '@/lib/pdf/validation';
import {
  assertSafeEntityId,
  readBoundedJsonBody,
  stripNullBytes,
} from '@/lib/security/http';
import { enforceRateLimit } from '@/lib/security/rateLimiter';
import { buildDocumentObjectKey, getObjectStorage } from '@/lib/storage';

export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<NextResponse> {
  const csrfError = assertSameOriginMutation(request);
  if (csrfError) return csrfError;

  const readiness = getBackendReadiness();
  if (!readiness.backendConfigured) {
    return NextResponse.json(
      {
        error:
          'Object storage backend is not configured. Set S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY.',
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
      scope: 'upload',
      userId: session.user.id,
    });

    const workspace = await ensureUserWorkspace({
      userId: session.user.id,
      userName: session.user.name,
      avatarUrl: session.user.image,
    });

    const body = await readBoundedJsonBody<{
      fileName?: unknown;
      contentType?: unknown;
      fileSizeBytes?: unknown;
      documentId?: unknown;
    }>(request, 32 * 1024);

    if (typeof body.fileName !== 'string' || typeof body.fileSizeBytes !== 'number') {
      return NextResponse.json(
        { error: 'fileName and fileSizeBytes are required.', code: 'BAD_REQUEST' },
        { status: 400 },
      );
    }

    const cleanFileName = stripNullBytes(body.fileName).slice(0, 240);
    const limits = getOcrLimitsConfig();
    const validation = validateSupportedDocumentMetadata(
      {
        name: cleanFileName,
        type: typeof body.contentType === 'string' ? body.contentType : 'application/pdf',
        size: body.fileSizeBytes,
      },
      limits.maxFileSizeBytes,
    );

    if (!validation.valid) {
      return NextResponse.json(
        { error: validation.reason ?? 'Invalid document metadata.', code: validation.code },
        { status: validation.code === 'FILE_TOO_LARGE' ? 413 : 400 },
      );
    }

    const mimeType = validation.detectedMimeType ?? 'application/pdf';
    const documentId =
      typeof body.documentId === 'string' && body.documentId.trim().length > 0
        ? assertSafeEntityId(body.documentId.trim(), 'document ID')
        : `doc_${crypto.randomUUID()}`;

    const key = buildDocumentObjectKey({
      userId: session.user.id,
      workspaceId: workspace.id,
      documentId,
      fileName: cleanFileName,
      mimeType,
    });

    const storage = getObjectStorage();
    const presigned = await storage.getPresignedUploadUrl({
      key,
      contentType: mimeType,
      expiresInSeconds: 300,
    });

    return NextResponse.json(
      {
        documentId,
        workspaceId: workspace.id,
        uploadUrl: presigned.url,
        expiresInSeconds: presigned.expiresInSeconds,
        bucket: presigned.bucket,
        storageKey: presigned.key,
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to generate presigned upload URL.');
  }
}
