import { NextResponse } from 'next/server';
import { getBackendReadiness } from '@/lib/config/env';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { requireServerSession } from '@/lib/auth/session';
import {
  deleteDocumentCascadeForUser,
  getUserDocumentById,
} from '@/lib/repositories/postgresRepository';
import { assertSafeEntityId } from '@/lib/security/http';
import { getObjectStorage } from '@/lib/storage';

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
    const found = await getUserDocumentById(session.user.id, safeId);

    if (!found) {
      return NextResponse.json(
        { error: 'Document not found.', code: 'NOT_FOUND' },
        { status: 404 },
      );
    }

    return NextResponse.json({ document: found.document });
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to fetch document.');
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const csrfError = assertSameOriginMutation(request);
  if (csrfError) return csrfError;

  const readiness = getBackendReadiness();
  if (!readiness.backendConfigured) {
    return NextResponse.json(
      {
        error: 'Backend services are not configured.',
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
    const deleted = await deleteDocumentCascadeForUser(session.user.id, safeId);

    if (!deleted.deleted) {
      return NextResponse.json(
        { error: 'Document not found.', code: 'NOT_FOUND' },
        { status: 404 },
      );
    }

    if (deleted.storageKey) {
      const storage = getObjectStorage();
      await storage.deleteObject(deleted.storageKey);
    }

    return NextResponse.json({ deleted: true, id: safeId });
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to delete document.');
  }
}
