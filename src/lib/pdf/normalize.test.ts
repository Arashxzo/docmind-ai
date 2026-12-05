import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assessDocumentTextLayer,
  buildDocumentSummaryFromPages,
  normalizeExtractedText,
  reconstructPageTextFromItems,
} from './normalize';

test('normalizeExtractedText collapses noisy spaces while preserving paragraph boundaries', () => {
  const input = '  Line   one\t\twith  tabs  \r\n  Line two\u0000  \r\n\r\n\r\n\r\n  Paragraph   two.  ';
  const cleaned = normalizeExtractedText(input);
  assert.equal(cleaned, 'Line one with tabs\nLine two\n\nParagraph two.');
});

test('reconstructPageTextFromItems orders out-of-order coordinates and preserves paragraphs', () => {
  const items = [
    // Line 1 (y = 700), intentionally out of horizontal order
    { str: 'Agreement', transform: [1, 0, 0, 1, 130, 700], width: 60, height: 12 },
    { str: 'Master', transform: [1, 0, 0, 1, 72, 700], width: 42, height: 12 },
    // Line 2 (y = 684) -> soft line break (dy = 16)
    { str: 'Effective January 2026.', transform: [1, 0, 0, 1, 72, 684], width: 120, height: 12 },
    // Paragraph 2 (y = 630) -> paragraph break (dy = 54)
    { str: 'Section 1 covers confidentiality.', transform: [1, 0, 0, 1, 72, 630], width: 160, height: 12 },
  ];

  const text = reconstructPageTextFromItems(items);
  assert.equal(
    text,
    'Master Agreement\nEffective January 2026.\n\nSection 1 covers confidentiality.',
  );
});

test('assessDocumentTextLayer flags scanned / empty-text PDFs as requiring OCR', () => {
  const scanned = assessDocumentTextLayer([
    { pageNumber: 1, content: '' },
    { pageNumber: 2, content: '   ' },
  ]);
  assert.equal(scanned.hasExtractableText, false);
  assert.equal(scanned.requiresOcr, true);
  assert.equal(scanned.nonEmptyPageCount, 0);

  const textBearing = assessDocumentTextLayer([
    { pageNumber: 1, content: '' },
    { pageNumber: 2, content: 'Quarterly financial results exceeded guidance.' },
  ]);
  assert.equal(textBearing.hasExtractableText, true);
  assert.equal(textBearing.requiresOcr, false);
  assert.equal(textBearing.nonEmptyPageCount, 1);
});

test('buildDocumentSummaryFromPages produces honest OCR notice when text layer is absent', () => {
  const summary = buildDocumentSummaryFromPages(
    [{ pageNumber: 1, heading: 'Page 1', content: '', isEmpty: true }],
    true,
    3,
  );
  assert.ok(summary.includes('3 pages'));
  assert.ok(summary.includes('requires OCR'));
});
