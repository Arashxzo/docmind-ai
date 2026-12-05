import { NextResponse } from 'next/server';
import { getBackendReadiness } from '@/lib/config/env';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { ensureUserWorkspace, requireServerSession } from '@/lib/auth/session';
import {
  buildProviderConfigForTest,
  recordPersonalProviderDiagnostics,
  type UpsertPersonalProviderInput,
} from '@/lib/embeddings/configResolver';
import { runEmbeddingProviderDiagnostics } from '@/lib/embeddings/diagnostics';

export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<NextResponse> {
  const csrfError = assertSameOriginMutation(request);
  if (csrfError) return csrfError;

  const readiness = getBackendReadiness();
  if (!readiness.databaseConfigured || !readiness.authConfigured) {
    return NextResponse.json(
      {
        error: 'Backend database and authentication must be configured to run provider diagnostics.',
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

    const body = (await request.json().catch(() => undefined)) as
      | (Partial<UpsertPersonalProviderInput> & { scope?: 'personal' | 'global' })
      | undefined;

    const { config, persistDiagnosticsForPersonal } = await buildProviderConfigForTest({
      userId: session.user.id,
      workspaceId: workspace.id,
      draft: body && typeof body === 'object' ? body : undefined,
    });

    const diagnostics = await runEmbeddingProviderDiagnostics(config);

    if (persistDiagnosticsForPersonal && body?.scope !== 'global') {
      await recordPersonalProviderDiagnostics(session.user.id, diagnostics).catch(() => undefined);
    }

    return NextResponse.json({ diagnostics }, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to test embedding provider connectivity.');
  }
}
