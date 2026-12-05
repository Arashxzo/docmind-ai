import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import {
  type EmbeddingNormalizationStrategy,
  type EmbeddingProviderConfig,
  EmbeddingProviderError,
} from './types';

const FORBIDDEN_LOCAL_PROVIDER_IDS = new Set([
  'ollama',
  'local',
  'llama.cpp',
  'llamacpp',
  'transformers.js',
  'onnx',
  'vllm-local',
]);

function isPrivateOrLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower === 'localhost' ||
    lower === 'localhost.localdomain' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === '0.0.0.0' ||
    lower === '::' ||
    lower === '::1'
  ) {
    return true;
  }

  const ipVersion = isIP(lower);
  if (ipVersion === 4) {
    const octets = lower.split('.').map((n) => Number.parseInt(n, 10));
    if (octets.length !== 4 || octets.some((n) => Number.isNaN(n))) return true;
    const [a, b] = octets;
    if (a === 127) return true; // Loopback 127.0.0.0/8
    if (a === 10) return true; // RFC1918 10.0.0.0/8
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918 172.16.0.0/12
    if (a === 192 && b === 168) return true; // RFC1918 192.168.0.0/16
    if (a === 169 && b === 254) return true; // Link-local / cloud metadata 169.254.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 0) return true;
  }

  if (ipVersion === 6) {
    if (
      lower === '::1' ||
      lower.startsWith('fe80:') ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('::ffff:127.') ||
      lower.startsWith('::ffff:10.') ||
      lower.startsWith('::ffff:169.254.') ||
      lower.startsWith('::ffff:192.168.')
    ) {
      return true;
    }
  }

  return false;
}

export function validateOnlineBaseUrl(
  rawUrl: string,
  providerId: string,
  options?: { allowPrivateUrlsForTest?: boolean },
): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new EmbeddingProviderError({
      code: 'INVALID_CONFIG',
      providerId,
      message: 'API base URL is required for online embedding providers.',
    });
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new EmbeddingProviderError({
      code: 'INVALID_CONFIG',
      providerId,
      message: 'Invalid API base URL. Expected a valid https:// cloud endpoint URL.',
    });
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new EmbeddingProviderError({
      code: 'INVALID_CONFIG',
      providerId,
      message: 'Unsupported API base URL protocol. Only HTTPS (and HTTP in non-private test setups) is allowed.',
    });
  }

  if (parsed.username || parsed.password) {
    throw new EmbeddingProviderError({
      code: 'INVALID_CONFIG',
      providerId,
      message: 'API base URL must not embed credentials in the URL. Provide API keys separately.',
    });
  }

  if (parsed.port === '11434' || parsed.hostname.toLowerCase().includes('ollama')) {
    throw new EmbeddingProviderError({
      code: 'INVALID_CONFIG',
      providerId,
      message:
        'Local model runtimes such as Ollama are not supported. DocMind AI requires online cloud-hosted embedding APIs.',
    });
  }

  if (!options?.allowPrivateUrlsForTest && isPrivateOrLoopbackHostname(parsed.hostname)) {
    throw new EmbeddingProviderError({
      code: 'INVALID_CONFIG',
      providerId,
      message:
        'Private, loopback, and local network addresses are blocked. Configure an online, cloud-hosted HTTPS embedding API endpoint.',
    });
  }

  if (!options?.allowPrivateUrlsForTest && parsed.protocol !== 'https:') {
    throw new EmbeddingProviderError({
      code: 'INVALID_CONFIG',
      providerId,
      message: 'Online cloud embedding providers must use https:// endpoints.',
    });
  }

  return parsed.toString().replace(/\/+$/, '');
}

export function normalizeEndpointPath(rawPath: string, providerId: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return '/embeddings';
  if (trimmed.includes('://') || /[\r\n\0]/.test(trimmed)) {
    throw new EmbeddingProviderError({
      code: 'INVALID_CONFIG',
      providerId,
      message: 'Endpoint path must be a relative path such as /embeddings.',
    });
  }
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

export function validateCustomHeaders(
  headers: Record<string, string> | undefined,
  providerId: string,
): Record<string, string> | undefined {
  if (!headers) return undefined;
  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const k = key.trim();
    const v = String(value).trim();
    if (!k) continue;
    if (/[\r\n\0:]/.test(k) || /[\r\n\0]/.test(v)) {
      throw new EmbeddingProviderError({
        code: 'INVALID_CONFIG',
        providerId,
        message: `Invalid HTTP header "${k}". Headers cannot contain control or newline characters.`,
      });
    }
    const lower = k.toLowerCase();
    if (lower === 'host' || lower === 'content-length') {
      throw new EmbeddingProviderError({
        code: 'INVALID_CONFIG',
        providerId,
        message: `Header "${k}" cannot be overridden.`,
      });
    }
    cleaned[k] = v;
  }
  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

export function validateCommonEmbeddingConfig(
  config: EmbeddingProviderConfig,
  options?: { allowPrivateUrlsForTest?: boolean; requireApiKey?: boolean },
): void {
  const providerId = config.providerId?.trim().toLowerCase();
  if (!providerId) {
    throw new EmbeddingProviderError({
      code: 'INVALID_CONFIG',
      providerId: 'unknown',
      message: 'Provider identifier is required.',
    });
  }

  if (FORBIDDEN_LOCAL_PROVIDER_IDS.has(providerId)) {
    throw new EmbeddingProviderError({
      code: 'INVALID_CONFIG',
      providerId,
      message: `Provider "${providerId}" is out of scope. DocMind AI supports online cloud-hosted AI embedding providers exclusively.`,
    });
  }

  validateOnlineBaseUrl(config.baseUrl, providerId, {
    allowPrivateUrlsForTest: options?.allowPrivateUrlsForTest,
  });
  normalizeEndpointPath(config.endpointPath || '/embeddings', providerId);
  validateCustomHeaders(config.customHeaders, providerId);

  if (!config.model || config.model.trim().length === 0) {
    throw new EmbeddingProviderError({
      code: 'INVALID_CONFIG',
      providerId,
      message: 'Embedding model identifier is required.',
    });
  }

  if (
    !Number.isInteger(config.dimensions) ||
    config.dimensions < 1 ||
    config.dimensions > 16384
  ) {
    throw new EmbeddingProviderError({
      code: 'INVALID_CONFIG',
      providerId,
      message: 'Embedding dimensions must be an integer between 1 and 16384.',
    });
  }

  if (
    !Number.isFinite(config.timeoutMs) ||
    config.timeoutMs < 500 ||
    config.timeoutMs > 120_000
  ) {
    throw new EmbeddingProviderError({
      code: 'INVALID_CONFIG',
      providerId,
      message: 'Request timeout must be between 500 ms and 120,000 ms.',
    });
  }

  if (!Number.isInteger(config.batchSize) || config.batchSize < 1 || config.batchSize > 256) {
    throw new EmbeddingProviderError({
      code: 'INVALID_CONFIG',
      providerId,
      message: 'Batch size must be an integer between 1 and 256.',
    });
  }

  const requireApiKey = options?.requireApiKey ?? true;
  if (requireApiKey && (!config.apiKey || config.apiKey.trim().length === 0)) {
    throw new EmbeddingProviderError({
      code: 'MISSING_API_KEY',
      providerId,
      message: 'An online provider API key is required. Configure your own provider credentials in Settings or server environment variables.',
    });
  }
}

function stableSortJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableSortJson);
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return Object.fromEntries(entries.map(([k, v]) => [k, stableSortJson(v)]));
  }
  return value;
}

/**
 * Generates a deterministic configuration fingerprint identifying compatible embedding spaces.
 * Intentionally excludes credentials (apiKey), customHeaders, displayName, timeoutMs, and batchSize
 * so rotating API keys or adjusting batching does NOT invalidate stored vectors.
 */
export function computeEmbeddingFingerprint(
  config: Pick<
    EmbeddingProviderConfig,
    | 'providerId'
    | 'baseUrl'
    | 'endpointPath'
    | 'model'
    | 'dimensions'
    | 'normalizationStrategy'
    | 'embeddingVersion'
    | 'providerOptions'
  >,
): string {
  const normalizedBaseUrl = config.baseUrl.trim().replace(/\/+$/, '').toLowerCase();
  const normalizedEndpoint = (config.endpointPath || '/embeddings').trim();
  const compatibilityOptions = config.providerOptions
    ? {
        outputDimensionality: config.providerOptions.outputDimensionality,
        taskType: config.providerOptions.taskType,
        inputType: config.providerOptions.inputType,
        requestFormat: config.providerOptions.requestFormat,
      }
    : undefined;

  const canonical = JSON.stringify(
    stableSortJson({
      providerId: config.providerId.trim().toLowerCase(),
      baseUrl: normalizedBaseUrl,
      endpointPath: normalizedEndpoint.startsWith('/') ? normalizedEndpoint : `/${normalizedEndpoint}`,
      model: config.model.trim(),
      dimensions: config.dimensions,
      normalizationStrategy: config.normalizationStrategy ?? 'none',
      embeddingVersion: (config.embeddingVersion || 'v1').trim(),
      compatibilityOptions,
    }),
  );

  const digest = createHash('sha256').update(canonical).digest('hex').slice(0, 24);
  return `emb_${digest}`;
}

export function validateAndNormalizeVector(
  raw: unknown,
  expectedDimensions: number,
  normalizationStrategy: EmbeddingNormalizationStrategy,
  providerId: string,
): number[] {
  if (!Array.isArray(raw)) {
    throw new EmbeddingProviderError({
      code: 'INVALID_RESPONSE',
      providerId,
      message: 'Provider response returned a non-array embedding vector.',
    });
  }

  if (raw.length !== expectedDimensions) {
    throw new EmbeddingProviderError({
      code: 'DIMENSION_MISMATCH',
      providerId,
      message: `Embedding dimension mismatch: expected ${expectedDimensions}, received ${raw.length}.`,
    });
  }

  const vec: number[] = new Array(raw.length);
  let sumSq = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const val = raw[i];
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw new EmbeddingProviderError({
        code: 'INVALID_RESPONSE',
        providerId,
        message: `Embedding vector contains non-numeric or non-finite value at index ${i}.`,
      });
    }
    vec[i] = val;
    sumSq += val * val;
  }

  if (normalizationStrategy === 'l2') {
    const norm = Math.sqrt(sumSq);
    if (norm === 0 || !Number.isFinite(norm)) {
      throw new EmbeddingProviderError({
        code: 'INVALID_RESPONSE',
        providerId,
        message: 'Cannot L2-normalize a zero-magnitude embedding vector.',
      });
    }
    for (let i = 0; i < vec.length; i += 1) {
      vec[i] = vec[i] / norm;
    }
  }

  return vec;
}

export function assertEmbeddingCompatibility(
  queryMeta: { configFingerprint: string; dimensions: number; providerId?: string },
  storedMeta: { configFingerprint: string; dimensions: number },
): void {
  if (queryMeta.dimensions !== storedMeta.dimensions) {
    throw new EmbeddingProviderError({
      code: 'DIMENSION_MISMATCH',
      providerId: queryMeta.providerId ?? 'unknown',
      message: `Cannot compare ${queryMeta.dimensions}d query vector with ${storedMeta.dimensions}d stored vectors.`,
    });
  }
  if (queryMeta.configFingerprint !== storedMeta.configFingerprint) {
    throw new EmbeddingProviderError({
      code: 'INVALID_CONFIG',
      providerId: queryMeta.providerId ?? 'unknown',
      message: 'Query embedding model fingerprint does not match stored document embedding configuration.',
    });
  }
}

export function computeContentSha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
