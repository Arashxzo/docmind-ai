import { sanitizeUntrustedDocumentText } from '@/lib/chat/prompt';
import { getOcrLimitsConfig } from '@/lib/config/env';
import { enqueueDocumentEmbedding } from '@/lib/embeddings/pipeline';
import { normalizeExtractedText } from '@/lib/pdf/normalize';
import { detectDocumentMagicMimeType } from '@/lib/pdf/validation';
import { redactSecretsFromText } from '@/lib/security/encryption';
import { getObjectStorage } from '@/lib/storage';
import {
  type ResolvedOcrConfiguration,
  resolveEffectiveOcrConfig,
} from './configResolver';
import {
  getOcrProviderRegistry,
  type OcrProviderRegistry,
} from './registry';
import {
  type OcrJobStatus,
  type OcrJobSummary,
  type OcrPipelineRepository,
  PostgresOcrPipelineRepository,
  requestOcrJobCancelForUser,
} from './repository';
import {
  type OcrAdapterRuntimeOptions,
  type OcrProviderAdapter,
  type OcrProviderConfig,
  OcrProviderError,
} from './types';
import type {
  DocumentOcrStatus,
  DocumentProcessingStatus,
  SupportedDocumentMimeType,
} from '@/types';

const globalOcrPipelineState = globalThis as unknown as {
  __docmindActiveOcrJobs?: Map<string, AbortController>;
};

function getActiveOcrJobMap(): Map<string, AbortController> {
  if (!globalOcrPipelineState.__docmindActiveOcrJobs) {
    globalOcrPipelineState.__docmindActiveOcrJobs = new Map();
  }
  return globalOcrPipelineState.__docmindActiveOcrJobs;
}

export function getActiveOcrJobIds(): Set<string> {
  return new Set(getActiveOcrJobMap().keys());
}

export function abortInMemoryOcrJob(documentId: string): void {
  const controller = getActiveOcrJobMap().get(documentId);
  if (controller) {
    controller.abort();
  }
}

export function canProviderProcessPdfDirectly(
  config: OcrProviderConfig,
  adapter: OcrProviderAdapter,
): boolean {
  if (adapter.descriptor.supportsPdfDirect) return true;
  const opts = config.providerOptions ?? {};
  return opts.supportsPdfInput === true || opts.requestFormat === 'mistral_ocr';
}

function isFatalOcrConfigError(err: unknown): boolean {
  if (!(err instanceof OcrProviderError)) return false;
  return (
    err.code === 'OCR_NOT_CONFIGURED' ||
    err.code === 'INVALID_CONFIG' ||
    err.code === 'MISSING_API_KEY' ||
    err.code === 'INVALID_CREDENTIALS' ||
    err.code === 'UNSUPPORTED_FORMAT' ||
    err.code === 'PAGE_LIMIT_EXCEEDED'
  );
}

export function sanitizeOcrExtractedText(raw: string): string {
  const normalized = normalizeExtractedText(raw);
  if (!normalized) return '';
  return sanitizeUntrustedDocumentText(normalized);
}

export interface RunOcrJobResult {
  documentId: string;
  providerId: string;
  status: OcrJobStatus;
  documentStatus: DocumentProcessingStatus;
  ocrStatus: DocumentOcrStatus;
  totalTargetPages: number;
  completedPages: number;
  failedPages: number;
  chunksCreated: number;
  lastError: string | null;
}

export interface RunOcrPipelineDependencies {
  repo?: OcrPipelineRepository;
  registry?: Pick<OcrProviderRegistry, 'get'>;
  resolveConfig?: (
    userId: string,
    workspaceId: string,
  ) => Promise<ResolvedOcrConfiguration>;
  readStorageObject?: (storageKey: string) => Promise<Buffer>;
  onDocumentReadyForEmbedding?: (params: {
    userId: string;
    workspaceId: string;
    documentId: string;
  }) => void;
  runtimeOptions?: OcrAdapterRuntimeOptions;
  activeJobMap?: Map<string, AbortController>;
  maxPages?: number;
}

/**
 * Resumable server-side OCR runner supporting:
 * - Direct image documents (PNG / JPEG stored in RustFS)
 * - Scanned/mixed PDFs with direct-PDF cloud providers (e.g. Mistral OCR / supportsPdfInput)
 * - Pre-rendered PDF page images supplied per page (resuming only pending/failed pages)
 */
export async function runDocumentOcrJob(params: {
  userId: string;
  workspaceId: string;
  documentId: string;
  retryFailedOnly?: boolean;
  languageHint?: string;
  renderedPageImages?: Map<
    number,
    { bytes: Uint8Array; mimeType: SupportedDocumentMimeType; fileName: string }
  >;
  deps?: RunOcrPipelineDependencies;
}): Promise<RunOcrJobResult> {
  const deps = params.deps ?? {};
  const repo = deps.repo ?? new PostgresOcrPipelineRepository();
  const registry = deps.registry ?? getOcrProviderRegistry();
  const resolveConfig = deps.resolveConfig ?? resolveEffectiveOcrConfig;
  const activeMap = deps.activeJobMap ?? getActiveOcrJobMap();
  const onReady = deps.onDocumentReadyForEmbedding ?? enqueueDocumentEmbedding;
  const limits = getOcrLimitsConfig();
  const maxPages = deps.maxPages ?? limits.maxPagesPerDocument;

  if (activeMap.has(params.documentId)) {
    throw new OcrProviderError({
      code: 'INVALID_CONFIG',
      providerId: 'ocr',
      message: 'An OCR job is already running for this document.',
    });
  }

  const controller = new AbortController();
  activeMap.set(params.documentId, controller);

  const combinedSignal = deps.runtimeOptions?.signal
    ? AbortSignal.any([deps.runtimeOptions.signal, controller.signal])
    : controller.signal;

  try {
    const plan = await repo.getDocumentOcrPlan({
      userId: params.userId,
      documentId: params.documentId,
      retryFailedOnly: params.retryFailedOnly,
      activeJobIds: new Set(activeMap.keys()),
    });

    if (!plan) {
      throw new OcrProviderError({
        code: 'INVALID_CONFIG',
        providerId: 'ocr',
        message: 'Document not found or access denied.',
      });
    }

    if (plan.document.pageCount > maxPages) {
      throw new OcrProviderError({
        code: 'PAGE_LIMIT_EXCEEDED',
        providerId: 'ocr',
        message: `Document has ${plan.document.pageCount} pages, exceeding the configured OCR limit of ${maxPages} pages.`,
      });
    }

    // Native-only PDFs or documents whose required pages are already completed skip OCR
    if (plan.targetPageNumbers.length === 0) {
      const finalized = await repo.finalizeDocumentAfterOcr({
        userId: params.userId,
        documentId: params.documentId,
      });

      if (finalized.isReady && finalized.chunksCreated > 0) {
        onReady({
          userId: params.userId,
          workspaceId: plan.document.workspaceId,
          documentId: params.documentId,
        });
      }

      return {
        documentId: params.documentId,
        providerId: plan.job?.providerId ?? 'none',
        status: 'completed',
        documentStatus: finalized.status,
        ocrStatus: finalized.ocrStatus,
        totalTargetPages: 0,
        completedPages: finalized.completedOcrPages,
        failedPages: finalized.failedOcrPages,
        chunksCreated: finalized.chunksCreated,
        lastError: null,
      };
    }

    const resolved = await resolveConfig(params.userId, plan.document.workspaceId);
    const adapter = registry.get(resolved.config.providerId);
    adapter.validateConfig(resolved.config, {
      allowPrivateUrlsForTest: deps.runtimeOptions?.allowPrivateUrlsForTest,
    });

    const knownSecrets = [
      resolved.config.apiKey ?? '',
      ...Object.values(resolved.config.customHeaders ?? {}),
    ];

    const isImageDoc =
      plan.document.mimeType === 'image/png' ||
      plan.document.mimeType === 'image/jpeg';
    const supportsPdfDirect = canProviderProcessPdfDirectly(resolved.config, adapter);

    if (!isImageDoc && !supportsPdfDirect && !params.renderedPageImages) {
      throw new OcrProviderError({
        code: 'UNSUPPORTED_FORMAT',
        providerId: resolved.config.providerId,
        message:
          'This OCR provider requires rendered page images (PNG/JPEG) for scanned PDF pages.',
      });
    }

    const totalTargets =
      plan.completedPageNumbers.length + plan.targetPageNumbers.length;
    const startedAt = new Date();
    const retryCount = (plan.job?.retryCount ?? 0) + (params.retryFailedOnly ? 1 : 0);

    await repo.upsertJobState({
      documentId: params.documentId,
      workspaceId: plan.document.workspaceId,
      userId: params.userId,
      providerId: resolved.config.providerId,
      status: 'processing',
      totalTargetPages: totalTargets,
      completedPages: plan.completedPageNumbers.length,
      failedPages: plan.failedPageNumbers.length,
      targetPageNumbers: plan.targetPageNumbers,
      lastError: null,
      retryCount,
      cancelRequested: false,
      startedAt,
      completedAt: null,
    });

    let completedCount = plan.completedPageNumbers.length;
    let failedCount = 0;
    let lastError: string | null = null;
    let cancelled = false;

    const readObject =
      deps.readStorageObject ??
      ((key: string) =>
        getObjectStorage().getObjectBuffer(key, { maxBytes: limits.maxFileSizeBytes }));

    // Path A: Direct PDF call (e.g. Mistral OCR supporting full multi-page PDF directly)
    if (!isImageDoc && supportsPdfDirect && !params.renderedPageImages) {
      try {
        if (combinedSignal.aborted || (await repo.isJobCancelRequested(params.documentId))) {
          cancelled = true;
        } else {
          const pdfBuffer = await readObject(plan.document.storageKey);
          const output = await adapter.extractText(
            {
              bytes: new Uint8Array(pdfBuffer),
              mimeType: 'application/pdf',
              fileName: plan.document.fileName,
              pageNumber: plan.targetPageNumbers[0] ?? 1,
              languageHint: params.languageHint,
            },
            resolved.config,
            {
              ...deps.runtimeOptions,
              signal: combinedSignal,
            },
          );

          const pageMap = new Map<number, string>();
          if (Array.isArray(output.pagesText) && output.pagesText.length > 0) {
            for (const entry of output.pagesText) {
              pageMap.set(entry.pageNumber, entry.text);
            }
          } else {
            // Single text output fallback when only 1 target page exists
            pageMap.set(plan.targetPageNumbers[0], output.text);
          }

          for (const targetPage of plan.targetPageNumbers) {
            if (combinedSignal.aborted || (await repo.isJobCancelRequested(params.documentId))) {
              cancelled = true;
              break;
            }
            const rawText = pageMap.get(targetPage) ?? '';
            const cleanText = sanitizeOcrExtractedText(rawText);
            const counters = await repo.savePageOcrResult({
              userId: params.userId,
              documentId: params.documentId,
              workspaceId: plan.document.workspaceId,
              documentTitle: plan.document.title,
              pageNumber: targetPage,
              content: cleanText,
              extractionSource: 'ocr',
              ocrStatus: 'completed',
              ocrError: null,
            });
            completedCount = counters.completedOcrPages;
            failedCount = counters.failedOcrPages;
          }
        }
      } catch (err) {
        if (combinedSignal.aborted) {
          cancelled = true;
        } else {
          const safeMsg = redactSecretsFromText(
            err instanceof Error ? err.message : 'PDF OCR failed.',
            knownSecrets,
          );
          lastError = safeMsg;
          for (const targetPage of plan.targetPageNumbers) {
            const counters = await repo.savePageOcrResult({
              userId: params.userId,
              documentId: params.documentId,
              workspaceId: plan.document.workspaceId,
              documentTitle: plan.document.title,
              pageNumber: targetPage,
              content: '',
              extractionSource: 'empty',
              ocrStatus: 'failed',
              ocrError: safeMsg,
            });
            completedCount = counters.completedOcrPages;
            failedCount = counters.failedOcrPages;
          }
        }
      }
    } else {
      // Path B: Direct image document (from RustFS) OR per-page rendered PDF images
      let directImageBytes: Uint8Array | null = null;
      if (isImageDoc) {
        const buf = await readObject(plan.document.storageKey);
        directImageBytes = new Uint8Array(buf);
      }

      for (const targetPage of plan.targetPageNumbers) {
        if (combinedSignal.aborted || (await repo.isJobCancelRequested(params.documentId))) {
          cancelled = true;
          break;
        }

        const pageInput = isImageDoc
          ? {
              bytes: directImageBytes!,
              mimeType: plan.document.mimeType,
              fileName: plan.document.fileName,
            }
          : params.renderedPageImages?.get(targetPage);

        if (!pageInput) {
          failedCount += 1;
          lastError = `Missing rendered page image for page ${targetPage}.`;
          const counters = await repo.savePageOcrResult({
            userId: params.userId,
            documentId: params.documentId,
            workspaceId: plan.document.workspaceId,
            documentTitle: plan.document.title,
            pageNumber: targetPage,
            content: '',
            extractionSource: 'empty',
            ocrStatus: 'failed',
            ocrError: lastError,
          });
          completedCount = counters.completedOcrPages;
          failedCount = counters.failedOcrPages;
          continue;
        }

        try {
          const output = await adapter.extractText(
            {
              bytes: pageInput.bytes,
              mimeType: pageInput.mimeType,
              fileName: pageInput.fileName,
              pageNumber: targetPage,
              languageHint: params.languageHint,
            },
            resolved.config,
            {
              ...deps.runtimeOptions,
              signal: combinedSignal,
            },
          );

          const cleanText = sanitizeOcrExtractedText(output.text);
          const counters = await repo.savePageOcrResult({
            userId: params.userId,
            documentId: params.documentId,
            workspaceId: plan.document.workspaceId,
            documentTitle: plan.document.title,
            pageNumber: targetPage,
            content: cleanText,
            extractionSource: 'ocr',
            ocrStatus: 'completed',
            ocrError: null,
          });
          completedCount = counters.completedOcrPages;
          failedCount = counters.failedOcrPages;
        } catch (err) {
          if (combinedSignal.aborted) {
            cancelled = true;
            break;
          }
          const safeMsg = redactSecretsFromText(
            err instanceof Error ? err.message : `OCR failed on page ${targetPage}.`,
            knownSecrets,
          );
          lastError = safeMsg;
          const counters = await repo.savePageOcrResult({
            userId: params.userId,
            documentId: params.documentId,
            workspaceId: plan.document.workspaceId,
            documentTitle: plan.document.title,
            pageNumber: targetPage,
            content: '',
            extractionSource: 'empty',
            ocrStatus: 'failed',
            ocrError: safeMsg,
          });
          completedCount = counters.completedOcrPages;
          failedCount = counters.failedOcrPages;

          if (isFatalOcrConfigError(err)) {
            break;
          }
        }
      }
    }

    const finalized = await repo.finalizeDocumentAfterOcr({
      userId: params.userId,
      documentId: params.documentId,
      cancelled,
    });

    const jobStatus: OcrJobStatus = cancelled
      ? 'cancelled'
      : finalized.isReady
        ? 'completed'
        : finalized.completedOcrPages > 0
          ? 'partial'
          : 'failed';

    await repo.upsertJobState({
      documentId: params.documentId,
      workspaceId: plan.document.workspaceId,
      userId: params.userId,
      providerId: resolved.config.providerId,
      status: jobStatus,
      totalTargetPages: totalTargets,
      completedPages: finalized.completedOcrPages,
      failedPages: finalized.failedOcrPages,
      targetPageNumbers: plan.targetPageNumbers,
      lastError: cancelled ? 'OCR processing cancelled by user.' : lastError,
      retryCount,
      cancelRequested: cancelled,
      startedAt,
      completedAt: new Date(),
    });

    if (finalized.isReady && finalized.chunksCreated > 0) {
      onReady({
        userId: params.userId,
        workspaceId: plan.document.workspaceId,
        documentId: params.documentId,
      });
    }

    return {
      documentId: params.documentId,
      providerId: resolved.config.providerId,
      status: jobStatus,
      documentStatus: finalized.status,
      ocrStatus: finalized.ocrStatus,
      totalTargetPages: totalTargets,
      completedPages: finalized.completedOcrPages,
      failedPages: finalized.failedOcrPages,
      chunksCreated: finalized.chunksCreated,
      lastError: cancelled ? 'OCR processing cancelled by user.' : lastError,
    };
  } finally {
    activeMap.delete(params.documentId);
  }
}

export interface ProcessSingleOcrPageResult {
  documentId: string;
  pageNumber: number;
  pageOcrStatus: 'completed' | 'failed';
  skippedAlreadyDone: boolean;
  extractedCharCount: number;
  completedOcrPages: number;
  failedOcrPages: number;
  pendingOcrPages: number;
  totalTargetPages: number;
  finalized: boolean;
  documentStatus?: DocumentProcessingStatus;
  ocrStatus?: DocumentOcrStatus;
  chunksCreated?: number;
  errorMessage?: string;
}

/**
 * Processes a single rendered PDF page image uploaded by the browser during scanned/mixed PDF OCR.
 * Preserves native and already-completed pages, saves progress incrementally in PostgreSQL,
 * and finalizes + triggers RAG embedding automatically when the final pending page completes.
 */
export async function processSingleOcrPageSubmission(params: {
  userId: string;
  documentId: string;
  pageNumber: number;
  imageBytes: Uint8Array;
  fileName: string;
  languageHint?: string;
  retryFailedOnly?: boolean;
  finalizeIfComplete?: boolean;
  deps?: RunOcrPipelineDependencies;
}): Promise<ProcessSingleOcrPageResult> {
  const deps = params.deps ?? {};
  const repo = deps.repo ?? new PostgresOcrPipelineRepository();
  const registry = deps.registry ?? getOcrProviderRegistry();
  const resolveConfig = deps.resolveConfig ?? resolveEffectiveOcrConfig;
  const activeMap = deps.activeJobMap ?? getActiveOcrJobMap();
  const onReady = deps.onDocumentReadyForEmbedding ?? enqueueDocumentEmbedding;
  const limits = getOcrLimitsConfig();
  const maxPages = deps.maxPages ?? limits.maxPagesPerDocument;

  if (activeMap.has(params.documentId)) {
    throw new OcrProviderError({
      code: 'INVALID_CONFIG',
      providerId: 'ocr',
      message: 'This page or document is currently being processed by another OCR task.',
    });
  }

  if (params.imageBytes.byteLength > limits.maxFileSizeBytes) {
    throw new OcrProviderError({
      code: 'INVALID_CONFIG',
      providerId: 'ocr',
      message: `Rendered page image exceeds maximum allowed size (${Math.round(limits.maxFileSizeBytes / (1024 * 1024))} MB).`,
    });
  }

  const detectedMime = detectDocumentMagicMimeType(params.imageBytes);
  if (detectedMime !== 'image/png' && detectedMime !== 'image/jpeg') {
    throw new OcrProviderError({
      code: 'UNSUPPORTED_FORMAT',
      providerId: 'ocr',
      message: 'Rendered page OCR submission must be a valid PNG or JPEG image.',
    });
  }

  // Acquire in-memory lock before async DB/config lookups so concurrent page submissions cannot race.
  const controller = new AbortController();
  activeMap.set(params.documentId, controller);

  const combinedSignal = deps.runtimeOptions?.signal
    ? AbortSignal.any([deps.runtimeOptions.signal, controller.signal])
    : controller.signal;

  try {
    const plan = await repo.getDocumentOcrPlan({
      userId: params.userId,
      documentId: params.documentId,
      retryFailedOnly: params.retryFailedOnly,
      activeJobIds: new Set(activeMap.keys()),
    });

    if (!plan) {
      throw new OcrProviderError({
        code: 'INVALID_CONFIG',
        providerId: 'ocr',
        message: 'Document not found or access denied.',
      });
    }

    if (plan.document.pageCount > maxPages) {
      throw new OcrProviderError({
        code: 'PAGE_LIMIT_EXCEEDED',
        providerId: 'ocr',
        message: `Document has ${plan.document.pageCount} pages, exceeding the configured OCR limit of ${maxPages} pages.`,
      });
    }

    if (
      !Number.isInteger(params.pageNumber) ||
      params.pageNumber < 1 ||
      params.pageNumber > Math.max(1, plan.document.pageCount)
    ) {
      throw new OcrProviderError({
        code: 'INVALID_CONFIG',
        providerId: 'ocr',
        message: `Invalid page number ${params.pageNumber}.`,
      });
    }

    const pageRow = plan.pages.find((p) => p.pageNumber === params.pageNumber);
    if (
      pageRow &&
      (pageRow.ocrStatus === 'not_required' || pageRow.ocrStatus === 'completed')
    ) {
      const remainingTargets = plan.pendingPageNumbers.length + plan.failedPageNumbers.length;
      return {
        documentId: params.documentId,
        pageNumber: params.pageNumber,
        pageOcrStatus: 'completed',
        skippedAlreadyDone: true,
        extractedCharCount: pageRow.charCount,
        completedOcrPages: plan.completedPageNumbers.length,
        failedOcrPages: plan.failedPageNumbers.length,
        pendingOcrPages: plan.pendingPageNumbers.length,
        totalTargetPages:
          plan.completedPageNumbers.length + remainingTargets,
        finalized: false,
      };
    }

    if (plan.job?.cancelRequested) {
      throw new OcrProviderError({
        code: 'OCR_CANCELLED',
        providerId: plan.job.providerId || 'ocr',
        message: 'OCR processing was cancelled by the user.',
      });
    }

    const resolved = await resolveConfig(params.userId, plan.document.workspaceId);
    const adapter = registry.get(resolved.config.providerId);
    adapter.validateConfig(resolved.config, {
      allowPrivateUrlsForTest: deps.runtimeOptions?.allowPrivateUrlsForTest,
    });

    const knownSecrets = [
      resolved.config.apiKey ?? '',
      ...Object.values(resolved.config.customHeaders ?? {}),
    ];

    const targetPageList = Array.from(
      new Set([
        ...plan.targetPageNumbers,
        ...plan.completedPageNumbers,
        params.pageNumber,
      ]),
    ).sort((a, b) => a - b);

    const startedAt = plan.job?.startedAt ? new Date(plan.job.startedAt) : new Date();

    await repo.upsertJobState({
      documentId: params.documentId,
      workspaceId: plan.document.workspaceId,
      userId: params.userId,
      providerId: resolved.config.providerId,
      status: 'processing',
      totalTargetPages: targetPageList.length,
      completedPages: plan.completedPageNumbers.length,
      failedPages: plan.failedPageNumbers.length,
      targetPageNumbers: plan.targetPageNumbers,
      lastError: null,
      cancelRequested: false,
      startedAt,
      completedAt: null,
    });

    try {
      const output = await adapter.extractText(
        {
          bytes: params.imageBytes,
          mimeType: detectedMime,
          fileName: params.fileName || `page-${params.pageNumber}.png`,
          pageNumber: params.pageNumber,
          languageHint: params.languageHint,
        },
        resolved.config,
        {
          ...deps.runtimeOptions,
          signal: combinedSignal,
        },
      );

      if (combinedSignal.aborted || (await repo.isJobCancelRequested(params.documentId))) {
        const finalized = await repo.finalizeDocumentAfterOcr({
          userId: params.userId,
          documentId: params.documentId,
          cancelled: true,
        });
        await repo.upsertJobState({
          documentId: params.documentId,
          workspaceId: plan.document.workspaceId,
          userId: params.userId,
          providerId: resolved.config.providerId,
          status: 'cancelled',
          totalTargetPages: targetPageList.length,
          completedPages: finalized.completedOcrPages,
          failedPages: finalized.failedOcrPages,
          targetPageNumbers: plan.targetPageNumbers,
          lastError: 'OCR processing cancelled by user.',
          cancelRequested: true,
          startedAt,
          completedAt: new Date(),
        });
        throw new OcrProviderError({
          code: 'OCR_CANCELLED',
          providerId: resolved.config.providerId,
          message: 'OCR processing cancelled by user.',
        });
      }

      const cleanText = sanitizeOcrExtractedText(output.text);
      const counters = await repo.savePageOcrResult({
        userId: params.userId,
        documentId: params.documentId,
        workspaceId: plan.document.workspaceId,
        documentTitle: plan.document.title,
        pageNumber: params.pageNumber,
        content: cleanText,
        extractionSource: 'ocr',
        ocrStatus: 'completed',
        ocrError: null,
      });

      const allComplete =
        counters.pendingOcrPages === 0 && counters.failedOcrPages === 0;
      const shouldFinalize = params.finalizeIfComplete !== false && allComplete;

      if (shouldFinalize) {
        const finalized = await repo.finalizeDocumentAfterOcr({
          userId: params.userId,
          documentId: params.documentId,
        });

        await repo.upsertJobState({
          documentId: params.documentId,
          workspaceId: plan.document.workspaceId,
          userId: params.userId,
          providerId: resolved.config.providerId,
          status: finalized.isReady ? 'completed' : 'partial',
          totalTargetPages: counters.totalTargetPages,
          completedPages: finalized.completedOcrPages,
          failedPages: finalized.failedOcrPages,
          targetPageNumbers: [],
          lastError: null,
          startedAt,
          completedAt: new Date(),
        });

        if (finalized.isReady && finalized.chunksCreated > 0) {
          onReady({
            userId: params.userId,
            workspaceId: plan.document.workspaceId,
            documentId: params.documentId,
          });
        }

        return {
          documentId: params.documentId,
          pageNumber: params.pageNumber,
          pageOcrStatus: 'completed',
          skippedAlreadyDone: false,
          extractedCharCount: cleanText.length,
          completedOcrPages: finalized.completedOcrPages,
          failedOcrPages: finalized.failedOcrPages,
          pendingOcrPages: finalized.pendingOcrPages,
          totalTargetPages: counters.totalTargetPages,
          finalized: true,
          documentStatus: finalized.status,
          ocrStatus: finalized.ocrStatus,
          chunksCreated: finalized.chunksCreated,
        };
      }

      await repo.upsertJobState({
        documentId: params.documentId,
        workspaceId: plan.document.workspaceId,
        userId: params.userId,
        providerId: resolved.config.providerId,
        status: 'processing',
        totalTargetPages: counters.totalTargetPages,
        completedPages: counters.completedOcrPages,
        failedPages: counters.failedOcrPages,
        targetPageNumbers: plan.targetPageNumbers.filter((p) => p !== params.pageNumber),
        lastError: null,
        startedAt,
        completedAt: null,
      });

      return {
        documentId: params.documentId,
        pageNumber: params.pageNumber,
        pageOcrStatus: 'completed',
        skippedAlreadyDone: false,
        extractedCharCount: cleanText.length,
        completedOcrPages: counters.completedOcrPages,
        failedOcrPages: counters.failedOcrPages,
        pendingOcrPages: counters.pendingOcrPages,
        totalTargetPages: counters.totalTargetPages,
        finalized: false,
      };
    } catch (err) {
      if (err instanceof OcrProviderError && err.code === 'OCR_CANCELLED') {
        throw err;
      }

      const safeMsg = redactSecretsFromText(
        err instanceof Error ? err.message : `OCR failed on page ${params.pageNumber}.`,
        knownSecrets,
      );

      const counters = await repo.savePageOcrResult({
        userId: params.userId,
        documentId: params.documentId,
        workspaceId: plan.document.workspaceId,
        documentTitle: plan.document.title,
        pageNumber: params.pageNumber,
        content: '',
        extractionSource: 'empty',
        ocrStatus: 'failed',
        ocrError: safeMsg,
      });

      await repo.upsertJobState({
        documentId: params.documentId,
        workspaceId: plan.document.workspaceId,
        userId: params.userId,
        providerId: resolved.config.providerId,
        status: counters.completedOcrPages > 0 ? 'partial' : 'failed',
        totalTargetPages: counters.totalTargetPages,
        completedPages: counters.completedOcrPages,
        failedPages: counters.failedOcrPages,
        targetPageNumbers: plan.targetPageNumbers,
        lastError: safeMsg,
        startedAt,
        completedAt: null,
      });

      return {
        documentId: params.documentId,
        pageNumber: params.pageNumber,
        pageOcrStatus: 'failed',
        skippedAlreadyDone: false,
        extractedCharCount: 0,
        completedOcrPages: counters.completedOcrPages,
        failedOcrPages: counters.failedOcrPages,
        pendingOcrPages: counters.pendingOcrPages,
        totalTargetPages: counters.totalTargetPages,
        finalized: false,
        errorMessage: safeMsg,
      };
    }
  } finally {
    activeMap.delete(params.documentId);
  }
}

export async function finalizeOcrDocumentForUser(params: {
  userId: string;
  documentId: string;
  cancelled?: boolean;
  deps?: Pick<
    RunOcrPipelineDependencies,
    'repo' | 'onDocumentReadyForEmbedding'
  >;
}): Promise<{
  status: DocumentProcessingStatus;
  ocrStatus: DocumentOcrStatus;
  chunksCreated: number;
  job: OcrJobSummary | null;
}> {
  const repo = params.deps?.repo ?? new PostgresOcrPipelineRepository();
  const onReady = params.deps?.onDocumentReadyForEmbedding ?? enqueueDocumentEmbedding;

  const plan = await repo.getDocumentOcrPlan({
    userId: params.userId,
    documentId: params.documentId,
    activeJobIds: getActiveOcrJobIds(),
  });

  if (!plan) {
    throw new OcrProviderError({
      code: 'INVALID_CONFIG',
      providerId: 'ocr',
      message: 'Document not found or access denied.',
    });
  }

  const finalized = await repo.finalizeDocumentAfterOcr({
    userId: params.userId,
    documentId: params.documentId,
    cancelled: params.cancelled,
  });

  const jobStatus: OcrJobStatus = params.cancelled
    ? 'cancelled'
    : finalized.isReady
      ? 'completed'
      : finalized.completedOcrPages > 0
        ? 'partial'
        : 'failed';

  const savedJob = await repo.upsertJobState({
    documentId: params.documentId,
    workspaceId: plan.document.workspaceId,
    userId: params.userId,
    providerId: plan.job?.providerId ?? 'http',
    status: jobStatus,
    totalTargetPages:
      finalized.completedOcrPages + finalized.failedOcrPages + finalized.pendingOcrPages,
    completedPages: finalized.completedOcrPages,
    failedPages: finalized.failedOcrPages,
    targetPageNumbers: plan.targetPageNumbers,
    lastError: params.cancelled
      ? 'OCR processing cancelled by user.'
      : finalized.failedOcrPages > 0
        ? `${finalized.failedOcrPages} page(s) failed OCR extraction.`
        : null,
    cancelRequested: Boolean(params.cancelled),
    completedAt: new Date(),
  });

  if (finalized.isReady && finalized.chunksCreated > 0) {
    onReady({
      userId: params.userId,
      workspaceId: plan.document.workspaceId,
      documentId: params.documentId,
    });
  }

  return {
    status: finalized.status,
    ocrStatus: finalized.ocrStatus,
    chunksCreated: finalized.chunksCreated,
    job: savedJob,
  };
}

export async function cancelDocumentOcrForUser(params: {
  userId: string;
  documentId: string;
}): Promise<boolean> {
  abortInMemoryOcrJob(params.documentId);
  return requestOcrJobCancelForUser({
    userId: params.userId,
    documentId: params.documentId,
  });
}
