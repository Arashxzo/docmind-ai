import {
  normalizeEndpointPath,
  validateAndNormalizeVector,
  validateCommonEmbeddingConfig,
} from '../fingerprint';
import { postEmbeddingJson } from '../httpClient';
import {
  type EmbeddingAdapterRuntimeOptions,
  type EmbeddingProviderAdapter,
  type EmbeddingProviderConfig,
  type EmbeddingProviderDiagnostics,
  EmbeddingProviderError,
  type EmbeddingVectorResult,
} from '../types';
import { mapErrorToDiagnostics } from './openaiCompatible';

function readByDotPath(obj: unknown, pathExpr: string): unknown {
  const parts = pathExpr.split('.').filter(Boolean);
  let cursor: unknown = obj;
  for (const part of parts) {
    if (part.endsWith('[]')) {
      const key = part.slice(0, -2);
      const arr = key
        ? (cursor as Record<string, unknown> | null)?.[key]
        : cursor;
      if (!Array.isArray(arr)) return undefined;
      const rest = parts.slice(parts.indexOf(part) + 1).join('.');
      return rest ? arr.map((item) => readByDotPath(item, rest)) : arr;
    }
    if (!cursor || typeof cursor !== 'object') return undefined;
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return cursor;
}

function extractVectorsFromGenericResponse(
  raw: Record<string, unknown>,
  expectedCount: number,
  responseVectorPath?: string,
): unknown[] | null {
  if (responseVectorPath) {
    const custom = readByDotPath(raw, responseVectorPath);
    if (Array.isArray(custom)) {
      if (expectedCount === 1 && custom.length > 0 && typeof custom[0] === 'number') {
        return [custom];
      }
      return custom;
    }
  }

  // Standard OpenAI-style: { data: [{ embedding: [...] }] }
  if (Array.isArray(raw.data)) {
    const sorted = [...(raw.data as Array<Record<string, unknown>>)].sort((a, b) => {
      const idxA = typeof a?.index === 'number' ? a.index : 0;
      const idxB = typeof b?.index === 'number' ? b.index : 0;
      return idxA - idxB;
    });
    return sorted.map((item) => item?.embedding ?? item?.values ?? item?.vector);
  }

  // Cohere v1 / custom batch: { embeddings: [[...], ...] } or Cohere v2 { embeddings: { float: [[...]] } }
  if (Array.isArray(raw.embeddings)) {
    const first = raw.embeddings[0];
    if (first && typeof first === 'object' && !Array.isArray(first)) {
      // Gemini batchEmbedContents: { embeddings: [{ values: [...] }] }
      return (raw.embeddings as Array<Record<string, unknown>>).map(
        (item) => item?.values ?? item?.embedding ?? item?.vector,
      );
    }
    return raw.embeddings;
  }

  if (
    raw.embeddings &&
    typeof raw.embeddings === 'object' &&
    Array.isArray((raw.embeddings as Record<string, unknown>).float)
  ) {
    return (raw.embeddings as Record<string, unknown>).float as unknown[];
  }

  // Single embedding object: { embedding: { values: [...] } } or { embedding: [...] }
  if (Array.isArray(raw.embedding)) {
    return [raw.embedding];
  }
  if (
    raw.embedding &&
    typeof raw.embedding === 'object' &&
    Array.isArray((raw.embedding as Record<string, unknown>).values)
  ) {
    return [(raw.embedding as Record<string, unknown>).values];
  }

  // Generic vector arrays: { vectors: [[...]] }
  if (Array.isArray(raw.vectors)) {
    return raw.vectors;
  }

  return null;
}

/**
 * Generic HTTP Embedding Adapter supporting diverse online cloud REST APIs
 * (Cohere, Voyage, Jina, Gemini REST, enterprise API gateways, custom JSON schemas)
 * via declarative `providerOptions` without modifying the RAG engine.
 */
export class GenericHttpEmbeddingAdapter implements EmbeddingProviderAdapter {
  readonly descriptor = {
    id: 'http',
    name: 'Generic Cloud HTTP Endpoint',
    description:
      'Flexible online REST adapter supporting custom headers, auth schemes, payload shapes, and response vector paths.',
    defaultEndpointPath: '/embeddings',
    requiresApiKey: false,
  };

  validateConfig(
    config: EmbeddingProviderConfig,
    options?: Pick<EmbeddingAdapterRuntimeOptions, 'allowPrivateUrlsForTest'>,
  ): void {
    const authScheme = String(config.providerOptions?.authScheme ?? 'Bearer').toLowerCase();
    const hasCustomAuthHeader = Boolean(
      config.customHeaders &&
        Object.keys(config.customHeaders).some((k) =>
          ['authorization', 'x-api-key', 'api-key', 'x-goog-api-key'].includes(k.toLowerCase()),
        ),
    );
    const requireApiKey = authScheme !== 'none' && !hasCustomAuthHeader;

    validateCommonEmbeddingConfig(config, {
      allowPrivateUrlsForTest: options?.allowPrivateUrlsForTest,
      requireApiKey,
    });
  }

  async embedSingle(
    text: string,
    config: EmbeddingProviderConfig,
    options?: EmbeddingAdapterRuntimeOptions,
  ): Promise<number[]> {
    const result = await this.embedBatch([text], config, options);
    return result.vectors[0];
  }

  async embedBatch(
    texts: string[],
    config: EmbeddingProviderConfig,
    options?: EmbeddingAdapterRuntimeOptions,
  ): Promise<EmbeddingVectorResult> {
    this.validateConfig(config, options);

    if (texts.length === 0) {
      return {
        vectors: [],
        dimensions: config.dimensions,
        model: config.model,
        providerId: config.providerId,
      };
    }

    const baseUrl = config.baseUrl.replace(/\/+$/, '');
    const endpointPath = normalizeEndpointPath(
      config.endpointPath || this.descriptor.defaultEndpointPath,
      config.providerId,
    );
    const url = `${baseUrl}${endpointPath}`;

    const opts = config.providerOptions ?? {};
    const authHeaderName =
      typeof opts.authHeaderName === 'string' && opts.authHeaderName.trim()
        ? opts.authHeaderName.trim()
        : 'Authorization';
    const authScheme =
      typeof opts.authScheme === 'string' ? opts.authScheme.trim() : 'Bearer';

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(config.customHeaders ?? {}),
    };

    if (config.apiKey && authScheme.toLowerCase() !== 'none') {
      headers[authHeaderName] =
        authScheme.toLowerCase() === 'raw'
          ? config.apiKey
          : `${authScheme} ${config.apiKey}`;
    }

    const extraBody =
      opts.extraBody && typeof opts.extraBody === 'object' && !Array.isArray(opts.extraBody)
        ? (opts.extraBody as Record<string, unknown>)
        : {};

    const requestFormat =
      typeof opts.requestFormat === 'string' ? opts.requestFormat.toLowerCase() : 'standard';
    const inputField =
      typeof opts.inputField === 'string' && opts.inputField.trim()
        ? opts.inputField.trim()
        : 'input';

    let body: Record<string, unknown>;
    if (requestFormat === 'gemini_batch') {
      body = {
        requests: texts.map((text) => ({
          model: config.model,
          content: { parts: [{ text }] },
          ...(opts.sendDimensions !== false ? { outputDimensionality: config.dimensions } : {}),
          ...extraBody,
        })),
      };
    } else if (requestFormat === 'cohere') {
      body = {
        model: config.model,
        texts,
        input_type: typeof opts.inputType === 'string' ? opts.inputType : 'search_document',
        embedding_types: ['float'],
        ...extraBody,
      };
    } else {
      body = {
        ...(opts.sendModel !== false ? { model: config.model } : {}),
        [inputField]: texts,
        ...(opts.sendDimensions === true ? { dimensions: config.dimensions } : {}),
        ...extraBody,
      };
    }

    const raw = (await postEmbeddingJson({
      url,
      headers,
      body,
      timeoutMs: config.timeoutMs,
      providerId: config.providerId,
      fetchImpl: options?.fetchImpl,
      signal: options?.signal,
      maxRetries: options?.maxRetries,
      knownSecrets: [config.apiKey ?? '', ...Object.values(config.customHeaders ?? {})],
    })) as Record<string, unknown>;

    const responseVectorPath =
      typeof opts.responseVectorPath === 'string' && opts.responseVectorPath.trim()
        ? opts.responseVectorPath.trim()
        : undefined;

    const extracted = extractVectorsFromGenericResponse(raw, texts.length, responseVectorPath);
    if (!extracted || extracted.length !== texts.length) {
      throw new EmbeddingProviderError({
        code: 'INVALID_RESPONSE',
        providerId: config.providerId,
        message: `HTTP provider response did not contain ${texts.length} valid embedding vector(s).`,
      });
    }

    const vectors = extracted.map((vec) =>
      validateAndNormalizeVector(
        vec,
        config.dimensions,
        config.normalizationStrategy,
        config.providerId,
      ),
    );

    return {
      vectors,
      dimensions: config.dimensions,
      model: config.model,
      providerId: config.providerId,
    };
  }

  async checkHealth(
    config: EmbeddingProviderConfig,
    options?: EmbeddingAdapterRuntimeOptions,
  ): Promise<EmbeddingProviderDiagnostics> {
    const started = Date.now();
    const checkedAt = new Date().toISOString();

    try {
      const result = await this.embedBatch(['DocMind connectivity probe'], config, {
        ...options,
        maxRetries: 0,
      });
      const actualDimensions = result.vectors[0]?.length;
      return {
        ok: true,
        status: 'healthy',
        providerId: config.providerId,
        model: result.model,
        expectedDimensions: config.dimensions,
        actualDimensions,
        latencyMs: Date.now() - started,
        message: `Connected successfully. Verified ${actualDimensions ?? config.dimensions}-dimensional embeddings.`,
        checkedAt,
      };
    } catch (err) {
      return mapErrorToDiagnostics(err, config, started, checkedAt);
    }
  }
}
