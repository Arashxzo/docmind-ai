import { NextResponse } from 'next/server';
import { getBackendReadiness } from '@/lib/config/env';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { ensureUserWorkspace, requireServerSession } from '@/lib/auth/session';
import { semanticSearchDocuments } from '@/lib/rag/search';
import {
  assertSafeEntityId,
  readBoundedJsonBody,
  stripNullBytes,
} from '@/lib/security/http';
import { enforceRateLimit } from '@/lib/security/rateLimiter';

export const dynamic = 'force-dynamic';

const MAX_DOCUMENT_IDS_PER_SEARCH = 50;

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
      scope: 'search',
      userId: session.user.id,
    });

    const workspace = await ensureUserWorkspace({
      userId: session.user.id,
      userName: session.user.name,
      avatarUrl: session.user.image,
    });

    const body = await readBoundedJsonBody<{
      query?: unknown;
      topK?: unknown;
      minSimilarity?: unknown;
      documentIds?: unknown;
    }>(request, 64 * 1024);

    if (typeof body.query !== 'string' || !stripNullBytes(body.query).trim()) {
      return NextResponse.json(
        { error: 'A non-empty search query is required.', code: 'BAD_REQUEST' },
        { status: 400 },
      );
    }

    const cleanQuery = stripNullBytes(body.query);
    if (cleanQuery.length > 4000) {
      return NextResponse.json(
        { error: 'Search query must be 4000 characters or fewer.', code: 'BAD_REQUEST' },
        { status: 400 },
      );
    }

    const topK =
      typeof body.topK === 'number' && Number.isFinite(body.topK)
        ? Math.min(Math.max(Math.trunc(body.topK), 1), 50)
        : 8;

    const minSimilarity =
      typeof body.minSimilarity === 'number' && Number.isFinite(body.minSimilarity)
        ? Math.min(Math.max(body.minSimilarity, -1), 1)
        : undefined;

    if (Array.isArray(body.documentIds) && body.documentIds.length > MAX_DOCUMENT_IDS_PER_SEARCH) {
      return NextResponse.json(
        {
          error: `A maximum of ${MAX_DOCUMENT_IDS_PER_SEARCH} documents can be scoped per search.`,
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

    const result = await semanticSearchDocuments({
      userId: session.user.id,
      workspaceId: workspace.id,
      query: cleanQuery,
      topK,
      minSimilarity,
      documentIds,
    });

    return NextResponse.json(result, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Semantic search request failed.');
  }
}
