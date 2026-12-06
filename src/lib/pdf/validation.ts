import type { PdfDocument, PdfErrorCode, SupportedDocumentMimeType } from '../../types';

export const DEFAULT_MAX_PDF_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB configurable default

export interface FileValidationResult {
  valid: boolean;
  code?: PdfErrorCode;
  reason?: string;
  detectedMimeType?: SupportedDocumentMimeType;
}

export function formatLimitMb(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return Number.isInteger(mb) ? `${mb} MB` : `${mb.toFixed(1)} MB`;
}

/**
 * Validates filename, MIME type, non-empty size, and configurable maximum size for PDFs.
 * Extension and MIME alone are never trusted; byte-level `%PDF-` signature validation
 * must also run via `hasPdfMagicHeader`.
 */
export function validatePdfFileMetadata(
  file: { name: string; type: string; size: number },
  maxFileSizeBytes: number = DEFAULT_MAX_PDF_SIZE_BYTES,
): FileValidationResult {
  const normalizedName = file.name.trim().toLowerCase();
  const hasPdfExtension = normalizedName.endsWith('.pdf');
  const normalizedMime = file.type.trim().toLowerCase();
  const isAllowedMime =
    normalizedMime === 'application/pdf' ||
    normalizedMime === 'application/x-pdf' ||
    normalizedMime === '' ||
    normalizedMime === 'application/octet-stream';

  if (!hasPdfExtension || !isAllowedMime) {
    return {
      valid: false,
      code: 'INVALID_TYPE',
      reason: 'Only valid PDF documents (.pdf) are supported.',
    };
  }

  if (!Number.isFinite(file.size) || file.size <= 0) {
    return {
      valid: false,
      code: 'EMPTY_FILE',
      reason: 'The selected PDF file is empty (0 bytes).',
    };
  }

  if (file.size > maxFileSizeBytes) {
    return {
      valid: false,
      code: 'FILE_TOO_LARGE',
      reason: `File exceeds the ${formatLimitMb(maxFileSizeBytes)} per-file upload limit.`,
    };
  }

  return { valid: true, detectedMimeType: 'application/pdf' };
}

/**
 * Validates metadata for PDF, PNG, and JPEG/JPG document uploads.
 * Never trusts extensions or MIME alone; callers must verify magic bytes via `detectDocumentMagicMimeType`.
 */
export function validateSupportedDocumentMetadata(
  file: { name: string; type: string; size: number },
  maxFileSizeBytes: number = DEFAULT_MAX_PDF_SIZE_BYTES,
): FileValidationResult {
  const normalizedName = file.name.trim().toLowerCase();
  const normalizedMime = file.type.trim().toLowerCase();

  let expectedMime: SupportedDocumentMimeType | null = null;
  if (normalizedName.endsWith('.pdf')) {
    if (
      normalizedMime === 'application/pdf' ||
      normalizedMime === 'application/x-pdf' ||
      normalizedMime === '' ||
      normalizedMime === 'application/octet-stream'
    ) {
      expectedMime = 'application/pdf';
    }
  } else if (normalizedName.endsWith('.png')) {
    if (
      normalizedMime === 'image/png' ||
      normalizedMime === '' ||
      normalizedMime === 'application/octet-stream'
    ) {
      expectedMime = 'image/png';
    }
  } else if (normalizedName.endsWith('.jpg') || normalizedName.endsWith('.jpeg')) {
    if (
      normalizedMime === 'image/jpeg' ||
      normalizedMime === 'image/jpg' ||
      normalizedMime === '' ||
      normalizedMime === 'application/octet-stream'
    ) {
      expectedMime = 'image/jpeg';
    }
  }

  if (!expectedMime) {
    return {
      valid: false,
      code: 'INVALID_TYPE',
      reason: 'Only PDF (.pdf), PNG (.png), and JPEG (.jpg, .jpeg) documents are supported.',
    };
  }

  if (!Number.isFinite(file.size) || file.size <= 0) {
    return {
      valid: false,
      code: 'EMPTY_FILE',
      reason: 'The selected file is empty (0 bytes).',
    };
  }

  if (file.size > maxFileSizeBytes) {
    return {
      valid: false,
      code: 'FILE_TOO_LARGE',
      reason: `File exceeds the ${formatLimitMb(maxFileSizeBytes)} per-file upload limit.`,
    };
  }

  return { valid: true, detectedMimeType: expectedMime };
}

/**
 * Checks the leading bytes of a file for the `%PDF-` signature.
 * Allows an optional UTF-8 BOM and leading ASCII whitespace within the first 1024 bytes,
 * matching PDF specification tolerances while rejecting disguised text/image/archive files.
 */
export function hasPdfMagicHeader(bytes: Uint8Array): boolean {
  if (!bytes || bytes.length < 5) return false;

  const scanLimit = Math.min(bytes.length, 1024);
  let offset = 0;

  // Skip optional UTF-8 BOM
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
  ) {
    offset = 3;
  }

  // Skip leading whitespace before checking header
  while (offset < scanLimit) {
    const b = bytes[offset];
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d || b === 0x00) {
      offset += 1;
    } else {
      break;
    }
  }

  // Look for "%PDF-" (0x25 0x50 0x44 0x46 0x2D) starting at first non-whitespace
  // or within first 1024 bytes for PDFs with short preambles
  for (let i = offset; i <= scanLimit - 5; i += 1) {
    if (
      bytes[i] === 0x25 &&
      bytes[i + 1] === 0x50 &&
      bytes[i + 2] === 0x44 &&
      bytes[i + 3] === 0x46 &&
      bytes[i + 4] === 0x2d
    ) {
      return i === offset || i <= 32;
    }
    if (i === offset) {
      return false;
    }
  }

  return false;
}

/**
 * Checks PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
 */
export function hasPngMagicHeader(bytes: Uint8Array): boolean {
  if (!bytes || bytes.length < 8) return false;
  return (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  );
}

/**
 * Checks JPEG magic bytes: FF D8 FF
 */
export function hasJpegMagicHeader(bytes: Uint8Array): boolean {
  if (!bytes || bytes.length < 3) return false;
  return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

export function detectDocumentMagicMimeType(
  bytes: Uint8Array,
): SupportedDocumentMimeType | null {
  if (hasPdfMagicHeader(bytes)) return 'application/pdf';
  if (hasPngMagicHeader(bytes)) return 'image/png';
  if (hasJpegMagicHeader(bytes)) return 'image/jpeg';
  return null;
}

export function stripDocumentExtension(fileName: string): string {
  return fileName
    .replace(/\.(pdf|png|jpe?g)$/i, '')
    .replace(/[-_]+/g, ' ')
    .trim() || fileName;
}

export async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
    const bytes = new Uint8Array(digest);
    let hex = '';
    for (let i = 0; i < bytes.length; i += 1) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return hex;
  }

  // Deterministic non-cryptographic fallback if SubtleCrypto is unavailable
  const view = new Uint8Array(buffer);
  let hash = 2166136261;
  for (let i = 0; i < view.length; i += 1) {
    hash ^= view[i];
    hash = Math.imul(hash, 16777619);
  }
  return `fnv_${(hash >>> 0).toString(16).padStart(8, '0')}_${view.length}`;
}

export function findDuplicateDocument(
  existingDocuments: PdfDocument[],
  candidate: { fileName: string; fileSizeBytes: number; contentHash?: string },
): PdfDocument | null {
  const normalizedName = candidate.fileName.trim().toLowerCase();

  for (const doc of existingDocuments) {
    if (candidate.contentHash && doc.contentHash && doc.contentHash === candidate.contentHash) {
      return doc;
    }
    if (
      doc.fileName.trim().toLowerCase() === normalizedName &&
      doc.fileSizeBytes === candidate.fileSizeBytes
    ) {
      return doc;
    }
  }

  return null;
}

export class PdfProcessingError extends Error {
  readonly code: PdfErrorCode;
  readonly userMessage: string;

  constructor(code: PdfErrorCode, userMessage: string) {
    super(userMessage);
    this.name = 'PdfProcessingError';
    this.code = code;
    this.userMessage = userMessage;
  }
}

/**
 * Converts low-level PDF.js, FileReader, or IndexedDB errors into safe,
 * user-facing messages without exposing internal stack traces or runtime internals.
 */
export function sanitizePdfError(err: unknown): { code: PdfErrorCode; message: string } {
  if (err instanceof PdfProcessingError) {
    return { code: err.code, message: err.userMessage };
  }

  const name =
    typeof err === 'object' && err !== null && 'name' in err
      ? String((err as { name: unknown }).name)
      : '';
  const rawMessage =
    typeof err === 'object' && err !== null && 'message' in err
      ? String((err as { message: unknown }).message).toLowerCase()
      : '';

  if (
    name === 'PasswordException' ||
    rawMessage.includes('password') ||
    rawMessage.includes('encrypted')
  ) {
    return {
      code: 'ENCRYPTED_PDF',
      message:
        'This PDF is password-protected or encrypted. Remove the password lock and upload an unlocked copy.',
    };
  }

  if (
    name === 'InvalidPDFException' ||
    name === 'FormatError' ||
    name === 'MissingPDFException' ||
    rawMessage.includes('invalid pdf') ||
    rawMessage.includes('xref') ||
    rawMessage.includes('corrupt') ||
    rawMessage.includes('stream must have data') ||
    rawMessage.includes('unexpected end')
  ) {
    return {
      code: 'CORRUPTED_PDF',
      message:
        'This PDF appears to be corrupted or malformed and could not be read.',
    };
  }

  if (
    name === 'QuotaExceededError' ||
    rawMessage.includes('quota') ||
    rawMessage.includes('storage full')
  ) {
    return {
      code: 'QUOTA_EXCEEDED',
      message:
        'Browser storage quota was exceeded while saving this document. Delete older PDFs to free space.',
    };
  }

  if (name === 'AbortError' || rawMessage.includes('aborted') || rawMessage.includes('cancelled')) {
    return {
      code: 'PROCESSING_INTERRUPTED',
      message: 'PDF processing was interrupted before completion. Click Retry to try again.',
    };
  }

  return {
    code: 'UNKNOWN_ERROR',
    message:
      'Unable to process this PDF file. Please verify the file is intact and try again.',
  };
}
