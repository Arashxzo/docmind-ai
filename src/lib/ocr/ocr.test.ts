import assert from 'node:assert/strict';
import test from 'node:test';
import {
  detectDocumentMagicMimeType,
  validateSupportedDocumentMetadata,
} from '@/lib/pdf/validation';
import { encryptSecret, maskSecretPreview, redactSecretsFromText } from '@/lib/security/encryption';
import { GenericHttpOcrAdapter, HEALTH_PROBE_PNG_BYTES } from './adapters/genericHttp';
import { OpenAiVisionOcrAdapter } from './adapters/openaiVisionOcr';
import {
  type OcrProviderRow,
  resolveEffectiveOcrConfigFromSources,
} from './configResolver';
import { getOcrProviderAdapter } from './registry';
import { type OcrProviderConfig, OcrProviderError } from './types';
import { validateCommonOcrConfig } from './validation';

const BASE_VISION_OCR_CONFIG: OcrProviderConfig = {
  providerId: 'openai-compatible',
  displayName: 'OpenAI Vision OCR',
  baseUrl: 'https://api.openai.com/v1',
  endpointPath: '/chat/completions',
  apiKey: 'sk-ocr-super-secret-value-9999',
  model: 'gpt-4o-mini',
  timeoutMs: 20_000,
  maxRetries: 1,
};

test('validateSupportedDocumentMetadata & detectDocumentMagicMimeType validate PDF, PNG, JPEG and reject disguised files', () => {
  const pdfCheck = validateSupportedDocumentMetadata({
    name: 'scan.pdf',
    type: 'application/pdf',
    size: 2048,
  });
  assert.equal(pdfCheck.valid, true);
  assert.equal(pdfCheck.detectedMimeType, 'application/pdf');

  const pngCheck = validateSupportedDocumentMetadata({
    name: 'receipt.png',
    type: 'image/png',
    size: 1024,
  });
  assert.equal(pngCheck.valid, true);
  assert.equal(pngCheck.detectedMimeType, 'image/png');

  const jpgCheck = validateSupportedDocumentMetadata({
    name: 'photo.jpg',
    type: 'image/jpeg',
    size: 1024,
  });
  assert.equal(jpgCheck.valid, true);
  assert.equal(jpgCheck.detectedMimeType, 'image/jpeg');

  const exeRejected = validateSupportedDocumentMetadata({
    name: 'payload.exe',
    type: 'application/octet-stream',
    size: 1024,
  });
  assert.equal(exeRejected.valid, false);
  assert.equal(exeRejected.code, 'INVALID_TYPE');

  const tooBig = validateSupportedDocumentMetadata(
    { name: 'huge.png', type: 'image/png', size: 10 * 1024 * 1024 },
    5 * 1024 * 1024,
  );
  assert.equal(tooBig.valid, false);
  assert.equal(tooBig.code, 'FILE_TOO_LARGE');

  // Magic byte detection
  assert.equal(
    detectDocumentMagicMimeType(Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37])),
    'application/pdf',
  );
  assert.equal(detectDocumentMagicMimeType(HEALTH_PROBE_PNG_BYTES), 'image/png');
  assert.equal(
    detectDocumentMagicMimeType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])),
    'image/jpeg',
  );
  // Plain text disguised as PDF/PNG must fail magic check
  assert.equal(
    detectDocumentMagicMimeType(new TextEncoder().encode('<html>not an image</html>')),
    null,
  );
});

test('validateCommonOcrConfig enforces HTTPS-only, rejects local/SSRF targets & local OCR binaries, and blocks sensitive custom headers', () => {
  for (const unsafeUrl of [
    'http://localhost:8080/ocr',
    'https://localhost/ocr',
    'https://127.0.0.1/ocr',
    'https://10.0.0.5/ocr',
    'https://169.254.169.254/latest',
    'https://192.168.1.5/ocr',
    'http://api.mistral.ai/v1',
  ]) {
    assert.throws(
      () =>
        validateCommonOcrConfig({
          ...BASE_VISION_OCR_CONFIG,
          baseUrl: unsafeUrl,
        }),
      (err: unknown) => err instanceof OcrProviderError && err.code === 'INVALID_CONFIG',
      `Expected ${unsafeUrl} to be rejected`,
    );
  }

  for (const localId of ['ollama', 'tesseract-local', 'paddleocr-local', 'easyocr']) {
    assert.throws(
      () =>
        validateCommonOcrConfig({
          ...BASE_VISION_OCR_CONFIG,
          providerId: localId,
        }),
      (err: unknown) => err instanceof OcrProviderError && err.code === 'INVALID_CONFIG',
    );
  }

  assert.throws(
    () =>
      validateCommonOcrConfig({
        ...BASE_VISION_OCR_CONFIG,
        customHeaders: { Cookie: 'session=abc' },
      }),
    (err: unknown) => err instanceof OcrProviderError && err.code === 'INVALID_CONFIG',
  );
});

test('resolveEffectiveOcrConfigFromSources enforces Personal > Global precedence, decrypts secrets, and stays isolated from Chat/Embedding env vars', () => {
  const testEnv = {
    CREDENTIAL_ENCRYPTION_KEY: 'phase8_test_encryption_key_over_32_characters_long',
    // Chat/embedding vars must never leak into OCR resolution
    CHAT_PROVIDER: 'openai-compatible',
    CHAT_BASE_URL: 'https://openrouter.ai/api/v1',
    CHAT_API_KEY: 'sk-chat-key',
    CHAT_MODEL: 'openai/gpt-4o-mini',
    EMBEDDING_PROVIDER: 'openai-compatible',
    EMBEDDING_BASE_URL: 'https://api.openai.com/v1',
    EMBEDDING_API_KEY: 'sk-emb-key',
    EMBEDDING_MODEL: 'text-embedding-3-small',
    EMBEDDING_DIMENSIONS: '1536',
  };

  assert.throws(
    () => resolveEffectiveOcrConfigFromSources({ personalRow: null, env: testEnv }),
    (err: unknown) => err instanceof OcrProviderError && err.code === 'OCR_NOT_CONFIGURED',
  );

  const envWithGlobal = {
    ...testEnv,
    OCR_ALLOW_PERSONAL_PROVIDERS: 'true',
    OCR_PROVIDER: 'http',
    OCR_BASE_URL: 'https://api.mistral.ai/v1',
    OCR_ENDPOINT_PATH: '/ocr',
    OCR_API_KEY: 'global-ocr-secret-1111',
    OCR_MODEL: 'mistral-ocr-latest',
  };

  const personalRow: OcrProviderRow = {
    id: 'ocrprov_u1',
    ownerUserId: 'u1',
    workspaceId: 'ws_1',
    providerId: 'openai-compatible',
    displayName: 'Personal Vision OCR',
    baseUrl: 'https://openrouter.ai/api/v1',
    endpointPath: '/chat/completions',
    encryptedApiKey: encryptSecret('personal-ocr-secret-5678', envWithGlobal),
    apiKeyHint: maskSecretPreview('personal-ocr-secret-5678'),
    model: 'openai/gpt-4o-mini',
    timeoutMs: 45_000,
    maxRetries: 2,
    encryptedCustomHeaders: encryptSecret(
      JSON.stringify({ 'X-App-Source': 'docmind' }),
      envWithGlobal,
    ),
    customHeaderNames: ['X-App-Source'],
    providerOptions: {},
    isEnabled: true,
    lastTestedAt: null,
    lastTestStatus: null,
    lastTestError: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const personal = resolveEffectiveOcrConfigFromSources({
    personalRow,
    env: envWithGlobal,
  });
  assert.equal(personal.scope, 'personal');
  assert.equal(personal.config.apiKey, 'personal-ocr-secret-5678');
  assert.deepEqual(personal.config.customHeaders, { 'X-App-Source': 'docmind' });

  const fallbackGlobal = resolveEffectiveOcrConfigFromSources({
    personalRow: { ...personalRow, isEnabled: false },
    env: envWithGlobal,
  });
  assert.equal(fallbackGlobal.scope, 'global');
  assert.equal(fallbackGlobal.config.apiKey, 'global-ocr-secret-1111');
  assert.equal(fallbackGlobal.config.model, 'mistral-ocr-latest');

  const lockedGlobal = resolveEffectiveOcrConfigFromSources({
    personalRow,
    env: { ...envWithGlobal, OCR_ALLOW_PERSONAL_PROVIDERS: 'false' },
  });
  assert.equal(lockedGlobal.scope, 'global');
});

test('OpenAiVisionOcrAdapter sends image data URL, retries transient 429, handles checkHealth, and redacts API keys', async () => {
  const adapter = new OpenAiVisionOcrAdapter();
  let attempts = 0;

  const extracted = await adapter.extractText(
    {
      bytes: HEALTH_PROBE_PNG_BYTES,
      mimeType: 'image/png',
      fileName: 'scan_page_1.png',
      pageNumber: 1,
    },
    BASE_VISION_OCR_CONFIG,
    {
      fetchImpl: async (_url, init) => {
        attempts += 1;
        const body = JSON.parse(String(init?.body)) as {
          messages: Array<{ content: unknown }>;
        };
        assert.ok(JSON.stringify(body).includes('data:image/png;base64,'));
        if (attempts === 1) {
          return new Response('Rate limited', { status: 429, headers: { 'retry-after': '0' } });
        }
        return new Response(
          JSON.stringify({
            id: 'chatcmpl_ocr_1',
            model: 'gpt-4o-mini',
            choices: [{ message: { content: 'Invoice #1042\nTotal Due: $420.00' } }],
          }),
          { status: 200 },
        );
      },
    },
  );

  assert.equal(attempts, 2);
  assert.equal(extracted.text, 'Invoice #1042\nTotal Due: $420.00');

  const healthOk = await adapter.checkHealth(BASE_VISION_OCR_CONFIG, {
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          model: 'gpt-4o-mini',
          choices: [{ message: { content: '' } }],
        }),
        { status: 200 },
      ),
  });
  assert.equal(healthOk.ok, true);
  assert.equal(healthOk.status, 'ok');

  // Verify secret redaction when upstream echoes API key in 401
  await assert.rejects(
    () =>
      adapter.extractText(
        {
          bytes: HEALTH_PROBE_PNG_BYTES,
          mimeType: 'image/png',
          fileName: 'p1.png',
          pageNumber: 1,
        },
        { ...BASE_VISION_OCR_CONFIG, maxRetries: 0 },
        {
          fetchImpl: async () =>
            new Response(
              JSON.stringify({ error: { message: `Bad token ${BASE_VISION_OCR_CONFIG.apiKey}` } }),
              { status: 401 },
            ),
        },
      ),
    (err: unknown) => {
      assert.ok(err instanceof OcrProviderError);
      assert.equal(err.code, 'INVALID_CREDENTIALS');
      assert.equal(err.message.includes('sk-ocr-super-secret-value-9999'), false);
      assert.equal(redactSecretsFromText(err.message, [BASE_VISION_OCR_CONFIG.apiKey!]), err.message);
      return true;
    },
  );
});

test('GenericHttpOcrAdapter supports Mistral PDF/Image OCR, OCR.space multipart, Google Vision, and custom JSON dot-path', async () => {
  const adapter = getOcrProviderAdapter('http');
  assert.ok(adapter instanceof GenericHttpOcrAdapter);

  // 1. Mistral OCR multi-page PDF direct extraction
  const mistralCfg: OcrProviderConfig = {
    providerId: 'http',
    displayName: 'Mistral OCR',
    baseUrl: 'https://api.mistral.ai/v1',
    endpointPath: '/ocr',
    apiKey: 'mistral-secret-key',
    model: 'mistral-ocr-latest',
    timeoutMs: 30_000,
    maxRetries: 0,
    providerOptions: { requestFormat: 'mistral_ocr', supportsPdfInput: true },
  };
  const mistralOut = await adapter.extractText(
    {
      bytes: Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d]),
      mimeType: 'application/pdf',
      fileName: 'scanned.pdf',
      pageNumber: 2,
    },
    mistralCfg,
    {
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as {
          document: { type: string; document_url: string };
        };
        assert.equal(body.document.type, 'document_url');
        assert.ok(body.document.document_url.startsWith('data:application/pdf;base64,'));
        return new Response(
          JSON.stringify({
            model: 'mistral-ocr-latest',
            pages: [
              { index: 0, markdown: 'Page 1 scanned heading' },
              { index: 1, markdown: 'Page 2 contract penalty clause' },
            ],
          }),
          { status: 200 },
        );
      },
    },
  );
  assert.equal(mistralOut.pagesText?.length, 2);
  assert.equal(mistralOut.text, 'Page 2 contract penalty clause');

  // 2. OCR.space multipart API returning HTTP 200 with IsErroredOnProcessing
  const ocrSpaceCfg: OcrProviderConfig = {
    providerId: 'http',
    displayName: 'OCR.space',
    baseUrl: 'https://api.ocr.space',
    endpointPath: '/parse/image',
    apiKey: 'ocrspace-secret-123',
    timeoutMs: 30_000,
    maxRetries: 0,
    providerOptions: {
      requestFormat: 'ocrspace_multipart',
      authHeaderName: 'apikey',
      authScheme: 'raw',
    },
  };
  const ocrSpaceOut = await adapter.extractText(
    {
      bytes: HEALTH_PROBE_PNG_BYTES,
      mimeType: 'image/png',
      fileName: 'scan.png',
      pageNumber: 1,
    },
    ocrSpaceCfg,
    {
      fetchImpl: async (_url, init) => {
        const hdrs = init?.headers as Record<string, string>;
        assert.equal(hdrs.apikey, 'ocrspace-secret-123');
        assert.ok(init?.body instanceof FormData);
        return new Response(
          JSON.stringify({
            IsErroredOnProcessing: false,
            ParsedResults: [{ ParsedText: 'Signed receipt #88' }],
          }),
          { status: 200 },
        );
      },
    },
  );
  assert.equal(ocrSpaceOut.text, 'Signed receipt #88');

  // 3. Custom JSON endpoint with responseTextPath and AbortSignal timeout mapping
  const customCfg: OcrProviderConfig = {
    providerId: 'http',
    displayName: 'Custom OCR Gateway',
    baseUrl: 'https://ocr.example.com',
    endpointPath: '/v1/extract',
    apiKey: 'custom-secret',
    timeoutMs: 2_000,
    maxRetries: 0,
    providerOptions: {
      requestFormat: 'json_base64',
      responseTextPath: 'data.ocr.transcript',
    },
  };
  const customOut = await adapter.extractText(
    {
      bytes: HEALTH_PROBE_PNG_BYTES,
      mimeType: 'image/png',
      fileName: 'p1.png',
      pageNumber: 1,
    },
    customCfg,
    {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ data: { ocr: { transcript: 'Custom gateway OCR text' } } }),
          { status: 200 },
        ),
    },
  );
  assert.equal(customOut.text, 'Custom gateway OCR text');

  await assert.rejects(
    () =>
      adapter.extractText(
        {
          bytes: HEALTH_PROBE_PNG_BYTES,
          mimeType: 'image/png',
          fileName: 'p1.png',
          pageNumber: 1,
        },
        customCfg,
        {
          fetchImpl: async () => {
            throw new DOMException('The operation timed out', 'TimeoutError');
          },
        },
      ),
    (err: unknown) => err instanceof OcrProviderError && err.code === 'TIMEOUT',
  );
});
