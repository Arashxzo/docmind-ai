import { NextResponse } from 'next/server';
import { getBackendReadiness } from '@/lib/config/env';
import { toSafeApiErrorResponse } from '@/lib/auth/security';
import { requireServerSession } from '@/lib/auth/session';
import { getUserDocumentById } from '@/lib/repositories/postgresRepository';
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
    const found = await getUserDocumentById(session.user.id, id);

    if (!found) {
      return NextResponse.json(
        { error: 'Document not found.', code: 'NOT_FOUND' },
        { status: 404 },
      );
    }

    const storage = getObjectStorage();
    const url = new URL(request.url);
    const mode = url.searchParams.get('mode');

    if (mode === 'presigned') {
      const presigned = await storage.getPresignedDownloadUrl({
        key: found.document.storageKey,
        fileName: found.document.fileName,
        expiresInSeconds: 180,
      });
      return NextResponse.json(presigned, {
        headers: { 'Cache-Control': 'private, no-store' },
      });
    }

    const bytes = await storage.getObjectBuffer(found.document.storageKey);
    const safeName = found.document.fileName.replace(/["\r\n]/g, '');

    return new NextResponse(Buffer.from(bytes), {
      status: 200,
      headers: {
        'Content-Type': found.document.mimeType || 'application/pdf',
        'Content-Length': String(bytes.byteLength),
        'Content-Disposition': `inline; filename="${safeName}"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    if (err instanceof ObjectStorageError && err.code === 'NOT_FOUND') {
      return NextResponse.json(
        { error: 'Stored PDF binary could not be found in object storage.', code: 'NOT_FOUND' },
        { status: 404 },
      );
    }
    return toSafeApiErrorResponse(err, 'Failed to serve document binary.');
  }
}
