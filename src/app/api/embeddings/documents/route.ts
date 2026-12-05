import { NextResponse } from 'next/server';
import { getBackendReadiness } from '@/lib/config/env';
import { toSafeApiErrorResponse } from '@/lib/auth/security';
import { ensureUserWorkspace, requireServerSession } from '@/lib/auth/session';
import { resolveEffectiveEmbeddingConfig } from '@/lib/embeddings/configResolver';
import { getActiveEmbeddingJobKeys } from '@/lib/embeddings/pipeline';
import { listDocumentEmbeddingStatusesForUser } from '@/lib/embeddings/repository';

export const dynamic = 'force-dynamic';

export async function GET(): Promise<NextResponse> {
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

    let activeFingerprint: string | null = null;
    let activeProvider: {
      scope: 'personal' | 'global';
      providerId: string;
      model: string;
      dimensions: number;
    } | null = null;

    try {
      const resolved = await resolveEffectiveEmbeddingConfig(session.user.id, workspace.id);
      activeFingerprint = resolved.fingerprint;
      activeProvider = {
        scope: resolved.scope,
        providerId: resolved.config.providerId,
        model: resolved.config.model,
        dimensions: resolved.config.dimensions,
      };
    } catch {
      activeFingerprint = null;
      activeProvider = null;
    }

    const documents = await listDocumentEmbeddingStatusesForUser({
      userId: session.user.id,
      workspaceId: workspace.id,
      activeFingerprint,
      activeJobKeys: getActiveEmbeddingJobKeys(),
    });

    return NextResponse.json(
      {
        activeFingerprint,
        activeProvider,
        documents,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to load document embedding statuses.');
  }
}
