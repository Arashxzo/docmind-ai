import { NextResponse } from 'next/server';
import { getBackendReadiness } from '@/lib/config/env';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { ensureUserWorkspace, requireServerSession } from '@/lib/auth/session';
import {
  deletePersonalProviderConfig,
  getUserEmbeddingSettings,
  type UpsertPersonalProviderInput,
  upsertPersonalProviderConfig,
} from '@/lib/embeddings/configResolver';
import {
  readBoundedJsonBody,
  sanitizePlainJsonRecord,
  stripNullBytes,
} from '@/lib/security/http';

export const dynamic = 'force-dynamic';

function checkBackendAvailability() {
  const readiness = getBackendReadiness();
  if (!readiness.databaseConfigured || !readiness.authConfigured) {
    return NextResponse.json(
      {
        error: 'Backend database and authentication must be configured to manage embedding providers.',
        code: 'BACKEND_NOT_CONFIGURED',
        missingEnvVars: readiness.missingEnvVars,
      },
      { status: 503 },
    );
  }
  return null;
}

export async function GET(): Promise<NextResponse> {
  const unavailable = checkBackendAvailability();
  if (unavailable) return unavailable;

  try {
    const session = await requireServerSession();
    const workspace = await ensureUserWorkspace({
      userId: session.user.id,
      userName: session.user.name,
      avatarUrl: session.user.image,
    });

    const settings = await getUserEmbeddingSettings(session.user.id, workspace.id);
    return NextResponse.json(settings, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to load embedding provider settings.');
  }
}

export async function PUT(request: Request): Promise<NextResponse> {
  const csrfError = assertSameOriginMutation(request);
  if (csrfError) return csrfError;

  const unavailable = checkBackendAvailability();
  if (unavailable) return unavailable;

  try {
    const session = await requireServerSession();
    const workspace = await ensureUserWorkspace({
      userId: session.user.id,
      userName: session.user.name,
      avatarUrl: session.user.image,
    });

    const body = (await readBoundedJsonBody<Record<string, unknown>>(
      request,
      64 * 1024,
    )) as Partial<UpsertPersonalProviderInput>;

    if (
      typeof body.providerId !== 'string' ||
      typeof body.baseUrl !== 'string' ||
      typeof body.model !== 'string' ||
      typeof body.dimensions !== 'number'
    ) {
      return NextResponse.json(
        {
          error: 'providerId, baseUrl, model, and numeric dimensions are required.',
          code: 'BAD_REQUEST',
        },
        { status: 400 },
      );
    }

    let customHeaders: Record<string, string> | null | undefined = undefined;
    if (body.customHeaders === null) {
      customHeaders = null;
    } else if (body.customHeaders !== undefined) {
      if (typeof body.customHeaders !== 'object' || Array.isArray(body.customHeaders)) {
        return NextResponse.json(
          { error: 'customHeaders must be a key-value JSON object.', code: 'BAD_REQUEST' },
          { status: 400 },
        );
      }
      customHeaders = Object.fromEntries(
        Object.entries(body.customHeaders).map(([k, v]) => [k, String(v)]),
      );
    }

    const provider = await upsertPersonalProviderConfig({
      userId: session.user.id,
      workspaceId: workspace.id,
      input: {
        providerId: stripNullBytes(body.providerId),
        displayName:
          typeof body.displayName === 'string'
            ? stripNullBytes(body.displayName).slice(0, 120)
            : undefined,
        baseUrl: stripNullBytes(body.baseUrl),
        endpointPath:
          typeof body.endpointPath === 'string' ? stripNullBytes(body.endpointPath) : undefined,
        apiKey: typeof body.apiKey === 'string' ? body.apiKey : undefined,
        clearApiKey: Boolean(body.clearApiKey),
        model: stripNullBytes(body.model),
        dimensions: body.dimensions,
        timeoutMs: typeof body.timeoutMs === 'number' ? body.timeoutMs : undefined,
        batchSize: typeof body.batchSize === 'number' ? body.batchSize : undefined,
        customHeaders,
        providerOptions:
          body.providerOptions &&
          typeof body.providerOptions === 'object' &&
          !Array.isArray(body.providerOptions)
            ? sanitizePlainJsonRecord(body.providerOptions)
            : undefined,
        normalizationStrategy: body.normalizationStrategy === 'l2' ? 'l2' : 'none',
        embeddingVersion:
          typeof body.embeddingVersion === 'string'
            ? stripNullBytes(body.embeddingVersion).slice(0, 40)
            : 'v1',
        isEnabled: body.isEnabled !== undefined ? Boolean(body.isEnabled) : true,
      },
    });

    const settings = await getUserEmbeddingSettings(session.user.id, workspace.id);
    return NextResponse.json({ provider, settings });
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to save embedding provider configuration.');
  }
}

export async function DELETE(request: Request): Promise<NextResponse> {
  const csrfError = assertSameOriginMutation(request);
  if (csrfError) return csrfError;

  const unavailable = checkBackendAvailability();
  if (unavailable) return unavailable;

  try {
    const session = await requireServerSession();
    const workspace = await ensureUserWorkspace({
      userId: session.user.id,
      userName: session.user.name,
      avatarUrl: session.user.image,
    });

    const deleted = await deletePersonalProviderConfig(session.user.id);
    const settings = await getUserEmbeddingSettings(session.user.id, workspace.id);
    return NextResponse.json({ deleted, settings });
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to remove personal embedding provider configuration.');
  }
}
