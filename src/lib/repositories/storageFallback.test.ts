import assert from 'node:assert/strict';
import test from 'node:test';
import { getBackendReadiness } from '@/lib/config/env';
import { IndexedDbDocumentRepository } from './indexedDbRepository';
import { filterOwnedDocumentIds } from './postgresRepository';

test('IndexedDbDocumentRepository reports unavailable gracefully outside browser environments', async () => {
  const repo = new IndexedDbDocumentRepository();
  assert.equal(repo.isAvailable(), false);
  await assert.rejects(() => repo.listDocuments());
});

test('Backend readiness cleanly triggers local fallback mode when database/auth/S3 env vars are absent', () => {
  const readiness = getBackendReadiness({});
  assert.equal(readiness.backendConfigured, false);
  assert.equal(readiness.databaseConfigured, false);
  assert.equal(readiness.s3Configured, false);
});

test('filterOwnedDocumentIds short-circuits empty arrays without touching database', async () => {
  const owned = await filterOwnedDocumentIds('usr_1', []);
  assert.deepEqual(owned, []);
});
