import { NextResponse } from 'next/server';
import { getBackendReadiness } from '@/lib/config/env';
import { toSafeApiErrorResponse } from '@/lib/auth/security';
import { requireServerSession } from '@/lib/auth/session';
import { getDocumentChunksForUser } from '@/lib/repositories/postgresRepository';
import { assertSafeEntityId } from '@/lib/security/http';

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
    const chunks = await getDocumentChunksForUser(session.user.id, safeId);

    if (chunks === null) {
      return NextResponse.json(
        { error: 'Document not found.', code: 'NOT_FOUND' },
        { status: 404 },
      );
    }

    return NextResponse.json({ chunks });
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to fetch document chunks.');
  }
}
