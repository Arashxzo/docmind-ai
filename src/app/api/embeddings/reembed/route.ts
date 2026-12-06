import { NextResponse } from 'next/server';
import { getBackendReadiness } from '@/lib/config/env';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { ensureUserWorkspace, requireServerSession } from '@/lib/auth/session';
import { triggerWorkspaceReembedding } from '@/lib/embeddings/pipeline';
import {
  assertSafeEntityId,
  BadRequestError,
  readBoundedJsonBody,
} from '@/lib/security/http';
import { enforceRateLimit } from '@/lib/security/rateLimiter';

export const dynamic = 'force-dynamic';

const MAX_REEMBED_DOCUMENT_IDS = 100;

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

    let body: { documentIds?: unknown } = {};
    try {
      body = await readBoundedJsonBody<{ documentIds?: unknown }>(request, 64 * 1024);
    } catch (err) {
      if (!(err instanceof BadRequestError && err.message === 'Request body must not be empty.')) {
        throw err;
      }
    }

    if (Array.isArray(body.documentIds) && body.documentIds.length > MAX_REEMBED_DOCUMENT_IDS) {
      return NextResponse.json(
        {
          error: `A maximum of ${MAX_REEMBED_DOCUMENT_IDS} documents can be queued per batch.`,
          code: 'BAD_REQUEST',
        },
        { status: 400 },
      );
    }

    const documentIds = Array.isArray(body.documentIds)
      ? body.documentIds
          .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
          .map((id) => assertSafeEntityId(id, 'document ID'))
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
