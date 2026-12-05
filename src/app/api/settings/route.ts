import { NextResponse } from 'next/server';
import { getBackendReadiness } from '@/lib/config/env';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { ensureUserWorkspace, requireServerSession } from '@/lib/auth/session';
import {
  getUserSettingsRecord,
  upsertUserSettingsRecord,
} from '@/lib/repositories/postgresRepository';
import type { WorkspaceSettings } from '@/types';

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

    return NextResponse.json({ settings });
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
    const workspace = await ensureUserWorkspace({
      userId: session.user.id,
      userName: session.user.name,
      avatarUrl: session.user.image,
    });

    const body = (await request.json().catch(() => null)) as {
      settings?: WorkspaceSettings;
    } | null;

    if (!body?.settings) {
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
