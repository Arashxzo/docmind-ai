import { redactSecretsFromText } from '@/lib/security/encryption';
import { resolveEffectiveEmbeddingConfig } from './configResolver';
import {
  type EmbeddingProviderRegistry,
  getEmbeddingProviderRegistry,
} from './registry';
import {
  type ChunkForEmbedding,
  type DocumentEmbeddingJobStatus,
  type EmbeddingPipelineRepository,
  listReadyDocumentIdsForWorkspace,
  PostgresEmbeddingPipelineRepository,
  requestEmbeddingJobCancelForUser,
} from './repository';
import {
  type EmbeddingAdapterRuntimeOptions,
  type EmbeddingProviderConfig,
  EmbeddingProviderError,
} from './types';

const MAX_BATCH_CONCURRENCY = 2;

const globalPipelineState = globalThis as unknown as {
  __docmindActiveEmbeddingJobs?: Map<string, AbortController>;
};

function getActiveJobMap(): Map<string, AbortController> {
  if (!globalPipelineState.__docmindActiveEmbeddingJobs) {
    globalPipelineState.__docmindActiveEmbeddingJobs = new Map();
  }
  return globalPipelineState.__docmindActiveEmbeddingJobs;
}

export function getActiveEmbeddingJobKeys(): Set<string> {
  return new Set(getActiveJobMap().keys());
}

export function abortInMemoryEmbeddingJob(documentId: string, configFingerprint?: string): void {
  const active = getActiveJobMap();
  for (const [key, controller] of active.entries()) {
    if (
      key.startsWith(`${documentId}::`) &&
      (!configFingerprint || key === `${documentId}::${configFingerprint}`)
    ) {
      controller.abort();
    }
  }
}

export function partitionEmbeddingBatches<T>(items: T[], batchSize: number): T[][] {
  const safeSize = Math.max(1, Math.trunc(batchSize));
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += safeSize) {
    batches.push(items.slice(i, i + safeSize));
  }
  return batches;
}

function isFatalProviderError(err: unknown): boolean {
  if (!(err instanceof EmbeddingProviderError)) return false;
  return (
    err.code === 'EMBEDDING_NOT_CONFIGURED' ||
    err.code === 'INVALID_CONFIG' ||
    err.code === 'MISSING_API_KEY' ||
    err.code === 'INVALID_CREDENTIALS' ||
    err.code === 'MODEL_UNAVAILABLE' ||
    err.code === 'DIMENSION_MISMATCH'
  );
}

export interface EmbedDocumentResult {
  documentId: string;
  configFingerprint: string;
  providerId: string;
  model: string;
  dimensions: number;
  totalChunks: number;
  alreadyReadyChunks: number;
  newlyEmbeddedChunks: number;
  failedChunks: number;
  status: DocumentEmbeddingJobStatus;
  lastError: string | null;
}

export async function runDocumentEmbeddingPipeline(params: {
  userId: string;
  workspaceId: string;
  documentId: string;
  config: EmbeddingProviderConfig;
  configFingerprint: string;
  repo?: EmbeddingPipelineRepository;
  registry?: Pick<EmbeddingProviderRegistry, 'get'>;
  runtimeOptions?: EmbeddingAdapterRuntimeOptions;
  activeJobMap?: Map<string, AbortController>;
}): Promise<EmbedDocumentResult> {
  const repo = params.repo ?? new PostgresEmbeddingPipelineRepository();
  const registry = params.registry ?? getEmbeddingProviderRegistry();
  const activeMap = params.activeJobMap ?? getActiveJobMap();
  const jobKey = `${params.documentId}::${params.configFingerprint}`;

  if (activeMap.has(jobKey)) {
    return {
      documentId: params.documentId,
      configFingerprint: params.configFingerprint,
      providerId: params.config.providerId,
      model: params.config.model,
      dimensions: params.config.dimensions,
      totalChunks: 0,
      alreadyReadyChunks: 0,
      newlyEmbeddedChunks: 0,
      failedChunks: 0,
      status: 'processing',
      lastError: null,
    };
  }

  const controller = new AbortController();
  activeMap.set(jobKey, controller);

  const combinedSignal = params.runtimeOptions?.signal
    ? AbortSignal.any([params.runtimeOptions.signal, controller.signal])
    : controller.signal;

  const adapter = registry.get(params.config.providerId);
  adapter.validateConfig(params.config, {
    allowPrivateUrlsForTest: params.runtimeOptions?.allowPrivateUrlsForTest,
  });

  try {
    const plan = await repo.getDocumentAndPendingChunks({
      userId: params.userId,
      documentId: params.documentId,
      configFingerprint: params.configFingerprint,
    });

    if (!plan) {
      throw new EmbeddingProviderError({
        code: 'INVALID_CONFIG',
        providerId: params.config.providerId,
        message: 'Document not found for embedding pipeline.',
      });
    }

    if (plan.document.status !== 'ready') {
      throw new EmbeddingProviderError({
        code: 'INVALID_CONFIG',
        providerId: params.config.providerId,
        message: `Document "${plan.document.title}" must finish PDF text extraction before generating embeddings.`,
      });
    }

    const collectionId = await repo.ensureCollection({
      userId: params.userId,
      workspaceId: plan.document.workspaceId,
      config: params.config,
      configFingerprint: params.configFingerprint,
    });

    if (plan.totalChunks === 0 || plan.pendingChunks.length === 0) {
      const now = new Date();
      await repo.upsertJobState({
        documentId: params.documentId,
        workspaceId: plan.document.workspaceId,
        userId: params.userId,
        collectionId,
        config: params.config,
        configFingerprint: params.configFingerprint,
        status: 'ready',
        totalChunks: plan.totalChunks,
        embeddedChunks: plan.alreadyReadyCount,
        failedChunks: 0,
        lastError: null,
        cancelRequested: false,
        startedAt: now,
        completedAt: now,
      });

      return {
        documentId: params.documentId,
        configFingerprint: params.configFingerprint,
        providerId: params.config.providerId,
        model: params.config.model,
        dimensions: params.config.dimensions,
        totalChunks: plan.totalChunks,
        alreadyReadyChunks: plan.alreadyReadyCount,
        newlyEmbeddedChunks: 0,
        failedChunks: 0,
        status: 'ready',
        lastError: null,
      };
    }

    const startedAt = new Date();
    let embeddedTotal = plan.alreadyReadyCount;
    let newlyEmbedded = 0;
    let failedCount = 0;
    let lastError: string | null = null;
    let cancelled = false;
    let fatalAbort = false;

    await repo.upsertJobState({
      documentId: params.documentId,
      workspaceId: plan.document.workspaceId,
      userId: params.userId,
      collectionId,
      config: params.config,
      configFingerprint: params.configFingerprint,
      status: 'processing',
      totalChunks: plan.totalChunks,
      embeddedChunks: embeddedTotal,
      failedChunks: 0,
      lastError: null,
      cancelRequested: false,
      startedAt,
      completedAt: null,
    });

    const batches = partitionEmbeddingBatches(plan.pendingChunks, params.config.batchSize);
    let nextBatchIndex = 0;

    const knownSecrets = [
      params.config.apiKey ?? '',
      ...Object.values(params.config.customHeaders ?? {}),
    ];

    const processNextBatches = async () => {
      while (nextBatchIndex < batches.length) {
        if (combinedSignal.aborted || fatalAbort) {
          if (combinedSignal.aborted) cancelled = true;
          return;
        }

        const dbCancel = await repo.isJobCancelRequested({
          documentId: params.documentId,
          configFingerprint: params.configFingerprint,
        });
        if (dbCancel) {
          cancelled = true;
          controller.abort();
          return;
        }

        const currentIndex = nextBatchIndex;
        nextBatchIndex += 1;
        const batch: ChunkForEmbedding[] = batches[currentIndex];
        if (!batch || batch.length === 0) continue;

        try {
          const result = await adapter.embedBatch(
            batch.map((c) => c.content),
            params.config,
            {
              ...params.runtimeOptions,
              signal: combinedSignal,
            },
          );

          if (result.vectors.length !== batch.length) {
            throw new EmbeddingProviderError({
              code: 'INVALID_RESPONSE',
              providerId: params.config.providerId,
              message: `Expected ${batch.length} vectors for batch, received ${result.vectors.length}.`,
            });
          }

          await repo.upsertChunkEmbeddings({
            collectionId,
            config: params.config,
            configFingerprint: params.configFingerprint,
            items: batch.map((chunk, idx) => ({
              chunk,
              vector: result.vectors[idx],
            })),
          });

          embeddedTotal += batch.length;
          newlyEmbedded += batch.length;

          await repo.upsertJobState({
            documentId: params.documentId,
            workspaceId: plan.document.workspaceId,
            userId: params.userId,
            collectionId,
            config: params.config,
            configFingerprint: params.configFingerprint,
            status: 'processing',
            totalChunks: plan.totalChunks,
            embeddedChunks: embeddedTotal,
            failedChunks: failedCount,
            lastError,
            startedAt,
            completedAt: null,
          });
        } catch (err) {
          if (combinedSignal.aborted) {
            cancelled = true;
            return;
          }

          const safeMsg = redactSecretsFromText(
            err instanceof Error ? err.message : 'Batch embedding failed.',
            knownSecrets,
          );
          lastError = safeMsg;
          failedCount += batch.length;

          await repo.markChunkEmbeddingsFailed({
            collectionId,
            config: params.config,
            configFingerprint: params.configFingerprint,
            chunks: batch,
            errorMessage: safeMsg,
          });

          if (isFatalProviderError(err)) {
            fatalAbort = true;
          }

          await repo.upsertJobState({
            documentId: params.documentId,
            workspaceId: plan.document.workspaceId,
            userId: params.userId,
            collectionId,
            config: params.config,
            configFingerprint: params.configFingerprint,
            status: 'processing',
            totalChunks: plan.totalChunks,
            embeddedChunks: embeddedTotal,
            failedChunks: failedCount,
            lastError,
            startedAt,
            completedAt: null,
          });
        }
      }
    };

    const workerCount = Math.min(MAX_BATCH_CONCURRENCY, Math.max(1, batches.length));
    await Promise.all(Array.from({ length: workerCount }, () => processNextBatches()));

    let finalStatus: DocumentEmbeddingJobStatus = 'ready';
    if (cancelled) {
      finalStatus = 'cancelled';
    } else if (failedCount > 0) {
      finalStatus = embeddedTotal > 0 ? 'partial' : 'failed';
    }

    await repo.upsertJobState({
      documentId: params.documentId,
      workspaceId: plan.document.workspaceId,
      userId: params.userId,
      collectionId,
      config: params.config,
      configFingerprint: params.configFingerprint,
      status: finalStatus,
      totalChunks: plan.totalChunks,
      embeddedChunks: embeddedTotal,
      failedChunks: failedCount,
      lastError,
      startedAt,
      completedAt: new Date(),
    });

    return {
      documentId: params.documentId,
      configFingerprint: params.configFingerprint,
      providerId: params.config.providerId,
      model: params.config.model,
      dimensions: params.config.dimensions,
      totalChunks: plan.totalChunks,
      alreadyReadyChunks: plan.alreadyReadyCount,
      newlyEmbeddedChunks: newlyEmbedded,
      failedChunks: failedCount,
      status: finalStatus,
      lastError,
    };
  } finally {
    activeMap.delete(jobKey);
  }
}

export async function embedDocumentForUser(params: {
  userId: string;
  workspaceId: string;
  documentId: string;
}): Promise<EmbedDocumentResult> {
  const resolved = await resolveEffectiveEmbeddingConfig(params.userId, params.workspaceId);
  return runDocumentEmbeddingPipeline({
    userId: params.userId,
    workspaceId: params.workspaceId,
    documentId: params.documentId,
    config: resolved.config,
    configFingerprint: resolved.fingerprint,
  });
}

/**
 * Non-blocking auto-trigger invoked after PDF ingestion completes.
 * Silently no-ops if no online embedding provider is configured so document uploads remain unaffected.
 */
export function enqueueDocumentEmbedding(params: {
  userId: string;
  workspaceId: string;
  documentId: string;
}): void {
  void (async () => {
    try {
      const resolved = await resolveEffectiveEmbeddingConfig(params.userId, params.workspaceId);
      await runDocumentEmbeddingPipeline({
        userId: params.userId,
        workspaceId: params.workspaceId,
        documentId: params.documentId,
        config: resolved.config,
        configFingerprint: resolved.fingerprint,
      });
    } catch (err) {
      if (err instanceof EmbeddingProviderError && err.code === 'EMBEDDING_NOT_CONFIGURED') {
        return;
      }
      console.warn(
        '[DocMind Embeddings] Background indexing warning:',
        redactSecretsFromText(err instanceof Error ? err.message : 'Unknown error'),
      );
    }
  })();
}

export async function cancelDocumentEmbeddingForUser(params: {
  userId: string;
  documentId: string;
}): Promise<boolean> {
  abortInMemoryEmbeddingJob(params.documentId);
  return requestEmbeddingJobCancelForUser({
    userId: params.userId,
    documentId: params.documentId,
  });
}

export async function triggerWorkspaceReembedding(params: {
  userId: string;
  workspaceId: string;
  documentIds?: string[];
}): Promise<{ queuedDocumentIds: string[]; configFingerprint: string; providerId: string; model: string }> {
  const resolved = await resolveEffectiveEmbeddingConfig(params.userId, params.workspaceId);
  const allReadyIds = await listReadyDocumentIdsForWorkspace(params.userId, params.workspaceId);

  const requestedSet = params.documentIds?.length ? new Set(params.documentIds) : null;
  const targetIds = requestedSet
    ? allReadyIds.filter((id) => requestedSet.has(id))
    : allReadyIds;

  if (targetIds.length > 0) {
    void (async () => {
      for (const docId of targetIds) {
        try {
          await runDocumentEmbeddingPipeline({
            userId: params.userId,
            workspaceId: params.workspaceId,
            documentId: docId,
            config: resolved.config,
            configFingerprint: resolved.fingerprint,
          });
        } catch (err) {
          console.warn(
            `[DocMind Re-embed] Failed document ${docId}:`,
            redactSecretsFromText(err instanceof Error ? err.message : 'Unknown error'),
          );
        }
      }
    })();
  }

  return {
    queuedDocumentIds: targetIds,
    configFingerprint: resolved.fingerprint,
    providerId: resolved.config.providerId,
    model: resolved.config.model,
  };
}
