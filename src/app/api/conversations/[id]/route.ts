import { NextResponse } from 'next/server';
import { getBackendReadiness } from '@/lib/config/env';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { requireServerSession } from '@/lib/auth/session';
import {
  deleteConversationForUser,
  updateConversationForUser,
} from '@/lib/repositories/postgresRepository';
import {
  assertSafeEntityId,
  readBoundedJsonBody,
  stripNullBytes,
} from '@/lib/security/http';

export const dynamic = 'force-dynamic';

const MAX_DOCUMENT_IDS_PER_REQUEST = 50;

export async function PATCH(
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
    const safeId = assertSafeEntityId(id, 'conversation ID');
    const body = await readBoundedJsonBody<{
      documentIds?: unknown;
      title?: unknown;
    }>(request, 64 * 1024);

    const updated = await updateConversationForUser(session.user.id, safeId, {
      documentIds: Array.isArray(body.documentIds)
        ? body.documentIds
            .filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
            .slice(0, MAX_DOCUMENT_IDS_PER_REQUEST)
            .map((d) => assertSafeEntityId(d, 'document ID'))
        : undefined,
      title:
        typeof body.title === 'string'
          ? stripNullBytes(body.title).slice(0, 200)
          : undefined,
    });

    if (!updated) {
      return NextResponse.json(
        { error: 'Conversation not found.', code: 'NOT_FOUND' },
        { status: 404 },
      );
    }

    return NextResponse.json({ updated: true });
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to update conversation.');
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
    const safeId = assertSafeEntityId(id, 'conversation ID');
    const deleted = await deleteConversationForUser(session.user.id, safeId);

    if (!deleted) {
      return NextResponse.json(
        { error: 'Conversation not found.', code: 'NOT_FOUND' },
        { status: 404 },
      );
    }

    return NextResponse.json({ deleted: true, id: safeId });
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to delete conversation.');
  }
}
