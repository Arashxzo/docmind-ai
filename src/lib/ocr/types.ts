import type { SupportedDocumentMimeType } from '@/types';

export type OcrErrorCode =
  | 'OCR_NOT_CONFIGURED'
  | 'INVALID_CONFIG'
  | 'MISSING_API_KEY'
  | 'INVALID_CREDENTIALS'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'INVALID_RESPONSE'
  | 'MODEL_UNAVAILABLE'
  | 'PROVIDER_ERROR'
  | 'OCR_CANCELLED'
  | 'UNSUPPORTED_FORMAT'
  | 'PAGE_LIMIT_EXCEEDED';

export class OcrProviderError extends Error {
  readonly code: OcrErrorCode;
  readonly providerId: string;
  readonly statusCode?: number;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;

  constructor(params: {
    code: OcrErrorCode;
    providerId: string;
    message: string;
    statusCode?: number;
    retryable?: boolean;
    retryAfterMs?: number;
  }) {
    super(params.message);
    this.name = 'OcrProviderError';
    this.code = params.code;
    this.providerId = params.providerId;
    this.statusCode = params.statusCode;
    this.retryable = Boolean(params.retryable);
    this.retryAfterMs = params.retryAfterMs;
  }
}

export interface OcrProviderConfig {
  providerId: string;
  displayName: string;
  baseUrl: string;
  endpointPath: string;
  apiKey?: string;
  model?: string;
  timeoutMs: number;
  maxRetries: number;
  customHeaders?: Record<string, string>;
  providerOptions?: Record<string, unknown>;
}

export interface OcrExtractionInput {
  bytes: Uint8Array;
  mimeType: SupportedDocumentMimeType;
  fileName: string;
  pageNumber: number;
  languageHint?: string;
}

export interface OcrExtractionOutput {
  text: string;
  confidence?: number;
  model?: string;
  providerRequestId?: string;
  pagesText?: Array<{ pageNumber: number; text: string }>;
}

export interface OcrProviderDiagnostics {
  ok: boolean;
  status: 'ok' | 'error';
  providerId: string;
  model: string | null;
  latencyMs: number;
  message: string;
  checkedAt: string;
}

export type OcrFetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface OcrAdapterRuntimeOptions {
  fetchImpl?: OcrFetchLike;
  signal?: AbortSignal;
  allowPrivateUrlsForTest?: boolean;
}

export interface OcrProviderDescriptor {
  id: string;
  name: string;
  description: string;
  defaultEndpointPath: string;
  requiresApiKey: boolean;
  supportsPdfDirect: boolean;
}

export interface OcrProviderAdapter {
  readonly descriptor: OcrProviderDescriptor;
  validateConfig(
    config: OcrProviderConfig,
    options?: { allowPrivateUrlsForTest?: boolean },
  ): void;
  extractText(
    input: OcrExtractionInput,
    config: OcrProviderConfig,
    runtime?: OcrAdapterRuntimeOptions,
  ): Promise<OcrExtractionOutput>;
  checkHealth(
    config: OcrProviderConfig,
    runtime?: OcrAdapterRuntimeOptions,
  ): Promise<OcrProviderDiagnostics>;
}
