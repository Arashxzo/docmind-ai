import { NextResponse } from 'next/server';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { ensureUserWorkspace, requireServerSession } from '@/lib/auth/session';
import {
  buildChatProviderConfigForTest,
  recordPersonalChatProviderDiagnostics,
  type UpsertPersonalChatProviderInput,
} from '@/lib/chat/configResolver';
import { checkUserRateLimit } from '@/lib/chat/rateLimit';
import { getChatProviderRegistry } from '@/lib/chat/registry';
import { getBackendReadiness } from '@/lib/config/env';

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
    const rate = checkUserRateLimit({
      key: `chat_test:${session.user.id}`,
      limit: 15,
      windowMs: 60_000,
    });
    if (!rate.allowed) {
      return NextResponse.json(
        {
          error: `Too many diagnostic probes. Try again in ${rate.retryAfterSeconds}s.`,
          code: 'RATE_LIMITED',
        },
        {
          status: 429,
          headers: { 'Retry-After': String(rate.retryAfterSeconds) },
        },
      );
    }

    const workspace = await ensureUserWorkspace({
      userId: session.user.id,
      userName: session.user.name,
      avatarUrl: session.user.image,
    });

    const body = (await request.json().catch(() => undefined)) as
      | (Partial<UpsertPersonalChatProviderInput> & { scope?: 'personal' | 'global' })
      | undefined;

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
