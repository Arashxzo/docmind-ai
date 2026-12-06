import type {
  PdfDocument,
  PdfErrorCode,
  SupportedDocumentMimeType,
} from '../../types';
import { renderPdfPagesSequentially } from '../ocr/pageRenderer';
import { indexedDbDocumentRepo } from '../repositories/indexedDbRepository';
import { chunkDocumentPages } from './chunker';
import { extractPdfDocument } from './extractor';
import { buildImageDocumentSummary } from './normalize';
import {
  computeSha256Hex,
  DEFAULT_MAX_PDF_SIZE_BYTES,
  detectDocumentMagicMimeType,
  findDuplicateDocument,
  hasPdfMagicHeader,
  PdfProcessingError,
  sanitizePdfError,
  stripDocumentExtension,
  validateSupportedDocumentMetadata,
} from './validation';

export interface UploadPrecheckResult {
  acceptedFiles: Array<{
    file: File;
    contentHash: string;
    buffer: ArrayBuffer;
    mimeType: SupportedDocumentMimeType;
  }>;
  errors: string[];
  duplicates: string[];
}

export interface DocumentStageUpdate {
  documentId: string;
  patch: Partial<PdfDocument>;
}

/**
 * Validates selected/dropped files before admitting them into the processing queue:
 * 1. Extension (.pdf, .png, .jpg, .jpeg), MIME type, non-empty size, configurable max size
 * 2. Byte-level magic signature validation (%PDF-, PNG, JPEG)
 * 3. SHA-256 + filename/size duplicate detection (within batch and existing library)
 */
export async function precheckPdfUploadFiles(
  files: File[],
  existingDocuments: PdfDocument[],
  maxFileSizeBytes: number = DEFAULT_MAX_PDF_SIZE_BYTES,
): Promise<UploadPrecheckResult> {
  const acceptedFiles: UploadPrecheckResult['acceptedFiles'] = [];
  const errors: string[] = [];
  const duplicates: string[] = [];

  const seenHashes = new Set<string>();
  const seenSignatures = new Set<string>();

  for (const file of files) {
    const metaCheck = validateSupportedDocumentMetadata(file, maxFileSizeBytes);
    if (!metaCheck.valid) {
      errors.push(`${file.name}: ${metaCheck.reason ?? 'Unsupported file.'}`);
      continue;
    }

    const batchNameKey = `${file.name.trim().toLowerCase()}::${file.size}`;
    if (seenSignatures.has(batchNameKey)) {
      duplicates.push(`${file.name}: Already included in this upload batch.`);
      continue;
    }

    try {
      const headerSlice = await file.slice(0, 1024).arrayBuffer();
      const headerBytes = new Uint8Array(headerSlice);
      const detectedMime = detectDocumentMagicMimeType(headerBytes);

      if (!detectedMime) {
        errors.push(
          `${file.name}: Invalid file signature. Content must be a valid PDF (%PDF-), PNG, or JPEG.`,
        );
        continue;
      }

      if (
        metaCheck.detectedMimeType &&
        metaCheck.detectedMimeType !== detectedMime
      ) {
        errors.push(
          `${file.name}: File signature mismatch (${detectedMime} inside ${metaCheck.detectedMimeType} filename).`,
        );
        continue;
      }

      const buffer = await file.arrayBuffer();
      const contentHash = await computeSha256Hex(buffer);

      if (seenHashes.has(contentHash)) {
        duplicates.push(`${file.name}: Duplicate of another file selected in this batch.`);
        continue;
      }

      const existingDuplicate = findDuplicateDocument(existingDocuments, {
        fileName: file.name,
        fileSizeBytes: file.size,
        contentHash,
      });

      if (existingDuplicate) {
        duplicates.push(
          `${file.name}: Already uploaded in your library as "${existingDuplicate.fileName}".`,
        );
        continue;
      }

      seenHashes.add(contentHash);
      seenSignatures.add(batchNameKey);
      acceptedFiles.push({ file, contentHash, buffer, mimeType: detectedMime });
    } catch (err) {
      const sanitized = sanitizePdfError(err);
      errors.push(`${file.name}: ${sanitized.message}`);
    }
  }

  return { acceptedFiles, errors, duplicates };
}

export function createInitialUploadDocument(params: {
  id: string;
  file: File;
  category: string;
  contentHash: string;
  mimeType?: SupportedDocumentMimeType;
}): PdfDocument {
  const now = new Date().toISOString();
  const mimeType: SupportedDocumentMimeType = params.mimeType ?? 'application/pdf';
  const isImage = mimeType === 'image/png' || mimeType === 'image/jpeg';
  const cleanTitle =
    stripDocumentExtension(params.file.name).replace(/[-_]+/g, ' ').trim() ||
    params.file.name;

  return {
    id: params.id,
    workspaceId: 'ws_default',
    title: cleanTitle,
    fileName: params.file.name,
    fileSizeBytes: params.file.size,
    pageCount: isImage ? 1 : 0,
    mimeType,
    status: 'uploading',
    uploadProgress: 12,
    processingStageLabel: isImage
      ? 'Uploading · Storing image binary'
      : 'Uploading · Storing PDF binary',
    uploadedAt: now,
    updatedAt: now,
    storageKey: `indexeddb://docmind_workspace_db/pdfBlobs/${params.id}`,
    category: params.category || 'Research',
    summary: isImage
      ? buildImageDocumentSummary('', 'required', params.file.name)
      : 'Processing PDF document…',
    pages: [],
    contentHash: params.contentHash,
    hasExtractableText: false,
    requiresOcr: isImage,
    ocrStatus: isImage ? 'required' : 'not_required',
    ocrPagesTotal: isImage ? 1 : 0,
    ocrPagesCompleted: 0,
    ocrPagesFailed: 0,
    ocrRequiredPages: isImage ? [1] : [],
    chunkCount: 0,
    extractedCharCount: 0,
  };
}

/**
 * Local IndexedDB fallback ingestion for PDFs & images when PostgreSQL/RustFS backend is disabled.
 */
export async function processPdfDocumentPipeline(params: {
  document: PdfDocument;
  blob: Blob;
  buffer: ArrayBuffer;
  maxPages?: number;
  minNativePageChars?: number;
  signal?: AbortSignal;
  onUpdate: (documentId: string, patch: Partial<PdfDocument>) => void;
}): Promise<void> {
  const { document, blob, buffer, signal, onUpdate } = params;

  const persistFailure = async (code: PdfErrorCode, message: string) => {
    const failedAt = new Date().toISOString();
    const patch: Partial<PdfDocument> = {
      status: 'failed',
      uploadProgress: 0,
      processingStageLabel: message,
      errorCode: code,
      errorMessage: message,
      updatedAt: failedAt,
    };
    onUpdate(document.id, patch);

    try {
      await indexedDbDocumentRepo.saveDocumentMetadata({
        ...document,
        ...patch,
      });
    } catch {
      // Ignore secondary storage errors if storage quota itself caused failure
    }
  };

  try {
    onUpdate(document.id, {
      status: 'uploading',
      uploadProgress: 18,
      processingStageLabel: 'Uploading · Saving file locally',
      errorCode: undefined,
      errorMessage: undefined,
    });

    await indexedDbDocumentRepo.saveDocumentMetadata({
      ...document,
      status: 'uploading',
      uploadProgress: 18,
      processingStageLabel: 'Uploading · Saving file locally',
    });

    await indexedDbDocumentRepo.savePdfBlob(document.id, document.workspaceId, blob);

    if (signal?.aborted) {
      throw new PdfProcessingError(
        'PROCESSING_INTERRUPTED',
        'Processing was interrupted before completion.',
      );
    }

    const detectedMime = detectDocumentMagicMimeType(new Uint8Array(buffer.slice(0, 1024)));
    if (!detectedMime) {
      throw new PdfProcessingError(
        'INVALID_SIGNATURE',
        'File header is not a valid PDF, PNG, or JPEG.',
      );
    }

    if (detectedMime === 'image/png' || detectedMime === 'image/jpeg') {
      const now = new Date().toISOString();
      const imageDoc: PdfDocument = {
        ...document,
        mimeType: detectedMime,
        pageCount: 1,
        status: 'ocr_required',
        uploadProgress: 50,
        processingStageLabel:
          'Stored locally · Connect PostgreSQL backend & cloud OCR provider to extract text',
        summary: buildImageDocumentSummary('', 'required', document.fileName),
        pages: [
          {
            pageNumber: 1,
            heading: `Page 1 · ${document.title}`,
            content: '',
            charCount: 0,
            isEmpty: true,
            extractionSource: 'empty',
            ocrStatus: 'pending',
          },
        ],
        hasExtractableText: false,
        requiresOcr: true,
        ocrStatus: 'required',
        ocrPagesTotal: 1,
        ocrPagesCompleted: 0,
        ocrPagesFailed: 0,
        ocrRequiredPages: [1],
        chunkCount: 0,
        extractedCharCount: 0,
        updatedAt: now,
      };
      await indexedDbDocumentRepo.saveDocumentIngestionResult({
        document: imageDoc,
        pages: imageDoc.pages,
        chunks: [],
      });
      onUpdate(document.id, imageDoc);
      return;
    }

    onUpdate(document.id, {
      status: 'validating',
      uploadProgress: 28,
      processingStageLabel: 'Validating · Verifying PDF structure',
    });

    onUpdate(document.id, {
      status: 'extracting',
      uploadProgress: 34,
      processingStageLabel: 'Extracting text · Opening PDF pages',
    });

    const extraction = await extractPdfDocument(buffer, {
      documentTitle: document.title,
      maxPages: params.maxPages,
      minNativePageChars: params.minNativePageChars,
      signal,
      onProgress: ({ currentPage, totalPages }) => {
        const ratio = totalPages > 0 ? currentPage / totalPages : 1;
        const progress = Math.min(86, Math.round(34 + ratio * 52));
        onUpdate(document.id, {
          status: 'extracting',
          pageCount: totalPages,
          uploadProgress: progress,
          processingStageLabel: `Extracting text · Page ${currentPage} of ${totalPages}`,
        });
      },
    });

    if (signal?.aborted) {
      throw new PdfProcessingError(
        'PROCESSING_INTERRUPTED',
        'Processing was interrupted before completion.',
      );
    }

    onUpdate(document.id, {
      status: 'saving',
      pageCount: extraction.pageCount,
      uploadProgress: 92,
      processingStageLabel: 'Saving · Storing page text & chunks',
    });

    const now = new Date().toISOString();
    const chunks = chunkDocumentPages({
      documentId: document.id,
      workspaceId: document.workspaceId,
      pages: extraction.pages,
      createdAt: now,
    });

    const stageSummary = extraction.requiresOcr
      ? `Local fallback · ${extraction.ocrRequiredPages.length} page(s) require OCR`
      : undefined;

    const finalizedDoc: PdfDocument = {
      ...document,
      pageCount: extraction.pageCount,
      status: 'ready',
      uploadProgress: 100,
      processingStageLabel: stageSummary,
      updatedAt: now,
      summary: extraction.summary,
      pages: extraction.pages,
      hasExtractableText: extraction.hasExtractableText,
      requiresOcr: extraction.requiresOcr,
      ocrStatus: extraction.requiresOcr ? 'required' : 'not_required',
      ocrPagesTotal: extraction.ocrRequiredPages.length,
      ocrPagesCompleted: 0,
      ocrPagesFailed: 0,
      ocrRequiredPages: extraction.ocrRequiredPages,
      chunkCount: chunks.length,
      extractedCharCount: extraction.totalChars,
      errorCode: undefined,
      errorMessage: undefined,
    };

    await indexedDbDocumentRepo.saveDocumentIngestionResult({
      document: finalizedDoc,
      pages: extraction.pages,
      chunks,
    });

    onUpdate(document.id, finalizedDoc);
  } catch (err) {
    const sanitized = sanitizePdfError(err);
    await persistFailure(sanitized.code, err instanceof PdfProcessingError ? err.userMessage : sanitized.message);
  }
}

export async function retryStoredPdfDocumentPipeline(params: {
  document: PdfDocument;
  maxPages?: number;
  minNativePageChars?: number;
  signal?: AbortSignal;
  onUpdate: (documentId: string, patch: Partial<PdfDocument>) => void;
}): Promise<void> {
  const { document, signal, onUpdate } = params;
  const blob = await indexedDbDocumentRepo.getPdfBlob(document.id);

  if (!blob || blob.size === 0) {
    const message =
      'Stored document binary could not be found in browser storage. Please remove this entry and upload the file again.';
    const patch: Partial<PdfDocument> = {
      status: 'failed',
      uploadProgress: 0,
      processingStageLabel: message,
      errorCode: 'MISSING_BLOB',
      errorMessage: message,
      updatedAt: new Date().toISOString(),
    };
    onUpdate(document.id, patch);
    await indexedDbDocumentRepo.saveDocumentMetadata({ ...document, ...patch });
    return;
  }

  const buffer = await blob.arrayBuffer();
  await processPdfDocumentPipeline({
    document,
    blob,
    buffer,
    maxPages: params.maxPages,
    minNativePageChars: params.minNativePageChars,
    signal,
    onUpdate,
  });
}

interface OcrPlanResponse {
  documentId: string;
  mimeType: SupportedDocumentMimeType;
  documentStatus: string;
  ocrStatus: string;
  ocrConfigured: boolean;
  providerId: string | null;
  supportsPdfDirect: boolean;
  targetPageNumbers: number[];
  completedPageNumbers: number[];
  failedPageNumbers: number[];
  pendingPageNumbers: number[];
  nativePageNumbers: number[];
}

/**
 * Executes or resumes cloud OCR for a server-stored document (image OR scanned/mixed PDF).
 * For image-based OCR providers on scanned/mixed PDFs, renders ONLY pending/failed pages
 * one at a time via PDF.js canvas and submits each page incrementally so native/completed pages
 * are preserved and progress persists in PostgreSQL.
 */
export async function runRemoteDocumentOcrPipeline(params: {
  document: PdfDocument;
  buffer?: ArrayBuffer;
  retryFailedOnly?: boolean;
  signal?: AbortSignal;
  onUpdate: (documentId: string, patch: Partial<PdfDocument>) => void;
}): Promise<{ ok: boolean; reason?: 'OCR_NOT_CONFIGURED' | 'CANCELLED' | 'ERROR'; message?: string }> {
  const { document, retryFailedOnly, signal, onUpdate } = params;

  try {
    const planRes = await fetch(`/api/documents/${encodeURIComponent(document.id)}/ocr`, {
      cache: 'no-store',
      signal,
    });
    const plan = (await planRes.json().catch(() => null)) as
      | (OcrPlanResponse & { error?: string })
      | null;

    if (!planRes.ok || !plan) {
      throw new Error(plan?.error || 'Unable to fetch document OCR plan.');
    }

    if (plan.targetPageNumbers.length === 0) {
      const finalizeRes = await fetch(`/api/documents/${encodeURIComponent(document.id)}/ocr`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'finalize' }),
        signal,
      });
      const finalizePayload = (await finalizeRes.json().catch(() => null)) as {
        document?: PdfDocument;
        error?: string;
      } | null;
      if (finalizeRes.ok && finalizePayload?.document) {
        onUpdate(document.id, finalizePayload.document);
      }
      return { ok: true };
    }

    if (!plan.ocrConfigured) {
      const msg =
        'No online OCR provider configured. Add your personal OCR API credentials in Settings to extract text.';
      onUpdate(document.id, {
        status: 'ocr_required',
        requiresOcr: true,
        processingStageLabel: msg,
        errorMessage: undefined,
        errorCode: 'OCR_NOT_CONFIGURED',
      });
      return { ok: false, reason: 'OCR_NOT_CONFIGURED', message: msg };
    }

    const isImageDoc =
      plan.mimeType === 'image/png' || plan.mimeType === 'image/jpeg';

    if (isImageDoc || plan.supportsPdfDirect) {
      onUpdate(document.id, {
        status: 'ocr_processing',
        ocrStatus: 'processing',
        uploadProgress: 60,
        processingStageLabel: isImageDoc
          ? 'Running cloud OCR on image...'
          : `Running cloud OCR across ${plan.targetPageNumbers.length} page(s)...`,
        errorCode: undefined,
        errorMessage: undefined,
      });

      const runRes = await fetch(`/api/documents/${encodeURIComponent(document.id)}/ocr`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'auto',
          retryFailedOnly: Boolean(retryFailedOnly),
        }),
        signal,
      });
      const runPayload = (await runRes.json().catch(() => null)) as {
        document?: PdfDocument;
        error?: string;
        code?: PdfErrorCode;
      } | null;

      if (runPayload?.document) {
        onUpdate(document.id, runPayload.document);
      }
      if (!runRes.ok) {
        const msg = runPayload?.error || 'Cloud OCR request failed.';
        onUpdate(document.id, {
          status: 'ocr_failed',
          errorCode: runPayload?.code ?? 'OCR_FAILED',
          errorMessage: msg,
          processingStageLabel: msg,
        });
        return { ok: false, reason: 'ERROR', message: msg };
      }

      return { ok: true };
    }

    // Scanned or mixed PDF with an image-based OCR provider: fetch PDF if needed, then render & OCR 1 page at a time
    let pdfBuffer = params.buffer;
    if (!pdfBuffer) {
      onUpdate(document.id, {
        status: 'ocr_processing',
        ocrStatus: 'processing',
        uploadProgress: 50,
        processingStageLabel: 'Loading stored PDF for OCR page rendering...',
        errorCode: undefined,
        errorMessage: undefined,
      });

      const fileRes = await fetch(`/api/documents/${encodeURIComponent(document.id)}/file`, {
        signal,
      });
      if (!fileRes.ok) {
        throw new Error('Could not load stored PDF binary for OCR rendering.');
      }
      pdfBuffer = await fileRes.arrayBuffer();
    }

    const totalToProcess = plan.targetPageNumbers.length;
    let processedSoFar = 0;

    await renderPdfPagesSequentially(
      pdfBuffer,
      plan.targetPageNumbers,
      async (rendered) => {
        if (signal?.aborted) {
          throw new DOMException('OCR cancelled', 'AbortError');
        }

        processedSoFar += 1;
        const pct = Math.min(
          94,
          Math.max(52, Math.round(50 + (processedSoFar / Math.max(1, totalToProcess)) * 42)),
        );
        onUpdate(document.id, {
          status: 'ocr_processing',
          ocrStatus: 'processing',
          uploadProgress: pct,
          processingStageLabel: `Running cloud OCR · Page ${rendered.pageNumber} (${processedSoFar}/${totalToProcess})`,
        });

        const formData = new FormData();
        const blob = new Blob([rendered.bytes.buffer as ArrayBuffer], {
          type: rendered.mimeType,
        });
        formData.append('file', blob, rendered.fileName);
        formData.append('pageNumber', String(rendered.pageNumber));
        formData.append('retryFailedOnly', retryFailedOnly ? 'true' : 'false');
        formData.append('finalizeIfComplete', 'true');

        const pageRes = await fetch(`/api/documents/${encodeURIComponent(document.id)}/ocr`, {
          method: 'POST',
          body: formData,
          signal,
        });

        const pagePayload = (await pageRes.json().catch(() => null)) as {
          document?: PdfDocument;
          result?: {
            pageOcrStatus: 'completed' | 'failed';
            errorMessage?: string;
            finalized?: boolean;
          };
          error?: string;
          code?: PdfErrorCode;
        } | null;

        if (pagePayload?.document) {
          onUpdate(document.id, pagePayload.document);
        }

        if (!pageRes.ok) {
          if (pagePayload?.code === 'OCR_CANCELLED') {
            throw new DOMException(pagePayload.error || 'OCR cancelled', 'AbortError');
          }
          throw new Error(pagePayload?.error || `OCR failed on page ${rendered.pageNumber}.`);
        }
      },
      { signal },
    );

    // Ensure document reaches final settled state (ready vs partial/ocr_failed) after loop finishes
    const finalizeRes = await fetch(`/api/documents/${encodeURIComponent(document.id)}/ocr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'finalize' }),
      signal,
    });
    const finalizePayload = (await finalizeRes.json().catch(() => null)) as {
      document?: PdfDocument;
      result?: { status?: string };
    } | null;
    if (finalizePayload?.document) {
      onUpdate(document.id, finalizePayload.document);
    }

    return { ok: true };
  } catch (err) {
    if (
      signal?.aborted ||
      (err instanceof DOMException && err.name === 'AbortError') ||
      (err instanceof Error && err.name === 'AbortError')
    ) {
      await fetch(`/api/documents/${encodeURIComponent(document.id)}/ocr`, {
        method: 'DELETE',
      })
        .then(async (res) => {
          const payload = (await res.json().catch(() => null)) as {
            document?: PdfDocument;
          } | null;
          if (payload?.document) {
            onUpdate(document.id, payload.document);
          }
        })
        .catch(() => undefined);

      return { ok: false, reason: 'CANCELLED', message: 'OCR cancelled by user.' };
    }

    const msg = err instanceof Error ? err.message : 'Cloud OCR processing failed.';
    onUpdate(document.id, {
      status: 'ocr_failed',
      errorCode: 'OCR_FAILED',
      errorMessage: msg,
      processingStageLabel: msg,
    });
    return { ok: false, reason: 'ERROR', message: msg };
  }
}

/**
 * Executes the Phase 5–8 server-backed ingestion pipeline:
 * 1. Upload validated PDF / PNG / JPEG binary to private RustFS storage + PostgreSQL row
 * 2. Images -> trigger cloud OCR if configured (otherwise cleanly pause at ocr_required)
 * 3. PDFs -> PDF.js text extraction + per-page OCR analysis
 * 4. Native PDFs -> save 'ready' + chunks immediately (triggers embeddings)
 * 5. Scanned/Mixed PDFs -> save 'ocr_required' (with native pages intact), then auto-run OCR if configured
 */
export async function processRemotePdfDocumentPipeline(params: {
  document: PdfDocument;
  file: File;
  buffer: ArrayBuffer;
  maxPages?: number;
  minNativePageChars?: number;
  signal?: AbortSignal;
  onUpdate: (documentId: string, patch: Partial<PdfDocument>) => void;
}): Promise<void> {
  const { document, file, buffer, signal, onUpdate } = params;
  let serverDocumentCreated = false;
  let activeWorkspaceId = document.workspaceId;

  const persistRemoteFailure = async (code: PdfErrorCode, message: string) => {
    const failedAt = new Date().toISOString();
    onUpdate(document.id, {
      status: 'failed',
      uploadProgress: 0,
      processingStageLabel: message,
      errorCode: code,
      errorMessage: message,
      updatedAt: failedAt,
    });

    if (serverDocumentCreated) {
      await fetch(`/api/documents/${encodeURIComponent(document.id)}/ingestion`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: 'failed',
          pageCount: 0,
          summary: message,
          processingStageLabel: message,
          hasExtractableText: false,
          requiresOcr: false,
          extractedCharCount: 0,
          errorCode: code,
          errorMessage: message,
          pages: [],
          chunks: [],
        }),
      }).catch(() => undefined);
    }
  };

  try {
    onUpdate(document.id, {
      status: 'uploading',
      uploadProgress: 16,
      processingStageLabel: 'Uploading · Sending file to private object storage',
      errorCode: undefined,
      errorMessage: undefined,
    });

    const formData = new FormData();
    formData.append('file', file);
    formData.append('category', document.category);
    formData.append('documentId', document.id);

    const uploadRes = await fetch('/api/documents/upload', {
      method: 'POST',
      body: formData,
      signal,
    });

    const uploadPayload = (await uploadRes.json().catch(() => null)) as {
      document?: PdfDocument;
      error?: string;
      code?: PdfErrorCode;
    } | null;

    if (!uploadRes.ok || !uploadPayload?.document) {
      throw new PdfProcessingError(
        uploadPayload?.code ?? 'UNKNOWN_ERROR',
        uploadPayload?.error || 'Failed to upload document binary to object storage.',
      );
    }

    serverDocumentCreated = true;
    const uploadedDoc = uploadPayload.document;
    activeWorkspaceId = uploadedDoc.workspaceId;

    const isImage =
      uploadedDoc.mimeType === 'image/png' || uploadedDoc.mimeType === 'image/jpeg';

    if (isImage) {
      // Persist initial page 1 metadata so document_pages has an OCR target row immediately
      const initIngestionRes = await fetch(
        `/api/documents/${encodeURIComponent(document.id)}/ingestion`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            status: 'ocr_required',
            pageCount: 1,
            summary: buildImageDocumentSummary('', 'required', uploadedDoc.fileName),
            processingStageLabel: 'Image stored · Checking cloud OCR provider...',
            hasExtractableText: false,
            requiresOcr: true,
            ocrStatus: 'required',
            ocrPagesTotal: 1,
            ocrPagesCompleted: 0,
            ocrPagesFailed: 0,
            ocrRequiredPages: [1],
            extractedCharCount: 0,
            pages: [
              {
                pageNumber: 1,
                heading: `Page 1 · ${uploadedDoc.title}`,
                content: '',
                charCount: 0,
                isEmpty: true,
                extractionSource: 'empty',
                ocrStatus: 'pending',
              },
            ],
            chunks: [],
          }),
          signal,
        },
      );

      const initPayload = (await initIngestionRes.json().catch(() => null)) as {
        document?: PdfDocument;
      } | null;

      const currentDoc = initPayload?.document ?? uploadedDoc;
      onUpdate(document.id, currentDoc);

      await runRemoteDocumentOcrPipeline({
        document: currentDoc,
        signal,
        onUpdate,
      });
      return;
    }

    onUpdate(document.id, {
      ...uploadedDoc,
      status: 'validating',
      uploadProgress: 28,
      processingStageLabel: 'Validating · Stored in object storage',
    });

    if (signal?.aborted) {
      throw new PdfProcessingError(
        'PROCESSING_INTERRUPTED',
        'Processing was interrupted before completion.',
      );
    }

    onUpdate(document.id, {
      status: 'extracting',
      uploadProgress: 34,
      processingStageLabel: 'Extracting text · Opening PDF pages',
    });

    const extraction = await extractPdfDocument(buffer, {
      documentTitle: uploadedDoc.title,
      maxPages: params.maxPages,
      minNativePageChars: params.minNativePageChars,
      signal,
      onProgress: ({ currentPage, totalPages }) => {
        const ratio = totalPages > 0 ? currentPage / totalPages : 1;
        const progress = Math.min(86, Math.round(34 + ratio * 52));
        onUpdate(document.id, {
          status: 'extracting',
          pageCount: totalPages,
          uploadProgress: progress,
          processingStageLabel: `Extracting text · Page ${currentPage} of ${totalPages}`,
        });
      },
    });

    if (signal?.aborted) {
      throw new PdfProcessingError(
        'PROCESSING_INTERRUPTED',
        'Processing was interrupted before completion.',
      );
    }

    onUpdate(document.id, {
      status: 'saving',
      pageCount: extraction.pageCount,
      uploadProgress: 90,
      processingStageLabel: extraction.requiresOcr
        ? `Saving native pages · ${extraction.ocrRequiredPages.length} page(s) require OCR`
        : 'Saving · Persisting pages & chunks to PostgreSQL',
    });

    const now = new Date().toISOString();
    const chunks = extraction.requiresOcr
      ? []
      : chunkDocumentPages({
          documentId: document.id,
          workspaceId: activeWorkspaceId,
          pages: extraction.pages,
          createdAt: now,
        });

    const ingestionStatus = extraction.requiresOcr ? 'ocr_required' : 'ready';
    const stageSummary = extraction.requiresOcr
      ? `${extraction.ocrRequiredPages.length} scanned page(s) require OCR · Native pages saved`
      : undefined;

    const ingestionRes = await fetch(
      `/api/documents/${encodeURIComponent(document.id)}/ingestion`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: ingestionStatus,
          pageCount: extraction.pageCount,
          summary: extraction.summary,
          processingStageLabel: stageSummary,
          hasExtractableText: extraction.hasExtractableText,
          requiresOcr: extraction.requiresOcr,
          ocrStatus: extraction.requiresOcr ? 'required' : 'not_required',
          ocrPagesTotal: extraction.ocrRequiredPages.length,
          ocrPagesCompleted: 0,
          ocrPagesFailed: 0,
          ocrRequiredPages: extraction.ocrRequiredPages,
          extractedCharCount: extraction.totalChars,
          pages: extraction.pages,
          chunks,
        }),
        signal,
      },
    );

    const ingestionPayload = (await ingestionRes.json().catch(() => null)) as {
      document?: PdfDocument;
      error?: string;
    } | null;

    if (!ingestionRes.ok || !ingestionPayload?.document) {
      throw new PdfProcessingError(
        'UNKNOWN_ERROR',
        ingestionPayload?.error || 'Failed to save extracted pages to PostgreSQL.',
      );
    }

    onUpdate(document.id, ingestionPayload.document);

    if (extraction.requiresOcr) {
      await runRemoteDocumentOcrPipeline({
        document: ingestionPayload.document,
        buffer,
        signal,
        onUpdate,
      });
    }
  } catch (err) {
    const sanitized = sanitizePdfError(err);
    const customMsg =
      err instanceof PdfProcessingError ? err.userMessage : sanitized.message;
    await persistRemoteFailure(sanitized.code, customMsg);
  }
}

/**
 * Re-runs PDF extraction or image/scanned OCR on a server-stored document.
 */
export async function retryRemotePdfDocumentPipeline(params: {
  document: PdfDocument;
  maxPages?: number;
  minNativePageChars?: number;
  signal?: AbortSignal;
  onUpdate: (documentId: string, patch: Partial<PdfDocument>) => void;
}): Promise<void> {
  const { document, signal, onUpdate } = params;

  if (
    document.mimeType === 'image/png' ||
    document.mimeType === 'image/jpeg' ||
    document.status === 'ocr_required' ||
    document.status === 'ocr_failed'
  ) {
    await runRemoteDocumentOcrPipeline({
      document,
      retryFailedOnly: document.status === 'ocr_failed',
      signal,
      onUpdate,
    });
    return;
  }

  try {
    onUpdate(document.id, {
      status: 'validating',
      uploadProgress: 20,
      processingStageLabel: 'Fetching PDF binary from object storage',
      errorCode: undefined,
      errorMessage: undefined,
    });

    const fileRes = await fetch(`/api/documents/${encodeURIComponent(document.id)}/file`, {
      signal,
    });
    if (!fileRes.ok) {
      throw new PdfProcessingError(
        'MISSING_BLOB',
        'Stored PDF binary could not be retrieved from object storage. Remove this entry and upload again.',
      );
    }

    const buffer = await fileRes.arrayBuffer();
    if (!hasPdfMagicHeader(new Uint8Array(buffer.slice(0, 1024)))) {
      throw new PdfProcessingError(
        'INVALID_SIGNATURE',
        'Stored file header is not a valid PDF (%PDF-).',
      );
    }

    onUpdate(document.id, {
      status: 'extracting',
      uploadProgress: 34,
      processingStageLabel: 'Extracting text · Opening PDF pages',
    });

    const extraction = await extractPdfDocument(buffer, {
      documentTitle: document.title,
      maxPages: params.maxPages,
      minNativePageChars: params.minNativePageChars,
      signal,
      onProgress: ({ currentPage, totalPages }) => {
        const ratio = totalPages > 0 ? currentPage / totalPages : 1;
        const progress = Math.min(86, Math.round(34 + ratio * 52));
        onUpdate(document.id, {
          status: 'extracting',
          pageCount: totalPages,
          uploadProgress: progress,
          processingStageLabel: `Extracting text · Page ${currentPage} of ${totalPages}`,
        });
      },
    });

    onUpdate(document.id, {
      status: 'saving',
      pageCount: extraction.pageCount,
      uploadProgress: 90,
      processingStageLabel: 'Saving · Persisting pages & chunks to PostgreSQL',
    });

    const chunks = extraction.requiresOcr
      ? []
      : chunkDocumentPages({
          documentId: document.id,
          workspaceId: document.workspaceId,
          pages: extraction.pages,
          createdAt: new Date().toISOString(),
        });

    const ingestionStatus = extraction.requiresOcr ? 'ocr_required' : 'ready';
    const stageSummary = extraction.requiresOcr
      ? `${extraction.ocrRequiredPages.length} scanned page(s) require OCR · Native pages saved`
      : undefined;

    const ingestionRes = await fetch(
      `/api/documents/${encodeURIComponent(document.id)}/ingestion`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: ingestionStatus,
          pageCount: extraction.pageCount,
          summary: extraction.summary,
          processingStageLabel: stageSummary,
          hasExtractableText: extraction.hasExtractableText,
          requiresOcr: extraction.requiresOcr,
          ocrStatus: extraction.requiresOcr ? 'required' : 'not_required',
          ocrPagesTotal: extraction.ocrRequiredPages.length,
          ocrPagesCompleted: 0,
          ocrPagesFailed: 0,
          ocrRequiredPages: extraction.ocrRequiredPages,
          extractedCharCount: extraction.totalChars,
          pages: extraction.pages,
          chunks,
        }),
        signal,
      },
    );

    const ingestionPayload = (await ingestionRes.json().catch(() => null)) as {
      document?: PdfDocument;
      error?: string;
    } | null;

    if (!ingestionRes.ok || !ingestionPayload?.document) {
      throw new PdfProcessingError(
        'UNKNOWN_ERROR',
        ingestionPayload?.error || 'Failed to persist re-extracted pages.',
      );
    }

    onUpdate(document.id, ingestionPayload.document);

    if (extraction.requiresOcr) {
      await runRemoteDocumentOcrPipeline({
        document: ingestionPayload.document,
        buffer,
        signal,
        onUpdate,
      });
    }
  } catch (err) {
    const sanitized = sanitizePdfError(err);
    const message = err instanceof PdfProcessingError ? err.userMessage : sanitized.message;
    onUpdate(document.id, {
      status: 'failed',
      uploadProgress: 0,
      processingStageLabel: message,
      errorCode: sanitized.code,
      errorMessage: message,
      updatedAt: new Date().toISOString(),
    });

    await fetch(`/api/documents/${encodeURIComponent(document.id)}/ingestion`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        status: 'failed',
        pageCount: 0,
        summary: message,
        processingStageLabel: message,
        hasExtractableText: false,
        requiresOcr: false,
        extractedCharCount: 0,
        errorCode: sanitized.code,
        errorMessage: message,
        pages: [],
        chunks: [],
      }),
    }).catch(() => undefined);
  }
}


