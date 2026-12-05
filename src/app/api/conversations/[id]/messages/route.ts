import { NextResponse } from 'next/server';
import { getBackendReadiness } from '@/lib/config/env';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { requireServerSession } from '@/lib/auth/session';
import { appendConversationMessagesForUser } from '@/lib/repositories/postgresRepository';

export const dynamic = 'force-dynamic';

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
    const body = (await request.json().catch(() => null)) as {
      nextTitle?: string;
      nextDocumentIds?: string[];
      messages?: Array<{
        id: string;
        role: 'user' | 'assistant' | 'system';
        content: string;
        contextDocumentIds?: string[];
        isPhase1Notice?: boolean;
        isError?: boolean;
        failedPrompt?: string;
        createdAt?: string;
      }>;
    } | null;

    if (!body || !Array.isArray(body.messages) || body.messages.length === 0) {
      return NextResponse.json(
        { error: 'At least one message is required.', code: 'BAD_REQUEST' },
        { status: 400 },
      );
    }

    const sanitizedMessages = body.messages.map((m) => ({
      id:
        typeof m.id === 'string' && m.id.trim()
          ? m.id.trim()
          : `msg_${crypto.randomUUID()}`,
      role: (m.role === 'assistant' || m.role === 'system' ? m.role : 'user') as
        | 'user'
        | 'assistant'
        | 'system',
      content: typeof m.content === 'string' ? m.content : '',
      contextDocumentIds: Array.isArray(m.contextDocumentIds)
        ? m.contextDocumentIds.filter((d): d is string => typeof d === 'string')
        : [],
      isPhase1Notice: Boolean(m.isPhase1Notice),
      isError: Boolean(m.isError),
      failedPrompt: typeof m.failedPrompt === 'string' ? m.failedPrompt : undefined,
      createdAt: m.createdAt ? new Date(m.createdAt) : new Date(),
    }));

    const ok = await appendConversationMessagesForUser({
      userId: session.user.id,
      conversationId: id,
      messages: sanitizedMessages,
      nextTitle: typeof body.nextTitle === 'string' ? body.nextTitle.slice(0, 200) : undefined,
      nextDocumentIds: Array.isArray(body.nextDocumentIds)
        ? body.nextDocumentIds.filter((d): d is string => typeof d === 'string')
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
