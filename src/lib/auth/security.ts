import { NextResponse } from 'next/server';
import { ChatProviderError } from '@/lib/chat/types';
import { EnvironmentConfigurationError } from '@/lib/config/env';
import { EmbeddingProviderError } from '@/lib/embeddings/types';
import { OcrProviderError } from '@/lib/ocr/types';
import {
  CredentialEncryptionError,
  redactSecretsFromText,
} from '@/lib/security/encryption';
import {
  BadRequestError,
  PayloadTooLargeError,
} from '@/lib/security/http';
import { logSecurityEvent } from '@/lib/security/logger';
import {
  buildRateLimitHeaders,
  RateLimitError,
} from '@/lib/security/rateLimiter';
import { ObjectStorageError } from '@/lib/storage/s3Adapter';

function getAllowedRequestHosts(request: Request): Set<string> {
  const allowedHosts = new Set<string>();
  const forwardedHost = request.headers.get('x-forwarded-host');
  const host = request.headers.get('host');
  if (forwardedHost) allowedHosts.add(forwardedHost.split(',')[0].trim().toLowerCase());
  if (host) allowedHosts.add(host.trim().toLowerCase());

  for (const envKey of ['APP_URL', 'BETTER_AUTH_URL'] as const) {
    const val = process.env[envKey];
    if (val) {
      try {
        allowedHosts.add(new URL(val).host.toLowerCase());
      } catch {
        // Ignore malformed optional URL
      }
    }
  }
  return allowedHosts;
}

export function assertSameOriginMutation(request: Request): NextResponse | null {
  const method = request.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return null;
  }

  const secFetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    logSecurityEvent('warn', 'csrf_cross_site_fetch_metadata_rejected', {
      method,
      secFetchSite,
    });
    return NextResponse.json(
      { error: 'Cross-site state-changing request rejected.', code: 'FORBIDDEN_ORIGIN' },
      { status: 403 },
    );
  }

  const allowedHosts = getAllowedRequestHosts(request);
  const originHeader = request.headers.get('origin');
  const refererHeader = request.headers.get('referer');

  if (originHeader) {
    let originHost: string;
    try {
      originHost = new URL(originHeader).host.toLowerCase();
    } catch {
      return NextResponse.json(
        { error: 'Invalid request Origin header.', code: 'FORBIDDEN_ORIGIN' },
        { status: 403 },
      );
    }

    if (!allowedHosts.has(originHost)) {
      logSecurityEvent('warn', 'csrf_origin_mismatch_rejected', {
        method,
        originHost,
      });
      return NextResponse.json(
        { error: 'Cross-origin state-changing request rejected.', code: 'FORBIDDEN_ORIGIN' },
        { status: 403 },
      );
    }
    return null;
  }

  if (refererHeader) {
    let refererHost: string;
    try {
      refererHost = new URL(refererHeader).host.toLowerCase();
    } catch {
      return NextResponse.json(
        { error: 'Invalid request Referer header.', code: 'FORBIDDEN_ORIGIN' },
        { status: 403 },
      );
    }

    if (!allowedHosts.has(refererHost)) {
      logSecurityEvent('warn', 'csrf_referer_mismatch_rejected', {
        method,
        refererHost,
      });
      return NextResponse.json(
        { error: 'Cross-origin Referer rejected.', code: 'FORBIDDEN_ORIGIN' },
        { status: 403 },
      );
    }
    return null;
  }

  // Cookie-authenticated browser mutations that strip both Origin and Referer
  // (e.g. via Referrer-Policy: no-referrer or sandboxed cross-site forms) must be blocked
  // unless Sec-Fetch-Site proves same-origin execution.
  const hasCookieHeader = Boolean(request.headers.get('cookie')?.trim());
  if (hasCookieHeader && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    logSecurityEvent('warn', 'csrf_missing_origin_with_cookie_rejected', {
      method,
      secFetchSite: secFetchSite ?? 'missing',
    });
    return NextResponse.json(
      {
        error: 'Origin or Referer header is required for authenticated state-changing requests.',
        code: 'FORBIDDEN_ORIGIN',
      },
      { status: 403 },
    );
  }

  return null;
}

export function toSafeApiErrorResponse(
  err: unknown,
  fallbackMessage = 'An unexpected server error occurred.',
): NextResponse {
  if (err instanceof EnvironmentConfigurationError) {
    return NextResponse.json(
      {
        error: err.message,
        code: 'BACKEND_NOT_CONFIGURED',
        missingEnvVars: err.missingVars,
      },
      { status: 503 },
    );
  }

  if (err instanceof UnauthorizedError) {
    return NextResponse.json(
      { error: err.message, code: 'UNAUTHORIZED' },
      { status: 401 },
    );
  }

  if (err instanceof RateLimitError) {
    return NextResponse.json(
      {
        error: err.message,
        code: err.code,
        retryAfterSeconds: err.retryAfterSeconds,
      },
      {
        status: 429,
        headers: buildRateLimitHeaders(err),
      },
    );
  }

  if (err instanceof PayloadTooLargeError) {
    return NextResponse.json(
      { error: err.message, code: err.code },
      { status: 413 },
    );
  }

  if (err instanceof BadRequestError) {
    return NextResponse.json(
      { error: err.message, code: err.code },
      { status: 400 },
    );
  }

  if (err instanceof CredentialEncryptionError) {
    return NextResponse.json(
      {
        error: redactSecretsFromText(err.message),
        code: 'CREDENTIAL_ENCRYPTION_ERROR',
      },
      { status: 503 },
    );
  }

  if (err instanceof EmbeddingProviderError) {
    const statusMap: Record<EmbeddingProviderError['code'], number> = {
      EMBEDDING_NOT_CONFIGURED: 422,
      INVALID_CONFIG: 400,
      MISSING_API_KEY: 400,
      INVALID_CREDENTIALS: 401,
      MODEL_UNAVAILABLE: 400,
      RATE_LIMITED: 429,
      TIMEOUT: 504,
      NETWORK_ERROR: 502,
      INVALID_RESPONSE: 502,
      DIMENSION_MISMATCH: 422,
      PROVIDER_ERROR: 502,
    };
    return NextResponse.json(
      {
        error: redactSecretsFromText(err.message),
        code: err.code,
        providerId: err.providerId,
        retryable: err.retryable,
        ...(err.retryAfterMs !== undefined ? { retryAfterMs: err.retryAfterMs } : {}),
      },
      { status: statusMap[err.code] ?? 502 },
    );
  }

  if (err instanceof ChatProviderError) {
    const statusMap: Record<ChatProviderError['code'], number> = {
      CHAT_NOT_CONFIGURED: 422,
      INVALID_CONFIG: 400,
      MISSING_API_KEY: 400,
      INVALID_CREDENTIALS: 401,
      MODEL_UNAVAILABLE: 400,
      RATE_LIMITED: 429,
      TIMEOUT: 504,
      NETWORK_ERROR: 502,
      INVALID_RESPONSE: 502,
      STREAM_INTERRUPTED: 502,
      PROVIDER_ERROR: 502,
      DOCUMENT_NOT_INDEXED: 422,
      EMPTY_DOCUMENT_CONTEXT: 400,
    };
    return NextResponse.json(
      {
        error: redactSecretsFromText(err.message),
        code: err.code,
        providerId: err.providerId,
        retryable: err.retryable,
        ...(err.retryAfterMs !== undefined ? { retryAfterMs: err.retryAfterMs } : {}),
      },
      { status: statusMap[err.code] ?? 502 },
    );
  }

  if (err instanceof OcrProviderError) {
    const statusMap: Record<OcrProviderError['code'], number> = {
      OCR_NOT_CONFIGURED: 422,
      INVALID_CONFIG: 400,
      MISSING_API_KEY: 400,
      INVALID_CREDENTIALS: 401,
      RATE_LIMITED: 429,
      TIMEOUT: 504,
      NETWORK_ERROR: 502,
      INVALID_RESPONSE: 502,
      MODEL_UNAVAILABLE: 400,
      PROVIDER_ERROR: 502,
      OCR_CANCELLED: 409,
      UNSUPPORTED_FORMAT: 400,
      PAGE_LIMIT_EXCEEDED: 400,
    };
    return NextResponse.json(
      {
        error: redactSecretsFromText(err.message),
        code: err.code,
        providerId: err.providerId,
        retryable: err.retryable,
        ...(err.retryAfterMs !== undefined ? { retryAfterMs: err.retryAfterMs } : {}),
      },
      { status: statusMap[err.code] ?? 502 },
    );
  }

  if (err instanceof ObjectStorageError) {
    const status =
      err.code === 'STORAGE_UNAVAILABLE'
        ? 503
        : err.code === 'NOT_FOUND'
          ? 404
          : err.code === 'INVALID_KEY'
            ? 400
            : 502;
    return NextResponse.json(
      { error: redactSecretsFromText(err.message), code: err.code },
      { status },
    );
  }

  logSecurityEvent('error', 'unhandled_api_error', {
    errorMessage: err instanceof Error ? err.message : 'Unknown error',
  });
  return NextResponse.json(
    { error: fallbackMessage, code: 'INTERNAL_ERROR' },
    { status: 500 },
  );
}

export class UnauthorizedError extends Error {
  constructor(message = 'Authentication required. Please sign in to continue.') {
    super(message);
    this.name = 'UnauthorizedError';
  }
}
