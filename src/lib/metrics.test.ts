import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSuggestedQuestions,
  computeWorkspaceMetrics,
  validatePdfFile,
} from './metrics';
import { SEED_CONVERSATIONS, SEED_DOCUMENTS } from '../data/seed';

test('computeWorkspaceMetrics accurately aggregates document and conversation stats', () => {
  const stats = computeWorkspaceMetrics(SEED_DOCUMENTS, SEED_CONVERSATIONS);
  assert.equal(stats.totalDocuments, 4);
  assert.equal(stats.readyDocuments, 3);
  assert.equal(stats.processingDocuments, 1);
  assert.equal(stats.failedDocuments, 0);
  assert.equal(stats.totalPages, 18 + 24 + 32 + 14);
  assert.equal(stats.totalConversations, 2);
  assert.equal(stats.totalMessages, 4);
});

test('computeWorkspaceMetrics returns zeroes for empty library', () => {
  const stats = computeWorkspaceMetrics([], []);
  assert.equal(stats.totalDocuments, 0);
  assert.equal(stats.readyDocuments, 0);
  assert.equal(stats.totalPages, 0);
  assert.equal(stats.totalStorageBytes, 0);
  assert.equal(stats.totalConversations, 0);
});

test('validatePdfFile enforces .pdf extension and non-empty file size', () => {
  assert.equal(validatePdfFile({ name: 'report.pdf', type: 'application/pdf', size: 1024 }).valid, true);
  assert.equal(validatePdfFile({ name: 'notes.txt', type: 'text/plain', size: 512 }).valid, false);
  assert.equal(validatePdfFile({ name: 'empty.pdf', type: 'application/pdf', size: 0 }).valid, false);
});

test('buildSuggestedQuestions adapts to zero, one, or multiple selected documents', () => {
  assert.equal(buildSuggestedQuestions([]).length, 3);
  const single = buildSuggestedQuestions([SEED_DOCUMENTS[0]]);
  assert.ok(single[0].includes(SEED_DOCUMENTS[0].title));
  const multi = buildSuggestedQuestions([SEED_DOCUMENTS[0], SEED_DOCUMENTS[1]]);
  assert.ok(multi[0].includes(SEED_DOCUMENTS[0].title));
  assert.ok(multi[0].includes(SEED_DOCUMENTS[1].title));
});
