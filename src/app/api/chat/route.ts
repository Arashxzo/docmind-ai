import { NextResponse } from 'next/server';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { ensureUserWorkspace, requireServerSession } from '@/lib/auth/session';
import {
  RagAuthorizationError,
  runRagChatCompletion,
  streamRagChatEvents,
} from '@/lib/chat/ragService';
import { ChatProviderError } from '@/lib/chat/types';
import { getBackendReadiness } from '@/lib/config/env';
import { EmbeddingProviderError } from '@/lib/embeddings/types';
import { getUserSettingsRecord } from '@/lib/repositories/postgresRepository';
import { redactSecretsFromText } from '@/lib/security/encryption';
import {
  assertSafeEntityId,
  readBoundedJsonBody,
  stripNullBytes,
} from '@/lib/security/http';
import {
  buildRateLimitHeaders,
  enforceRateLimit,
} from '@/lib/security/rateLimiter';

export const dynamic = 'force-dynamic';

const MAX_DOCUMENT_IDS_PER_CHAT = 50;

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
    const rate = await enforceRateLimit({
      request,
      scope: 'chat',
      userId: session.user.id,
    });
    const rateHeaders = buildRateLimitHeaders(rate);

    const body = await readBoundedJsonBody<{
      conversationId?: unknown;
      prompt?: unknown;
      documentIds?: unknown;
      stream?: unknown;
    }>(request, 128 * 1024);

    const rawConversationId =
      typeof body.conversationId === 'string' ? body.conversationId.trim() : '';
    const prompt = typeof body.prompt === 'string' ? stripNullBytes(body.prompt) : '';

    if (!rawConversationId) {
      return NextResponse.json(
        { error: 'conversationId is required.', code: 'BAD_REQUEST' },
        { status: 400 },
      );
    }

    const conversationId = assertSafeEntityId(rawConversationId, 'conversation ID');

    if (Array.isArray(body.documentIds) && body.documentIds.length > MAX_DOCUMENT_IDS_PER_CHAT) {
      return NextResponse.json(
        {
          error: `A maximum of ${MAX_DOCUMENT_IDS_PER_CHAT} documents can be scoped per request.`,
          code: 'BAD_REQUEST',
        },
        { status: 400 },
      );
    }

    const documentIds = Array.isArray(body.documentIds)
      ? body.documentIds
          .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
          .map((id) => assertSafeEntityId(id, 'document ID'))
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
        headers: { 'Cache-Control': 'no-store', ...rateHeaders },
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
            const isDomainError =
              err instanceof ChatProviderError ||
              err instanceof EmbeddingProviderError ||
              err instanceof RagAuthorizationError;
            const code = isDomainError ? err.code : 'INTERNAL_ERROR';
            const safeMsg = isDomainError
              ? redactSecretsFromText(err.message)
              : 'Streaming chat generation failed due to an unexpected internal error.';
            sendEvent({
              type: 'error',
              code,
              error: safeMsg,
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
        ...rateHeaders,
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
