import { NextResponse } from 'next/server';
import { getBackendReadiness } from '@/lib/config/env';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { ensureUserWorkspace, requireServerSession } from '@/lib/auth/session';
import { DEFAULT_MAX_PDF_SIZE_BYTES, validatePdfFileMetadata } from '@/lib/pdf/validation';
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
    const workspace = await ensureUserWorkspace({
      userId: session.user.id,
      userName: session.user.name,
      avatarUrl: session.user.image,
    });

    const body = (await request.json().catch(() => null)) as {
      fileName?: string;
      contentType?: string;
      fileSizeBytes?: number;
      documentId?: string;
    } | null;

    if (!body || typeof body.fileName !== 'string' || typeof body.fileSizeBytes !== 'number') {
      return NextResponse.json(
        { error: 'fileName and fileSizeBytes are required.', code: 'BAD_REQUEST' },
        { status: 400 },
      );
    }

    const validation = validatePdfFileMetadata(
      {
        name: body.fileName,
        type: body.contentType ?? 'application/pdf',
        size: body.fileSizeBytes,
      },
      DEFAULT_MAX_PDF_SIZE_BYTES,
    );

    if (!validation.valid) {
      return NextResponse.json(
        { error: validation.reason ?? 'Invalid PDF metadata.', code: validation.code },
        { status: 400 },
      );
    }

    const documentId =
      typeof body.documentId === 'string' && /^[a-zA-Z0-9_-]{8,80}$/.test(body.documentId.trim())
        ? body.documentId.trim()
        : `doc_${crypto.randomUUID()}`;

    const key = buildDocumentObjectKey({
      userId: session.user.id,
      workspaceId: workspace.id,
      documentId,
      fileName: body.fileName,
    });

    const storage = getObjectStorage();
    const presigned = await storage.getPresignedUploadUrl({
      key,
      contentType: 'application/pdf',
      expiresInSeconds: 300,
    });

    return NextResponse.json({
      documentId,
      workspaceId: workspace.id,
      uploadUrl: presigned.url,
      expiresInSeconds: presigned.expiresInSeconds,
      bucket: presigned.bucket,
      storageKey: presigned.key,
    });
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to generate presigned upload URL.');
  }
}
