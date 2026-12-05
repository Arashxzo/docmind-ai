export type EmbeddingNormalizationStrategy = 'none' | 'l2';

export type EmbeddingErrorCode =
  | 'EMBEDDING_NOT_CONFIGURED'
  | 'INVALID_CONFIG'
  | 'MISSING_API_KEY'
  | 'INVALID_CREDENTIALS'
  | 'MODEL_UNAVAILABLE'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'INVALID_RESPONSE'
  | 'DIMENSION_MISMATCH'
  | 'PROVIDER_ERROR';

export class EmbeddingProviderError extends Error {
  readonly code: EmbeddingErrorCode;
  readonly providerId: string;
  readonly statusCode?: number;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;

  constructor(params: {
    code: EmbeddingErrorCode;
    message: string;
    providerId?: string;
    statusCode?: number;
    retryable?: boolean;
    retryAfterMs?: number;
  }) {
    super(params.message);
    this.name = 'EmbeddingProviderError';
    this.code = params.code;
    this.providerId = params.providerId ?? 'unknown';
    this.statusCode = params.statusCode;
    this.retryable = Boolean(params.retryable);
    this.retryAfterMs = params.retryAfterMs;
  }
}

export interface EmbeddingProviderConfig {
  providerId: string;
  displayName: string;
  baseUrl: string;
  endpointPath: string;
  apiKey?: string;
  model: string;
  dimensions: number;
  timeoutMs: number;
  batchSize: number;
  customHeaders?: Record<string, string>;
  providerOptions?: Record<string, unknown>;
  normalizationStrategy: EmbeddingNormalizationStrategy;
  embeddingVersion: string;
}

export interface EmbeddingVectorResult {
  vectors: number[][];
  dimensions: number;
  model: string;
  providerId: string;
  usage?: {
    totalTokens?: number;
  };
}

export type DiagnosticsStatus =
  | 'healthy'
  | 'invalid_config'
  | 'invalid_credentials'
  | 'model_unavailable'
  | 'rate_limited'
  | 'network_error'
  | 'timeout'
  | 'invalid_response'
  | 'dimension_mismatch'
  | 'provider_error';

export interface EmbeddingProviderDiagnostics {
  ok: boolean;
  status: DiagnosticsStatus;
  providerId: string;
  model: string;
  expectedDimensions: number;
  actualDimensions?: number;
  latencyMs: number;
  message: string;
  checkedAt: string;
}

export type FetchLike = typeof fetch;

export interface EmbeddingAdapterRuntimeOptions {
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
  allowPrivateUrlsForTest?: boolean;
  maxRetries?: number;
}

export interface EmbeddingProviderDescriptor {
  id: string;
  name: string;
  description: string;
  defaultEndpointPath: string;
  requiresApiKey: boolean;
}

/**
 * Contract for online, cloud-hosted embedding provider adapters.
 * Developers can implement and register new cloud adapters via `registerEmbeddingProviderAdapter()`
 * without modifying the core RAG engine or retrieval logic.
 */
export interface EmbeddingProviderAdapter {
  readonly descriptor: EmbeddingProviderDescriptor;
  validateConfig(
    config: EmbeddingProviderConfig,
    options?: Pick<EmbeddingAdapterRuntimeOptions, 'allowPrivateUrlsForTest'>,
  ): void;
  embedSingle(
    text: string,
    config: EmbeddingProviderConfig,
    options?: EmbeddingAdapterRuntimeOptions,
  ): Promise<number[]>;
  embedBatch(
    texts: string[],
    config: EmbeddingProviderConfig,
    options?: EmbeddingAdapterRuntimeOptions,
  ): Promise<EmbeddingVectorResult>;
  checkHealth(
    config: EmbeddingProviderConfig,
    options?: EmbeddingAdapterRuntimeOptions,
  ): Promise<EmbeddingProviderDiagnostics>;
}
