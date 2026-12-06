import {
  normalizeEndpointPath,
  validateCustomHeaders,
  validateOnlineBaseUrl,
} from '@/lib/embeddings/fingerprint';
import { EmbeddingProviderError } from '@/lib/embeddings/types';
import { type ChatProviderConfig, ChatProviderError } from './types';

const FORBIDDEN_LOCAL_PROVIDER_IDS = new Set([
  'ollama',
  'local',
  'llama.cpp',
  'llamacpp',
  'transformers.js',
  'onnx',
  'vllm-local',
  'lmstudio',
]);

const OBVIOUS_EMBEDDING_MODEL_PATTERNS = [
  /^text-embedding-/i,
  /^models\/gemini-embedding/i,
  /^embed-(english|multilingual)/i,
  /-embed-\d+b(:|$)/i,
  /\/embedding-/i,
];

function rethrowAsChatError(err: unknown, providerId: string): never {
  if (err instanceof ChatProviderError) {
    throw err;
  }
  if (err instanceof EmbeddingProviderError) {
    throw new ChatProviderError({
      code: err.code === 'MISSING_API_KEY' ? 'MISSING_API_KEY' : 'INVALID_CONFIG',
      providerId,
      message: err.message
        .replace(/embedding/gi, 'chat LLM')
        .replace('/embeddings', '/chat/completions'),
    });
  }
  throw new ChatProviderError({
    code: 'INVALID_CONFIG',
    providerId,
    message: err instanceof Error ? err.message : 'Invalid chat provider configuration.',
  });
}

export function validateChatOnlineBaseUrl(
  rawUrl: string,
  providerId: string,
  options?: { allowPrivateUrlsForTest?: boolean },
): string {
  try {
    return validateOnlineBaseUrl(rawUrl, providerId, options);
  } catch (err) {
    rethrowAsChatError(err, providerId);
  }
}

export function normalizeChatEndpointPath(rawPath: string, providerId: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return '/chat/completions';
  try {
    return normalizeEndpointPath(trimmed, providerId);
  } catch (err) {
    rethrowAsChatError(err, providerId);
  }
}

export function validateChatCustomHeaders(
  headers: Record<string, string> | undefined,
  providerId: string,
): Record<string, string> | undefined {
  try {
    return validateCustomHeaders(headers, providerId);
  } catch (err) {
    rethrowAsChatError(err, providerId);
  }
}

export function assertChatModelIsNotEmbeddingModel(model: string, providerId: string): void {
  const trimmed = model.trim();
  if (OBVIOUS_EMBEDDING_MODEL_PATTERNS.some((pattern) => pattern.test(trimmed))) {
    throw new ChatProviderError({
      code: 'INVALID_CONFIG',
      providerId,
      message: `Model "${trimmed}" appears to be an embedding model. Configure a generative chat completion model (e.g. gpt-4o-mini or openai/gpt-4o-mini) separate from your embedding provider.`,
    });
  }
}

export function validateCommonChatConfig(
  config: ChatProviderConfig,
  options?: { allowPrivateUrlsForTest?: boolean; requireApiKey?: boolean },
): void {
  const providerId = config.providerId?.trim().toLowerCase();
  if (!providerId) {
    throw new ChatProviderError({
      code: 'INVALID_CONFIG',
      providerId: 'unknown',
      message: 'Chat provider identifier is required.',
    });
  }

  if (FORBIDDEN_LOCAL_PROVIDER_IDS.has(providerId)) {
    throw new ChatProviderError({
      code: 'INVALID_CONFIG',
      providerId,
      message: `Provider "${providerId}" is out of scope. DocMind AI requires online cloud-hosted LLM APIs exclusively.`,
    });
  }

  validateChatOnlineBaseUrl(config.baseUrl, providerId, {
    allowPrivateUrlsForTest: options?.allowPrivateUrlsForTest,
  });
  normalizeChatEndpointPath(config.endpointPath || '/chat/completions', providerId);
  validateChatCustomHeaders(config.customHeaders, providerId);

  if (!config.model || config.model.trim().length === 0) {
    throw new ChatProviderError({
      code: 'INVALID_CONFIG',
      providerId,
      message: 'Chat LLM model identifier is required.',
    });
  }

  assertChatModelIsNotEmbeddingModel(config.model, providerId);

  if (
    !Number.isFinite(config.timeoutMs) ||
    config.timeoutMs < 1_000 ||
    config.timeoutMs > 180_000
  ) {
    throw new ChatProviderError({
      code: 'INVALID_CONFIG',
      providerId,
      message: 'Request timeout must be between 1,000 ms and 180,000 ms.',
    });
  }

  if (
    !Number.isInteger(config.maxOutputTokens) ||
    config.maxOutputTokens < 1 ||
    config.maxOutputTokens > 32_768
  ) {
    throw new ChatProviderError({
      code: 'INVALID_CONFIG',
      providerId,
      message: 'Max output tokens must be an integer between 1 and 32,768.',
    });
  }

  if (
    !Number.isFinite(config.temperature) ||
    config.temperature < 0 ||
    config.temperature > 2
  ) {
    throw new ChatProviderError({
      code: 'INVALID_CONFIG',
      providerId,
      message: 'Temperature must be a number between 0 and 2.',
    });
  }

  const requireApiKey = options?.requireApiKey ?? true;
  if (requireApiKey && (!config.apiKey || config.apiKey.trim().length === 0)) {
    throw new ChatProviderError({
      code: 'MISSING_API_KEY',
      providerId,
      message:
        'An online chat LLM API key is required. Configure your own provider credentials in Settings or CHAT_* environment variables.',
    });
  }
}
