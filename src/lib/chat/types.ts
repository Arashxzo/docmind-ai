export type ChatProviderErrorCode =
  | 'CHAT_NOT_CONFIGURED'
  | 'INVALID_CONFIG'
  | 'MISSING_API_KEY'
  | 'INVALID_CREDENTIALS'
  | 'MODEL_UNAVAILABLE'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'INVALID_RESPONSE'
  | 'STREAM_INTERRUPTED'
  | 'PROVIDER_ERROR'
  | 'DOCUMENT_NOT_INDEXED'
  | 'EMPTY_DOCUMENT_CONTEXT';

export class ChatProviderError extends Error {
  readonly code: ChatProviderErrorCode;
  readonly providerId: string;
  readonly statusCode?: number;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;

  constructor(params: {
    code: ChatProviderErrorCode;
    message: string;
    providerId?: string;
    statusCode?: number;
    retryable?: boolean;
    retryAfterMs?: number;
  }) {
    super(params.message);
    this.name = 'ChatProviderError';
    this.code = params.code;
    this.providerId = params.providerId ?? 'unknown';
    this.statusCode = params.statusCode;
    this.retryable = Boolean(params.retryable);
    this.retryAfterMs = params.retryAfterMs;
  }
}

export type ChatCompletionRole = 'system' | 'user' | 'assistant';

export interface ChatCompletionMessage {
  role: ChatCompletionRole;
  content: string;
}

export interface ChatProviderConfig {
  providerId: string;
  displayName: string;
  baseUrl: string;
  endpointPath: string;
  apiKey?: string;
  model: string;
  timeoutMs: number;
  maxOutputTokens: number;
  temperature: number;
  customHeaders?: Record<string, string>;
  providerOptions?: Record<string, unknown>;
}

export interface ChatCompletionRequest {
  messages: ChatCompletionMessage[];
  maxOutputTokens?: number;
  temperature?: number;
}

export interface ChatTokenUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface ChatCompletionResult {
  content: string;
  model: string;
  providerId: string;
  finishReason?: string;
  usage?: ChatTokenUsage;
}

export interface ChatStreamChunk {
  delta: string;
  model?: string;
  finishReason?: string;
  usage?: ChatTokenUsage;
}

export type ChatDiagnosticsStatus =
  | 'healthy'
  | 'invalid_config'
  | 'invalid_credentials'
  | 'model_unavailable'
  | 'rate_limited'
  | 'network_error'
  | 'timeout'
  | 'invalid_response'
  | 'provider_error';

export interface ChatProviderDiagnostics {
  ok: boolean;
  status: ChatDiagnosticsStatus;
  providerId: string;
  model: string;
  latencyMs: number;
  message: string;
  checkedAt: string;
  sampleReplyPreview?: string;
}

export type ChatFetchLike = typeof fetch;

export interface ChatAdapterRuntimeOptions {
  signal?: AbortSignal;
  fetchImpl?: ChatFetchLike;
  allowPrivateUrlsForTest?: boolean;
  maxRetries?: number;
}

export interface ChatProviderDescriptor {
  id: string;
  name: string;
  description: string;
  defaultEndpointPath: string;
  requiresApiKey: boolean;
}

/**
 * Contract for online, cloud-hosted chat completion LLM adapters.
 * Kept strictly separate from embedding provider adapters.
 */
export interface ChatProviderAdapter {
  readonly descriptor: ChatProviderDescriptor;
  validateConfig(
    config: ChatProviderConfig,
    options?: Pick<ChatAdapterRuntimeOptions, 'allowPrivateUrlsForTest'>,
  ): void;
  complete(
    request: ChatCompletionRequest,
    config: ChatProviderConfig,
    options?: ChatAdapterRuntimeOptions,
  ): Promise<ChatCompletionResult>;
  stream(
    request: ChatCompletionRequest,
    config: ChatProviderConfig,
    options?: ChatAdapterRuntimeOptions,
  ): AsyncIterable<ChatStreamChunk>;
  checkHealth(
    config: ChatProviderConfig,
    options?: ChatAdapterRuntimeOptions,
  ): Promise<ChatProviderDiagnostics>;
}
