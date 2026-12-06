import { NextResponse } from 'next/server';
import { getBackendReadiness } from '@/lib/config/env';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { ensureUserWorkspace, requireServerSession } from '@/lib/auth/session';
import {
  cancelDocumentEmbeddingForUser,
  embedDocumentForUser,
} from '@/lib/embeddings/pipeline';
import { getUserDocumentById } from '@/lib/repositories/postgresRepository';
import { assertSafeEntityId } from '@/lib/security/http';
import { enforceRateLimit } from '@/lib/security/rateLimiter';

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const csrfError = assertSameOriginMutation(request);
  if (csrfError) return csrfError;

  const readiness = getBackendReadiness();
  if (!readiness.databaseConfigured || !readiness.authConfigured) {
    return NextResponse.json(
      {
        error: 'Backend database and authentication are not configured.',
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
      scope: 'embedding',
      userId: session.user.id,
    });

    const workspace = await ensureUserWorkspace({
      userId: session.user.id,
      userName: session.user.name,
      avatarUrl: session.user.image,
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

    const result = await embedDocumentForUser({
      userId: session.user.id,
      workspaceId: found.document.workspaceId || workspace.id,
      documentId: safeId,
    });

    return NextResponse.json({ result });
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to generate document embeddings.');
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
        error: 'Backend database and authentication are not configured.',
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

    const cancelled = await cancelDocumentEmbeddingForUser({
      userId: session.user.id,
      documentId: safeId,
    });

    return NextResponse.json({ cancelled });
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to cancel document embedding job.');
  }
}
