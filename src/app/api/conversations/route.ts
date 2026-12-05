import { NextResponse } from 'next/server';
import { getBackendReadiness } from '@/lib/config/env';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { ensureUserWorkspace, requireServerSession } from '@/lib/auth/session';
import {
  createConversationForUser,
  listConversationsByUser,
} from '@/lib/repositories/postgresRepository';

export const dynamic = 'force-dynamic';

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

    const body = (await request.json().catch(() => null)) as {
      id?: string;
      title?: string;
      documentIds?: string[];
    } | null;

    const convId =
      body && typeof body.id === 'string' && /^[a-zA-Z0-9_-]{6,80}$/.test(body.id.trim())
        ? body.id.trim()
        : `conv_${crypto.randomUUID()}`;

    const title =
      body && typeof body.title === 'string' && body.title.trim()
        ? body.title.trim().slice(0, 200)
        : 'New Document Analysis';

    const documentIds =
      body && Array.isArray(body.documentIds)
        ? body.documentIds.filter((id): id is string => typeof id === 'string')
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
