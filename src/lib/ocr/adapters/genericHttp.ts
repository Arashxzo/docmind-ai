import { redactSecretsFromText } from '@/lib/security/encryption';
import { postOcrRequest } from '../httpClient';
import {
  type OcrAdapterRuntimeOptions,
  type OcrExtractionInput,
  type OcrExtractionOutput,
  type OcrProviderAdapter,
  type OcrProviderConfig,
  type OcrProviderDiagnostics,
  OcrProviderError,
} from '../types';
import {
  buildOcrAuthHeaders,
  buildOcrRequestUrl,
  validateCommonOcrConfig,
} from '../validation';

// Valid 1x1 white PNG used strictly as a minimal connectivity probe
export const HEALTH_PROBE_PNG_BYTES = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aW0cAAAAASUVORK5CYII=',
    'base64',
  ),
);

function readPath(obj: unknown, dotPath: string): unknown {
  const parts = dotPath.split('.').filter(Boolean);
  let current: unknown = obj;
  for (const part of parts) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      const idx = Number.parseInt(part, 10);
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) return undefined;
      current = current[idx];
    } else if (typeof current === 'object') {
      current = (current as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return current;
}

export function extractTextFromOcrPayload(
  payload: unknown,
  config: OcrProviderConfig,
  pageNumber: number,
): OcrExtractionOutput {
  if (!payload || typeof payload !== 'object') {
    throw new OcrProviderError({
      code: 'INVALID_RESPONSE',
      providerId: config.providerId,
      message: 'OCR response is not a JSON object.',
    });
  }

  const record = payload as Record<string, unknown>;
  const opts = config.providerOptions ?? {};
  const knownSecrets = [
    config.apiKey ?? '',
    ...Object.values(config.customHeaders ?? {}),
  ];

  // Handle APIs that return HTTP 200 with an explicit error flag (e.g. OCR.space IsErroredOnProcessing)
  if (record.IsErroredOnProcessing === true) {
    const errMsg = Array.isArray(record.ErrorMessage)
      ? record.ErrorMessage.join('; ')
      : typeof record.ErrorMessage === 'string'
        ? record.ErrorMessage
        : 'OCR provider reported a processing failure.';
    throw new OcrProviderError({
      code: 'PROVIDER_ERROR',
      providerId: config.providerId,
      message: redactSecretsFromText(errMsg, knownSecrets),
    });
  }

  const customPath =
    typeof opts.responseTextPath === 'string' && opts.responseTextPath.trim().length > 0
      ? opts.responseTextPath.trim()
      : null;

  if (customPath) {
    const value = readPath(payload, customPath);
    if (typeof value !== 'string') {
      throw new OcrProviderError({
        code: 'INVALID_RESPONSE',
        providerId: config.providerId,
        message: `OCR response did not contain string text at configured path "${customPath}".`,
      });
    }
    return {
      text: value,
      model: config.model,
      providerRequestId: typeof record.id === 'string' ? record.id : undefined,
    };
  }

  // Mistral OCR format: { pages: [{ index: 0, markdown: "..." }, ...] }
  if (Array.isArray(record.pages) && record.pages.length > 0) {
    const pagesText: Array<{ pageNumber: number; text: string }> = [];
    for (let i = 0; i < record.pages.length; i += 1) {
      const p = record.pages[i] as Record<string, unknown>;
      const text =
        typeof p.markdown === 'string'
          ? p.markdown
          : typeof p.text === 'string'
            ? p.text
            : '';
      const pNum =
        typeof p.index === 'number' && Number.isFinite(p.index)
          ? p.index + 1
          : i + 1;
      pagesText.push({ pageNumber: pNum, text });
    }
    const matchingPage =
      pagesText.find((p) => p.pageNumber === pageNumber) ?? pagesText[0];
    return {
      text: matchingPage?.text ?? '',
      model: typeof record.model === 'string' ? record.model : config.model,
      pagesText,
      providerRequestId: typeof record.id === 'string' ? record.id : undefined,
    };
  }

  // OCR.space format: { ParsedResults: [{ ParsedText: "..." }] }
  if (Array.isArray(record.ParsedResults) && record.ParsedResults.length > 0) {
    const combined = record.ParsedResults.map((item) =>
      item && typeof item === 'object' && typeof (item as Record<string, unknown>).ParsedText === 'string'
        ? ((item as Record<string, unknown>).ParsedText as string)
        : '',
    )
      .filter(Boolean)
      .join('\n\n');
    return {
      text: combined,
      model: config.model,
    };
  }

  // Google Cloud Vision annotate format: { responses: [{ fullTextAnnotation: { text: "..." } }] }
  const visionText = readPath(record, 'responses.0.fullTextAnnotation.text');
  if (typeof visionText === 'string') {
    return { text: visionText, model: config.model };
  }

  // Azure Document Intelligence format: { analyzeResult: { content: "..." } }
  const azureContent = readPath(record, 'analyzeResult.content');
  if (typeof azureContent === 'string') {
    return { text: azureContent, model: config.model };
  }

  // Generic flat formats
  for (const candidateKey of ['text', 'markdown', 'content', 'extractedText', 'result']) {
    if (typeof record[candidateKey] === 'string') {
      return {
        text: record[candidateKey] as string,
        confidence:
          typeof record.confidence === 'number' ? record.confidence : undefined,
        model: config.model,
        providerRequestId: typeof record.id === 'string' ? record.id : undefined,
      };
    }
  }

  const nestedDataText = readPath(record, 'data.text');
  if (typeof nestedDataText === 'string') {
    return {
      text: nestedDataText,
      model: config.model,
      providerRequestId: typeof record.id === 'string' ? record.id : undefined,
    };
  }

  throw new OcrProviderError({
    code: 'INVALID_RESPONSE',
    providerId: config.providerId,
    message:
      'OCR response JSON did not match known text fields (text, markdown, content, pages, ParsedResults, or responseTextPath).',
  });
}

export class GenericHttpOcrAdapter implements OcrProviderAdapter {
  readonly descriptor = {
    id: 'http',
    name: 'Cloud HTTP OCR Endpoint',
    description:
      'Connect any HTTPS cloud OCR service (Mistral OCR, OCR.space, Google Vision REST, or custom multipart/JSON OCR APIs).',
    defaultEndpointPath: '/ocr',
    requiresApiKey: true,
    supportsPdfDirect: false,
  };

  validateConfig(
    config: OcrProviderConfig,
    options?: { allowPrivateUrlsForTest?: boolean },
  ): void {
    const opts = config.providerOptions ?? {};
    const authScheme =
      typeof opts.authScheme === 'string' ? opts.authScheme.toLowerCase() : 'bearer';
    validateCommonOcrConfig(config, {
      allowPrivateUrlsForTest: options?.allowPrivateUrlsForTest,
      requireApiKey: authScheme !== 'none',
    });
  }

  async extractText(
    input: OcrExtractionInput,
    config: OcrProviderConfig,
    runtime?: OcrAdapterRuntimeOptions,
  ): Promise<OcrExtractionOutput> {
    this.validateConfig(config, {
      allowPrivateUrlsForTest: runtime?.allowPrivateUrlsForTest,
    });

    const opts = config.providerOptions ?? {};
    const requestFormat =
      typeof opts.requestFormat === 'string' ? opts.requestFormat : 'multipart_file';

    if (
      input.mimeType === 'application/pdf' &&
      opts.supportsPdfInput !== true &&
      requestFormat !== 'mistral_ocr'
    ) {
      throw new OcrProviderError({
        code: 'UNSUPPORTED_FORMAT',
        providerId: config.providerId,
        message:
          'This OCR provider expects rendered page images (PNG/JPEG) unless supportsPdfInput is enabled.',
      });
    }

    const url = buildOcrRequestUrl(config.baseUrl, config.endpointPath || '/ocr');
    const authHeaders = buildOcrAuthHeaders(config);
    const knownSecrets = [
      config.apiKey ?? '',
      ...Object.values(config.customHeaders ?? {}),
    ];

    const base64Data = Buffer.from(input.bytes).toString('base64');
    const dataUri = `data:${input.mimeType};base64,${base64Data}`;

    let headers: Record<string, string>;
    let buildBody: () => BodyInit;

    if (requestFormat === 'mistral_ocr') {
      headers = {
        'Content-Type': 'application/json',
        ...authHeaders,
      };
      const isPdf = input.mimeType === 'application/pdf';
      buildBody = () =>
        JSON.stringify({
          model: config.model || 'mistral-ocr-latest',
          document: isPdf
            ? { type: 'document_url', document_url: dataUri }
            : { type: 'image_url', image_url: dataUri },
          include_image_base64: false,
        });
    } else if (requestFormat === 'google_vision') {
      headers = {
        'Content-Type': 'application/json',
        ...authHeaders,
      };
      buildBody = () =>
        JSON.stringify({
          requests: [
            {
              image: { content: base64Data },
              features: [{ type: 'DOCUMENT_TEXT_DETECTION' }],
            },
          ],
        });
    } else if (requestFormat === 'json_base64') {
      headers = {
        'Content-Type': 'application/json',
        ...authHeaders,
      };
      const extraFields =
        opts.extraFields && typeof opts.extraFields === 'object' && !Array.isArray(opts.extraFields)
          ? (opts.extraFields as Record<string, unknown>)
          : {};
      buildBody = () =>
        JSON.stringify({
          ...(config.model ? { model: config.model } : {}),
          fileName: input.fileName,
          mimeType: input.mimeType,
          pageNumber: input.pageNumber,
          ...(input.languageHint ? { language: input.languageHint } : {}),
          imageBase64: base64Data,
          dataUri,
          ...extraFields,
        });
    } else {
      // Default: multipart/form-data
      headers = { ...authHeaders };
      const fileFieldName =
        typeof opts.fileFieldName === 'string' && opts.fileFieldName.trim().length > 0
          ? opts.fileFieldName.trim()
          : 'file';
      const extraFields =
        opts.extraFields && typeof opts.extraFields === 'object' && !Array.isArray(opts.extraFields)
          ? (opts.extraFields as Record<string, unknown>)
          : {};

      buildBody = () => {
        const form = new FormData();
        const blob = new Blob([Uint8Array.from(input.bytes)], { type: input.mimeType });
        form.append(fileFieldName, blob, input.fileName);
        if (config.model) {
          form.append('model', config.model);
        }
        if (input.languageHint) {
          form.append('language', input.languageHint);
        }
        for (const [k, v] of Object.entries(extraFields)) {
          form.append(k, String(v));
        }
        return form;
      };
    }

    const payload = await postOcrRequest({
      url,
      headers,
      buildBody,
      timeoutMs: config.timeoutMs,
      providerId: config.providerId,
      fetchImpl: runtime?.fetchImpl,
      signal: runtime?.signal,
      maxRetries: config.maxRetries,
      knownSecrets,
    });

    return extractTextFromOcrPayload(payload, config, input.pageNumber);
  }

  async checkHealth(
    config: OcrProviderConfig,
    runtime?: OcrAdapterRuntimeOptions,
  ): Promise<OcrProviderDiagnostics> {
    const checkedAt = new Date().toISOString();
    const start = Date.now();
    try {
      await this.extractText(
        {
          bytes: HEALTH_PROBE_PNG_BYTES,
          mimeType: 'image/png',
          fileName: 'health-probe.png',
          pageNumber: 1,
        },
        config,
        runtime,
      );
      return {
        ok: true,
        status: 'ok',
        providerId: config.providerId,
        model: config.model || null,
        latencyMs: Date.now() - start,
        message: 'Connected to online HTTP OCR provider successfully.',
        checkedAt,
      };
    } catch (err) {
      const msg = redactSecretsFromText(
        err instanceof Error ? err.message : 'OCR connectivity check failed.',
        [config.apiKey ?? '', ...Object.values(config.customHeaders ?? {})],
      );
      return {
        ok: false,
        status: 'error',
        providerId: config.providerId,
        model: config.model || null,
        latencyMs: Date.now() - start,
        message: msg,
        checkedAt,
      };
    }
  }
}
