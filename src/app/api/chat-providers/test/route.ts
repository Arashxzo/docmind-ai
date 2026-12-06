import { NextResponse } from 'next/server';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { ensureUserWorkspace, requireServerSession } from '@/lib/auth/session';
import {
  buildChatProviderConfigForTest,
  recordPersonalChatProviderDiagnostics,
  type UpsertPersonalChatProviderInput,
} from '@/lib/chat/configResolver';
import { getChatProviderRegistry } from '@/lib/chat/registry';
import { getBackendReadiness } from '@/lib/config/env';
import { BadRequestError, readBoundedJsonBody } from '@/lib/security/http';
import { enforceRateLimit } from '@/lib/security/rateLimiter';

export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<NextResponse> {
  const csrfError = assertSameOriginMutation(request);
  if (csrfError) return csrfError;

  const readiness = getBackendReadiness();
  if (!readiness.databaseConfigured || !readiness.authConfigured) {
    return NextResponse.json(
      {
        error: 'Backend database and authentication must be configured to run chat provider diagnostics.',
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
      scope: 'provider_test',
      userId: session.user.id,
    });

    const workspace = await ensureUserWorkspace({
      userId: session.user.id,
      userName: session.user.name,
      avatarUrl: session.user.image,
    });

    let body: (Partial<UpsertPersonalChatProviderInput> & { scope?: 'personal' | 'global' }) | undefined;
    try {
      body = (await readBoundedJsonBody<Record<string, unknown>>(
        request,
        64 * 1024,
      )) as Partial<UpsertPersonalChatProviderInput> & { scope?: 'personal' | 'global' };
    } catch (err) {
      if (!(err instanceof BadRequestError && err.message === 'Request body must not be empty.')) {
        throw err;
      }
    }

    const { config, persistDiagnosticsForPersonal } = await buildChatProviderConfigForTest({
      userId: session.user.id,
      workspaceId: workspace.id,
      draft: body && typeof body === 'object' ? body : undefined,
    });

    const adapter = getChatProviderRegistry().get(config.providerId);
    const diagnostics = await adapter.checkHealth(config);

    if (persistDiagnosticsForPersonal && body?.scope !== 'global') {
      await recordPersonalChatProviderDiagnostics(session.user.id, diagnostics).catch(
        () => undefined,
      );
    }

    return NextResponse.json(
      { diagnostics },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to test chat LLM provider connectivity.');
  }
}
