import test from 'node:test';
import assert from 'node:assert/strict';
import { chunkDocumentPages } from './chunker';

test('chunkDocumentPages splits long pages with overlap, sequential index, and page numbers', () => {
  const p1Sentence = 'Alpha contract clause regarding SLA uptime guarantees and credits. ';
  const p1Content = p1Sentence.repeat(8).trim(); // ~520 chars
  const p2Content = 'Beta appendix covering European data residency obligations in Frankfurt.';

  const chunks = chunkDocumentPages({
    documentId: 'doc_test_1',
    workspaceId: 'ws_default',
    chunkSize: 220,
    overlap: 50,
    pages: [
      { pageNumber: 1, heading: 'Page 1', content: p1Content },
      { pageNumber: 2, heading: 'Page 2', content: '' }, // Empty page skipped
      { pageNumber: 3, heading: 'Page 3', content: p2Content },
    ],
  });

  assert.ok(chunks.length >= 4);
  assert.deepEqual(
    chunks.map((c) => c.chunkIndex),
    chunks.map((_, idx) => idx),
  );

  const page1Chunks = chunks.filter((c) => c.pageNumber === 1);
  assert.ok(page1Chunks.length >= 3);
  assert.ok(page1Chunks.every((c) => c.charLength <= 220));

  const page2Chunks = chunks.filter((c) => c.pageNumber === 2);
  assert.equal(page2Chunks.length, 0);

  const page3Chunks = chunks.filter((c) => c.pageNumber === 3);
  assert.equal(page3Chunks.length, 1);
  assert.equal(page3Chunks[0].content, p2Content);
});
