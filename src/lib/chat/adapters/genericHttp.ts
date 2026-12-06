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
} from '../types';
import { normalizeChatEndpointPath, validateCommonChatConfig } from '../validation';
import { mapChatErrorToDiagnostics } from './openaiCompatible';

function readByDotPath(obj: unknown, pathExpr: string): unknown {
  const parts = pathExpr.split('.').filter(Boolean);
  let cursor: unknown = obj;
  for (const part of parts) {
    if (cursor === null || cursor === undefined) return undefined;
    if (Array.isArray(cursor)) {
      const idx = Number.parseInt(part, 10);
      if (!Number.isInteger(idx)) return undefined;
      cursor = cursor[idx];
      continue;
    }
    if (typeof cursor !== 'object') return undefined;
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return cursor;
}

function extractGenericText(raw: Record<string, unknown>, customPath?: string): string {
  if (customPath) {
    const val = readByDotPath(raw, customPath);
    if (typeof val === 'string') return val;
  }

  if (Array.isArray(raw.choices) && raw.choices.length > 0) {
    const first = raw.choices[0] as Record<string, unknown>;
    const delta = first?.delta as Record<string, unknown> | undefined;
    if (delta && typeof delta.content === 'string') return delta.content;
    const msg = first?.message as Record<string, unknown> | undefined;
    if (msg && typeof msg.content === 'string') return msg.content;
    if (typeof first?.text === 'string') return first.text;
  }

  if (typeof raw.output_text === 'string') return raw.output_text;
  if (typeof raw.text === 'string') return raw.text;
  if (typeof raw.content === 'string') return raw.content;

  return '';
}

export class GenericHttpChatAdapter implements ChatProviderAdapter {
  readonly descriptor = {
    id: 'http',
    name: 'Generic Cloud HTTP Chat Endpoint',
    description:
      'Flexible online HTTPS adapter supporting custom auth headers, request payload keys, and dot-path text extraction.',
    defaultEndpointPath: '/chat/completions',
    requiresApiKey: false,
  };

  validateConfig(
    config: ChatProviderConfig,
    options?: Pick<ChatAdapterRuntimeOptions, 'allowPrivateUrlsForTest'>,
  ): void {
    const authScheme = String(config.providerOptions?.authScheme ?? 'Bearer').toLowerCase();
    const hasCustomAuthHeader = Boolean(
      config.customHeaders &&
        Object.keys(config.customHeaders).some((k) =>
          ['authorization', 'x-api-key', 'api-key'].includes(k.toLowerCase()),
        ),
    );
    const requireApiKey = authScheme !== 'none' && !hasCustomAuthHeader;

    validateCommonChatConfig(config, {
      allowPrivateUrlsForTest: options?.allowPrivateUrlsForTest,
      requireApiKey,
    });
  }

  private buildRequest(
    request: ChatCompletionRequest,
    config: ChatProviderConfig,
    stream: boolean,
  ): {
    url: string;
    headers: Record<string, string>;
    body: Record<string, unknown>;
    knownSecrets: string[];
    responseTextPath?: string;
  } {
    const baseUrl = config.baseUrl.replace(/\/+$/, '');
    const endpointPath = normalizeChatEndpointPath(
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

    const body: Record<string, unknown> = {
      model: config.model,
      messages: request.messages,
      max_tokens: request.maxOutputTokens ?? config.maxOutputTokens,
      temperature: request.temperature ?? config.temperature,
      stream,
      ...extraBody,
    };

    const responseTextPath =
      typeof opts.responseTextPath === 'string' && opts.responseTextPath.trim()
        ? opts.responseTextPath.trim()
        : undefined;

    return {
      url,
      headers,
      body,
      knownSecrets: [config.apiKey ?? '', ...Object.values(config.customHeaders ?? {})],
      responseTextPath,
    };
  }

  async complete(
    request: ChatCompletionRequest,
    config: ChatProviderConfig,
    options?: ChatAdapterRuntimeOptions,
  ): Promise<ChatCompletionResult> {
    this.validateConfig(config, options);
    const req = this.buildRequest(request, config, false);

    const raw = (await postChatJson({
      url: req.url,
      headers: req.headers,
      body: req.body,
      timeoutMs: config.timeoutMs,
      providerId: config.providerId,
      fetchImpl: options?.fetchImpl,
      signal: options?.signal,
      maxRetries: options?.maxRetries,
      knownSecrets: req.knownSecrets,
    })) as Record<string, unknown>;

    const content = extractGenericText(raw, req.responseTextPath);
    if (!content.trim()) {
      throw new ChatProviderError({
        code: 'INVALID_RESPONSE',
        providerId: config.providerId,
        message: 'Generic HTTP chat endpoint did not return response text.',
      });
    }

    return {
      content,
      model: typeof raw.model === 'string' && raw.model.trim() ? raw.model : config.model,
      providerId: config.providerId,
    };
  }

  async *stream(
    request: ChatCompletionRequest,
    config: ChatProviderConfig,
    options?: ChatAdapterRuntimeOptions,
  ): AsyncIterable<ChatStreamChunk> {
    this.validateConfig(config, options);
    const req = this.buildRequest(request, config, true);

    const events = postChatSseStream({
      url: req.url,
      headers: req.headers,
      body: req.body,
      timeoutMs: config.timeoutMs,
      providerId: config.providerId,
      fetchImpl: options?.fetchImpl,
      signal: options?.signal,
      knownSecrets: req.knownSecrets,
    });

    for await (const raw of events) {
      const delta = extractGenericText(raw, req.responseTextPath);
      if (delta.length > 0) {
        yield {
          delta,
          model: typeof raw.model === 'string' && raw.model.trim() ? raw.model : undefined,
        };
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
          messages: [{ role: 'user', content: 'Respond with OK.' }],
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
        message: `Connected successfully to ${result.model}.`,
        checkedAt,
        sampleReplyPreview: result.content.trim().slice(0, 80),
      };
    } catch (err) {
      return mapChatErrorToDiagnostics(err, config, started, checkedAt);
    }
  }
}
