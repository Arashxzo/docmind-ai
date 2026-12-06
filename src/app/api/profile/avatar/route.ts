import { NextResponse } from 'next/server';
import { getBackendReadiness } from '@/lib/config/env';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { ensureUserWorkspace, requireServerSession } from '@/lib/auth/session';
import {
  getUserSettingsRecord,
  upsertUserSettingsRecord,
} from '@/lib/repositories/postgresRepository';
import { detectDocumentMagicMimeType } from '@/lib/pdf/validation';
import { BadRequestError, PayloadTooLargeError } from '@/lib/security/http';
import { enforceRateLimit } from '@/lib/security/rateLimiter';
import { getObjectStorage, ObjectStorageError, sanitizePathSegment } from '@/lib/storage';

export const dynamic = 'force-dynamic';

const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
const PROFILE_AVATAR_URL = '/api/profile/avatar';

function getAvatarObjectKey(userId: string): string {
  return `users/${sanitizePathSegment(userId, 'user')}/avatars/profile`;
}

async function readAvatarBody(request: Request): Promise<Uint8Array> {
  const contentLength = request.headers.get('content-length');
  if (contentLength !== null) {
    const declaredLength = Number(contentLength);
    if (!Number.isSafeInteger(declaredLength) || declaredLength < 0) {
      throw new BadRequestError('Invalid image content length.');
    }
    if (declaredLength > MAX_AVATAR_BYTES) {
      throw new PayloadTooLargeError(MAX_AVATAR_BYTES);
    }
  }

  const reader = request.body?.getReader();
  if (!reader) throw new BadRequestError('An image file is required.');

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_AVATAR_BYTES) {
      throw new PayloadTooLargeError(MAX_AVATAR_BYTES);
    }
    chunks.push(value);
  }

  if (totalBytes === 0) throw new BadRequestError('The selected image is empty.');

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function getConfiguredAvatarMimeType(contentType: string | null): 'image/png' | 'image/jpeg' {
  const mimeType = contentType?.split(';', 1)[0].trim().toLowerCase();
  if (mimeType !== 'image/png' && mimeType !== 'image/jpeg') {
    throw new BadRequestError('Only PNG and JPEG profile photos are supported.');
  }
  return mimeType;
}

async function getProfileContext() {
  const session = await requireServerSession();
  const workspace = await ensureUserWorkspace({
    userId: session.user.id,
    userName: session.user.name,
    avatarUrl: '',
  });
  const settings = await getUserSettingsRecord({
    userId: session.user.id,
    workspaceId: workspace.id,
    userName: session.user.name,
    userEmail: session.user.email,
    avatarUrl: '',
  });
  return { session, workspace, settings };
}

export async function GET(): Promise<Response> {
  const readiness = getBackendReadiness();
  if (!readiness.backendConfigured) {
    return NextResponse.json(
      { error: 'Backend object storage is not configured.', code: 'BACKEND_NOT_CONFIGURED' },
      { status: 503 },
    );
  }

  try {
    const { session, settings } = await getProfileContext();
    if (settings.profile.avatarUrl !== PROFILE_AVATAR_URL) {
      return NextResponse.json({ error: 'Profile photo not found.', code: 'NOT_FOUND' }, { status: 404 });
    }

    const bytes = await getObjectStorage().getObjectBuffer(getAvatarObjectKey(session.user.id), {
      maxBytes: MAX_AVATAR_BYTES,
    });
    const mimeType = detectDocumentMagicMimeType(bytes);
    if (mimeType !== 'image/png' && mimeType !== 'image/jpeg') {
      throw new ObjectStorageError('STORAGE_FAILURE', 'Stored profile photo has an unsupported format.');
    }

    return new Response(Buffer.from(bytes), {
      headers: {
        'Content-Type': mimeType,
        'Content-Length': String(bytes.byteLength),
        'Cache-Control': 'private, no-store',
        'Content-Security-Policy': 'sandbox',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    if (err instanceof ObjectStorageError && err.code === 'NOT_FOUND') {
      return NextResponse.json({ error: 'Profile photo not found.', code: 'NOT_FOUND' }, { status: 404 });
    }
    return toSafeApiErrorResponse(err, 'Failed to load profile photo.');
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  const csrfError = assertSameOriginMutation(request);
  if (csrfError) return csrfError;

  const readiness = getBackendReadiness();
  if (!readiness.backendConfigured) {
    return NextResponse.json(
      { error: 'Backend object storage is not configured.', code: 'BACKEND_NOT_CONFIGURED' },
      { status: 503 },
    );
  }

  try {
    const { session, workspace, settings } = await getProfileContext();
    await enforceRateLimit({
      request,
      scope: 'upload',
      userId: session.user.id,
      limitOverride: 10,
    });

    const requestedMimeType = getConfiguredAvatarMimeType(request.headers.get('content-type'));
    const bytes = await readAvatarBody(request);
    const detectedMimeType = detectDocumentMagicMimeType(bytes);
    if (detectedMimeType !== requestedMimeType) {
      throw new BadRequestError('The image content does not match its file type.');
    }

    await getObjectStorage().putObject({
      key: getAvatarObjectKey(session.user.id),
      body: bytes,
      contentType: detectedMimeType,
      contentLength: bytes.byteLength,
    });

    const saved = await upsertUserSettingsRecord({
      userId: session.user.id,
      workspaceId: workspace.id,
      next: {
        ...settings,
        profile: { ...settings.profile, avatarUrl: PROFILE_AVATAR_URL },
      },
    });

    return NextResponse.json({ avatarUrl: saved.profile.avatarUrl });
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to upload profile photo.');
  }
}

export async function DELETE(request: Request): Promise<NextResponse> {
  const csrfError = assertSameOriginMutation(request);
  if (csrfError) return csrfError;

  const readiness = getBackendReadiness();
  if (!readiness.backendConfigured) {
    return NextResponse.json(
      { error: 'Backend object storage is not configured.', code: 'BACKEND_NOT_CONFIGURED' },
      { status: 503 },
    );
  }

  try {
    const { session, workspace, settings } = await getProfileContext();
    await enforceRateLimit({
      request,
      scope: 'upload',
      userId: session.user.id,
      limitOverride: 10,
    });

    await getObjectStorage().deleteObject(getAvatarObjectKey(session.user.id));
    const saved = await upsertUserSettingsRecord({
      userId: session.user.id,
      workspaceId: workspace.id,
      next: { ...settings, profile: { ...settings.profile, avatarUrl: '' } },
    });

    return NextResponse.json({ avatarUrl: saved.profile.avatarUrl });
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to remove profile photo.');
  }
}
