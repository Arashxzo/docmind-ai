import { NextResponse } from 'next/server';
import { getBackendReadiness } from '@/lib/config/env';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { requireServerSession } from '@/lib/auth/session';
import { appendConversationMessagesForUser } from '@/lib/repositories/postgresRepository';
import {
  assertSafeEntityId,
  readBoundedJsonBody,
  stripNullBytes,
} from '@/lib/security/http';

export const dynamic = 'force-dynamic';

const MAX_MESSAGES_PER_BATCH = 50;
const MAX_DOCUMENT_IDS_PER_REQUEST = 50;

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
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
    const { id } = await context.params;
    const safeId = assertSafeEntityId(id, 'conversation ID');

    const body = await readBoundedJsonBody<{
      nextTitle?: unknown;
      nextDocumentIds?: unknown;
      messages?: Array<{
        id?: unknown;
        role?: unknown;
        content?: unknown;
        contextDocumentIds?: unknown;
        isPhase1Notice?: unknown;
        isError?: unknown;
        failedPrompt?: unknown;
        createdAt?: unknown;
      }>;
    }>(request, 512 * 1024);

    if (!Array.isArray(body.messages) || body.messages.length === 0) {
      return NextResponse.json(
        { error: 'At least one message is required.', code: 'BAD_REQUEST' },
        { status: 400 },
      );
    }

    if (body.messages.length > MAX_MESSAGES_PER_BATCH) {
      return NextResponse.json(
        {
          error: `Message batch cannot exceed ${MAX_MESSAGES_PER_BATCH} items.`,
          code: 'BAD_REQUEST',
        },
        { status: 400 },
      );
    }

    const sanitizedMessages = body.messages.map((m) => {
      const rawCreated = typeof m.createdAt === 'string' ? new Date(m.createdAt) : null;
      const safeDate =
        rawCreated && !Number.isNaN(rawCreated.getTime()) ? rawCreated : new Date();
      return {
        id:
          typeof m.id === 'string' && m.id.trim().length > 0
            ? assertSafeEntityId(m.id.trim(), 'message ID')
            : `msg_${crypto.randomUUID()}`,
        role: (m.role === 'assistant' || m.role === 'system' ? m.role : 'user') as
          | 'user'
          | 'assistant'
          | 'system',
        content:
          typeof m.content === 'string' ? stripNullBytes(m.content).slice(0, 64_000) : '',
        contextDocumentIds: Array.isArray(m.contextDocumentIds)
          ? m.contextDocumentIds
              .filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
              .slice(0, MAX_DOCUMENT_IDS_PER_REQUEST)
              .map((d) => assertSafeEntityId(d, 'document ID'))
          : [],
        isPhase1Notice: Boolean(m.isPhase1Notice),
        isError: Boolean(m.isError),
        failedPrompt:
          typeof m.failedPrompt === 'string'
            ? stripNullBytes(m.failedPrompt).slice(0, 8_000)
            : undefined,
        createdAt: safeDate,
      };
    });

    const ok = await appendConversationMessagesForUser({
      userId: session.user.id,
      conversationId: safeId,
      messages: sanitizedMessages,
      nextTitle:
        typeof body.nextTitle === 'string'
          ? stripNullBytes(body.nextTitle).slice(0, 200)
          : undefined,
      nextDocumentIds: Array.isArray(body.nextDocumentIds)
        ? body.nextDocumentIds
            .filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
            .slice(0, MAX_DOCUMENT_IDS_PER_REQUEST)
            .map((d) => assertSafeEntityId(d, 'document ID'))
        : undefined,
    });

    if (!ok) {
      return NextResponse.json(
        { error: 'Conversation not found.', code: 'NOT_FOUND' },
        { status: 404 },
      );
    }

    return NextResponse.json({ saved: true }, { status: 201 });
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to persist conversation messages.');
  }
}
