import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractDocumentCategories,
  filterAndSortDocuments,
  filterConversations,
} from './filters';
import { SEED_CONVERSATIONS, SEED_DOCUMENTS } from '../data/seed';

test('filterAndSortDocuments filters by search text and status', () => {
  const results = filterAndSortDocuments(SEED_DOCUMENTS, {
    search: 'meridian',
    status: 'ready',
    category: 'all',
    sortField: 'uploadedAt',
    sortDirection: 'desc',
  });
  assert.equal(results.length, 1);
  assert.equal(results[0].id, 'doc_msa_meridian');

  const processingResults = filterAndSortDocuments(SEED_DOCUMENTS, {
    search: '',
    status: 'processing',
    category: 'all',
    sortField: 'uploadedAt',
    sortDirection: 'desc',
  });
  assert.equal(processingResults.length, 1);
  assert.equal(processingResults[0].id, 'doc_eu_ai_compliance');
});

test('filterAndSortDocuments sorts by pageCount ascending', () => {
  const results = filterAndSortDocuments(SEED_DOCUMENTS, {
    search: '',
    status: 'all',
    category: 'all',
    sortField: 'pageCount',
    sortDirection: 'asc',
  });
  assert.deepEqual(
    results.map((d) => d.pageCount),
    [14, 18, 24, 32],
  );
});

test('extractDocumentCategories returns sorted unique categories', () => {
  const categories = extractDocumentCategories(SEED_DOCUMENTS);
  assert.deepEqual(categories, ['Financial', 'Legal', 'Operations', 'Technical']);
});

test('filterConversations matches message content and orders newest first', () => {
  const matches = filterConversations(SEED_CONVERSATIONS, 'pgvector');
  assert.equal(matches.length, 1);
  assert.equal(matches[0].id, 'conv_q3_margin_rag');
});
