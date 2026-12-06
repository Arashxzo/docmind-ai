import { NextResponse } from 'next/server';
import { getBackendReadiness } from '@/lib/config/env';
import { toSafeApiErrorResponse } from '@/lib/auth/security';
import { requireServerSession } from '@/lib/auth/session';
import { getUserDocumentById } from '@/lib/repositories/postgresRepository';
import { assertSafeEntityId, stripNullBytes } from '@/lib/security/http';
import { getObjectStorage, ObjectStorageError } from '@/lib/storage';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const readiness = getBackendReadiness();
  if (!readiness.backendConfigured) {
    return NextResponse.json(
      {
        error: 'Object storage backend is not configured.',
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

    const storage = getObjectStorage();
    const url = new URL(request.url);
    const mode = url.searchParams.get('mode');
    const asAttachment =
      url.searchParams.get('download') === '1' ||
      url.searchParams.get('download') === 'true';

    if (mode === 'presigned') {
      const presigned = await storage.getPresignedDownloadUrl({
        key: found.document.storageKey,
        fileName: found.document.fileName,
        contentType: found.document.mimeType || 'application/pdf',
        disposition: asAttachment ? 'attachment' : 'inline',
        expiresInSeconds: 180,
      });
      return NextResponse.json(presigned, {
        headers: { 'Cache-Control': 'private, no-store' },
      });
    }

    const bytes = await storage.getObjectBuffer(found.document.storageKey);
    const safeName = stripNullBytes(found.document.fileName).replace(/["\r\n]/g, '').slice(0, 200) || 'document';
    const disposition = asAttachment ? 'attachment' : 'inline';

    return new NextResponse(Buffer.from(bytes), {
      status: 200,
      headers: {
        'Content-Type': found.document.mimeType || 'application/pdf',
        'Content-Length': String(bytes.byteLength),
        'Content-Disposition': `${disposition}; filename="${safeName}"`,
        'Cache-Control': 'private, no-store',
        'Content-Security-Policy': 'sandbox',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    if (err instanceof ObjectStorageError && err.code === 'NOT_FOUND') {
      return NextResponse.json(
        { error: 'Stored document binary could not be found in object storage.', code: 'NOT_FOUND' },
        { status: 404 },
      );
    }
    return toSafeApiErrorResponse(err, 'Failed to serve document binary.');
  }
}
