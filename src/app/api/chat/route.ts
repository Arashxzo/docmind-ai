import { NextResponse } from 'next/server';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { ensureUserWorkspace, requireServerSession } from '@/lib/auth/session';
import {
  RagAuthorizationError,
  runRagChatCompletion,
  streamRagChatEvents,
} from '@/lib/chat/ragService';
import { checkUserRateLimit } from '@/lib/chat/rateLimit';
import { ChatProviderError } from '@/lib/chat/types';
import { getBackendReadiness } from '@/lib/config/env';
import { EmbeddingProviderError } from '@/lib/embeddings/types';
import { getUserSettingsRecord } from '@/lib/repositories/postgresRepository';
import { redactSecretsFromText } from '@/lib/security/encryption';

export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  const csrfError = assertSameOriginMutation(request);
  if (csrfError) return csrfError;

  const readiness = getBackendReadiness();
  if (!readiness.databaseConfigured || !readiness.authConfigured) {
    return NextResponse.json(
      {
        error: 'PostgreSQL database and authentication must be configured for RAG chat.',
        code: 'BACKEND_NOT_CONFIGURED',
        missingEnvVars: readiness.missingEnvVars,
      },
      { status: 503 },
    );
  }

  try {
    const session = await requireServerSession();
    const rate = checkUserRateLimit({
      key: `chat:${session.user.id}`,
      limit: 30,
      windowMs: 60_000,
    });
    if (!rate.allowed) {
      return NextResponse.json(
        {
          error: `Chat rate limit exceeded. Please wait ${rate.retryAfterSeconds}s before sending another message.`,
          code: 'RATE_LIMITED',
          retryAfterSeconds: rate.retryAfterSeconds,
        },
        {
          status: 429,
          headers: { 'Retry-After': String(rate.retryAfterSeconds) },
        },
      );
    }

    const body = (await request.json().catch(() => null)) as {
      conversationId?: unknown;
      prompt?: unknown;
      documentIds?: unknown;
      stream?: unknown;
    } | null;

    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { error: 'Invalid chat request body.', code: 'BAD_REQUEST' },
        { status: 400 },
      );
    }

    const conversationId =
      typeof body.conversationId === 'string' ? body.conversationId.trim() : '';
    const prompt = typeof body.prompt === 'string' ? body.prompt : '';

    if (!conversationId) {
      return NextResponse.json(
        { error: 'conversationId is required.', code: 'BAD_REQUEST' },
        { status: 400 },
      );
    }

    const documentIds = Array.isArray(body.documentIds)
      ? body.documentIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      : undefined;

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

    const shouldStream =
      typeof body.stream === 'boolean' ? body.stream : settings.ai.streamResponses;

    if (!shouldStream) {
      const result = await runRagChatCompletion({
        userId: session.user.id,
        workspaceId: workspace.id,
        conversationId,
        prompt,
        documentIds,
        settings,
        stream: false,
        signal: request.signal,
      });

      return NextResponse.json(result, {
        headers: { 'Cache-Control': 'no-store' },
      });
    }

    // Run preflight & stream generator cleanly: errors thrown before first chunk become standard HTTP status responses,
    // while mid-stream errors emit a safe SSE error event.
    const iterator = streamRagChatEvents({
      userId: session.user.id,
      workspaceId: workspace.id,
      conversationId,
      prompt,
      documentIds,
      settings,
      stream: true,
      signal: request.signal,
    })[Symbol.asyncIterator]();

    const firstStep = await iterator.next();
    if (firstStep.done) {
      return NextResponse.json(
        { error: 'Chat generation produced no output.', code: 'INVALID_RESPONSE' },
        { status: 502 },
      );
    }

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const sendEvent = (payload: unknown) => {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        };

        try {
          sendEvent(firstStep.value);
          while (true) {
            if (request.signal.aborted) {
              break;
            }
            const next = await iterator.next();
            if (next.done) break;
            sendEvent(next.value);
          }
          if (!request.signal.aborted) {
            controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          }
        } catch (err) {
          if (!request.signal.aborted) {
            const code =
              err instanceof ChatProviderError || err instanceof EmbeddingProviderError
                ? err.code
                : err instanceof RagAuthorizationError
                  ? err.code
                  : 'PROVIDER_ERROR';
            const rawMsg =
              err instanceof Error ? err.message : 'Streaming chat generation failed.';
            sendEvent({
              type: 'error',
              code,
              error: redactSecretsFromText(rawMsg),
            });
          }
        } finally {
          if (iterator.return) {
            await iterator.return().catch(() => undefined);
          }
          controller.close();
        }
      },
      async cancel() {
        if (iterator.return) {
          await iterator.return().catch(() => undefined);
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    });
  } catch (err) {
    if (err instanceof RagAuthorizationError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return toSafeApiErrorResponse(err, 'Failed to process RAG chat request.');
  }
}
