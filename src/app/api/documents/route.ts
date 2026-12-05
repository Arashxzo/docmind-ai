import { NextResponse } from 'next/server';
import { getBackendReadiness } from '@/lib/config/env';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { requireServerSession } from '@/lib/auth/session';
import {
  clearAllDocumentsForUser,
  listDocumentsByUser,
} from '@/lib/repositories/postgresRepository';
import { getObjectStorage } from '@/lib/storage';

export const dynamic = 'force-dynamic';

function missingBackendResponse() {
  const readiness = getBackendReadiness();
  return NextResponse.json(
    {
      error:
        'Backend persistence is not configured. Configure PostgreSQL and Better Auth environment variables first.',
      code: 'BACKEND_NOT_CONFIGURED',
      missingEnvVars: readiness.missingEnvVars,
    },
    { status: 503 },
  );
}

export async function GET(): Promise<NextResponse> {
  const readiness = getBackendReadiness();
  if (!readiness.databaseConfigured || !readiness.authConfigured) {
    return missingBackendResponse();
  }

  try {
    const session = await requireServerSession();
    const docs = await listDocumentsByUser(session.user.id);
    return NextResponse.json({ documents: docs });
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to load user documents.');
  }
}

export async function DELETE(request: Request): Promise<NextResponse> {
  const csrfError = assertSameOriginMutation(request);
  if (csrfError) return csrfError;

  const readiness = getBackendReadiness();
  if (!readiness.backendConfigured) {
    return missingBackendResponse();
  }

  try {
    const session = await requireServerSession();
    const storageKeys = await clearAllDocumentsForUser(session.user.id);

    if (storageKeys.length > 0) {
      const storage = getObjectStorage();
      await Promise.allSettled(storageKeys.map((key) => storage.deleteObject(key)));
    }

    return NextResponse.json({ deletedCount: storageKeys.length });
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to clear user documents.');
  }
}
