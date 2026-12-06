import assert from 'node:assert/strict';
import test from 'node:test';
import { encryptSecret, maskSecretPreview, redactSecretsFromText } from '@/lib/security/encryption';
import { GenericHttpChatAdapter } from './adapters/genericHttp';
import { OpenAiCompatibleChatAdapter } from './adapters/openaiCompatible';
import {
  type ChatProviderRow,
  resolveEffectiveChatConfigFromSources,
} from './configResolver';
import { checkUserRateLimit, resetRateLimitsForTest } from './rateLimit';
import { type ChatProviderConfig, ChatProviderError } from './types';
import { validateCommonChatConfig } from './validation';

const BASE_OPENAI_CHAT_CONFIG: ChatProviderConfig = {
  providerId: 'openai-compatible',
  displayName: 'OpenRouter',
  baseUrl: 'https://openrouter.ai/api/v1',
  endpointPath: '/chat/completions',
  apiKey: 'sk-or-v1-super-secret-value-9999',
  model: 'openai/gpt-4o-mini',
  timeoutMs: 15_000,
  maxOutputTokens: 1200,
  temperature: 0.2,
};

function makeSseResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });

  return new Response(stream, {
    status,
    headers: { 'content-type': 'text/event-stream' },
  });
}

test('validateCommonChatConfig blocks local/SSRF targets, HTTP URLs, Ollama, and embedding models', () => {
  for (const localUrl of [
    'http://localhost:11434/v1',
    'https://localhost:8443/v1',
    'https://127.0.0.1/v1',
    'https://10.0.0.5/v1',
    'https://169.254.169.254/latest',
    'https://192.168.1.50/v1',
    'http://api.openai.com/v1',
  ]) {
    assert.throws(
      () =>
        validateCommonChatConfig({
          ...BASE_OPENAI_CHAT_CONFIG,
          baseUrl: localUrl,
        }),
      (err: unknown) => err instanceof ChatProviderError && err.code === 'INVALID_CONFIG',
      `Expected ${localUrl} to be rejected`,
    );
  }

  assert.throws(
    () =>
      validateCommonChatConfig({
        ...BASE_OPENAI_CHAT_CONFIG,
        providerId: 'ollama',
      }),
    (err: unknown) => err instanceof ChatProviderError && err.code === 'INVALID_CONFIG',
  );

  for (const embeddingModel of [
    'text-embedding-3-small',
    'nvidia/nemotron-3.5-embed-1b:free',
    'models/gemini-embedding-001',
    'embed-english-v3.0',
  ]) {
    assert.throws(
      () =>
        validateCommonChatConfig({
          ...BASE_OPENAI_CHAT_CONFIG,
          model: embeddingModel,
        }),
      (err: unknown) =>
        err instanceof ChatProviderError &&
        err.code === 'INVALID_CONFIG' &&
        err.message.toLowerCase().includes('embedding model'),
      `Expected embedding model ${embeddingModel} to be rejected`,
    );
  }
});

test('resolveEffectiveChatConfigFromSources enforces Personal > Global > Not Configured precedence and AES-256-GCM decryption', () => {
  const testEnv = {
    CREDENTIAL_ENCRYPTION_KEY: 'phase7_test_encryption_key_over_32_characters_long',
    CHAT_ALLOW_PERSONAL_PROVIDERS: 'true',
    CHAT_PROVIDER: 'openai-compatible',
    CHAT_BASE_URL: 'https://api.openai.com/v1',
    CHAT_API_KEY: 'sk-global-key-1234',
    CHAT_MODEL: 'gpt-4o-mini',
  };

  const personalRow: ChatProviderRow = {
    id: 'chatprov_u1',
    ownerUserId: 'u1',
    workspaceId: 'ws_1',
    providerId: 'openai-compatible',
    displayName: 'Personal OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    endpointPath: '/chat/completions',
    encryptedApiKey: encryptSecret('sk-personal-secret-5678', testEnv),
    apiKeyHint: maskSecretPreview('sk-personal-secret-5678'),
    model: 'anthropic/claude-3.5-sonnet',
    timeoutMs: 45_000,
    maxOutputTokens: 1600,
    temperature: 0.15,
    encryptedCustomHeaders: encryptSecret(
      JSON.stringify({ 'HTTP-Referer': 'https://docmind.example.com' }),
      testEnv,
    ),
    customHeaderNames: ['HTTP-Referer'],
    providerOptions: {},
    isEnabled: true,
    lastTestedAt: null,
    lastTestStatus: null,
    lastTestError: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const personalActive = resolveEffectiveChatConfigFromSources({
    personalRow,
    env: testEnv,
  });
  assert.equal(personalActive.scope, 'personal');
  assert.equal(personalActive.config.apiKey, 'sk-personal-secret-5678');
  assert.equal(personalActive.config.model, 'anthropic/claude-3.5-sonnet');
  assert.deepEqual(personalActive.config.customHeaders, {
    'HTTP-Referer': 'https://docmind.example.com',
  });

  // Disabled personal row falls back to global
  const fallbackGlobal = resolveEffectiveChatConfigFromSources({
    personalRow: { ...personalRow, isEnabled: false },
    env: testEnv,
  });
  assert.equal(fallbackGlobal.scope, 'global');
  assert.equal(fallbackGlobal.config.apiKey, 'sk-global-key-1234');

  // Policy override disables personal config
  const lockedToGlobal = resolveEffectiveChatConfigFromSources({
    personalRow,
    env: { ...testEnv, CHAT_ALLOW_PERSONAL_PROVIDERS: 'false' },
  });
  assert.equal(lockedToGlobal.scope, 'global');
  assert.equal(lockedToGlobal.config.model, 'gpt-4o-mini');

  // Neither personal nor global -> CHAT_NOT_CONFIGURED
  assert.throws(
    () =>
      resolveEffectiveChatConfigFromSources({
        personalRow: null,
        env: {},
      }),
    (err: unknown) => err instanceof ChatProviderError && err.code === 'CHAT_NOT_CONFIGURED',
  );
});

test('OpenAiCompatibleChatAdapter complete sends OpenAI-compatible payload, extracts reply, and redacts secrets on error', async () => {
  const adapter = new OpenAiCompatibleChatAdapter();
  let capturedUrl = '';
  let capturedAuth = '';
  let capturedBody: Record<string, unknown> = {};

  const result = await adapter.complete(
    {
      messages: [
        { role: 'system', content: 'Be grounded.' },
        { role: 'user', content: 'Summarize page 2.' },
      ],
    },
    BASE_OPENAI_CHAT_CONFIG,
    {
      fetchImpl: async (url, init) => {
        capturedUrl = String(url);
        const hdrs = init?.headers as Record<string, string>;
        capturedAuth = hdrs.Authorization;
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            id: 'chatcmpl_1',
            model: 'openai/gpt-4o-mini',
            choices: [
              {
                message: { role: 'assistant', content: 'Revenue rose 12% [1].' },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 120, completion_tokens: 14, total_tokens: 134 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      },
    },
  );

  assert.equal(capturedUrl, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(capturedAuth, 'Bearer sk-or-v1-super-secret-value-9999');
  assert.equal(capturedBody.model, 'openai/gpt-4o-mini');
  assert.equal(capturedBody.stream, false);
  assert.equal(result.content, 'Revenue rose 12% [1].');
  assert.equal(result.usage?.totalTokens, 134);

  // Verify secret redaction when upstream echoes secret in 401 error body
  await assert.rejects(
    () =>
      adapter.complete(
        { messages: [{ role: 'user', content: 'Hi' }] },
        BASE_OPENAI_CHAT_CONFIG,
        {
          maxRetries: 0,
          fetchImpl: async () =>
            new Response(
              JSON.stringify({
                error: {
                  message: `Invalid key ${BASE_OPENAI_CHAT_CONFIG.apiKey}`,
                },
              }),
              { status: 401, headers: { 'content-type': 'application/json' } },
            ),
        },
      ),
    (err: unknown) => {
      assert.ok(err instanceof ChatProviderError);
      assert.equal(err.code, 'INVALID_CREDENTIALS');
      assert.equal(err.message.includes('sk-or-v1-super-secret-value-9999'), false);
      assert.equal(redactSecretsFromText(err.message, [BASE_OPENAI_CHAT_CONFIG.apiKey!]), err.message);
      return true;
    },
  );
});

test('OpenAiCompatibleChatAdapter stream parses fragmented SSE chunks, handles mid-stream error, and supports AbortSignal cancellation', async () => {
  const adapter = new OpenAiCompatibleChatAdapter();
  const collected: string[] = [];
  let latestTotalTokens: number | undefined;

  for await (const chunk of adapter.stream(
    { messages: [{ role: 'user', content: 'Stream test' }] },
    BASE_OPENAI_CHAT_CONFIG,
    {
      fetchImpl: async () =>
        makeSseResponse([
          'data: {"model":"openai/gpt-4o-mini","choices":[{"delta":{"content":"Hello "}}]}\n\n',
          'data: {"choices":[{"delta":{"con',
          'tent":"world [1]."},"finish_reason":"stop"}]}\n\n',
          'data: {"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15},"choices":[]}\n\n',
          'data: [DONE]\n\n',
        ]),
    },
  )) {
    if (chunk.delta) collected.push(chunk.delta);
    if (chunk.usage?.totalTokens !== undefined) latestTotalTokens = chunk.usage.totalTokens;
  }

  assert.equal(collected.join(''), 'Hello world [1].');
  assert.equal(latestTotalTokens, 15);

  // Mid-stream provider JSON error event
  await assert.rejects(
    async () => {
      for await (const _chunk of adapter.stream(
        { messages: [{ role: 'user', content: 'Fail mid-stream' }] },
        BASE_OPENAI_CHAT_CONFIG,
        {
          fetchImpl: async () =>
            makeSseResponse([
              'data: {"choices":[{"delta":{"content":"Partial "}}]}\n\n',
              'data: {"error":{"code":"rate_limit_exceeded","message":"Too many requests"}}\n\n',
            ]),
        },
      )) {
        // drain
      }
    },
    (err: unknown) =>
      err instanceof ChatProviderError &&
      err.code === 'PROVIDER_ERROR' &&
      err.message.includes('Too many requests'),
  );

  // Client cancellation via AbortSignal
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    async () => {
      for await (const _chunk of adapter.stream(
        { messages: [{ role: 'user', content: 'Abort test' }] },
        BASE_OPENAI_CHAT_CONFIG,
        {
          signal: controller.signal,
          fetchImpl: async () => {
            throw new DOMException('Aborted', 'AbortError');
          },
        },
      )) {
        // drain
      }
    },
    (err: unknown) => err instanceof ChatProviderError && err.code === 'STREAM_INTERRUPTED',
  );
});

test('OpenAiCompatibleChatAdapter checkHealth maps 200, 401, 404, and 429 cleanly into diagnostics', async () => {
  const adapter = new OpenAiCompatibleChatAdapter();

  const healthy = await adapter.checkHealth(BASE_OPENAI_CHAT_CONFIG, {
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          model: 'openai/gpt-4o-mini',
          choices: [{ message: { content: 'OK' } }],
        }),
        { status: 200 },
      ),
  });
  assert.equal(healthy.ok, true);
  assert.equal(healthy.status, 'healthy');
  assert.equal(healthy.sampleReplyPreview, 'OK');

  const unauth = await adapter.checkHealth(BASE_OPENAI_CHAT_CONFIG, {
    fetchImpl: async () => new Response('Unauthorized', { status: 401 }),
  });
  assert.equal(unauth.ok, false);
  assert.equal(unauth.status, 'invalid_credentials');

  const modelMissing = await adapter.checkHealth(BASE_OPENAI_CHAT_CONFIG, {
    fetchImpl: async () => new Response('Model not found', { status: 404 }),
  });
  assert.equal(modelMissing.ok, false);
  assert.equal(modelMissing.status, 'model_unavailable');

  const rateLimited = await adapter.checkHealth(BASE_OPENAI_CHAT_CONFIG, {
    fetchImpl: async () => new Response('Slow down', { status: 429 }),
  });
  assert.equal(rateLimited.ok, false);
  assert.equal(rateLimited.status, 'rate_limited');
});

test('GenericHttpChatAdapter supports custom auth headers, extraBody, and dot-path extraction', async () => {
  const adapter = new GenericHttpChatAdapter();
  let capturedHeaders: Record<string, string> = {};
  let capturedBody: Record<string, unknown> = {};

  const config: ChatProviderConfig = {
    providerId: 'http',
    displayName: 'Custom Gateway',
    baseUrl: 'https://llm-gateway.example.com',
    endpointPath: '/v1/generate',
    apiKey: 'gw-secret-key',
    model: 'gateway-chat-v1',
    timeoutMs: 10_000,
    maxOutputTokens: 800,
    temperature: 0.3,
    providerOptions: {
      authHeaderName: 'x-api-key',
      authScheme: 'raw',
      responseTextPath: 'data.reply.text',
      extraBody: { mode: 'grounded' },
    },
  };

  const result = await adapter.complete(
    { messages: [{ role: 'user', content: 'Check gateway' }] },
    config,
    {
      fetchImpl: async (_url, init) => {
        capturedHeaders = init?.headers as Record<string, string>;
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            model: 'gateway-chat-v1',
            data: { reply: { text: 'Verified via custom gateway [1].' } },
          }),
          { status: 200 },
        );
      },
    },
  );

  assert.equal(capturedHeaders['x-api-key'], 'gw-secret-key');
  assert.equal(capturedBody.mode, 'grounded');
  assert.equal(result.content, 'Verified via custom gateway [1].');
});

test('checkUserRateLimit enforces sliding window limits and resets cleanly', () => {
  resetRateLimitsForTest();

  const key = 'chat:u1';
  assert.equal(checkUserRateLimit({ key, limit: 2, windowMs: 60_000, nowMs: 1000 }).allowed, true);
  assert.equal(checkUserRateLimit({ key, limit: 2, windowMs: 60_000, nowMs: 2000 }).allowed, true);

  const blocked = checkUserRateLimit({ key, limit: 2, windowMs: 60_000, nowMs: 3000 });
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds >= 1);

  // Window slides past first timestamps
  const allowedAgain = checkUserRateLimit({ key, limit: 2, windowMs: 60_000, nowMs: 62_000 });
  assert.equal(allowedAgain.allowed, true);
  resetRateLimitsForTest();
});
