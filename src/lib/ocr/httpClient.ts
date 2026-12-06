import { redactSecretsFromText } from '@/lib/security/encryption';
import {
  readBoundedResponseText,
  ResponseTooLargeError,
} from '@/lib/security/http';
import {
  assertResolvedPublicHostname,
  SsrfValidationError,
} from '@/lib/security/ssrf';
import { type OcrFetchLike, OcrProviderError } from './types';

const MAX_OCR_RESPONSE_BYTES = 16 * 1024 * 1024; // 16 MB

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

export function extractSafeOcrRemoteMessage(
  payload: unknown,
  knownSecrets: string[],
): string | undefined {
  if (!payload) return undefined;
  if (typeof payload === 'string') {
    return redactSecretsFromText(payload, knownSecrets).slice(0, 320);
  }
  if (typeof payload !== 'object') return undefined;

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
  } else if (Array.isArray(record.ErrorMessage) && record.ErrorMessage.length > 0) {
    rawMessage = String(record.ErrorMessage[0]);
  } else if (typeof record.ErrorMessage === 'string') {
    rawMessage = record.ErrorMessage;
  }

  if (!rawMessage) return undefined;
  return redactSecretsFromText(rawMessage, knownSecrets).slice(0, 320);
}

export function mapHttpFailureToOcrError(params: {
  status: number;
  payload: unknown;
  providerId: string;
  retryAfterHeader: string | null;
  knownSecrets?: string[];
}): OcrProviderError {
  const { status, payload, providerId, retryAfterHeader, knownSecrets = [] } = params;
  const remoteMsg = extractSafeOcrRemoteMessage(payload, knownSecrets);
  const suffix = remoteMsg ? ` (${remoteMsg})` : '';

  if (status === 401 || status === 403) {
    return new OcrProviderError({
      code: 'INVALID_CREDENTIALS',
      providerId,
      statusCode: status,
      retryable: false,
      message: `OCR provider rejected API credentials with HTTP ${status}${suffix}.`,
    });
  }

  if (status === 429) {
    return new OcrProviderError({
      code: 'RATE_LIMITED',
      providerId,
      statusCode: 429,
      retryable: true,
      retryAfterMs: parseRetryAfterMs(retryAfterHeader),
      message: `OCR provider rate limit exceeded (HTTP 429)${suffix}.`,
    });
  }

  if (
    status === 404 ||
    (status === 400 &&
      remoteMsg &&
      /model|not found|does not exist|unknown model/i.test(remoteMsg))
  ) {
    return new OcrProviderError({
      code: 'MODEL_UNAVAILABLE',
      providerId,
      statusCode: status,
      retryable: false,
      message: `OCR endpoint or model is unavailable (HTTP ${status})${suffix}.`,
    });
  }

  if (status >= 500 || status === 408) {
    return new OcrProviderError({
      code: 'PROVIDER_ERROR',
      providerId,
      statusCode: status,
      retryable: true,
      message: `OCR provider returned transient server error HTTP ${status}${suffix}.`,
    });
  }

  return new OcrProviderError({
    code: 'PROVIDER_ERROR',
    providerId,
    statusCode: status,
    retryable: false,
    message: `OCR provider request failed with HTTP ${status}${suffix}.`,
  });
}

export async function postOcrRequest(params: {
  url: string;
  headers: Record<string, string>;
  buildBody: () => BodyInit;
  timeoutMs: number;
  providerId: string;
  fetchImpl?: OcrFetchLike;
  signal?: AbortSignal;
  maxRetries?: number;
  knownSecrets?: string[];
}): Promise<unknown> {
  const fetchFn = params.fetchImpl ?? fetch;
  const maxRetries = Math.min(Math.max(params.maxRetries ?? 2, 0), 5);
  const knownSecrets = params.knownSecrets ?? [];

  let lastError: OcrProviderError | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (params.signal?.aborted) {
      throw new OcrProviderError({
        code: 'OCR_CANCELLED',
        providerId: params.providerId,
        retryable: false,
        message: 'OCR request was cancelled.',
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
        body: params.buildBody(),
        signal: combinedSignal,
        redirect: 'error',
      });

      const rawText = await readBoundedResponseText(response, MAX_OCR_RESPONSE_BYTES);
      let parsed: unknown = null;
      if (rawText.trim().length > 0) {
        try {
          parsed = JSON.parse(rawText);
        } catch {
          const ct = (response.headers.get('content-type') ?? '').toLowerCase();
          if (response.ok && ct.includes('text/plain')) {
            return { text: rawText };
          }
          if (response.ok) {
            throw new OcrProviderError({
              code: 'INVALID_RESPONSE',
              providerId: params.providerId,
              statusCode: response.status,
              retryable: false,
              message: 'OCR provider returned a non-JSON response payload.',
            });
          }
          parsed = { message: rawText };
        }
      }

      if (!response.ok) {
        const mapped = mapHttpFailureToOcrError({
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
        throw new OcrProviderError({
          code: 'INVALID_RESPONSE',
          providerId: params.providerId,
          statusCode: response.status,
          retryable: false,
          message: 'OCR provider returned an empty or malformed response.',
        });
      }

      return parsed;
    } catch (err) {
      if (err instanceof SsrfValidationError) {
        throw new OcrProviderError({
          code: 'INVALID_CONFIG',
          providerId: params.providerId,
          retryable: false,
          message: err.message,
        });
      }

      if (err instanceof ResponseTooLargeError) {
        throw new OcrProviderError({
          code: 'INVALID_RESPONSE',
          providerId: params.providerId,
          retryable: false,
          message: err.message,
        });
      }

      if (err instanceof OcrProviderError) {
        lastError = err;
        if (err.retryable && attempt < maxRetries) {
          const backoffMs = err.retryAfterMs ?? Math.min(500 * 2 ** attempt, 4_000);
          await sleep(backoffMs, params.signal);
          continue;
        }
        throw err;
      }

      if (params.signal?.aborted) {
        throw new OcrProviderError({
          code: 'OCR_CANCELLED',
          providerId: params.providerId,
          retryable: false,
          message: 'OCR request was cancelled.',
        });
      }

      const isTimeout =
        timeoutController.signal.aborted ||
        (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError'));

      const mapped = new OcrProviderError({
        code: isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
        providerId: params.providerId,
        retryable: true,
        message: isTimeout
          ? `OCR provider request timed out after ${params.timeoutMs} ms.`
          : `Network failure communicating with OCR provider: ${redactSecretsFromText(
              err instanceof Error ? err.message : 'Request failed',
              knownSecrets,
            )}.`,
      });
      lastError = mapped;

      if (attempt < maxRetries) {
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
    new OcrProviderError({
      code: 'NETWORK_ERROR',
      providerId: params.providerId,
      retryable: false,
      message: 'OCR request failed after retries.',
    })
  );
}
