import { NextResponse } from 'next/server';
import { getBackendReadiness } from '@/lib/config/env';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { ensureUserWorkspace, requireServerSession } from '@/lib/auth/session';
import { triggerWorkspaceReembedding } from '@/lib/embeddings/pipeline';

export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<NextResponse> {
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
    const workspace = await ensureUserWorkspace({
      userId: session.user.id,
      userName: session.user.name,
      avatarUrl: session.user.image,
    });

    const body = (await request.json().catch(() => null)) as {
      documentIds?: unknown;
    } | null;

    const documentIds =
      body && Array.isArray(body.documentIds)
        ? body.documentIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
        : undefined;

    const queued = await triggerWorkspaceReembedding({
      userId: session.user.id,
      workspaceId: workspace.id,
      documentIds,
    });

    return NextResponse.json(
      {
        queuedCount: queued.queuedDocumentIds.length,
        queuedDocumentIds: queued.queuedDocumentIds,
        configFingerprint: queued.configFingerprint,
        providerId: queued.providerId,
        model: queued.model,
      },
      { status: 202 },
    );
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to queue workspace document re-embedding.');
  }
}
