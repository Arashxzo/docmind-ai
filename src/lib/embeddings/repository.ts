import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import {
  documentChunkEmbeddings,
  documentChunks,
  documentEmbeddingJobs,
  documents,
  embeddingCollections,
} from '@/lib/db/schema';
import { computeContentSha256 } from './fingerprint';
import type { EmbeddingProviderConfig } from './types';

export type DocumentEmbeddingJobStatus =
  | 'idle'
  | 'queued'
  | 'processing'
  | 'partial'
  | 'ready'
  | 'failed'
  | 'cancelled';

export interface ChunkForEmbedding {
  id: string;
  documentId: string;
  workspaceId: string;
  ownerUserId: string;
  pageNumber: number;
  chunkIndex: number;
  content: string;
  contentHash: string;
  previousRetryCount: number;
}

export interface DocumentEmbeddingPlan {
  document: {
    id: string;
    title: string;
    workspaceId: string;
    ownerUserId: string;
    status: string;
  };
  totalChunks: number;
  alreadyReadyCount: number;
  pendingChunks: ChunkForEmbedding[];
}

export interface DocumentEmbeddingStatusSummary {
  documentId: string;
  documentTitle: string;
  documentStatus: string;
  totalChunks: number;
  readyChunks: number;
  failedChunks: number;
  coveragePercent: number;
  jobStatus: DocumentEmbeddingJobStatus;
  lastError: string | null;
  providerId: string | null;
  model: string | null;
  dimensions: number | null;
  configFingerprint: string | null;
  staleEmbeddingsCount: number;
  updatedAt: string | null;
}

export interface EmbeddingPipelineRepository {
  getDocumentAndPendingChunks(params: {
    userId: string;
    documentId: string;
    configFingerprint: string;
  }): Promise<DocumentEmbeddingPlan | null>;
  ensureCollection(params: {
    userId: string;
    workspaceId: string;
    config: EmbeddingProviderConfig;
    configFingerprint: string;
  }): Promise<string>;
  upsertChunkEmbeddings(params: {
    collectionId: string;
    config: EmbeddingProviderConfig;
    configFingerprint: string;
    items: Array<{
      chunk: ChunkForEmbedding;
      vector: number[];
    }>;
  }): Promise<void>;
  markChunkEmbeddingsFailed(params: {
    collectionId: string;
    config: EmbeddingProviderConfig;
    configFingerprint: string;
    chunks: ChunkForEmbedding[];
    errorMessage: string;
  }): Promise<void>;
  upsertJobState(params: {
    documentId: string;
    workspaceId: string;
    userId: string;
    collectionId: string;
    config: EmbeddingProviderConfig;
    configFingerprint: string;
    status: DocumentEmbeddingJobStatus;
    totalChunks: number;
    embeddedChunks: number;
    failedChunks: number;
    lastError?: string | null;
    retryCount?: number;
    cancelRequested?: boolean;
    startedAt?: Date | null;
    completedAt?: Date | null;
  }): Promise<void>;
  isJobCancelRequested(params: {
    documentId: string;
    configFingerprint: string;
  }): Promise<boolean>;
}

export class PostgresEmbeddingPipelineRepository implements EmbeddingPipelineRepository {
  async getDocumentAndPendingChunks(params: {
    userId: string;
    documentId: string;
    configFingerprint: string;
  }): Promise<DocumentEmbeddingPlan | null> {
    const db = getDb();
    const docRows = await db
      .select({
        id: documents.id,
        title: documents.title,
        workspaceId: documents.workspaceId,
        ownerUserId: documents.ownerUserId,
        status: documents.status,
      })
      .from(documents)
      .where(and(eq(documents.id, params.documentId), eq(documents.ownerUserId, params.userId)))
      .limit(1);

    if (docRows.length === 0) return null;
    const doc = docRows[0];

    const chunkRows = await db
      .select()
      .from(documentChunks)
      .where(
        and(
          eq(documentChunks.documentId, params.documentId),
          eq(documentChunks.ownerUserId, params.userId),
        ),
      )
      .orderBy(asc(documentChunks.chunkIndex));

    if (chunkRows.length === 0) {
      return {
        document: doc,
        totalChunks: 0,
        alreadyReadyCount: 0,
        pendingChunks: [],
      };
    }

    const existingEmbRows = await db
      .select({
        chunkId: documentChunkEmbeddings.chunkId,
        contentHash: documentChunkEmbeddings.contentHash,
        status: documentChunkEmbeddings.status,
        retryCount: documentChunkEmbeddings.retryCount,
      })
      .from(documentChunkEmbeddings)
      .where(
        and(
          eq(documentChunkEmbeddings.documentId, params.documentId),
          eq(documentChunkEmbeddings.ownerUserId, params.userId),
          eq(documentChunkEmbeddings.configFingerprint, params.configFingerprint),
        ),
      );

    const existingByChunkId = new Map(existingEmbRows.map((row) => [row.chunkId, row]));

    let alreadyReadyCount = 0;
    const pendingChunks: ChunkForEmbedding[] = [];

    for (const chunk of chunkRows) {
      const contentHash = computeContentSha256(chunk.content);
      const existing = existingByChunkId.get(chunk.id);
      if (existing && existing.status === 'ready' && existing.contentHash === contentHash) {
        alreadyReadyCount += 1;
        continue;
      }
      pendingChunks.push({
        id: chunk.id,
        documentId: chunk.documentId,
        workspaceId: chunk.workspaceId,
        ownerUserId: chunk.ownerUserId,
        pageNumber: chunk.pageNumber,
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        contentHash,
        previousRetryCount: existing?.retryCount ?? 0,
      });
    }

    return {
      document: doc,
      totalChunks: chunkRows.length,
      alreadyReadyCount,
      pendingChunks,
    };
  }

  async ensureCollection(params: {
    userId: string;
    workspaceId: string;
    config: EmbeddingProviderConfig;
    configFingerprint: string;
  }): Promise<string> {
    const db = getDb();
    const existing = await db
      .select({ id: embeddingCollections.id })
      .from(embeddingCollections)
      .where(
        and(
          eq(embeddingCollections.ownerUserId, params.userId),
          eq(embeddingCollections.workspaceId, params.workspaceId),
          eq(embeddingCollections.configFingerprint, params.configFingerprint),
        ),
      )
      .limit(1);

    if (existing.length > 0) {
      return existing[0].id;
    }

    const id = `embcol_${params.workspaceId}_${params.configFingerprint}`;
    const now = new Date();
    const [inserted] = await db
      .insert(embeddingCollections)
      .values({
        id,
        ownerUserId: params.userId,
        workspaceId: params.workspaceId,
        providerId: params.config.providerId,
        model: params.config.model,
        dimensions: params.config.dimensions,
        configFingerprint: params.configFingerprint,
        embeddingVersion: params.config.embeddingVersion,
        normalizationStrategy: params.config.normalizationStrategy,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          embeddingCollections.ownerUserId,
          embeddingCollections.workspaceId,
          embeddingCollections.configFingerprint,
        ],
        set: {
          updatedAt: now,
        },
      })
      .returning({ id: embeddingCollections.id });

    return inserted.id;
  }

  async upsertChunkEmbeddings(params: {
    collectionId: string;
    config: EmbeddingProviderConfig;
    configFingerprint: string;
    items: Array<{ chunk: ChunkForEmbedding; vector: number[] }>;
  }): Promise<void> {
    if (params.items.length === 0) return;
    const db = getDb();
    const now = new Date();

    await db.transaction(async (tx) => {
      for (const item of params.items) {
        const id = `emb_${item.chunk.id}_${params.configFingerprint}`;
        await tx
          .insert(documentChunkEmbeddings)
          .values({
            id,
            collectionId: params.collectionId,
            documentId: item.chunk.documentId,
            chunkId: item.chunk.id,
            workspaceId: item.chunk.workspaceId,
            ownerUserId: item.chunk.ownerUserId,
            providerId: params.config.providerId,
            model: params.config.model,
            dimensions: params.config.dimensions,
            configFingerprint: params.configFingerprint,
            embeddingVersion: params.config.embeddingVersion,
            contentHash: item.chunk.contentHash,
            embedding: item.vector,
            status: 'ready',
            errorMessage: null,
            retryCount: item.chunk.previousRetryCount,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [documentChunkEmbeddings.chunkId, documentChunkEmbeddings.configFingerprint],
            set: {
              collectionId: params.collectionId,
              providerId: params.config.providerId,
              model: params.config.model,
              dimensions: params.config.dimensions,
              embeddingVersion: params.config.embeddingVersion,
              contentHash: item.chunk.contentHash,
              embedding: item.vector,
              status: 'ready',
              errorMessage: null,
              updatedAt: now,
            },
          });
      }
    });
  }

  async markChunkEmbeddingsFailed(params: {
    collectionId: string;
    config: EmbeddingProviderConfig;
    configFingerprint: string;
    chunks: ChunkForEmbedding[];
    errorMessage: string;
  }): Promise<void> {
    if (params.chunks.length === 0) return;
    const db = getDb();
    const now = new Date();
    const truncatedError = params.errorMessage.slice(0, 500);

    await db.transaction(async (tx) => {
      for (const chunk of params.chunks) {
        const id = `emb_${chunk.id}_${params.configFingerprint}`;
        await tx
          .insert(documentChunkEmbeddings)
          .values({
            id,
            collectionId: params.collectionId,
            documentId: chunk.documentId,
            chunkId: chunk.id,
            workspaceId: chunk.workspaceId,
            ownerUserId: chunk.ownerUserId,
            providerId: params.config.providerId,
            model: params.config.model,
            dimensions: params.config.dimensions,
            configFingerprint: params.configFingerprint,
            embeddingVersion: params.config.embeddingVersion,
            contentHash: chunk.contentHash,
            embedding: null,
            status: 'failed',
            errorMessage: truncatedError,
            retryCount: chunk.previousRetryCount + 1,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [documentChunkEmbeddings.chunkId, documentChunkEmbeddings.configFingerprint],
            set: {
              status: 'failed',
              errorMessage: truncatedError,
              retryCount: chunk.previousRetryCount + 1,
              updatedAt: now,
            },
          });
      }
    });
  }

  async upsertJobState(params: {
    documentId: string;
    workspaceId: string;
    userId: string;
    collectionId: string;
    config: EmbeddingProviderConfig;
    configFingerprint: string;
    status: DocumentEmbeddingJobStatus;
    totalChunks: number;
    embeddedChunks: number;
    failedChunks: number;
    lastError?: string | null;
    retryCount?: number;
    cancelRequested?: boolean;
    startedAt?: Date | null;
    completedAt?: Date | null;
  }): Promise<void> {
    const db = getDb();
    const now = new Date();
    const id = `embjob_${params.documentId}_${params.configFingerprint}`;

    await db
      .insert(documentEmbeddingJobs)
      .values({
        id,
        documentId: params.documentId,
        workspaceId: params.workspaceId,
        ownerUserId: params.userId,
        collectionId: params.collectionId,
        configFingerprint: params.configFingerprint,
        providerId: params.config.providerId,
        model: params.config.model,
        dimensions: params.config.dimensions,
        status: params.status,
        totalChunks: params.totalChunks,
        embeddedChunks: params.embeddedChunks,
        failedChunks: params.failedChunks,
        lastError: params.lastError ?? null,
        retryCount: params.retryCount ?? 0,
        cancelRequested: params.cancelRequested ?? false,
        startedAt: params.startedAt ?? now,
        completedAt: params.completedAt ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [documentEmbeddingJobs.documentId, documentEmbeddingJobs.configFingerprint],
        set: {
          collectionId: params.collectionId,
          providerId: params.config.providerId,
          model: params.config.model,
          dimensions: params.config.dimensions,
          status: params.status,
          totalChunks: params.totalChunks,
          embeddedChunks: params.embeddedChunks,
          failedChunks: params.failedChunks,
          lastError: params.lastError ?? null,
          ...(params.retryCount !== undefined ? { retryCount: params.retryCount } : {}),
          ...(params.cancelRequested !== undefined
            ? { cancelRequested: params.cancelRequested }
            : {}),
          ...(params.startedAt !== undefined ? { startedAt: params.startedAt } : {}),
          ...(params.completedAt !== undefined ? { completedAt: params.completedAt } : {}),
          updatedAt: now,
        },
      });
  }

  async isJobCancelRequested(params: {
    documentId: string;
    configFingerprint: string;
  }): Promise<boolean> {
    const db = getDb();
    const rows = await db
      .select({ cancelRequested: documentEmbeddingJobs.cancelRequested })
      .from(documentEmbeddingJobs)
      .where(
        and(
          eq(documentEmbeddingJobs.documentId, params.documentId),
          eq(documentEmbeddingJobs.configFingerprint, params.configFingerprint),
        ),
      )
      .limit(1);
    return Boolean(rows[0]?.cancelRequested);
  }
}

export async function requestEmbeddingJobCancelForUser(params: {
  userId: string;
  documentId: string;
  configFingerprint?: string;
}): Promise<boolean> {
  const db = getDb();
  const conditions = [
    eq(documentEmbeddingJobs.ownerUserId, params.userId),
    eq(documentEmbeddingJobs.documentId, params.documentId),
  ];
  if (params.configFingerprint) {
    conditions.push(eq(documentEmbeddingJobs.configFingerprint, params.configFingerprint));
  }

  const updated = await db
    .update(documentEmbeddingJobs)
    .set({
      cancelRequested: true,
      updatedAt: new Date(),
    })
    .where(and(...conditions))
    .returning({ id: documentEmbeddingJobs.id });

  return updated.length > 0;
}

export async function listDocumentEmbeddingStatusesForUser(params: {
  userId: string;
  workspaceId: string;
  activeFingerprint: string | null;
  activeJobKeys?: Set<string>;
}): Promise<DocumentEmbeddingStatusSummary[]> {
  const db = getDb();
  const userDocs = await db
    .select({
      id: documents.id,
      title: documents.title,
      status: documents.status,
      chunkCount: documents.chunkCount,
    })
    .from(documents)
    .where(and(eq(documents.ownerUserId, params.userId), eq(documents.workspaceId, params.workspaceId)))
    .orderBy(desc(documents.uploadedAt));

  if (userDocs.length === 0) return [];

  const docIds = userDocs.map((d) => d.id);

  const [embCounts, jobRows] = await Promise.all([
    db
      .select({
        documentId: documentChunkEmbeddings.documentId,
        configFingerprint: documentChunkEmbeddings.configFingerprint,
        status: documentChunkEmbeddings.status,
        rowCount: sql<number>`count(*)::int`,
      })
      .from(documentChunkEmbeddings)
      .where(
        and(
          eq(documentChunkEmbeddings.ownerUserId, params.userId),
          inArray(documentChunkEmbeddings.documentId, docIds),
        ),
      )
      .groupBy(
        documentChunkEmbeddings.documentId,
        documentChunkEmbeddings.configFingerprint,
        documentChunkEmbeddings.status,
      ),
    db
      .select()
      .from(documentEmbeddingJobs)
      .where(
        and(
          eq(documentEmbeddingJobs.ownerUserId, params.userId),
          inArray(documentEmbeddingJobs.documentId, docIds),
        ),
      )
      .orderBy(desc(documentEmbeddingJobs.updatedAt)),
  ]);

  const STALE_EMBEDDING_JOB_MS = 15 * 60_000;
  const nowMs = Date.now();

  return userDocs.map((doc) => {
    const docCounts = embCounts.filter((e) => e.documentId === doc.id);
    let readyChunks = 0;
    let failedChunks = 0;
    let staleEmbeddingsCount = 0;

    for (const row of docCounts) {
      const count = Number(row.rowCount) || 0;
      if (params.activeFingerprint && row.configFingerprint === params.activeFingerprint) {
        if (row.status === 'ready') readyChunks += count;
        else if (row.status === 'failed') failedChunks += count;
      } else if (row.status === 'ready') {
        staleEmbeddingsCount += count;
      }
    }

    const totalChunks = doc.chunkCount;

    const matchingJob = params.activeFingerprint
      ? jobRows.find(
          (j) =>
            j.documentId === doc.id && j.configFingerprint === params.activeFingerprint,
        )
      : jobRows.find((j) => j.documentId === doc.id);

    const activeKey = params.activeFingerprint
      ? `${doc.id}::${params.activeFingerprint}`
      : '';
    const isRunningInMemory = activeKey ? Boolean(params.activeJobKeys?.has(activeKey)) : false;
    const isJobStale =
      Boolean(matchingJob?.updatedAt) &&
      nowMs - matchingJob!.updatedAt.getTime() > STALE_EMBEDDING_JOB_MS;

    let jobStatus: DocumentEmbeddingJobStatus = matchingJob?.status ?? 'idle';
    if (
      (jobStatus === 'processing' || jobStatus === 'queued') &&
      !isRunningInMemory &&
      (params.activeJobKeys !== undefined || isJobStale)
    ) {
      // Server restarted or background job timed out mid-run: reconcile honestly
      jobStatus = readyChunks > 0 ? 'partial' : 'idle';
    } else if (jobStatus === 'idle' && totalChunks > 0 && readyChunks >= totalChunks) {
      jobStatus = 'ready';
    }

    const coveragePercent =
      totalChunks > 0 ? Math.min(100, Math.round((readyChunks / totalChunks) * 100)) : 0;

    return {
      documentId: doc.id,
      documentTitle: doc.title,
      documentStatus: doc.status,
      totalChunks,
      readyChunks,
      failedChunks,
      coveragePercent,
      jobStatus,
      lastError: matchingJob?.lastError ?? null,
      providerId: matchingJob?.providerId ?? null,
      model: matchingJob?.model ?? null,
      dimensions: matchingJob?.dimensions ?? null,
      configFingerprint: params.activeFingerprint,
      staleEmbeddingsCount,
      updatedAt: matchingJob?.updatedAt ? matchingJob.updatedAt.toISOString() : null,
    };
  });
}

export async function listReadyDocumentIdsForWorkspace(
  userId: string,
  workspaceId: string,
): Promise<string[]> {
  const db = getDb();
  const rows = await db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.ownerUserId, userId),
        eq(documents.workspaceId, workspaceId),
        eq(documents.status, 'ready'),
      ),
    )
    .orderBy(desc(documents.uploadedAt));

  return rows.map((r) => r.id);
}
