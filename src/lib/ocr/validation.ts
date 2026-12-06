import {
  normalizeEndpointPath,
  validateCustomHeaders,
  validateOnlineBaseUrl,
} from '@/lib/embeddings/fingerprint';
import { EmbeddingProviderError } from '@/lib/embeddings/types';
import {
  filterSafeCustomHeaders,
  isAllowedOutboundHeaderName,
} from '@/lib/security/http';
import { type OcrProviderConfig, OcrProviderError } from './types';

const FORBIDDEN_LOCAL_OCR_IDS = new Set([
  'ollama',
  'local',
  'tesseract-local',
  'paddleocr-local',
  'easyocr',
  'llama.cpp',
  'llamacpp',
]);

function mapFingerprintError(err: unknown, providerId: string): OcrProviderError {
  if (err instanceof OcrProviderError) return err;
  if (err instanceof EmbeddingProviderError) {
    return new OcrProviderError({
      code: err.code === 'MISSING_API_KEY' ? 'MISSING_API_KEY' : 'INVALID_CONFIG',
      providerId,
      message: err.message
        .replace(/embedding/gi, 'OCR')
        .replace(/\/embeddings/g, '/ocr'),
    });
  }
  return new OcrProviderError({
    code: 'INVALID_CONFIG',
    providerId,
    message: err instanceof Error ? err.message : 'Invalid OCR provider configuration.',
  });
}

export function validateOcrOnlineBaseUrl(
  rawUrl: string,
  providerId: string,
  options?: { allowPrivateUrlsForTest?: boolean },
): string {
  try {
    return validateOnlineBaseUrl(rawUrl, providerId, options);
  } catch (err) {
    throw mapFingerprintError(err, providerId);
  }
}

export function normalizeOcrEndpointPath(
  rawPath: string,
  providerId: string,
  fallback = '/ocr',
): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return fallback;
  try {
    return normalizeEndpointPath(trimmed, providerId);
  } catch (err) {
    throw mapFingerprintError(err, providerId);
  }
}

export function validateOcrCustomHeaders(
  headers: Record<string, string> | undefined,
  providerId: string,
): Record<string, string> | undefined {
  if (headers) {
    for (const key of Object.keys(headers)) {
      if (key.trim().toLowerCase() === 'cookie') {
        throw new OcrProviderError({
          code: 'INVALID_CONFIG',
          providerId,
          message: 'Header "Cookie" cannot be overridden.',
        });
      }
    }
  }
  try {
    return validateCustomHeaders(headers, providerId);
  } catch (err) {
    throw mapFingerprintError(err, providerId);
  }
}

export function validateCommonOcrConfig(
  config: OcrProviderConfig,
  options?: {
    allowPrivateUrlsForTest?: boolean;
    requireApiKey?: boolean;
    requireModel?: boolean;
  },
): void {
  const providerId = config.providerId?.trim().toLowerCase();
  if (!providerId) {
    throw new OcrProviderError({
      code: 'INVALID_CONFIG',
      providerId: 'unknown',
      message: 'OCR provider identifier is required.',
    });
  }

  if (FORBIDDEN_LOCAL_OCR_IDS.has(providerId)) {
    throw new OcrProviderError({
      code: 'INVALID_CONFIG',
      providerId,
      message: `Provider "${providerId}" is out of scope. DocMind AI requires online cloud-hosted OCR APIs.`,
    });
  }

  validateOcrOnlineBaseUrl(config.baseUrl, providerId, {
    allowPrivateUrlsForTest: options?.allowPrivateUrlsForTest,
  });
  normalizeOcrEndpointPath(config.endpointPath || '/ocr', providerId);
  validateOcrCustomHeaders(config.customHeaders, providerId);

  if (options?.requireModel && (!config.model || config.model.trim().length === 0)) {
    throw new OcrProviderError({
      code: 'INVALID_CONFIG',
      providerId,
      message: 'An OCR model identifier is required for this adapter.',
    });
  }

  if (
    !Number.isFinite(config.timeoutMs) ||
    config.timeoutMs < 1_000 ||
    config.timeoutMs > 180_000
  ) {
    throw new OcrProviderError({
      code: 'INVALID_CONFIG',
      providerId,
      message: 'OCR request timeout must be between 1,000 ms and 180,000 ms.',
    });
  }

  if (!Number.isInteger(config.maxRetries) || config.maxRetries < 0 || config.maxRetries > 5) {
    throw new OcrProviderError({
      code: 'INVALID_CONFIG',
      providerId,
      message: 'OCR max retries must be an integer between 0 and 5.',
    });
  }

  const requireApiKey = options?.requireApiKey ?? true;
  if (requireApiKey && (!config.apiKey || config.apiKey.trim().length === 0)) {
    throw new OcrProviderError({
      code: 'MISSING_API_KEY',
      providerId,
      message:
        'An online OCR API key is required. Configure your own provider credentials in Settings or OCR_* environment variables.',
    });
  }
}

export function buildOcrRequestUrl(baseUrl: string, endpointPath: string): string {
  const cleanBase = baseUrl.trim().replace(/\/+$/, '');
  const cleanPath = endpointPath.trim().startsWith('/')
    ? endpointPath.trim()
    : `/${endpointPath.trim()}`;
  return `${cleanBase}${cleanPath}`;
}

export function buildOcrAuthHeaders(config: OcrProviderConfig): Record<string, string> {
  const headers: Record<string, string> = {};
  const opts = config.providerOptions ?? {};
  const rawAuthHeader =
    typeof opts.authHeaderName === 'string' && opts.authHeaderName.trim().length > 0
      ? opts.authHeaderName.trim()
      : 'Authorization';
  const authHeaderName = isAllowedOutboundHeaderName(rawAuthHeader)
    ? rawAuthHeader
    : 'Authorization';
  const authScheme =
    typeof opts.authScheme === 'string' && opts.authScheme.trim().length > 0
      ? opts.authScheme.trim().replace(/[\r\n\0]+/g, '')
      : 'Bearer';

  if (config.apiKey && config.apiKey.trim().length > 0 && authScheme.toLowerCase() !== 'none') {
    headers[authHeaderName] =
      authScheme.toLowerCase() === 'raw'
        ? config.apiKey.trim()
        : `${authScheme} ${config.apiKey.trim()}`;
  }

  const safeCustom = filterSafeCustomHeaders(config.customHeaders);
  for (const [k, v] of Object.entries(safeCustom)) {
    headers[k] = v;
  }

  return headers;
}
