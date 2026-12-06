import { postChatJson, postChatSseStream } from '../httpClient';
import {
  type ChatAdapterRuntimeOptions,
  type ChatCompletionRequest,
  type ChatCompletionResult,
  type ChatProviderAdapter,
  type ChatProviderConfig,
  type ChatProviderDiagnostics,
  ChatProviderError,
  type ChatStreamChunk,
  type ChatTokenUsage,
} from '../types';
import { normalizeChatEndpointPath, validateCommonChatConfig } from '../validation';

function extractTextContent(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const rec = part as Record<string, unknown>;
          if (typeof rec.text === 'string') return rec.text;
          if (typeof rec.content === 'string') return rec.content;
        }
        return '';
      })
      .join('');
  }
  return '';
}

function extractUsage(raw: Record<string, unknown>): ChatTokenUsage | undefined {
  if (!raw.usage || typeof raw.usage !== 'object') return undefined;
  const u = raw.usage as Record<string, unknown>;
  const promptTokens = typeof u.prompt_tokens === 'number' ? u.prompt_tokens : undefined;
  const completionTokens =
    typeof u.completion_tokens === 'number' ? u.completion_tokens : undefined;
  const totalTokens = typeof u.total_tokens === 'number' ? u.total_tokens : undefined;
  if (promptTokens === undefined && completionTokens === undefined && totalTokens === undefined) {
    return undefined;
  }
  return { promptTokens, completionTokens, totalTokens };
}

export function mapChatErrorToDiagnostics(
  err: unknown,
  config: ChatProviderConfig,
  startedAtMs: number,
  checkedAt: string,
): ChatProviderDiagnostics {
  const latencyMs = Date.now() - startedAtMs;
  if (err instanceof ChatProviderError) {
    const statusMap: Partial<
      Record<ChatProviderError['code'], ChatProviderDiagnostics['status']>
    > = {
      CHAT_NOT_CONFIGURED: 'invalid_config',
      INVALID_CONFIG: 'invalid_config',
      MISSING_API_KEY: 'invalid_config',
      INVALID_CREDENTIALS: 'invalid_credentials',
      MODEL_UNAVAILABLE: 'model_unavailable',
      RATE_LIMITED: 'rate_limited',
      TIMEOUT: 'timeout',
      NETWORK_ERROR: 'network_error',
      INVALID_RESPONSE: 'invalid_response',
      STREAM_INTERRUPTED: 'network_error',
      PROVIDER_ERROR: 'provider_error',
    };
    return {
      ok: false,
      status: statusMap[err.code] ?? 'provider_error',
      providerId: config.providerId,
      model: config.model,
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
    latencyMs,
    message: err instanceof Error ? err.message : 'Unknown chat provider diagnostic failure.',
    checkedAt,
  };
}

export class OpenAiCompatibleChatAdapter implements ChatProviderAdapter {
  readonly descriptor = {
    id: 'openai-compatible',
    name: 'OpenAI-Compatible Cloud LLM',
    description:
      'Works with OpenAI, OpenRouter, Together, Fireworks, Groq, Mistral, DeepInfra, and any OpenAI-compatible /chat/completions endpoint.',
    defaultEndpointPath: '/chat/completions',
    requiresApiKey: true,
  };

  validateConfig(
    config: ChatProviderConfig,
    options?: Pick<ChatAdapterRuntimeOptions, 'allowPrivateUrlsForTest'>,
  ): void {
    validateCommonChatConfig(config, {
      allowPrivateUrlsForTest: options?.allowPrivateUrlsForTest,
      requireApiKey: true,
    });
  }

  private buildRequest(
    request: ChatCompletionRequest,
    config: ChatProviderConfig,
    stream: boolean,
  ): { url: string; headers: Record<string, string>; body: Record<string, unknown>; knownSecrets: string[] } {
    const baseUrl = config.baseUrl.replace(/\/+$/, '');
    const endpointPath = normalizeChatEndpointPath(
      config.endpointPath || this.descriptor.defaultEndpointPath,
      config.providerId,
    );
    const url = `${baseUrl}${endpointPath}`;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey ?? ''}`,
      ...(config.customHeaders ?? {}),
    };

    const extraBody =
      config.providerOptions?.extraBody &&
      typeof config.providerOptions.extraBody === 'object' &&
      !Array.isArray(config.providerOptions.extraBody)
        ? (config.providerOptions.extraBody as Record<string, unknown>)
        : undefined;

    const maxTokens = request.maxOutputTokens ?? config.maxOutputTokens;
    const temperature = request.temperature ?? config.temperature;

    const body: Record<string, unknown> = {
      model: config.model,
      messages: request.messages,
      max_tokens: maxTokens,
      temperature,
      stream,
      ...(extraBody ?? {}),
    };

    return {
      url,
      headers,
      body,
      knownSecrets: [config.apiKey ?? '', ...Object.values(config.customHeaders ?? {})],
    };
  }

  async complete(
    request: ChatCompletionRequest,
    config: ChatProviderConfig,
    options?: ChatAdapterRuntimeOptions,
  ): Promise<ChatCompletionResult> {
    this.validateConfig(config, options);
    const { url, headers, body, knownSecrets } = this.buildRequest(request, config, false);

    const raw = (await postChatJson({
      url,
      headers,
      body,
      timeoutMs: config.timeoutMs,
      providerId: config.providerId,
      fetchImpl: options?.fetchImpl,
      signal: options?.signal,
      maxRetries: options?.maxRetries,
      knownSecrets,
    })) as Record<string, unknown>;

    if (!Array.isArray(raw.choices) || raw.choices.length === 0) {
      throw new ChatProviderError({
        code: 'INVALID_RESPONSE',
        providerId: config.providerId,
        message: 'Chat completion response did not include any choices.',
      });
    }

    const first = raw.choices[0] as Record<string, unknown>;
    const message =
      first?.message && typeof first.message === 'object'
        ? (first.message as Record<string, unknown>)
        : null;
    const content = message
      ? extractTextContent(message.content)
      : extractTextContent(first?.text);

    if (!content.trim()) {
      throw new ChatProviderError({
        code: 'INVALID_RESPONSE',
        providerId: config.providerId,
        message: 'Chat provider returned an empty assistant response.',
      });
    }

    return {
      content,
      model: typeof raw.model === 'string' && raw.model.trim() ? raw.model : config.model,
      providerId: config.providerId,
      finishReason: typeof first.finish_reason === 'string' ? first.finish_reason : undefined,
      usage: extractUsage(raw),
    };
  }

  async *stream(
    request: ChatCompletionRequest,
    config: ChatProviderConfig,
    options?: ChatAdapterRuntimeOptions,
  ): AsyncIterable<ChatStreamChunk> {
    this.validateConfig(config, options);
    const { url, headers, body, knownSecrets } = this.buildRequest(request, config, true);

    const events = postChatSseStream({
      url,
      headers,
      body,
      timeoutMs: config.timeoutMs,
      providerId: config.providerId,
      fetchImpl: options?.fetchImpl,
      signal: options?.signal,
      knownSecrets,
    });

    for await (const raw of events) {
      const model = typeof raw.model === 'string' && raw.model.trim() ? raw.model : undefined;
      const usage = extractUsage(raw);
      const choices = Array.isArray(raw.choices) ? (raw.choices as Array<Record<string, unknown>>) : [];
      const first = choices[0];

      if (!first) {
        if (usage) {
          yield { delta: '', model, usage };
        }
        continue;
      }

      const deltaObj =
        first.delta && typeof first.delta === 'object'
          ? (first.delta as Record<string, unknown>)
          : null;
      const messageObj =
        first.message && typeof first.message === 'object'
          ? (first.message as Record<string, unknown>)
          : null;

      const delta = deltaObj
        ? extractTextContent(deltaObj.content)
        : messageObj
          ? extractTextContent(messageObj.content)
          : extractTextContent(first.text);

      const finishReason =
        typeof first.finish_reason === 'string' ? first.finish_reason : undefined;

      if (delta.length > 0 || finishReason || usage) {
        yield { delta, model, finishReason, usage };
      }
    }
  }

  async checkHealth(
    config: ChatProviderConfig,
    options?: ChatAdapterRuntimeOptions,
  ): Promise<ChatProviderDiagnostics> {
    const started = Date.now();
    const checkedAt = new Date().toISOString();

    try {
      const result = await this.complete(
        {
          messages: [
            { role: 'user', content: 'Respond with OK.' },
          ],
          maxOutputTokens: 16,
          temperature: 0,
        },
        config,
        {
          ...options,
          maxRetries: 0,
        },
      );

      return {
        ok: true,
        status: 'healthy',
        providerId: config.providerId,
        model: result.model,
        latencyMs: Date.now() - started,
        message: `Connected successfully to ${result.model}. Chat completion verified.`,
        checkedAt,
        sampleReplyPreview: result.content.trim().slice(0, 80),
      };
    } catch (err) {
      return mapChatErrorToDiagnostics(err, config, started, checkedAt);
    }
  }
}
