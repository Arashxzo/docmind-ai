import { NextResponse } from 'next/server';
import { getBackendReadiness } from '@/lib/config/env';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { ensureUserWorkspace, requireServerSession } from '@/lib/auth/session';
import {
  getUserSettingsRecord,
  upsertUserSettingsRecord,
} from '@/lib/repositories/postgresRepository';
import { readBoundedJsonBody } from '@/lib/security/http';
import { enforceRateLimit } from '@/lib/security/rateLimiter';
import type { WorkspaceSettings } from '@/types';

export const dynamic = 'force-dynamic';

const MAX_SETTINGS_BODY_BYTES = 64 * 1024;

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
    const workspace = await ensureUserWorkspace({
      userId: session.user.id,
      userName: session.user.name,
      avatarUrl: session.user.image,
    });

    const settings = await getUserSettingsRecord({
      userId: session.user.id,
      workspaceId: workspace.id,
      userName: session.user.name,
      userEmail: session.user.email,
      avatarUrl: session.user.image,
    });

    return NextResponse.json(
      { settings },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to fetch user settings.');
  }
}

export async function PUT(request: Request): Promise<NextResponse> {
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
    await enforceRateLimit({
      request,
      scope: 'search',
      userId: session.user.id,
      limitOverride: 60,
    });

    const workspace = await ensureUserWorkspace({
      userId: session.user.id,
      userName: session.user.name,
      avatarUrl: session.user.image,
    });

    const body = await readBoundedJsonBody<{
      settings?: WorkspaceSettings;
    }>(request, MAX_SETTINGS_BODY_BYTES);

    if (!body?.settings || typeof body.settings !== 'object') {
      return NextResponse.json(
        { error: 'settings payload is required.', code: 'BAD_REQUEST' },
        { status: 400 },
      );
    }

    const saved = await upsertUserSettingsRecord({
      userId: session.user.id,
      workspaceId: workspace.id,
      next: {
        ...body.settings,
        profile: {
          ...body.settings.profile,
          id: session.user.id,
          email: session.user.email,
        },
      },
    });

    return NextResponse.json({ settings: saved });
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to save user settings.');
  }
}
