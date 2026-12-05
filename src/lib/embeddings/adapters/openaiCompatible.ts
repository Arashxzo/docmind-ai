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

export class OpenAiCompatibleEmbeddingAdapter implements EmbeddingProviderAdapter {
  readonly descriptor = {
    id: 'openai-compatible',
    name: 'OpenAI-Compatible Cloud API',
    description:
      'Works with OpenAI, OpenRouter, Together, Fireworks, Mistral, DeepInfra, Voyage, and any OpenAI-compatible /embeddings endpoint.',
    defaultEndpointPath: '/embeddings',
    requiresApiKey: true,
  };

  validateConfig(
    config: EmbeddingProviderConfig,
    options?: Pick<EmbeddingAdapterRuntimeOptions, 'allowPrivateUrlsForTest'>,
  ): void {
    validateCommonEmbeddingConfig(config, {
      allowPrivateUrlsForTest: options?.allowPrivateUrlsForTest,
      requireApiKey: true,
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

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey ?? ''}`,
      ...(config.customHeaders ?? {}),
    };

    const sendDimensions = config.providerOptions?.sendDimensions !== false;
    const extraBody =
      config.providerOptions?.extraBody &&
      typeof config.providerOptions.extraBody === 'object' &&
      !Array.isArray(config.providerOptions.extraBody)
        ? (config.providerOptions.extraBody as Record<string, unknown>)
        : undefined;

    const payload: Record<string, unknown> = {
      model: config.model,
      input: texts.length === 1 ? texts[0] : texts,
      ...(sendDimensions ? { dimensions: config.dimensions } : {}),
      ...(extraBody ?? {}),
    };

    const raw = (await postEmbeddingJson({
      url,
      headers,
      body: payload,
      timeoutMs: config.timeoutMs,
      providerId: config.providerId,
      fetchImpl: options?.fetchImpl,
      signal: options?.signal,
      maxRetries: options?.maxRetries,
      knownSecrets: [config.apiKey ?? '', ...Object.values(config.customHeaders ?? {})],
    })) as Record<string, unknown>;

    if (!Array.isArray(raw.data)) {
      throw new EmbeddingProviderError({
        code: 'INVALID_RESPONSE',
        providerId: config.providerId,
        message: 'OpenAI-compatible response is missing a valid "data" embedding array.',
      });
    }

    const items = [...(raw.data as Array<Record<string, unknown>>)];
    items.sort((a, b) => {
      const idxA = typeof a.index === 'number' ? a.index : 0;
      const idxB = typeof b.index === 'number' ? b.index : 0;
      return idxA - idxB;
    });

    if (items.length !== texts.length) {
      throw new EmbeddingProviderError({
        code: 'INVALID_RESPONSE',
        providerId: config.providerId,
        message: `Expected ${texts.length} embeddings in response, received ${items.length}.`,
      });
    }

    const vectors = items.map((item) =>
      validateAndNormalizeVector(
        item?.embedding,
        config.dimensions,
        config.normalizationStrategy,
        config.providerId,
      ),
    );

    const usageObj =
      raw.usage && typeof raw.usage === 'object'
        ? (raw.usage as Record<string, unknown>)
        : undefined;
    const totalTokens =
      typeof usageObj?.total_tokens === 'number' ? usageObj.total_tokens : undefined;

    return {
      vectors,
      dimensions: config.dimensions,
      model: typeof raw.model === 'string' && raw.model.trim() ? raw.model : config.model,
      providerId: config.providerId,
      usage: totalTokens !== undefined ? { totalTokens } : undefined,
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

export function mapErrorToDiagnostics(
  err: unknown,
  config: EmbeddingProviderConfig,
  startedAtMs: number,
  checkedAt: string,
): EmbeddingProviderDiagnostics {
  const latencyMs = Date.now() - startedAtMs;
  if (err instanceof EmbeddingProviderError) {
    const statusMap: Record<EmbeddingProviderError['code'], EmbeddingProviderDiagnostics['status']> = {
      EMBEDDING_NOT_CONFIGURED: 'invalid_config',
      INVALID_CONFIG: 'invalid_config',
      MISSING_API_KEY: 'invalid_config',
      INVALID_CREDENTIALS: 'invalid_credentials',
      MODEL_UNAVAILABLE: 'model_unavailable',
      RATE_LIMITED: 'rate_limited',
      TIMEOUT: 'timeout',
      NETWORK_ERROR: 'network_error',
      INVALID_RESPONSE: 'invalid_response',
      DIMENSION_MISMATCH: 'dimension_mismatch',
      PROVIDER_ERROR: 'provider_error',
    };
    return {
      ok: false,
      status: statusMap[err.code] ?? 'provider_error',
      providerId: config.providerId,
      model: config.model,
      expectedDimensions: config.dimensions,
      latencyMs,
      message: err.message,
      checkedAt,
    };
  }

  return {
    ok: false,
    status: 'provider_error',
    providerId: config.providerId,
    model: config.model,
    expectedDimensions: config.dimensions,
    latencyMs,
    message: err instanceof Error ? err.message : 'Unknown provider diagnostic failure.',
    checkedAt,
  };
}
