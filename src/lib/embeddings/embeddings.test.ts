import assert from 'node:assert/strict';
import test from 'node:test';
import { GenericHttpEmbeddingAdapter } from './adapters/genericHttp';
import { OpenAiCompatibleEmbeddingAdapter } from './adapters/openaiCompatible';
import { resolveEffectiveConfigFromSources } from './configResolver';
import { runEmbeddingProviderDiagnostics } from './diagnostics';
import {
  computeEmbeddingFingerprint,
  validateAndNormalizeVector,
  validateOnlineBaseUrl,
} from './fingerprint';
import { EmbeddingProviderRegistry } from './registry';
import {
  type EmbeddingProviderAdapter,
  type EmbeddingProviderConfig,
  EmbeddingProviderError,
} from './types';

function makeOpenAiConfig(overrides: Partial<EmbeddingProviderConfig> = {}): EmbeddingProviderConfig {
  return {
    providerId: 'openai-compatible',
    displayName: 'OpenAI Test',
    baseUrl: 'https://api.example-cloud.com/v1',
    endpointPath: '/embeddings',
    apiKey: 'sk-test-key-abcdef123456',
    model: 'text-embedding-3-small',
    dimensions: 3,
    timeoutMs: 5000,
    batchSize: 8,
    normalizationStrategy: 'none',
    embeddingVersion: 'v1',
    ...overrides,
  };
}

test('OpenAiCompatibleEmbeddingAdapter embeds single & ordered batch responses and normalizes L2', async () => {
  const adapter = new OpenAiCompatibleEmbeddingAdapter();
  const captured: Array<{ url: string; headers: Record<string, string>; body: unknown }> = [];

  const fetchMock: typeof fetch = async (input, init) => {
    captured.push({
      url: String(input),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: JSON.parse(String(init?.body ?? '{}')),
    });

    return new Response(
      JSON.stringify({
        model: 'text-embedding-3-small',
        data: [
          { index: 1, embedding: [0, 3, 4] },
          { index: 0, embedding: [3, 4, 0] },
        ],
        usage: { total_tokens: 18 },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  const config = makeOpenAiConfig({
    normalizationStrategy: 'l2',
    customHeaders: { 'X-Custom-Org': 'org_123' },
  });

  const result = await adapter.embedBatch(['first chunk', 'second chunk'], config, {
    fetchImpl: fetchMock,
  });

  assert.equal(captured.length, 1);
  assert.equal(captured[0].url, 'https://api.example-cloud.com/v1/embeddings');
  assert.equal(captured[0].headers.Authorization, 'Bearer sk-test-key-abcdef123456');
  assert.equal(captured[0].headers['X-Custom-Org'], 'org_123');
  assert.equal(result.vectors.length, 2);
  assert.equal(result.usage?.totalTokens, 18);

  // Verify sorting by index and unit L2 normalization ([3,4,0] -> [0.6, 0.8, 0])
  assert.ok(Math.abs(result.vectors[0][0] - 0.6) < 1e-6);
  assert.ok(Math.abs(result.vectors[0][1] - 0.8) < 1e-6);
  assert.ok(Math.abs(result.vectors[1][1] - 0.6) < 1e-6);
  assert.ok(Math.abs(result.vectors[1][2] - 0.8) < 1e-6);
});

test('GenericHttpEmbeddingAdapter supports custom headers, Cohere/Gemini shapes, and dot-path extraction', async () => {
  const adapter = new GenericHttpEmbeddingAdapter();

  const geminiFetch: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { requests?: unknown[] };
    assert.equal(body.requests?.length, 2);
    return new Response(
      JSON.stringify({
        embeddings: [{ values: [1, 0] }, { values: [0, 1] }],
      }),
      { status: 200 },
    );
  };

  const geminiCfg = makeOpenAiConfig({
    providerId: 'http',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    endpointPath: '/models/gemini-embedding-001:batchEmbedContents',
    model: 'models/gemini-embedding-001',
    dimensions: 2,
    providerOptions: {
      requestFormat: 'gemini_batch',
      authHeaderName: 'x-goog-api-key',
      authScheme: 'raw',
    },
  });

  const geminiRes = await adapter.embedBatch(['a', 'b'], geminiCfg, { fetchImpl: geminiFetch });
  assert.deepEqual(geminiRes.vectors, [
    [1, 0],
    [0, 1],
  ]);

  const customPathFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        payload: {
          results: [{ vec: [0.25, 0.75] }],
        },
      }),
      { status: 200 },
    );

  const customCfg = makeOpenAiConfig({
    providerId: 'http',
    dimensions: 2,
    providerOptions: {
      responseVectorPath: 'payload.results[].vec',
    },
  });

  const singleVec = await adapter.embedSingle('hello', customCfg, { fetchImpl: customPathFetch });
  assert.deepEqual(singleVec, [0.25, 0.75]);
});

test('EmbeddingProviderRegistry allows registering a custom online adapter without modifying engine', async () => {
  const customAdapter: EmbeddingProviderAdapter = {
    descriptor: {
      id: 'acme-cloud',
      name: 'Acme Cloud Embeddings',
      description: 'Custom online adapter',
      defaultEndpointPath: '/v1/embed',
      requiresApiKey: true,
    },
    validateConfig() {},
    async embedSingle() {
      return [0.5, 0.5];
    },
    async embedBatch(texts, config) {
      return {
        vectors: texts.map(() => [0.5, 0.5]),
        dimensions: config.dimensions,
        model: config.model,
        providerId: config.providerId,
      };
    },
    async checkHealth(config) {
      return {
        ok: true,
        status: 'healthy',
        providerId: config.providerId,
        model: config.model,
        expectedDimensions: config.dimensions,
        actualDimensions: config.dimensions,
        latencyMs: 12,
        message: 'Healthy',
        checkedAt: new Date().toISOString(),
      };
    },
  };

  const registry = new EmbeddingProviderRegistry([new OpenAiCompatibleEmbeddingAdapter()]);
  registry.register(customAdapter);

  assert.equal(registry.has('acme-cloud'), true);
  const fetched = registry.get('acme-cloud');
  const vec = await fetched.embedSingle('test', makeOpenAiConfig({ providerId: 'acme-cloud', dimensions: 2 }));
  assert.deepEqual(vec, [0.5, 0.5]);

  assert.throws(
    () => registry.get('non-existent'),
    (err: unknown) => err instanceof EmbeddingProviderError && err.code === 'INVALID_CONFIG',
  );
});

test('SSRF and online-only validation blocks localhost, private IPs, HTTP, and Ollama endpoints', () => {
  for (const blockedUrl of [
    'http://localhost:11434',
    'https://localhost:8080/v1',
    'https://127.0.0.1/v1',
    'https://169.254.169.254/latest',
    'https://10.0.0.12/v1',
    'https://192.168.1.50/v1',
    'https://ollama.internal/api',
    'http://api.openai.com/v1',
  ]) {
    assert.throws(
      () => validateOnlineBaseUrl(blockedUrl, 'openai-compatible'),
      (err: unknown) => err instanceof EmbeddingProviderError && err.code === 'INVALID_CONFIG',
      `Expected ${blockedUrl} to be blocked`,
    );
  }

  assert.equal(
    validateOnlineBaseUrl('https://api.openai.com/v1/', 'openai-compatible'),
    'https://api.openai.com/v1',
  );
});

test('Adapter error handling maps missing API key, 401/403, 429 retry recovery, timeout, network error, invalid schema, and dimension mismatch', async () => {
  const adapter = new OpenAiCompatibleEmbeddingAdapter();

  assert.throws(
    () => adapter.validateConfig(makeOpenAiConfig({ apiKey: '' })),
    (err: unknown) => err instanceof EmbeddingProviderError && err.code === 'MISSING_API_KEY',
  );

  // 401 Invalid credentials without leaking API key
  const authFailFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        error: { message: 'Invalid key sk-test-key-abcdef123456 provided' },
      }),
      { status: 401 },
    );

  await assert.rejects(
    () => adapter.embedSingle('hi', makeOpenAiConfig(), { fetchImpl: authFailFetch, maxRetries: 0 }),
    (err: unknown) =>
      err instanceof EmbeddingProviderError &&
      err.code === 'INVALID_CREDENTIALS' &&
      !err.message.includes('sk-test-key-abcdef123456'),
  );

  // 429 Rate limit followed by recovery on retry
  let attemptCount = 0;
  const rateLimitThenOkFetch: typeof fetch = async () => {
    attemptCount += 1;
    if (attemptCount === 1) {
      return new Response(JSON.stringify({ error: { message: 'Too many requests' } }), {
        status: 429,
        headers: { 'Retry-After': '0' },
      });
    }
    return new Response(JSON.stringify({ data: [{ index: 0, embedding: [1, 2, 3] }] }), {
      status: 200,
    });
  };
  const recovered = await adapter.embedSingle('retry me', makeOpenAiConfig(), {
    fetchImpl: rateLimitThenOkFetch,
    maxRetries: 1,
  });
  assert.deepEqual(recovered, [1, 2, 3]);
  assert.equal(attemptCount, 2);

  // Timeout
  const slowFetch: typeof fetch = (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(new DOMException('Aborted', 'AbortError'));
      });
    });

  await assert.rejects(
    () =>
      adapter.embedSingle('slow', makeOpenAiConfig({ timeoutMs: 500 }), {
        fetchImpl: slowFetch,
        maxRetries: 0,
      }),
    (err: unknown) => err instanceof EmbeddingProviderError && err.code === 'TIMEOUT',
  );

  // Network error
  const brokenNetFetch: typeof fetch = async () => {
    throw new TypeError('connect ECONNREFUSED');
  };
  await assert.rejects(
    () =>
      adapter.embedSingle('net', makeOpenAiConfig(), {
        fetchImpl: brokenNetFetch,
        maxRetries: 0,
      }),
    (err: unknown) => err instanceof EmbeddingProviderError && err.code === 'NETWORK_ERROR',
  );

  // Invalid response schema
  const badSchemaFetch: typeof fetch = async () =>
    new Response(JSON.stringify({ unexpected: true }), { status: 200 });
  await assert.rejects(
    () =>
      adapter.embedSingle('bad', makeOpenAiConfig(), {
        fetchImpl: badSchemaFetch,
        maxRetries: 0,
      }),
    (err: unknown) => err instanceof EmbeddingProviderError && err.code === 'INVALID_RESPONSE',
  );

  // Dimension mismatch
  const wrongDimFetch: typeof fetch = async () =>
    new Response(JSON.stringify({ data: [{ index: 0, embedding: [1, 2] }] }), { status: 200 });
  await assert.rejects(
    () =>
      adapter.embedSingle('dim', makeOpenAiConfig({ dimensions: 3 }), {
        fetchImpl: wrongDimFetch,
        maxRetries: 0,
      }),
    (err: unknown) => err instanceof EmbeddingProviderError && err.code === 'DIMENSION_MISMATCH',
  );

  // Zero-norm vector rejection under L2 normalization
  assert.throws(
    () => validateAndNormalizeVector([0, 0, 0], 3, 'l2', 'openai-compatible'),
    (err: unknown) => err instanceof EmbeddingProviderError && err.code === 'INVALID_RESPONSE',
  );
});

test('computeEmbeddingFingerprint stays stable across key rotation and changes when model/dimensions/normalization change', () => {
  const base = makeOpenAiConfig({ dimensions: 1536 });
  const fp1 = computeEmbeddingFingerprint(base);
  const rotatedConfig: EmbeddingProviderConfig = {
    ...base,
    apiKey: 'sk-rotated-different-key-99999999',
    displayName: 'Renamed Provider',
    batchSize: 64,
  };
  const fpRotatedKey = computeEmbeddingFingerprint(rotatedConfig);
  const fpChangedModel = computeEmbeddingFingerprint({
    ...base,
    model: 'text-embedding-3-large',
  });
  const fpChangedDims = computeEmbeddingFingerprint({
    ...base,
    dimensions: 3072,
  });
  const fpChangedNorm = computeEmbeddingFingerprint({
    ...base,
    normalizationStrategy: 'l2',
  });

  assert.equal(fp1, fpRotatedKey);
  assert.notEqual(fp1, fpChangedModel);
  assert.notEqual(fp1, fpChangedDims);
  assert.notEqual(fp1, fpChangedNorm);
});

test('resolveEffectiveConfigFromSources enforces personal > global > not-configured precedence', () => {
  const envWithBoth = {
    CREDENTIAL_ENCRYPTION_KEY: 'docmind_test_encryption_key_alpha_32chars_minimum',
    EMBEDDING_ALLOW_PERSONAL_PROVIDERS: 'true',
    EMBEDDING_PROVIDER: 'openai-compatible',
    EMBEDDING_BASE_URL: 'https://global.example.com/v1',
    EMBEDDING_API_KEY: 'sk-global-key-123456',
    EMBEDDING_MODEL: 'global-model',
    EMBEDDING_DIMENSIONS: '1536',
  };

  // No personal & no global -> EMBEDDING_NOT_CONFIGURED
  assert.throws(
    () => resolveEffectiveConfigFromSources({ personalRow: null, env: {} }),
    (err: unknown) =>
      err instanceof EmbeddingProviderError && err.code === 'EMBEDDING_NOT_CONFIGURED',
  );

  // Global only
  const globalOnly = resolveEffectiveConfigFromSources({ personalRow: null, env: envWithBoth });
  assert.equal(globalOnly.scope, 'global');
  assert.equal(globalOnly.config.model, 'global-model');

  // Personal disabled falls back to global
  const disabledPersonal = resolveEffectiveConfigFromSources({
    personalRow: {
      id: 'p1',
      ownerUserId: 'u1',
      workspaceId: 'w1',
      providerId: 'openai-compatible',
      displayName: 'Personal',
      baseUrl: 'https://personal.example.com/v1',
      endpointPath: '/embeddings',
      encryptedApiKey: null,
      apiKeyHint: null,
      model: 'personal-model',
      dimensions: 768,
      timeoutMs: 30000,
      batchSize: 16,
      encryptedCustomHeaders: null,
      customHeaderNames: [],
      providerOptions: {},
      normalizationStrategy: 'none',
      embeddingVersion: 'v1',
      configFingerprint: 'emb_test',
      isEnabled: false,
      lastTestedAt: null,
      lastTestStatus: null,
      lastTestError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    env: envWithBoth,
  });
  assert.equal(disabledPersonal.scope, 'global');

  // Personal overrides disabled by admin flag
  const adminBlocked = resolveEffectiveConfigFromSources({
    personalRow: {
      id: 'p1',
      ownerUserId: 'u1',
      workspaceId: 'w1',
      providerId: 'openai-compatible',
      displayName: 'Personal',
      baseUrl: 'https://personal.example.com/v1',
      endpointPath: '/embeddings',
      encryptedApiKey: null,
      apiKeyHint: null,
      model: 'personal-model',
      dimensions: 768,
      timeoutMs: 30000,
      batchSize: 16,
      encryptedCustomHeaders: null,
      customHeaderNames: [],
      providerOptions: {},
      normalizationStrategy: 'none',
      embeddingVersion: 'v1',
      configFingerprint: 'emb_test',
      isEnabled: true,
      lastTestedAt: null,
      lastTestStatus: null,
      lastTestError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    env: { ...envWithBoth, EMBEDDING_ALLOW_PERSONAL_PROVIDERS: 'false' },
  });
  assert.equal(adminBlocked.scope, 'global');
});

test('runEmbeddingProviderDiagnostics reports healthy and error states accurately', async () => {
  const okFetch: typeof fetch = async () =>
    new Response(JSON.stringify({ data: [{ index: 0, embedding: [0.1, 0.2, 0.3] }] }), {
      status: 200,
    });

  const healthy = await runEmbeddingProviderDiagnostics(makeOpenAiConfig(), {
    fetchImpl: okFetch,
  });
  assert.equal(healthy.ok, true);
  assert.equal(healthy.status, 'healthy');
  assert.equal(healthy.actualDimensions, 3);

  const badFetch: typeof fetch = async () =>
    new Response(JSON.stringify({ error: { message: 'Model unavailable' } }), { status: 404 });

  const failed = await runEmbeddingProviderDiagnostics(makeOpenAiConfig(), {
    fetchImpl: badFetch,
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.status, 'model_unavailable');
});
