import assert from 'node:assert/strict';
import test from 'node:test';
import { computeEmbeddingFingerprint } from '@/lib/embeddings/fingerprint';
import { EmbeddingProviderRegistry } from '@/lib/embeddings/registry';
import {
  type EmbeddingProviderAdapter,
  type EmbeddingProviderConfig,
  EmbeddingProviderError,
} from '@/lib/embeddings/types';
import {
  buildSemanticSearchSql,
  distanceToCosineSimilarity,
  formatPgVectorLiteral,
  getPgVectorColumnExpression,
  semanticSearchDocuments,
} from './search';

const TEST_CONFIG: EmbeddingProviderConfig = {
  providerId: 'mock-cloud',
  displayName: 'Mock Cloud',
  baseUrl: 'https://api.mock-cloud.example',
  endpointPath: '/embeddings',
  apiKey: 'sk-test-key',
  model: 'embed-v1',
  dimensions: 1536,
  timeoutMs: 5000,
  batchSize: 16,
  normalizationStrategy: 'none',
  embeddingVersion: 'v1',
};

function makeRegistry(vector: number[]): EmbeddingProviderRegistry {
  const adapter: EmbeddingProviderAdapter = {
    descriptor: {
      id: 'mock-cloud',
      name: 'Mock',
      description: 'Mock',
      defaultEndpointPath: '/embeddings',
      requiresApiKey: true,
    },
    validateConfig() {},
    async embedSingle() {
      return vector;
    },
    async embedBatch(texts, config) {
      return {
        vectors: texts.map(() => vector),
        dimensions: config.dimensions,
        model: config.model,
        providerId: config.providerId,
      };
    },
    async checkHealth(config) {
      return {
        ok: true,
        status: 'healthy',
        providerId: config.providerId,
        model: config.model,
        expectedDimensions: config.dimensions,
        actualDimensions: vector.length,
        latencyMs: 1,
        message: 'OK',
        checkedAt: new Date().toISOString(),
      };
    },
  };
  return new EmbeddingProviderRegistry([adapter]);
}

test('getPgVectorColumnExpression selects vector(N) for standard HNSW dims, halfvec(3072) for 3072d, and unparameterized vector for custom dims', () => {
  assert.deepEqual(getPgVectorColumnExpression(1536), {
    columnExpr: '(e.embedding::vector(1536))',
    paramCast: 'vector(1536)',
  });
  assert.deepEqual(getPgVectorColumnExpression(3072), {
    columnExpr: '(e.embedding::halfvec(3072))',
    paramCast: 'halfvec(3072)',
  });
  assert.deepEqual(getPgVectorColumnExpression(2048), {
    columnExpr: '(e.embedding::vector)',
    paramCast: 'vector',
  });
});

test('buildSemanticSearchSql isolates by owner_user_id, workspace_id, config_fingerprint, dimensions, and documentIds', () => {
  const fp = computeEmbeddingFingerprint(TEST_CONFIG);
  const { text, values } = buildSemanticSearchSql({
    userId: 'user_abc',
    workspaceId: 'ws_abc',
    configFingerprint: fp,
    dimensions: 3072,
    queryVector: [0.1, 0.2, 0.3],
    topK: 100, // should clamp to 50
    minSimilarity: 0.75,
    documentIds: ['doc_1', 'doc_2'],
  });

  assert.ok(text.includes('e.owner_user_id = $2'));
  assert.ok(text.includes('e.workspace_id = $3'));
  assert.ok(text.includes('e.config_fingerprint = $4'));
  assert.ok(text.includes('e.dimensions = $5'));
  assert.ok(text.includes('e.embedding::halfvec(3072)'));
  assert.ok(text.includes('e.document_id = ANY($6::text[])'));
  assert.equal(values[0], formatPgVectorLiteral([0.1, 0.2, 0.3]));
  assert.equal(values[1], 'user_abc');
  assert.equal(values[2], 'ws_abc');
  assert.equal(values[3], fp);
  assert.equal(values[4], 3072);
  assert.deepEqual(values[5], ['doc_1', 'doc_2']);
  assert.equal(values[values.length - 1], 50);

  assert.equal(distanceToCosineSimilarity(0.15), 0.85);
});

test('semanticSearchDocuments returns ranked matches, enforces workspace & document ownership, and blocks incompatible stored vectors', async () => {
  const cfg = { ...TEST_CONFIG, dimensions: 3 };
  const fp = computeEmbeddingFingerprint(cfg);
  let capturedSqlValues: unknown[] = [];

  const result = await semanticSearchDocuments(
    {
      userId: 'user_1',
      workspaceId: 'ws_1',
      query: 'indemnification clause',
      topK: 5,
      documentIds: ['doc_owned', 'doc_other_user'],
    },
    {},
    {
      resolveConfig: async () => ({
        config: cfg,
        fingerprint: fp,
        scope: 'personal',
      }),
      verifyWorkspaceOwnership: async (uid, wid) => uid === 'user_1' && wid === 'ws_1',
      filterOwnedDocumentIds: async (_uid, ids) => ids.filter((id) => id === 'doc_owned'),
      executeQuery: async (_sql, values) => {
        capturedSqlValues = values;
        return [
          {
            chunkId: 'chunk_1',
            documentId: 'doc_owned',
            documentTitle: 'MSA Contract',
            fileName: 'msa.pdf',
            pageNumber: 4,
            chunkIndex: 7,
            content: 'Supplier shall indemnify Customer against third-party IP claims.',
            providerId: 'mock-cloud',
            model: 'embed-v1',
            dimensions: 3,
            configFingerprint: fp,
            distance: 0.12,
          },
        ];
      },
      registry: makeRegistry([0.5, 0.5, 0.7]),
    },
  );

  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].documentId, 'doc_owned');
  assert.equal(result.matches[0].pageNumber, 4);
  assert.equal(result.matches[0].similarity, 0.88);
  assert.deepEqual(capturedSqlValues[5], ['doc_owned']);

  // Reject unauthorized workspace
  await assert.rejects(
    () =>
      semanticSearchDocuments(
        { userId: 'user_2', workspaceId: 'ws_1', query: 'secret' },
        {},
        {
          resolveConfig: async () => ({ config: cfg, fingerprint: fp, scope: 'personal' }),
          verifyWorkspaceOwnership: async () => false,
          filterOwnedDocumentIds: async () => [],
          executeQuery: async () => [],
          registry: makeRegistry([0.5, 0.5, 0.7]),
        },
      ),
    (err: unknown) => err instanceof EmbeddingProviderError && err.code === 'INVALID_CONFIG',
  );

  // Catch incompatible returned vector fingerprint
  await assert.rejects(
    () =>
      semanticSearchDocuments(
        { userId: 'user_1', workspaceId: 'ws_1', query: 'mismatch' },
        {},
        {
          resolveConfig: async () => ({ config: cfg, fingerprint: fp, scope: 'personal' }),
          verifyWorkspaceOwnership: async () => true,
          filterOwnedDocumentIds: async () => [],
          executeQuery: async () => [
            {
              chunkId: 'chunk_bad',
              documentId: 'doc_owned',
              documentTitle: 'MSA',
              fileName: 'msa.pdf',
              pageNumber: 1,
              chunkIndex: 0,
              content: 'text',
              providerId: 'mock-cloud',
              model: 'other-model',
              dimensions: 3,
              configFingerprint: 'emb_different_fp',
              distance: 0.2,
            },
          ],
          registry: makeRegistry([0.5, 0.5, 0.7]),
        },
      ),
    (err: unknown) => err instanceof EmbeddingProviderError && err.code === 'INVALID_CONFIG',
  );
});
