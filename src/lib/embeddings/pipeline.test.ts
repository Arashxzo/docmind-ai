import assert from 'node:assert/strict';
import test from 'node:test';
import { computeContentSha256, computeEmbeddingFingerprint } from './fingerprint';
import { partitionEmbeddingBatches, runDocumentEmbeddingPipeline } from './pipeline';
import { EmbeddingProviderRegistry } from './registry';
import type {
  ChunkForEmbedding,
  DocumentEmbeddingJobStatus,
  DocumentEmbeddingPlan,
  EmbeddingPipelineRepository,
} from './repository';
import {
  type EmbeddingProviderAdapter,
  type EmbeddingProviderConfig,
  EmbeddingProviderError,
} from './types';

function createInMemoryPipelineRepo(chunks: Array<{ id: string; content: string; pageNumber: number }>): {
  repo: EmbeddingPipelineRepository;
  storedVectors: Map<string, { configFingerprint: string; status: 'ready' | 'failed'; vector: number[] | null; contentHash: string }>;
  jobs: Map<string, { status: DocumentEmbeddingJobStatus; embeddedChunks: number; failedChunks: number; cancelRequested: boolean }>;
} {
  const storedVectors = new Map<
    string,
    { configFingerprint: string; status: 'ready' | 'failed'; vector: number[] | null; contentHash: string }
  >();
  const jobs = new Map<
    string,
    { status: DocumentEmbeddingJobStatus; embeddedChunks: number; failedChunks: number; cancelRequested: boolean }
  >();

  const repo: EmbeddingPipelineRepository = {
    async getDocumentAndPendingChunks({ userId, documentId, configFingerprint }) {
      let alreadyReadyCount = 0;
      const pendingChunks: ChunkForEmbedding[] = [];

      chunks.forEach((c, idx) => {
        const key = `${c.id}::${configFingerprint}`;
        const hash = computeContentSha256(c.content);
        const existing = storedVectors.get(key);
        if (existing && existing.status === 'ready' && existing.contentHash === hash) {
          alreadyReadyCount += 1;
        } else {
          pendingChunks.push({
            id: c.id,
            documentId,
            workspaceId: 'ws_1',
            ownerUserId: userId,
            pageNumber: c.pageNumber,
            chunkIndex: idx,
            content: c.content,
            contentHash: hash,
            previousRetryCount: 0,
          });
        }
      });

      const plan: DocumentEmbeddingPlan = {
        document: {
          id: documentId,
          title: 'Test Document',
          workspaceId: 'ws_1',
          ownerUserId: userId,
          status: 'ready',
        },
        totalChunks: chunks.length,
        alreadyReadyCount,
        pendingChunks,
      };
      return plan;
    },
    async ensureCollection({ workspaceId, configFingerprint }) {
      return `col_${workspaceId}_${configFingerprint}`;
    },
    async upsertChunkEmbeddings({ configFingerprint, items }) {
      for (const item of items) {
        storedVectors.set(`${item.chunk.id}::${configFingerprint}`, {
          configFingerprint,
          status: 'ready',
          vector: item.vector,
          contentHash: item.chunk.contentHash,
        });
      }
    },
    async markChunkEmbeddingsFailed({ configFingerprint, chunks: failed }) {
      for (const chunk of failed) {
        storedVectors.set(`${chunk.id}::${configFingerprint}`, {
          configFingerprint,
          status: 'failed',
          vector: null,
          contentHash: chunk.contentHash,
        });
      }
    },
    async upsertJobState(params) {
      const existing = jobs.get(`${params.documentId}::${params.configFingerprint}`);
      jobs.set(`${params.documentId}::${params.configFingerprint}`, {
        status: params.status,
        embeddedChunks: params.embeddedChunks,
        failedChunks: params.failedChunks,
        cancelRequested: params.cancelRequested ?? existing?.cancelRequested ?? false,
      });
    },
    async isJobCancelRequested({ documentId, configFingerprint }) {
      return jobs.get(`${documentId}::${configFingerprint}`)?.cancelRequested ?? false;
    },
  };

  return { repo, storedVectors, jobs };
}

function makeFakeAdapter(handler: (texts: string[]) => Promise<number[][]>): EmbeddingProviderAdapter {
  return {
    descriptor: {
      id: 'mock-cloud',
      name: 'Mock Cloud',
      description: 'Mock',
      defaultEndpointPath: '/embeddings',
      requiresApiKey: true,
    },
    validateConfig() {},
    async embedSingle(text) {
      const [v] = await handler([text]);
      return v;
    },
    async embedBatch(texts, config) {
      const vectors = await handler(texts);
      return {
        vectors,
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
        actualDimensions: config.dimensions,
        latencyMs: 1,
        message: 'OK',
        checkedAt: new Date().toISOString(),
      };
    },
  };
}

const BASE_CONFIG: EmbeddingProviderConfig = {
  providerId: 'mock-cloud',
  displayName: 'Mock Cloud',
  baseUrl: 'https://api.mock-cloud.example',
  endpointPath: '/embeddings',
  apiKey: 'sk-mock-secret',
  model: 'embed-v1',
  dimensions: 2,
  timeoutMs: 5000,
  batchSize: 2,
  normalizationStrategy: 'none',
  embeddingVersion: 'v1',
};

test('partitionEmbeddingBatches splits arrays safely', () => {
  assert.deepEqual(partitionEmbeddingBatches([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
});

test('runDocumentEmbeddingPipeline embeds batches, deduplicates unchanged chunks, and preserves old model embeddings on model change', async () => {
  const { repo, storedVectors } = createInMemoryPipelineRepo([
    { id: 'c1', content: 'Clause one', pageNumber: 1 },
    { id: 'c2', content: 'Clause two', pageNumber: 1 },
    { id: 'c3', content: 'Clause three', pageNumber: 2 },
  ]);

  let embedCallTexts: string[][] = [];
  const registry = new EmbeddingProviderRegistry([
    makeFakeAdapter(async (texts) => {
      embedCallTexts.push(texts);
      return texts.map(() => [0.5, 0.5]);
    }),
  ]);

  const fpModelA = computeEmbeddingFingerprint(BASE_CONFIG);
  const firstRun = await runDocumentEmbeddingPipeline({
    userId: 'u1',
    workspaceId: 'ws_1',
    documentId: 'doc_1',
    config: BASE_CONFIG,
    configFingerprint: fpModelA,
    repo,
    registry,
  });

  assert.equal(firstRun.status, 'ready');
  assert.equal(firstRun.newlyEmbeddedChunks, 3);
  assert.equal(embedCallTexts.length, 2); // batchSize 2 -> [2, 1]

  // Second run with same model/fingerprint should deduplicate all 3 chunks and make 0 API calls
  embedCallTexts = [];
  const secondRun = await runDocumentEmbeddingPipeline({
    userId: 'u1',
    workspaceId: 'ws_1',
    documentId: 'doc_1',
    config: BASE_CONFIG,
    configFingerprint: fpModelA,
    repo,
    registry,
  });
  assert.equal(secondRun.status, 'ready');
  assert.equal(secondRun.alreadyReadyChunks, 3);
  assert.equal(secondRun.newlyEmbeddedChunks, 0);
  assert.equal(embedCallTexts.length, 0);

  // Model change generates new fingerprint and preserves old model vectors
  const configB = { ...BASE_CONFIG, model: 'embed-v2', dimensions: 3 };
  const fpModelB = computeEmbeddingFingerprint(configB);
  const thirdRun = await runDocumentEmbeddingPipeline({
    userId: 'u1',
    workspaceId: 'ws_1',
    documentId: 'doc_1',
    config: configB,
    configFingerprint: fpModelB,
    repo,
    registry,
  });
  assert.equal(thirdRun.status, 'ready');
  assert.equal(thirdRun.newlyEmbeddedChunks, 3);
  assert.equal(storedVectors.size, 6); // 3 from model A + 3 from model B
});

test('runDocumentEmbeddingPipeline persists partial batch failures and resumes only failed chunks on retry', async () => {
  const { repo, jobs } = createInMemoryPipelineRepo([
    { id: 'c1', content: 'Alpha', pageNumber: 1 },
    { id: 'c2', content: 'Beta', pageNumber: 1 },
    { id: 'c3', content: 'Gamma', pageNumber: 2 },
  ]);

  let failSecondBatch = true;
  const registry = new EmbeddingProviderRegistry([
    makeFakeAdapter(async (texts) => {
      if (failSecondBatch && texts.includes('Gamma')) {
        throw new EmbeddingProviderError({
          code: 'PROVIDER_ERROR',
          providerId: 'mock-cloud',
          retryable: true,
          message: 'Transient gateway hiccup',
        });
      }
      return texts.map(() => [1, 0]);
    }),
  ]);

  const fp = computeEmbeddingFingerprint(BASE_CONFIG);
  const partialRun = await runDocumentEmbeddingPipeline({
    userId: 'u1',
    workspaceId: 'ws_1',
    documentId: 'doc_1',
    config: BASE_CONFIG,
    configFingerprint: fp,
    repo,
    registry,
  });

  assert.equal(partialRun.status, 'partial');
  assert.equal(partialRun.newlyEmbeddedChunks, 2);
  assert.equal(partialRun.failedChunks, 1);
  assert.equal(jobs.get(`doc_1::${fp}`)?.status, 'partial');

  // Retry after recovery: only Gamma should be embedded
  failSecondBatch = false;
  const resumedRun = await runDocumentEmbeddingPipeline({
    userId: 'u1',
    workspaceId: 'ws_1',
    documentId: 'doc_1',
    config: BASE_CONFIG,
    configFingerprint: fp,
    repo,
    registry,
  });

  assert.equal(resumedRun.status, 'ready');
  assert.equal(resumedRun.alreadyReadyChunks, 2);
  assert.equal(resumedRun.newlyEmbeddedChunks, 1);
  assert.equal(resumedRun.failedChunks, 0);
});

test('runDocumentEmbeddingPipeline respects job cancellation before finishing remaining batches', async () => {
  const { repo, jobs } = createInMemoryPipelineRepo([
    { id: 'c1', content: 'One', pageNumber: 1 },
    { id: 'c2', content: 'Two', pageNumber: 1 },
    { id: 'c3', content: 'Three', pageNumber: 2 },
    { id: 'c4', content: 'Four', pageNumber: 2 },
  ]);

  const fp = computeEmbeddingFingerprint(BASE_CONFIG);
  const singleChunkConfig = { ...BASE_CONFIG, batchSize: 1 };
  const fpSingle = computeEmbeddingFingerprint(singleChunkConfig);
  assert.equal(fp, fpSingle);

  const registry = new EmbeddingProviderRegistry([
    makeFakeAdapter(async (texts) => {
      // Request cancellation right after first batch begins
      const job = jobs.get(`doc_1::${fpSingle}`);
      if (job) job.cancelRequested = true;
      return texts.map(() => [0.2, 0.8]);
    }),
  ]);

  const result = await runDocumentEmbeddingPipeline({
    userId: 'u1',
    workspaceId: 'ws_1',
    documentId: 'doc_1',
    config: singleChunkConfig,
    configFingerprint: fpSingle,
    repo,
    registry,
  });

  assert.equal(result.status, 'cancelled');
  assert.ok(result.newlyEmbeddedChunks < 4);
});
