import type { PdfDocument, PdfErrorCode } from '../../types';
import { chunkDocumentPages } from './chunker';
import { extractPdfDocument } from './extractor';
import {
  computeSha256Hex,
  DEFAULT_MAX_PDF_SIZE_BYTES,
  findDuplicateDocument,
  hasPdfMagicHeader,
  PdfProcessingError,
  sanitizePdfError,
  validatePdfFileMetadata,
} from './validation';
import { indexedDbDocumentRepo } from '../repositories/indexedDbRepository';

export interface UploadPrecheckResult {
  acceptedFiles: Array<{
    file: File;
    contentHash: string;
    buffer: ArrayBuffer;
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
 * 1. Extension, MIME type, non-empty size, configurable max size (default 25 MB)
 * 2. Byte-level `%PDF-` signature validation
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
    const metaCheck = validatePdfFileMetadata(file, maxFileSizeBytes);
    if (!metaCheck.valid) {
      errors.push(`${file.name}: ${metaCheck.reason ?? 'Invalid PDF file.'}`);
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
      if (!hasPdfMagicHeader(headerBytes)) {
        errors.push(
          `${file.name}: Invalid PDF signature. This file does not begin with a valid %PDF- header.`,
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
      acceptedFiles.push({ file, contentHash, buffer });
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
}): PdfDocument {
  const now = new Date().toISOString();
  const cleanTitle = params.file.name.replace(/\.pdf$/i, '').replace(/[-_]+/g, ' ').trim() || params.file.name;

  return {
    id: params.id,
    workspaceId: 'ws_default',
    title: cleanTitle,
    fileName: params.file.name,
    fileSizeBytes: params.file.size,
    pageCount: 0,
    mimeType: 'application/pdf',
    status: 'uploading',
    uploadProgress: 12,
    processingStageLabel: 'Uploading · Storing PDF binary',
    uploadedAt: now,
    updatedAt: now,
    storageKey: `indexeddb://docmind_workspace_db/pdfBlobs/${params.id}`,
    category: params.category || 'Research',
    summary: 'Processing PDF document…',
    pages: [],
    contentHash: params.contentHash,
    hasExtractableText: false,
    requiresOcr: false,
    chunkCount: 0,
    extractedCharCount: 0,
  };
}

/**
 * Executes the real client-side PDF ingestion pipeline for an uploaded file:
 * Uploading (persist Blob) -> Validating -> Extracting text (PDF.js) -> Saving (pages + chunks) -> Ready | Failed
 */
export async function processPdfDocumentPipeline(params: {
  document: PdfDocument;
  blob: Blob;
  buffer: ArrayBuffer;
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
    // 1. Uploading: store binary PDF blob in IndexedDB first so Retry works even if parsing fails
    onUpdate(document.id, {
      status: 'uploading',
      uploadProgress: 18,
      processingStageLabel: 'Uploading · Saving PDF binary locally',
      errorCode: undefined,
      errorMessage: undefined,
    });

    await indexedDbDocumentRepo.saveDocumentMetadata({
      ...document,
      status: 'uploading',
      uploadProgress: 18,
      processingStageLabel: 'Uploading · Saving PDF binary locally',
    });

    await indexedDbDocumentRepo.savePdfBlob(document.id, document.workspaceId, blob);

    if (signal?.aborted) {
      throw new PdfProcessingError(
        'PROCESSING_INTERRUPTED',
        'Processing was interrupted before completion.',
      );
    }

    // 2. Validating: confirm PDF signature on the buffer
    onUpdate(document.id, {
      status: 'validating',
      uploadProgress: 28,
      processingStageLabel: 'Validating · Verifying PDF structure',
    });

    if (!hasPdfMagicHeader(new Uint8Array(buffer.slice(0, 1024)))) {
      throw new PdfProcessingError(
        'INVALID_SIGNATURE',
        'File header is not a valid PDF (%PDF-).',
      );
    }

    // 3. Extracting text: real page-by-page PDF.js extraction
    onUpdate(document.id, {
      status: 'extracting',
      uploadProgress: 34,
      processingStageLabel: 'Extracting text · Opening PDF pages',
    });

    const extraction = await extractPdfDocument(buffer, {
      documentTitle: document.title,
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

    // 4. Saving: chunk extracted text and persist pages + chunks + metadata atomically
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
      ? 'Ready · No text layer detected (OCR required)'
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
    await persistFailure(sanitized.code, sanitized.message);
  }
}

/**
 * Re-runs PDF extraction and chunk persistence using the Blob stored in IndexedDB.
 */
export async function retryStoredPdfDocumentPipeline(params: {
  document: PdfDocument;
  signal?: AbortSignal;
  onUpdate: (documentId: string, patch: Partial<PdfDocument>) => void;
}): Promise<void> {
  const { document, signal, onUpdate } = params;
  const blob = await indexedDbDocumentRepo.getPdfBlob(document.id);

  if (!blob || blob.size === 0) {
    const message =
      'Stored PDF binary could not be found in browser storage. Please remove this entry and upload the file again.';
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
    signal,
    onUpdate,
  });
}

/**
 * Executes the Phase 5 server-backed PDF pipeline:
 * 1. Upload validated PDF binary to private S3-compatible object storage + create PostgreSQL metadata row
 * 2. Extract page-by-page text via PDF.js
 * 3. Persist extracted pages, chunks, and status atomically via PUT /api/documents/[id]/ingestion
 */
export async function processRemotePdfDocumentPipeline(params: {
  document: PdfDocument;
  file: File;
  buffer: ArrayBuffer;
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
      processingStageLabel: 'Uploading · Sending PDF to private object storage',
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
        uploadPayload?.error || 'Failed to upload PDF binary to object storage.',
      );
    }

    serverDocumentCreated = true;
    activeWorkspaceId = uploadPayload.document.workspaceId;

    onUpdate(document.id, {
      ...uploadPayload.document,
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
      documentTitle: uploadPayload.document.title,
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
      processingStageLabel: 'Saving · Persisting pages & chunks to PostgreSQL',
    });

    const now = new Date().toISOString();
    const chunks = chunkDocumentPages({
      documentId: document.id,
      workspaceId: activeWorkspaceId,
      pages: extraction.pages,
      createdAt: now,
    });

    const stageSummary = extraction.requiresOcr
      ? 'Ready · No text layer detected (OCR required)'
      : undefined;

    const ingestionRes = await fetch(
      `/api/documents/${encodeURIComponent(document.id)}/ingestion`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: 'ready',
          pageCount: extraction.pageCount,
          summary: extraction.summary,
          processingStageLabel: stageSummary,
          hasExtractableText: extraction.hasExtractableText,
          requiresOcr: extraction.requiresOcr,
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
  } catch (err) {
    const sanitized = sanitizePdfError(err);
    const customMsg =
      err instanceof PdfProcessingError ? err.userMessage : sanitized.message;
    await persistRemoteFailure(sanitized.code, customMsg);
  }
}

/**
 * Re-runs PDF extraction on a server-stored document by fetching its binary from S3 via /api/documents/[id]/file.
 */
export async function retryRemotePdfDocumentPipeline(params: {
  document: PdfDocument;
  signal?: AbortSignal;
  onUpdate: (documentId: string, patch: Partial<PdfDocument>) => void;
}): Promise<void> {
  const { document, signal, onUpdate } = params;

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
      uploadProgress: 92,
      processingStageLabel: 'Saving · Persisting pages & chunks to PostgreSQL',
    });

    const chunks = chunkDocumentPages({
      documentId: document.id,
      workspaceId: document.workspaceId,
      pages: extraction.pages,
      createdAt: new Date().toISOString(),
    });

    const stageSummary = extraction.requiresOcr
      ? 'Ready · No text layer detected (OCR required)'
      : undefined;

    const ingestionRes = await fetch(
      `/api/documents/${encodeURIComponent(document.id)}/ingestion`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: 'ready',
          pageCount: extraction.pageCount,
          summary: extraction.summary,
          processingStageLabel: stageSummary,
          hasExtractableText: extraction.hasExtractableText,
          requiresOcr: extraction.requiresOcr,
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

