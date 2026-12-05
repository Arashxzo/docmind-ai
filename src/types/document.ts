export type DocumentProcessingStatus =
  | 'uploading'
  | 'validating'
  | 'extracting'
  | 'saving'
  | 'ready'
  | 'failed';

export const ACTIVE_PROCESSING_STATUSES: readonly DocumentProcessingStatus[] = [
  'uploading',
  'validating',
  'extracting',
  'saving',
] as const;

export function isProcessingStatus(status: DocumentProcessingStatus): boolean {
  return (
    status === 'uploading' ||
    status === 'validating' ||
    status === 'extracting' ||
    status === 'saving'
  );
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
  | 'UNKNOWN_ERROR';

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
  mimeType: 'application/pdf';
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
