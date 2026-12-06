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
import { HEALTH_PROBE_PNG_BYTES } from './genericHttp';

const STRICT_OCR_SYSTEM_PROMPT =
  'You are a strict optical character recognition (OCR) engine. Transcribe ALL visible text, headings, tables, numbers, and footnotes from the provided document page image in exact reading order. Output ONLY the transcribed text. Do not summarize, translate, comment, or add markdown wrappers unless tables/headings naturally appear in the source.';

function extractVisionCompletionText(payload: unknown, providerId: string): string {
  if (!payload || typeof payload !== 'object') {
    throw new OcrProviderError({
      code: 'INVALID_RESPONSE',
      providerId,
      message: 'Vision OCR endpoint returned a non-object JSON payload.',
    });
  }
  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new OcrProviderError({
      code: 'INVALID_RESPONSE',
      providerId,
      message: 'Vision OCR endpoint returned no completion choices.',
    });
  }

  const first = choices[0] as { message?: { content?: unknown } };
  const content = first?.message?.content;
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
          return (part as { text: string }).text;
        }
        return '';
      })
      .join('');
  }

  throw new OcrProviderError({
    code: 'INVALID_RESPONSE',
    providerId,
    message: 'Vision OCR completion did not include readable message content.',
  });
}

export class OpenAiVisionOcrAdapter implements OcrProviderAdapter {
  readonly descriptor = {
    id: 'openai-compatible',
    name: 'OpenAI-Compatible Cloud Vision OCR',
    description:
      'Use any OpenAI or OpenRouter HTTPS vision-capable model endpoint dedicated to page-image OCR transcription.',
    defaultEndpointPath: '/chat/completions',
    requiresApiKey: true,
    supportsPdfDirect: false,
  };

  validateConfig(
    config: OcrProviderConfig,
    options?: { allowPrivateUrlsForTest?: boolean },
  ): void {
    validateCommonOcrConfig(config, {
      allowPrivateUrlsForTest: options?.allowPrivateUrlsForTest,
      requireApiKey: true,
      requireModel: true,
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

    if (input.mimeType !== 'image/png' && input.mimeType !== 'image/jpeg') {
      throw new OcrProviderError({
        code: 'UNSUPPORTED_FORMAT',
        providerId: config.providerId,
        message: 'OpenAI-compatible Vision OCR requires PNG or JPEG page images.',
      });
    }

    const url = buildOcrRequestUrl(config.baseUrl, config.endpointPath || '/chat/completions');
    const authHeaders = buildOcrAuthHeaders(config);
    const knownSecrets = [
      config.apiKey ?? '',
      ...Object.values(config.customHeaders ?? {}),
    ];

    const base64 = Buffer.from(input.bytes).toString('base64');
    const imageUrl = `data:${input.mimeType};base64,${base64}`;
    const opts = config.providerOptions ?? {};
    const maxTokens =
      typeof opts.maxTokens === 'number' && Number.isFinite(opts.maxTokens)
        ? Math.min(Math.max(Math.trunc(opts.maxTokens), 256), 16384)
        : 4096;

    const userPrompt = input.languageHint
      ? `Transcribe all visible text on page ${input.pageNumber} (primary language hint: ${input.languageHint}). If no text is visible, respond with an empty string.`
      : `Transcribe all visible text on page ${input.pageNumber}. If no text is visible, respond with an empty string.`;

    const payload = await postOcrRequest({
      url,
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders,
      },
      buildBody: () =>
        JSON.stringify({
          model: config.model!.trim(),
          temperature: 0,
          max_tokens: maxTokens,
          messages: [
            { role: 'system', content: STRICT_OCR_SYSTEM_PROMPT },
            {
              role: 'user',
              content: [
                { type: 'text', text: userPrompt },
                {
                  type: 'image_url',
                  image_url: {
                    url: imageUrl,
                    detail: typeof opts.detail === 'string' ? opts.detail : 'high',
                  },
                },
              ],
            },
          ],
        }),
      timeoutMs: config.timeoutMs,
      providerId: config.providerId,
      fetchImpl: runtime?.fetchImpl,
      signal: runtime?.signal,
      maxRetries: config.maxRetries,
      knownSecrets,
    });

    const text = extractVisionCompletionText(payload, config.providerId);
    const id =
      payload && typeof payload === 'object' && typeof (payload as { id?: unknown }).id === 'string'
        ? (payload as { id: string }).id
        : undefined;

    return {
      text: text.trim(),
      model: config.model,
      providerRequestId: id,
    };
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
          fileName: 'ocr-health-probe.png',
          pageNumber: 1,
        },
        config,
        runtime,
      );
      return {
        ok: true,
        status: 'ok',
        providerId: config.providerId,
        model: config.model ?? null,
        latencyMs: Date.now() - start,
        message: `Connected to vision OCR model ${config.model}.`,
        checkedAt,
      };
    } catch (err) {
      const msg = redactSecretsFromText(
        err instanceof Error ? err.message : 'Vision OCR health check failed.',
        [config.apiKey ?? '', ...Object.values(config.customHeaders ?? {})],
      );
      return {
        ok: false,
        status: 'error',
        providerId: config.providerId,
        model: config.model ?? null,
        latencyMs: Date.now() - start,
        message: msg,
        checkedAt,
      };
    }
  }
}
