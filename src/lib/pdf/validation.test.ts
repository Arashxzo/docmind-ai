import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSha256Hex,
  DEFAULT_MAX_PDF_SIZE_BYTES,
  findDuplicateDocument,
  hasPdfMagicHeader,
  PdfProcessingError,
  sanitizePdfError,
  validatePdfFileMetadata,
} from './validation';
import { SEED_DOCUMENTS } from '../../data/seed';

test('validatePdfFileMetadata enforces extension, MIME, non-empty size, and 25 MB configurable limit', () => {
  assert.equal(
    validatePdfFileMetadata({ name: 'contract.pdf', type: 'application/pdf', size: 2048 }).valid,
    true,
  );
  // Disguised MIME rejected even with .pdf extension
  const badMime = validatePdfFileMetadata({
    name: 'image.pdf',
    type: 'image/png',
    size: 2048,
  });
  assert.equal(badMime.valid, false);
  assert.equal(badMime.code, 'INVALID_TYPE');

  // Empty file rejected
  const empty = validatePdfFileMetadata({ name: 'empty.pdf', type: 'application/pdf', size: 0 });
  assert.equal(empty.valid, false);
  assert.equal(empty.code, 'EMPTY_FILE');

  // Over default 25 MB limit rejected
  const oversized = validatePdfFileMetadata({
    name: 'huge.pdf',
    type: 'application/pdf',
    size: DEFAULT_MAX_PDF_SIZE_BYTES + 1,
  });
  assert.equal(oversized.valid, false);
  assert.equal(oversized.code, 'FILE_TOO_LARGE');

  // Custom configurable limit respected
  assert.equal(
    validatePdfFileMetadata(
      { name: 'custom.pdf', type: 'application/pdf', size: 2048 },
      1024,
    ).code,
    'FILE_TOO_LARGE',
  );
});

test('hasPdfMagicHeader detects valid %PDF- headers and rejects disguised non-PDF files', () => {
  const validPdf = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n');
  assert.equal(hasPdfMagicHeader(validPdf), true);

  const bomAndWhitespacePdf = new Uint8Array([
    0xef, 0xbb, 0xbf, 0x20, 0x0a,
    ...new TextEncoder().encode('%PDF-1.4\n'),
  ]);
  assert.equal(hasPdfMagicHeader(bomAndWhitespacePdf), true);

  const disguisedTxt = new TextEncoder().encode('Hello world, not a PDF file');
  assert.equal(hasPdfMagicHeader(disguisedTxt), false);

  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(hasPdfMagicHeader(pngBytes), false);

  assert.equal(hasPdfMagicHeader(new Uint8Array([])), false);
});

test('computeSha256Hex returns deterministic 64-char hex digest', async () => {
  const bytes = new TextEncoder().encode('%PDF-1.4 sample payload').buffer;
  const hash1 = await computeSha256Hex(bytes);
  const hash2 = await computeSha256Hex(bytes);
  assert.equal(hash1.length, 64);
  assert.equal(hash1, hash2);
});

test('findDuplicateDocument detects duplicates by contentHash or fileName + size', () => {
  const existing = [
    {
      ...SEED_DOCUMENTS[0],
      contentHash: 'abc123hash',
    },
  ];

  // Match by exact content hash even with different filename
  const byHash = findDuplicateDocument(existing, {
    fileName: 'renamed-copy.pdf',
    fileSizeBytes: 999,
    contentHash: 'abc123hash',
  });
  assert.ok(byHash);
  assert.equal(byHash.id, existing[0].id);

  // Match by filename + size
  const byNameSize = findDuplicateDocument(existing, {
    fileName: existing[0].fileName.toUpperCase(),
    fileSizeBytes: existing[0].fileSizeBytes,
  });
  assert.ok(byNameSize);

  // Distinct file passes
  const unique = findDuplicateDocument(existing, {
    fileName: 'brand-new.pdf',
    fileSizeBytes: 12345,
    contentHash: 'different-hash',
  });
  assert.equal(unique, null);
});

test('sanitizePdfError maps internal exceptions to user-safe messages without stack traces', () => {
  const encrypted = sanitizePdfError({ name: 'PasswordException', message: 'No password given' });
  assert.equal(encrypted.code, 'ENCRYPTED_PDF');
  assert.ok(encrypted.message.toLowerCase().includes('password-protected'));

  const corrupted = sanitizePdfError({ name: 'InvalidPDFException', message: 'Bad xref table at offset 412' });
  assert.equal(corrupted.code, 'CORRUPTED_PDF');
  assert.ok(!corrupted.message.includes('offset 412'));

  const quota = sanitizePdfError({ name: 'QuotaExceededError', message: 'DOMException quota' });
  assert.equal(quota.code, 'QUOTA_EXCEEDED');

  const custom = sanitizePdfError(new PdfProcessingError('MISSING_BLOB', 'Missing binary'));
  assert.equal(custom.code, 'MISSING_BLOB');
  assert.equal(custom.message, 'Missing binary');
});
