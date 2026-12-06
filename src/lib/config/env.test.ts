import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EnvironmentConfigurationError,
  getAuthConfig,
  getBackendReadiness,
  getDatabaseConfig,
  getS3Config,
} from './env';

test('getDatabaseConfig rejects missing or invalid DATABASE_URL without leaking secrets', () => {
  assert.throws(
    () => getDatabaseConfig({}),
    (err: unknown) =>
      err instanceof EnvironmentConfigurationError &&
      err.missingVars.includes('DATABASE_URL') &&
      err.message.includes('DATABASE_URL'),
  );

  assert.throws(
    () => getDatabaseConfig({ DATABASE_URL: 'mysql://localhost/db' }),
    EnvironmentConfigurationError,
  );

  const valid = getDatabaseConfig({
    DATABASE_URL: 'postgresql://docmind:secret@localhost:5432/docmind',
  });
  assert.equal(valid.databaseUrl, 'postgresql://docmind:secret@localhost:5432/docmind');
});

test('getAuthConfig validates BETTER_AUTH_SECRET length and trusted origins', () => {
  assert.throws(
    () => getAuthConfig({}),
    (err: unknown) =>
      err instanceof EnvironmentConfigurationError &&
      err.missingVars.includes('BETTER_AUTH_SECRET'),
  );

  assert.throws(
    () => getAuthConfig({ BETTER_AUTH_SECRET: 'too-short' }),
    EnvironmentConfigurationError,
  );

  const config = getAuthConfig({
    BETTER_AUTH_SECRET: 'a_very_long_random_secret_with_at_least_32_characters',
    BETTER_AUTH_URL: 'https://docmind.example.com/',
  });

  assert.equal(config.baseUrl, 'https://docmind.example.com');
  assert.equal(config.isHttps, true);
  assert.ok(config.trustedOrigins.includes('https://docmind.example.com'));
  assert.ok(config.trustedOrigins.includes('https://*.run.app'));
});

test('getS3Config validates required bucket/keys and defaults forcePathStyle for RustFS and custom endpoints', () => {
  assert.throws(
    () => getS3Config({}),
    (err: unknown) =>
      err instanceof EnvironmentConfigurationError &&
      err.missingVars.includes('S3_BUCKET') &&
      err.missingVars.includes('S3_ACCESS_KEY_ID') &&
      err.missingVars.includes('S3_SECRET_ACCESS_KEY'),
  );

  const rustfs = getS3Config({
    S3_ENDPOINT: 'http://localhost:9000',
    S3_BUCKET: 'docmind-pdfs',
    S3_ACCESS_KEY_ID: 'docmind_rustfs',
    S3_SECRET_ACCESS_KEY: 'docmind_rustfs_dev_secret',
  });

  assert.equal(rustfs.endpoint, 'http://localhost:9000');
  assert.equal(rustfs.region, 'us-east-1');
  assert.equal(rustfs.bucket, 'docmind-pdfs');
  assert.equal(rustfs.forcePathStyle, true);

  const r2 = getS3Config({
    S3_ENDPOINT: 'https://account-id.r2.cloudflarestorage.com',
    S3_REGION: 'auto',
    S3_BUCKET: 'docmind-prod',
    S3_ACCESS_KEY_ID: 'r2_key',
    S3_SECRET_ACCESS_KEY: 'r2_secret',
    S3_FORCE_PATH_STYLE: 'true',
  });
  assert.equal(r2.endpoint, 'https://account-id.r2.cloudflarestorage.com');
  assert.equal(r2.region, 'auto');
  assert.equal(r2.forcePathStyle, true);

  const aws = getS3Config({
    S3_REGION: 'eu-central-1',
    S3_BUCKET: 'prod-bucket',
    S3_ACCESS_KEY_ID: 'aws_key',
    S3_SECRET_ACCESS_KEY: 'aws_secret',
  });

  assert.equal(aws.endpoint, undefined);
  assert.equal(aws.region, 'eu-central-1');
  assert.equal(aws.forcePathStyle, false);
});

test('getBackendReadiness summarizes configuration status accurately', () => {
  const empty = getBackendReadiness({});
  assert.equal(empty.backendConfigured, false);
  assert.equal(empty.databaseConfigured, false);
  assert.equal(empty.authConfigured, false);
  assert.equal(empty.s3Configured, false);
  assert.ok(empty.missingEnvVars.includes('DATABASE_URL'));
  assert.ok(empty.missingEnvVars.includes('BETTER_AUTH_SECRET'));
  assert.ok(empty.missingEnvVars.includes('S3_BUCKET'));

  const full = getBackendReadiness({
    DATABASE_URL: 'postgresql://docmind:pw@localhost:5432/docmind',
    BETTER_AUTH_SECRET: '0123456789abcdef0123456789abcdef',
    BETTER_AUTH_URL: 'http://localhost:3000',
    S3_ENDPOINT: 'http://localhost:9000',
    S3_BUCKET: 'docmind-pdfs',
    S3_ACCESS_KEY_ID: 'key',
    S3_SECRET_ACCESS_KEY: 'secret',
  });
  assert.equal(full.backendConfigured, true);
  assert.equal(full.embeddingConfigured, false);
  assert.equal(full.personalProvidersAllowed, true);
  assert.equal(full.credentialEncryptionConfigured, true);
  assert.deepEqual(full.missingEnvVars, []);
});

test('getGlobalEmbeddingEnvConfig, isPersonalProvidersAllowed, and getCredentialEncryptionKey validate Phase 6 env vars', async () => {
  const {
    getCredentialEncryptionKey,
    getGlobalEmbeddingEnvConfig,
    isPersonalProvidersAllowed,
  } = await import('./env');

  assert.equal(getGlobalEmbeddingEnvConfig({}), null);
  assert.equal(isPersonalProvidersAllowed({}), true);
  assert.equal(isPersonalProvidersAllowed({ EMBEDDING_ALLOW_PERSONAL_PROVIDERS: 'false' }), false);

  assert.throws(
    () =>
      getGlobalEmbeddingEnvConfig({
        EMBEDDING_PROVIDER: 'openai-compatible',
        EMBEDDING_BASE_URL: 'https://api.openai.com/v1',
      }),
    EnvironmentConfigurationError,
  );

  const globalCfg = getGlobalEmbeddingEnvConfig({
    EMBEDDING_PROVIDER: 'openai-compatible',
    EMBEDDING_BASE_URL: 'https://api.openai.com/v1/',
    EMBEDDING_API_KEY: 'sk-global-secret',
    EMBEDDING_MODEL: 'text-embedding-3-small',
    EMBEDDING_DIMENSIONS: '1536',
    EMBEDDING_BATCH_SIZE: '24',
    EMBEDDING_NORMALIZATION: 'l2',
    EMBEDDING_CUSTOM_HEADERS: '{"X-Org":"docmind"}',
  });
  assert.ok(globalCfg);
  assert.equal(globalCfg.baseUrl, 'https://api.openai.com/v1');
  assert.equal(globalCfg.dimensions, 1536);
  assert.equal(globalCfg.batchSize, 24);
  assert.equal(globalCfg.normalizationStrategy, 'l2');
  assert.deepEqual(globalCfg.customHeaders, { 'X-Org': 'docmind' });

  const keyBuf = getCredentialEncryptionKey({
    CREDENTIAL_ENCRYPTION_KEY: 'custom_encryption_secret_with_more_than_32_characters',
  });
  assert.equal(keyBuf.length, 32);
});

test('getGlobalChatEnvConfig, isChatPersonalProvidersAllowed, and getBackendReadiness validate Phase 7 CHAT_* env vars', async () => {
  const {
    getGlobalChatEnvConfig,
    isChatPersonalProvidersAllowed,
    getBackendReadiness: readReadiness,
  } = await import('./env');

  assert.equal(getGlobalChatEnvConfig({}), null);
  assert.equal(isChatPersonalProvidersAllowed({}), true);
  assert.equal(isChatPersonalProvidersAllowed({ CHAT_ALLOW_PERSONAL_PROVIDERS: 'false' }), false);

  assert.throws(
    () =>
      getGlobalChatEnvConfig({
        CHAT_PROVIDER: 'openai-compatible',
        CHAT_BASE_URL: 'https://openrouter.ai/api/v1',
      }),
    EnvironmentConfigurationError,
  );

  assert.throws(
    () =>
      getGlobalChatEnvConfig({
        CHAT_PROVIDER: 'openai-compatible',
        CHAT_BASE_URL: 'https://api.openai.com/v1',
        CHAT_API_KEY: 'sk-test-123',
        CHAT_MODEL: 'gpt-4o-mini',
        CHAT_CUSTOM_HEADERS: '{not-valid-json',
      }),
    EnvironmentConfigurationError,
  );

  const clamped = getGlobalChatEnvConfig({
    CHAT_PROVIDER: 'openai-compatible',
    CHAT_BASE_URL: 'https://api.openai.com/v1',
    CHAT_API_KEY: 'sk-test-123',
    CHAT_MODEL: 'gpt-4o-mini',
    CHAT_TEMPERATURE: '3.5',
  });
  assert.equal(clamped?.temperature, 2);

  const globalChat = getGlobalChatEnvConfig({
    CHAT_PROVIDER: 'openai-compatible',
    CHAT_BASE_URL: 'https://openrouter.ai/api/v1/',
    CHAT_API_KEY: 'sk-or-v1-global-secret',
    CHAT_MODEL: 'openai/gpt-4o-mini',
    CHAT_TIMEOUT: '45000',
    CHAT_MAX_OUTPUT_TOKENS: '2048',
    CHAT_TEMPERATURE: '0.15',
    CHAT_CUSTOM_HEADERS: '{"HTTP-Referer":"https://docmind.example.com"}',
    CHAT_PROVIDER_OPTIONS: '{"extraBody":{"top_p":0.9}}',
  });

  assert.ok(globalChat);
  assert.equal(globalChat.providerId, 'openai-compatible');
  assert.equal(globalChat.baseUrl, 'https://openrouter.ai/api/v1');
  assert.equal(globalChat.endpointPath, '/chat/completions');
  assert.equal(globalChat.model, 'openai/gpt-4o-mini');
  assert.equal(globalChat.timeoutMs, 45_000);
  assert.equal(globalChat.maxOutputTokens, 2048);
  assert.equal(globalChat.temperature, 0.15);
  assert.deepEqual(globalChat.customHeaders, {
    'HTTP-Referer': 'https://docmind.example.com',
  });
  assert.deepEqual(globalChat.providerOptions, { extraBody: { top_p: 0.9 } });

  const readiness = readReadiness({
    DATABASE_URL: 'postgresql://docmind:pw@localhost:5432/docmind',
    BETTER_AUTH_SECRET: '0123456789abcdef0123456789abcdef',
    S3_BUCKET: 'docmind-pdfs',
    S3_ACCESS_KEY_ID: 'key',
    S3_SECRET_ACCESS_KEY: 'secret',
    CHAT_PROVIDER: 'openai-compatible',
    CHAT_BASE_URL: 'https://openrouter.ai/api/v1',
    CHAT_API_KEY: 'sk-or-v1-global-secret',
    CHAT_MODEL: 'openai/gpt-4o-mini',
    CHAT_ALLOW_PERSONAL_PROVIDERS: 'false',
  });

  assert.equal(readiness.chatConfigured, true);
  assert.equal(readiness.chatPersonalProvidersAllowed, false);
});

test('getGlobalOcrEnvConfig, isOcrPersonalProvidersAllowed, getOcrLimitsConfig, and getBackendReadiness validate Phase 8 OCR_* env vars', async () => {
  const {
    getGlobalOcrEnvConfig,
    getOcrLimitsConfig,
    isOcrPersonalProvidersAllowed,
    getBackendReadiness: readReadiness,
  } = await import('./env');

  assert.equal(getGlobalOcrEnvConfig({}), null);
  assert.equal(isOcrPersonalProvidersAllowed({}), true);
  assert.equal(isOcrPersonalProvidersAllowed({ OCR_ALLOW_PERSONAL_PROVIDERS: 'false' }), false);

  const defaultLimits = getOcrLimitsConfig({});
  assert.equal(defaultLimits.maxFileSizeBytes, 25 * 1024 * 1024);
  assert.equal(defaultLimits.maxPagesPerDocument, 100);
  assert.equal(defaultLimits.minNativePageChars, 25);

  const customLimits = getOcrLimitsConfig({
    OCR_MAX_FILE_SIZE_BYTES: String(10 * 1024 * 1024),
    OCR_MAX_PAGES: '40',
    OCR_MIN_NATIVE_PAGE_CHARS: '50',
  });
  assert.equal(customLimits.maxFileSizeBytes, 10 * 1024 * 1024);
  assert.equal(customLimits.maxPagesPerDocument, 40);
  assert.equal(customLimits.minNativePageChars, 50);

  assert.throws(
    () =>
      getGlobalOcrEnvConfig({
        OCR_PROVIDER: 'http',
        OCR_BASE_URL: 'https://api.mistral.ai/v1',
      }),
    EnvironmentConfigurationError,
  );

  assert.throws(
    () =>
      getGlobalOcrEnvConfig({
        OCR_PROVIDER: 'http',
        OCR_BASE_URL: 'https://api.mistral.ai/v1',
        OCR_API_KEY: 'ocr-secret-123',
        OCR_CUSTOM_HEADERS: '{invalid',
      }),
    EnvironmentConfigurationError,
  );

  const mistralOcr = getGlobalOcrEnvConfig({
    OCR_PROVIDER: 'http',
    OCR_DISPLAY_NAME: 'Mistral OCR',
    OCR_BASE_URL: 'https://api.mistral.ai/v1/',
    OCR_ENDPOINT_PATH: '/ocr',
    OCR_API_KEY: 'mistral-ocr-secret',
    OCR_MODEL: 'mistral-ocr-latest',
    OCR_TIMEOUT: '60000',
    OCR_MAX_RETRIES: '3',
    OCR_CUSTOM_HEADERS: '{"X-Tenant":"research"}',
    OCR_PROVIDER_OPTIONS: '{"requestFormat":"mistral_ocr","supportsPdfInput":true}',
  });

  assert.ok(mistralOcr);
  assert.equal(mistralOcr.providerId, 'http');
  assert.equal(mistralOcr.baseUrl, 'https://api.mistral.ai/v1');
  assert.equal(mistralOcr.endpointPath, '/ocr');
  assert.equal(mistralOcr.model, 'mistral-ocr-latest');
  assert.equal(mistralOcr.timeoutMs, 60_000);
  assert.equal(mistralOcr.maxRetries, 3);
  assert.deepEqual(mistralOcr.customHeaders, { 'X-Tenant': 'research' });
  assert.deepEqual(mistralOcr.providerOptions, {
    requestFormat: 'mistral_ocr',
    supportsPdfInput: true,
  });

  const readiness = readReadiness({
    DATABASE_URL: 'postgresql://docmind:pw@localhost:5432/docmind',
    BETTER_AUTH_SECRET: '0123456789abcdef0123456789abcdef',
    S3_BUCKET: 'docmind-pdfs',
    S3_ACCESS_KEY_ID: 'key',
    S3_SECRET_ACCESS_KEY: 'secret',
    OCR_PROVIDER: 'http',
    OCR_BASE_URL: 'https://api.mistral.ai/v1',
    OCR_API_KEY: 'mistral-ocr-secret',
    OCR_ALLOW_PERSONAL_PROVIDERS: 'false',
  });

  assert.equal(readiness.ocrConfigured, true);
  assert.equal(readiness.ocrPersonalProvidersAllowed, false);
});
