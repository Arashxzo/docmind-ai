export type SupportedDocumentMimeType = 'application/pdf' | 'image/png' | 'image/jpeg';

export type DocumentProcessingStatus =
  | 'uploading'
  | 'validating'
  | 'extracting'
  | 'ocr_required'
  | 'ocr_processing'
  | 'ocr_completed'
  | 'saving'
  | 'indexing'
  | 'ready'
  | 'failed'
  | 'ocr_failed';

export const ACTIVE_PROCESSING_STATUSES: readonly DocumentProcessingStatus[] = [
  'uploading',
  'validating',
  'extracting',
  'ocr_processing',
  'ocr_completed',
  'saving',
  'indexing',
] as const;

export function isProcessingStatus(status: DocumentProcessingStatus): boolean {
  return (
    status === 'uploading' ||
    status === 'validating' ||
    status === 'extracting' ||
    status === 'ocr_processing' ||
    status === 'ocr_completed' ||
    status === 'saving' ||
    status === 'indexing'
  );
}

export function isFailedStatus(status: DocumentProcessingStatus): boolean {
  return status === 'failed' || status === 'ocr_failed';
}

export type PdfErrorCode =
  | 'INVALID_TYPE'
  | 'INVALID_SIGNATURE'
  | 'FILE_TOO_LARGE'
  | 'EMPTY_FILE'
  | 'DUPLICATE_FILE'
  | 'ENCRYPTED_PDF'
  | 'CORRUPTED_PDF'
  | 'QUOTA_EXCEEDED'
  | 'PROCESSING_INTERRUPTED'
  | 'MISSING_BLOB'
  | 'PAGE_LIMIT_EXCEEDED'
  | 'OCR_NOT_CONFIGURED'
  | 'OCR_FAILED'
  | 'OCR_CANCELLED'
  | 'UNKNOWN_ERROR';

export type DocumentPageExtractionSource = 'native' | 'ocr' | 'empty';

export type PageOcrStatus =
  | 'not_required'
  | 'pending'
  | 'processing'
  | 'completed'
  | 'failed'
  | 'skipped';

export type DocumentOcrStatus =
  | 'not_required'
  | 'required'
  | 'queued'
  | 'processing'
  | 'partial'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface DocumentHighlight {
  id: string;
  pageNumber: number;
  label: string;
  excerpt: string;
}

export interface DocumentPageSection {
  pageNumber: number;
  heading: string;
  content: string;
  charCount?: number;
  isEmpty?: boolean;
  extractionSource?: DocumentPageExtractionSource;
  ocrStatus?: PageOcrStatus;
  ocrError?: string;
  highlights?: DocumentHighlight[];
}

export interface PdfChunk {
  id: string;
  documentId: string;
  workspaceId: string;
  pageNumber: number;
  chunkIndex: number;
  content: string;
  charLength: number;
  tokenEstimate: number;
  createdAt: string;
}

export interface PdfDocument {
  id: string;
  workspaceId: string;
  title: string;
  fileName: string;
  fileSizeBytes: number;
  pageCount: number;
  mimeType: SupportedDocumentMimeType;
  status: DocumentProcessingStatus;
  uploadProgress: number;
  processingStageLabel?: string;
  uploadedAt: string;
  updatedAt: string;
  storageKey: string;
  objectUrl?: string;
  category: string;
  summary: string;
  pages: DocumentPageSection[];
  errorMessage?: string;
  errorCode?: PdfErrorCode;
  hasExtractableText?: boolean;
  requiresOcr?: boolean;
  ocrStatus?: DocumentOcrStatus;
  ocrPagesTotal?: number;
  ocrPagesCompleted?: number;
  ocrPagesFailed?: number;
  ocrRequiredPages?: number[];
  ocrErrorMessage?: string;
  contentHash?: string;
  chunkCount?: number;
  extractedCharCount?: number;
  isSeedFixture?: boolean;
}

export type DocumentSortField = 'uploadedAt' | 'title' | 'pageCount' | 'fileSizeBytes';
export type SortDirection = 'asc' | 'desc';

export interface DocumentFilterQuery {
  search: string;
  status: DocumentProcessingStatus | 'processing' | 'all';
  category: string | 'all';
  sortField: DocumentSortField;
  sortDirection: SortDirection;
}
