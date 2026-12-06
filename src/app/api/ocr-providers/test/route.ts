import { NextResponse } from 'next/server';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { ensureUserWorkspace, requireServerSession } from '@/lib/auth/session';
import { checkUserRateLimit } from '@/lib/chat/rateLimit';
import { getBackendReadiness } from '@/lib/config/env';
import {
  buildOcrProviderConfigForTest,
  recordPersonalOcrProviderDiagnostics,
  type UpsertPersonalOcrProviderInput,
} from '@/lib/ocr/configResolver';
import { getOcrProviderRegistry } from '@/lib/ocr/registry';

export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<NextResponse> {
  const csrfError = assertSameOriginMutation(request);
  if (csrfError) return csrfError;

  const readiness = getBackendReadiness();
  if (!readiness.databaseConfigured || !readiness.authConfigured) {
    return NextResponse.json(
      {
        error: 'Backend database and authentication must be configured to run OCR provider diagnostics.',
        code: 'BACKEND_NOT_CONFIGURED',
        missingEnvVars: readiness.missingEnvVars,
      },
      { status: 503 },
    );
  }

  try {
    const session = await requireServerSession();
    const rate = checkUserRateLimit({
      key: `ocr_test:${session.user.id}`,
      limit: 15,
      windowMs: 60_000,
    });
    if (!rate.allowed) {
      return NextResponse.json(
        {
          error: `Too many OCR diagnostic probes. Try again in ${rate.retryAfterSeconds}s.`,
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
      | (Partial<UpsertPersonalOcrProviderInput> & { scope?: 'personal' | 'global' })
      | undefined;

    const { config, persistDiagnosticsForPersonal } = await buildOcrProviderConfigForTest({
      userId: session.user.id,
      workspaceId: workspace.id,
      draft: body && typeof body === 'object' ? body : undefined,
    });

    const adapter = getOcrProviderRegistry().get(config.providerId);
    const diagnostics = await adapter.checkHealth(config);

    if (persistDiagnosticsForPersonal && body?.scope !== 'global') {
      await recordPersonalOcrProviderDiagnostics(session.user.id, diagnostics).catch(
        () => undefined,
      );
    }

    return NextResponse.json(
      { diagnostics },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to test cloud OCR provider connectivity.');
  }
}
