import { redactSecretsFromText } from '@/lib/security/encryption';
import {
  readBoundedResponseText,
  ResponseTooLargeError,
} from '@/lib/security/http';
import {
  assertResolvedPublicHostname,
  SsrfValidationError,
} from '@/lib/security/ssrf';
import { type ChatFetchLike, ChatProviderError } from './types';

const MAX_CHAT_RESPONSE_BYTES = 8 * 1024 * 1024; // 8 MB
const MAX_CHAT_ERROR_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_CHAT_SSE_BUFFER_BYTES = 4 * 1024 * 1024; // 4 MB

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const seconds = Number(headerValue);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(Math.round(seconds * 1000), 15_000);
  }
  const parsedDate = Date.parse(headerValue);
  if (!Number.isNaN(parsedDate)) {
    const diff = parsedDate - Date.now();
    if (diff > 0) return Math.min(diff, 15_000);
  }
  return undefined;
}

export function extractSafeChatRemoteMessage(
  payload: unknown,
  knownSecrets: string[],
): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const record = payload as Record<string, unknown>;
  let rawMessage: string | undefined;

  if (typeof record.message === 'string') {
    rawMessage = record.message;
  } else if (typeof record.error === 'string') {
    rawMessage = record.error;
  } else if (
    record.error &&
    typeof record.error === 'object' &&
    typeof (record.error as Record<string, unknown>).message === 'string'
  ) {
    rawMessage = (record.error as Record<string, unknown>).message as string;
  }

  if (!rawMessage) return undefined;
  return redactSecretsFromText(rawMessage, knownSecrets).slice(0, 320);
}

export function mapHttpFailureToChatError(params: {
  status: number;
  payload: unknown;
  providerId: string;
  retryAfterHeader: string | null;
  knownSecrets?: string[];
}): ChatProviderError {
  const { status, payload, providerId, retryAfterHeader, knownSecrets = [] } = params;
  const remoteMsg = extractSafeChatRemoteMessage(payload, knownSecrets);
  const suffix = remoteMsg ? ` (${remoteMsg})` : '';

  if (status === 401 || status === 403) {
    return new ChatProviderError({
      code: 'INVALID_CREDENTIALS',
      providerId,
      statusCode: status,
      retryable: false,
      message: `Chat provider rejected API credentials with HTTP ${status}${suffix}.`,
    });
  }

  if (status === 429) {
    return new ChatProviderError({
      code: 'RATE_LIMITED',
      providerId,
      statusCode: 429,
      retryable: true,
      retryAfterMs: parseRetryAfterMs(retryAfterHeader),
      message: `Chat provider rate limit exceeded (HTTP 429)${suffix}.`,
    });
  }

  if (
    status === 404 ||
    (status === 400 &&
      remoteMsg &&
      /model|not found|does not exist|unknown model|no endpoints found/i.test(remoteMsg))
  ) {
    return new ChatProviderError({
      code: 'MODEL_UNAVAILABLE',
      providerId,
      statusCode: status,
      retryable: false,
      message: `Chat endpoint or model is unavailable (HTTP ${status})${suffix}.`,
    });
  }

  if (status >= 500 || status === 408) {
    return new ChatProviderError({
      code: 'PROVIDER_ERROR',
      providerId,
      statusCode: status,
      retryable: true,
      message: `Chat provider returned transient server error HTTP ${status}${suffix}.`,
    });
  }

  return new ChatProviderError({
    code: 'PROVIDER_ERROR',
    providerId,
    statusCode: status,
    retryable: false,
    message: `Chat provider request failed with HTTP ${status}${suffix}.`,
  });
}

export async function postChatJson(params: {
  url: string;
  headers: Record<string, string>;
  body: unknown;
  timeoutMs: number;
  providerId: string;
  fetchImpl?: ChatFetchLike;
  signal?: AbortSignal;
  maxRetries?: number;
  knownSecrets?: string[];
}): Promise<unknown> {
  const fetchFn = params.fetchImpl ?? fetch;
  const maxRetries = Math.min(Math.max(params.maxRetries ?? 1, 0), 3);
  const knownSecrets = params.knownSecrets ?? [];

  let lastError: ChatProviderError | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (params.signal?.aborted) {
      throw new ChatProviderError({
        code: 'STREAM_INTERRUPTED',
        providerId: params.providerId,
        retryable: false,
        message: 'Chat request was cancelled.',
      });
    }

    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), params.timeoutMs);
    const combinedSignal = params.signal
      ? AbortSignal.any([params.signal, timeoutController.signal])
      : timeoutController.signal;

    try {
      if (!params.fetchImpl) {
        await assertResolvedPublicHostname(params.url);
      }

      const response = await fetchFn(params.url, {
        method: 'POST',
        headers: params.headers,
        body: JSON.stringify(params.body),
        signal: combinedSignal,
        redirect: 'error',
      });

      const rawText = await readBoundedResponseText(response, MAX_CHAT_RESPONSE_BYTES);
      let parsed: unknown = null;
      if (rawText.trim().length > 0) {
        try {
          parsed = JSON.parse(rawText);
        } catch {
          if (response.ok) {
            throw new ChatProviderError({
              code: 'INVALID_RESPONSE',
              providerId: params.providerId,
              statusCode: response.status,
              retryable: false,
              message: 'Chat provider returned non-JSON response payload.',
            });
          }
        }
      }

      if (!response.ok) {
        const mapped = mapHttpFailureToChatError({
          status: response.status,
          payload: parsed,
          providerId: params.providerId,
          retryAfterHeader: response.headers.get('retry-after'),
          knownSecrets,
        });
        lastError = mapped;
        if (mapped.retryable && attempt < maxRetries) {
          const backoffMs = mapped.retryAfterMs ?? Math.min(500 * 2 ** attempt, 4_000);
          await sleep(backoffMs, params.signal);
          continue;
        }
        throw mapped;
      }

      if (parsed === null || typeof parsed !== 'object') {
        throw new ChatProviderError({
          code: 'INVALID_RESPONSE',
          providerId: params.providerId,
          statusCode: response.status,
          retryable: false,
          message: 'Chat provider returned an empty or malformed JSON response.',
        });
      }

      return parsed;
    } catch (err) {
      if (err instanceof SsrfValidationError) {
        throw new ChatProviderError({
          code: 'INVALID_CONFIG',
          providerId: params.providerId,
          retryable: false,
          message: err.message,
        });
      }

      if (err instanceof ResponseTooLargeError) {
        throw new ChatProviderError({
          code: 'INVALID_RESPONSE',
          providerId: params.providerId,
          retryable: false,
          message: err.message,
        });
      }

      if (err instanceof ChatProviderError) {
        lastError = err;
        if (err.retryable && attempt < maxRetries) {
          const backoffMs = err.retryAfterMs ?? Math.min(500 * 2 ** attempt, 4_000);
          await sleep(backoffMs, params.signal);
          continue;
        }
        throw err;
      }

      if (params.signal?.aborted) {
        throw new ChatProviderError({
          code: 'STREAM_INTERRUPTED',
          providerId: params.providerId,
          retryable: false,
          message: 'Chat request was cancelled.',
        });
      }

      const isTimeout =
        timeoutController.signal.aborted ||
        (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError'));

      const mapped = new ChatProviderError({
        code: isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
        providerId: params.providerId,
        retryable: !isTimeout,
        message: isTimeout
          ? `Chat provider request timed out after ${params.timeoutMs} ms.`
          : `Network failure communicating with chat provider: ${redactSecretsFromText(
              err instanceof Error ? err.message : 'Request failed',
              knownSecrets,
            )}.`,
      });
      lastError = mapped;

      if (mapped.retryable && attempt < maxRetries) {
        await sleep(Math.min(500 * 2 ** attempt, 3_000), params.signal);
        continue;
      }
      throw mapped;
    } finally {
      clearTimeout(timer);
    }
  }

  throw (
    lastError ??
    new ChatProviderError({
      code: 'NETWORK_ERROR',
      providerId: params.providerId,
      retryable: false,
      message: 'Chat request failed after retries.',
    })
  );
}

/**
 * Streams SSE JSON events (`data: {...}`) from an online chat completion endpoint.
 * Handles fragmented UTF-8 chunks, `data: [DONE]`, mid-stream JSON errors, and aborts.
 */
export async function* postChatSseStream(params: {
  url: string;
  headers: Record<string, string>;
  body: unknown;
  timeoutMs: number;
  providerId: string;
  fetchImpl?: ChatFetchLike;
  signal?: AbortSignal;
  knownSecrets?: string[];
}): AsyncIterable<Record<string, unknown>> {
  const fetchFn = params.fetchImpl ?? fetch;
  const knownSecrets = params.knownSecrets ?? [];

  if (params.signal?.aborted) {
    throw new ChatProviderError({
      code: 'STREAM_INTERRUPTED',
      providerId: params.providerId,
      retryable: false,
      message: 'Chat generation was cancelled.',
    });
  }

  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), params.timeoutMs);
  const combinedSignal = params.signal
    ? AbortSignal.any([params.signal, timeoutController.signal])
    : timeoutController.signal;

  let response: Response;
  try {
    if (!params.fetchImpl) {
      await assertResolvedPublicHostname(params.url);
    }

    response = await fetchFn(params.url, {
      method: 'POST',
      headers: {
        Accept: 'text/event-stream, application/json',
        ...params.headers,
      },
      body: JSON.stringify(params.body),
      signal: combinedSignal,
      redirect: 'error',
    });
  } catch (err) {
    clearTimeout(timer);
    if (err instanceof SsrfValidationError) {
      throw new ChatProviderError({
        code: 'INVALID_CONFIG',
        providerId: params.providerId,
        retryable: false,
        message: err.message,
      });
    }
    if (params.signal?.aborted) {
      throw new ChatProviderError({
        code: 'STREAM_INTERRUPTED',
        providerId: params.providerId,
        retryable: false,
        message: 'Chat generation was cancelled.',
      });
    }
    const isTimeout =
      timeoutController.signal.aborted ||
      (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError'));
    throw new ChatProviderError({
      code: isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
      providerId: params.providerId,
      retryable: !isTimeout,
      message: isTimeout
        ? `Chat provider stream timed out after ${params.timeoutMs} ms.`
        : `Network error opening chat stream: ${redactSecretsFromText(
            err instanceof Error ? err.message : 'Request failed',
            knownSecrets,
          )}.`,
    });
  }

  if (!response.ok) {
    const rawErrText = await readBoundedResponseText(response, MAX_CHAT_ERROR_BYTES).catch(
      () => '',
    );
    clearTimeout(timer);
    let parsedErr: unknown = null;
    if (rawErrText.trim()) {
      try {
        parsedErr = JSON.parse(rawErrText);
      } catch {
        parsedErr = { message: rawErrText };
      }
    }
    throw mapHttpFailureToChatError({
      status: response.status,
      payload: parsedErr,
      providerId: params.providerId,
      retryAfterHeader: response.headers.get('retry-after'),
      knownSecrets,
    });
  }

  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
  if (contentType.includes('application/json') && !contentType.includes('text/event-stream')) {
    try {
      const rawText = await readBoundedResponseText(response, MAX_CHAT_RESPONSE_BYTES);
      const parsed = JSON.parse(rawText) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        if (record.error) {
          throw new ChatProviderError({
            code: 'PROVIDER_ERROR',
            providerId: params.providerId,
            message:
              extractSafeChatRemoteMessage(record, knownSecrets) ||
              'Chat provider returned an error payload.',
          });
        }
        yield record;
        return;
      }
    } catch (err) {
      if (err instanceof ChatProviderError) throw err;
      throw new ChatProviderError({
        code: 'INVALID_RESPONSE',
        providerId: params.providerId,
        message: 'Chat provider returned invalid JSON instead of an SSE stream.',
      });
    } finally {
      clearTimeout(timer);
    }
  }

  if (!response.body) {
    clearTimeout(timer);
    throw new ChatProviderError({
      code: 'STREAM_INTERRUPTED',
      providerId: params.providerId,
      message: 'Chat provider response did not include a readable stream body.',
    });
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let sawDone = false;

  const parseEventBlock = (block: string): Record<string, unknown> | 'DONE' | null => {
    const dataLines: string[] = [];
    for (const rawLine of block.split(/\r?\n/)) {
      if (!rawLine || rawLine.startsWith(':')) continue;
      if (rawLine.startsWith('data:')) {
        dataLines.push(rawLine.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return null;
    const dataStr = dataLines.join('\n').trim();
    if (!dataStr) return null;
    if (dataStr === '[DONE]') return 'DONE';

    let parsed: unknown;
    try {
      parsed = JSON.parse(dataStr);
    } catch {
      throw new ChatProviderError({
        code: 'INVALID_RESPONSE',
        providerId: params.providerId,
        message: 'Received malformed JSON event in chat stream.',
      });
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ChatProviderError({
        code: 'INVALID_RESPONSE',
        providerId: params.providerId,
        message: 'Received non-object payload in chat stream.',
      });
    }

    const record = parsed as Record<string, unknown>;
    if (record.error) {
      throw new ChatProviderError({
        code: 'PROVIDER_ERROR',
        providerId: params.providerId,
        message:
          extractSafeChatRemoteMessage(record, knownSecrets) ||
          'Chat provider emitted an error during streaming.',
      });
    }

    return record;
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > MAX_CHAT_SSE_BUFFER_BYTES) {
        throw new ChatProviderError({
          code: 'INVALID_RESPONSE',
          providerId: params.providerId,
          message: 'Upstream chat SSE stream exceeded maximum event buffer size.',
        });
      }

      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = parts.pop() ?? '';

      for (const part of parts) {
        const event = parseEventBlock(part);
        if (event === 'DONE') {
          sawDone = true;
          return;
        }
        if (event) {
          yield event;
        }
      }
    }

    buffer += decoder.decode();
    if (!sawDone && buffer.trim().length > 0) {
      const trailing = parseEventBlock(buffer);
      if (trailing && trailing !== 'DONE') {
        yield trailing;
      }
    }
  } catch (err) {
    if (err instanceof ChatProviderError) throw err;
    if (params.signal?.aborted) {
      throw new ChatProviderError({
        code: 'STREAM_INTERRUPTED',
        providerId: params.providerId,
        message: 'Chat generation was cancelled.',
      });
    }
    if (timeoutController.signal.aborted) {
      throw new ChatProviderError({
        code: 'TIMEOUT',
        providerId: params.providerId,
        message: `Chat stream timed out after ${params.timeoutMs} ms.`,
      });
    }
    throw new ChatProviderError({
      code: 'STREAM_INTERRUPTED',
      providerId: params.providerId,
      message: `Chat stream interrupted: ${redactSecretsFromText(
        err instanceof Error ? err.message : 'Stream read failed',
        knownSecrets,
      )}.`,
    });
  } finally {
    clearTimeout(timer);
    try {
      await reader.cancel();
    } catch {
      // Ignore cleanup errors on closed stream
    }
  }
}
