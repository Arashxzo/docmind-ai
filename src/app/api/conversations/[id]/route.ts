import { NextResponse } from 'next/server';
import { getBackendReadiness } from '@/lib/config/env';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { requireServerSession } from '@/lib/auth/session';
import {
  deleteConversationForUser,
  updateConversationForUser,
} from '@/lib/repositories/postgresRepository';

export const dynamic = 'force-dynamic';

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
    const body = (await request.json().catch(() => null)) as {
      documentIds?: string[];
      title?: string;
    } | null;

    if (!body) {
      return NextResponse.json({ error: 'Invalid request body.', code: 'BAD_REQUEST' }, { status: 400 });
    }

    const updated = await updateConversationForUser(session.user.id, id, {
      documentIds: Array.isArray(body.documentIds)
        ? body.documentIds.filter((d): d is string => typeof d === 'string')
        : undefined,
      title: typeof body.title === 'string' ? body.title.slice(0, 200) : undefined,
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
    const deleted = await deleteConversationForUser(session.user.id, id);

    if (!deleted) {
      return NextResponse.json(
        { error: 'Conversation not found.', code: 'NOT_FOUND' },
        { status: 404 },
      );
    }

    return NextResponse.json({ deleted: true, id });
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to delete conversation.');
  }
}
