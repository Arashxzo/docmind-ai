import { NextResponse } from 'next/server';
import { getBackendReadiness } from '@/lib/config/env';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { ensureUserWorkspace, requireServerSession } from '@/lib/auth/session';
import {
  createConversationForUser,
  listConversationsByUser,
} from '@/lib/repositories/postgresRepository';
import {
  assertSafeEntityId,
  BadRequestError,
  readBoundedJsonBody,
  stripNullBytes,
} from '@/lib/security/http';

export const dynamic = 'force-dynamic';

const MAX_DOCUMENT_IDS_PER_REQUEST = 50;

export async function GET(): Promise<NextResponse> {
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
    const list = await listConversationsByUser(session.user.id);
    return NextResponse.json({ conversations: list });
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to load conversations.');
  }
}

export async function POST(request: Request): Promise<NextResponse> {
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
    const workspace = await ensureUserWorkspace({
      userId: session.user.id,
      userName: session.user.name,
      avatarUrl: session.user.image,
    });

    let body: {
      id?: unknown;
      title?: unknown;
      documentIds?: unknown;
    } = {};
    try {
      body = await readBoundedJsonBody(request, 64 * 1024);
    } catch (err) {
      if (!(err instanceof BadRequestError && err.message === 'Request body must not be empty.')) {
        throw err;
      }
    }

    const convId =
      typeof body.id === 'string' && body.id.trim().length > 0
        ? assertSafeEntityId(body.id.trim(), 'conversation ID')
        : `conv_${crypto.randomUUID()}`;

    const rawTitle = typeof body.title === 'string' ? stripNullBytes(body.title).trim() : '';
    const title = rawTitle ? rawTitle.slice(0, 200) : 'New Document Analysis';

    const documentIds = Array.isArray(body.documentIds)
      ? body.documentIds
          .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
          .slice(0, MAX_DOCUMENT_IDS_PER_REQUEST)
          .map((id) => assertSafeEntityId(id, 'document ID'))
      : [];

    const conversation = await createConversationForUser({
      id: convId,
      workspaceId: workspace.id,
      ownerUserId: session.user.id,
      title,
      documentIds,
    });

    return NextResponse.json({ conversation }, { status: 201 });
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to create conversation.');
  }
}
