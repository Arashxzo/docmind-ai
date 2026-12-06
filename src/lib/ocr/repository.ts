import { and, asc, eq } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import {
  documentChunks,
  documentOcrJobs,
  documentPages,
  documents,
} from '@/lib/db/schema';
import { chunkDocumentPages } from '@/lib/pdf/chunker';
import {
  buildDocumentSummaryFromPages,
  buildImageDocumentSummary,
} from '@/lib/pdf/normalize';
import { redactSecretsFromText } from '@/lib/security/encryption';
import { stripNullBytes } from '@/lib/security/http';
import type {
  DocumentOcrStatus,
  DocumentPageExtractionSource,
  DocumentPageSection,
  DocumentProcessingStatus,
  PageOcrStatus,
  SupportedDocumentMimeType,
} from '@/types';

export type OcrJobStatus =
  | 'queued'
  | 'processing'
  | 'partial'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface OcrPlanDocument {
  id: string;
  workspaceId: string;
  ownerUserId: string;
  title: string;
  fileName: string;
  mimeType: SupportedDocumentMimeType;
  storageKey: string;
  storageBucket: string;
  pageCount: number;
  status: DocumentProcessingStatus;
  ocrStatus: DocumentOcrStatus;
  ocrRequiredPages: number[];
}

export interface OcrPlanPage {
  pageNumber: number;
  heading: string;
  content: string;
  charCount: number;
  isEmpty: boolean;
  extractionSource: DocumentPageExtractionSource;
  ocrStatus: PageOcrStatus;
  ocrError: string | null;
}

export interface OcrJobSummary {
  id: string;
  documentId: string;
  providerId: string;
  status: OcrJobStatus;
  totalTargetPages: number;
  completedPages: number;
  failedPages: number;
  targetPageNumbers: number[];
  lastError: string | null;
  retryCount: number;
  cancelRequested: boolean;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
}

export interface OcrDocumentPlan {
  document: OcrPlanDocument;
  pages: OcrPlanPage[];
  job: OcrJobSummary | null;
  targetPageNumbers: number[];
  completedPageNumbers: number[];
  failedPageNumbers: number[];
  pendingPageNumbers: number[];
  nativePageNumbers: number[];
}

export interface OcrPipelineRepository {
  getDocumentOcrPlan(params: {
    userId: string;
    documentId: string;
    retryFailedOnly?: boolean;
    activeJobIds?: Set<string>;
  }): Promise<OcrDocumentPlan | null>;

  upsertJobState(params: {
    documentId: string;
    workspaceId: string;
    userId: string;
    providerId: string;
    status: OcrJobStatus;
    totalTargetPages: number;
    completedPages: number;
    failedPages: number;
    targetPageNumbers: number[];
    lastError: string | null;
    retryCount?: number;
    cancelRequested?: boolean;
    startedAt?: Date | null;
    completedAt?: Date | null;
  }): Promise<OcrJobSummary>;

  isJobCancelRequested(documentId: string): Promise<boolean>;

  savePageOcrResult(params: {
    userId: string;
    documentId: string;
    workspaceId: string;
    documentTitle: string;
    pageNumber: number;
    content: string;
    extractionSource: DocumentPageExtractionSource;
    ocrStatus: PageOcrStatus;
    ocrError: string | null;
    processingStageLabel?: string;
  }): Promise<{
    completedOcrPages: number;
    failedOcrPages: number;
    pendingOcrPages: number;
    totalTargetPages: number;
  }>;

  finalizeDocumentAfterOcr(params: {
    userId: string;
    documentId: string;
    cancelled?: boolean;
  }): Promise<{
    status: DocumentProcessingStatus;
    ocrStatus: DocumentOcrStatus;
    chunksCreated: number;
    extractedCharCount: number;
    completedOcrPages: number;
    failedOcrPages: number;
    pendingOcrPages: number;
    isReady: boolean;
  }>;
}

function mapJobRow(row: typeof documentOcrJobs.$inferSelect): OcrJobSummary {
  return {
    id: row.id,
    documentId: row.documentId,
    providerId: row.providerId,
    status: row.status as OcrJobStatus,
    totalTargetPages: row.totalTargetPages,
    completedPages: row.completedPages,
    failedPages: row.failedPages,
    targetPageNumbers: Array.isArray(row.targetPageNumbers) ? row.targetPageNumbers : [],
    lastError: row.lastError ?? null,
    retryCount: row.retryCount,
    cancelRequested: row.cancelRequested,
    startedAt: row.startedAt ? row.startedAt.toISOString() : null,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export class PostgresOcrPipelineRepository implements OcrPipelineRepository {
  async getDocumentOcrPlan(params: {
    userId: string;
    documentId: string;
    retryFailedOnly?: boolean;
    activeJobIds?: Set<string>;
  }): Promise<OcrDocumentPlan | null> {
    const db = getDb();

    const docRows = await db
      .select()
      .from(documents)
      .where(and(eq(documents.id, params.documentId), eq(documents.ownerUserId, params.userId)))
      .limit(1);

    if (docRows.length === 0) return null;
    const doc = docRows[0];

    const pageRows = await db
      .select()
      .from(documentPages)
      .where(
        and(
          eq(documentPages.documentId, params.documentId),
          eq(documentPages.ownerUserId, params.userId),
        ),
      )
      .orderBy(asc(documentPages.pageNumber));

    let pages: OcrPlanPage[] = pageRows.map((p) => ({
      pageNumber: p.pageNumber,
      heading: p.heading,
      content: p.content,
      charCount: p.charCount,
      isEmpty: p.isEmpty,
      extractionSource: p.extractionSource as DocumentPageExtractionSource,
      ocrStatus: p.ocrStatus as PageOcrStatus,
      ocrError: p.ocrError ?? null,
    }));

    // Direct images always have page 1 even if initial upload hasn't populated document_pages yet
    const isImage = doc.mimeType === 'image/png' || doc.mimeType === 'image/jpeg';
    if (isImage && pages.length === 0) {
      pages = [
        {
          pageNumber: 1,
          heading: `Page 1 · ${doc.title}`,
          content: '',
          charCount: 0,
          isEmpty: true,
          extractionSource: 'empty',
          ocrStatus: 'pending',
          ocrError: null,
        },
      ];
    }

    const jobRows = await db
      .select()
      .from(documentOcrJobs)
      .where(
        and(
          eq(documentOcrJobs.documentId, params.documentId),
          eq(documentOcrJobs.ownerUserId, params.userId),
        ),
      )
      .limit(1);

    let job = jobRows[0] ? mapJobRow(jobRows[0]) : null;

    const STALE_OCR_JOB_MS = 15 * 60_000;
    const isActiveInMemory = Boolean(params.activeJobIds?.has(params.documentId));
    const isStaleJob =
      Boolean(job?.updatedAt) &&
      Date.now() - new Date(job!.updatedAt).getTime() > STALE_OCR_JOB_MS;

    // Reconcile orphaned or timed-out 'processing' jobs across server restarts
    if (
      job &&
      (job.status === 'processing' || job.status === 'queued') &&
      !isActiveInMemory &&
      (params.activeJobIds !== undefined || isStaleJob)
    ) {
      const hasCompleted = pages.some((p) => p.ocrStatus === 'completed');
      const reconciledStatus: OcrJobStatus = hasCompleted ? 'partial' : 'failed';
      const reconciledMsg =
        job.lastError ||
        'Previous OCR run stopped before completing all pages. Resume to process remaining pages.';
      await db
        .update(documentOcrJobs)
        .set({
          status: reconciledStatus,
          lastError: reconciledMsg,
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(documentOcrJobs.id, job.id));

      job = {
        ...job,
        status: reconciledStatus,
        lastError: reconciledMsg,
        completedAt: new Date().toISOString(),
      };
    }

    const completedPageNumbers: number[] = [];
    const failedPageNumbers: number[] = [];
    const pendingPageNumbers: number[] = [];
    const nativePageNumbers: number[] = [];

    for (const p of pages) {
      if (p.ocrStatus === 'not_required') {
        nativePageNumbers.push(p.pageNumber);
      } else if (p.ocrStatus === 'completed') {
        completedPageNumbers.push(p.pageNumber);
      } else if (p.ocrStatus === 'failed') {
        failedPageNumbers.push(p.pageNumber);
      } else {
        pendingPageNumbers.push(p.pageNumber);
      }
    }

    // Never re-OCR native ('not_required') or already-'completed' pages
    const targetPageNumbers = params.retryFailedOnly
      ? [...failedPageNumbers, ...pendingPageNumbers].sort((a, b) => a - b)
      : [...pendingPageNumbers, ...failedPageNumbers].sort((a, b) => a - b);

    return {
      document: {
        id: doc.id,
        workspaceId: doc.workspaceId,
        ownerUserId: doc.ownerUserId,
        title: doc.title,
        fileName: doc.fileName,
        mimeType: doc.mimeType as SupportedDocumentMimeType,
        storageKey: doc.storageKey,
        storageBucket: doc.storageBucket,
        pageCount: Math.max(doc.pageCount, isImage ? 1 : pages.length),
        status: doc.status as DocumentProcessingStatus,
        ocrStatus: doc.ocrStatus as DocumentOcrStatus,
        ocrRequiredPages: Array.isArray(doc.ocrRequiredPages) ? doc.ocrRequiredPages : [],
      },
      pages,
      job,
      targetPageNumbers,
      completedPageNumbers,
      failedPageNumbers,
      pendingPageNumbers,
      nativePageNumbers,
    };
  }

  async upsertJobState(params: {
    documentId: string;
    workspaceId: string;
    userId: string;
    providerId: string;
    status: OcrJobStatus;
    totalTargetPages: number;
    completedPages: number;
    failedPages: number;
    targetPageNumbers: number[];
    lastError: string | null;
    retryCount?: number;
    cancelRequested?: boolean;
    startedAt?: Date | null;
    completedAt?: Date | null;
  }): Promise<OcrJobSummary> {
    const db = getDb();
    const now = new Date();
    const jobId = `ocrjob_${params.documentId}`;
    const safeErr = params.lastError
      ? redactSecretsFromText(params.lastError).slice(0, 600)
      : null;

    const [saved] = await db
      .insert(documentOcrJobs)
      .values({
        id: jobId,
        documentId: params.documentId,
        workspaceId: params.workspaceId,
        ownerUserId: params.userId,
        providerId: params.providerId,
        status: params.status,
        totalTargetPages: params.totalTargetPages,
        completedPages: params.completedPages,
        failedPages: params.failedPages,
        targetPageNumbers: params.targetPageNumbers,
        lastError: safeErr,
        retryCount: params.retryCount ?? 0,
        cancelRequested: params.cancelRequested ?? false,
        startedAt: params.startedAt ?? now,
        completedAt: params.completedAt ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: documentOcrJobs.documentId,
        set: {
          providerId: params.providerId,
          status: params.status,
          totalTargetPages: params.totalTargetPages,
          completedPages: params.completedPages,
          failedPages: params.failedPages,
          targetPageNumbers: params.targetPageNumbers,
          lastError: safeErr,
          ...(params.retryCount !== undefined ? { retryCount: params.retryCount } : {}),
          ...(params.cancelRequested !== undefined
            ? { cancelRequested: params.cancelRequested }
            : {}),
          ...(params.startedAt !== undefined ? { startedAt: params.startedAt } : {}),
          ...(params.completedAt !== undefined ? { completedAt: params.completedAt } : {}),
          updatedAt: now,
        },
      })
      .returning();

    return mapJobRow(saved);
  }

  async isJobCancelRequested(documentId: string): Promise<boolean> {
    const db = getDb();
    const rows = await db
      .select({ cancelRequested: documentOcrJobs.cancelRequested })
      .from(documentOcrJobs)
      .where(eq(documentOcrJobs.documentId, documentId))
      .limit(1);

    return rows[0]?.cancelRequested === true;
  }

  async savePageOcrResult(params: {
    userId: string;
    documentId: string;
    workspaceId: string;
    documentTitle: string;
    pageNumber: number;
    content: string;
    extractionSource: DocumentPageExtractionSource;
    ocrStatus: PageOcrStatus;
    ocrError: string | null;
    processingStageLabel?: string;
  }) {
    const db = getDb();
    const now = new Date();
    const safeErr = params.ocrError
      ? redactSecretsFromText(params.ocrError).slice(0, 600)
      : null;

    return db.transaction(async (tx) => {
      const existingPage = await tx
        .select()
        .from(documentPages)
        .where(
          and(
            eq(documentPages.documentId, params.documentId),
            eq(documentPages.ownerUserId, params.userId),
            eq(documentPages.pageNumber, params.pageNumber),
          ),
        )
        .limit(1);

      const cleanContent = stripNullBytes(params.content);
      const trimmed = cleanContent.trim();
      const heading =
        existingPage[0]?.heading || `Page ${params.pageNumber} · ${params.documentTitle}`;

      if (existingPage.length > 0) {
        await tx
          .update(documentPages)
          .set({
            content:
              params.ocrStatus === 'completed'
                ? cleanContent
                : existingPage[0].content,
            charCount:
              params.ocrStatus === 'completed'
                ? cleanContent.length
                : existingPage[0].charCount,
            isEmpty:
              params.ocrStatus === 'completed'
                ? trimmed.length === 0
                : existingPage[0].isEmpty,
            extractionSource:
              params.ocrStatus === 'completed'
                ? params.extractionSource
                : existingPage[0].extractionSource,
            ocrStatus: params.ocrStatus,
            ocrError: safeErr,
          })
          .where(eq(documentPages.id, existingPage[0].id));
      } else {
        await tx.insert(documentPages).values({
          id: `page_${params.documentId}_${params.pageNumber}`,
          documentId: params.documentId,
          ownerUserId: params.userId,
          pageNumber: params.pageNumber,
          heading,
          content: params.ocrStatus === 'completed' ? cleanContent : '',
          charCount: params.ocrStatus === 'completed' ? cleanContent.length : 0,
          isEmpty: params.ocrStatus === 'completed' ? trimmed.length === 0 : true,
          extractionSource:
            params.ocrStatus === 'completed' ? params.extractionSource : 'empty',
          ocrStatus: params.ocrStatus,
          ocrError: safeErr,
          highlights: [],
          createdAt: now,
        });
      }

      const allPages = await tx
        .select({
          ocrStatus: documentPages.ocrStatus,
        })
        .from(documentPages)
        .where(
          and(
            eq(documentPages.documentId, params.documentId),
            eq(documentPages.ownerUserId, params.userId),
          ),
        );

      let completedOcrPages = 0;
      let failedOcrPages = 0;
      let pendingOcrPages = 0;

      for (const row of allPages) {
        if (row.ocrStatus === 'completed') completedOcrPages += 1;
        else if (row.ocrStatus === 'failed') failedOcrPages += 1;
        else if (row.ocrStatus === 'pending' || row.ocrStatus === 'processing') pendingOcrPages += 1;
      }

      const totalTargetPages = completedOcrPages + failedOcrPages + pendingOcrPages;
      const docProgress =
        totalTargetPages > 0
          ? Math.min(95, Math.max(15, Math.round((completedOcrPages / totalTargetPages) * 90)))
          : 90;

      await tx
        .update(documents)
        .set({
          status: 'ocr_processing',
          ocrStatus: 'processing',
          ocrPagesTotal: totalTargetPages,
          ocrPagesCompleted: completedOcrPages,
          ocrPagesFailed: failedOcrPages,
          uploadProgress: docProgress,
          processingStageLabel:
            params.processingStageLabel ??
            `Running cloud OCR · ${completedOcrPages}/${totalTargetPages} pages`,
          updatedAt: now,
        })
        .where(
          and(
            eq(documents.id, params.documentId),
            eq(documents.ownerUserId, params.userId),
          ),
        );

      return {
        completedOcrPages,
        failedOcrPages,
        pendingOcrPages,
        totalTargetPages,
      };
    });
  }

  async finalizeDocumentAfterOcr(params: {
    userId: string;
    documentId: string;
    cancelled?: boolean;
  }) {
    const db = getDb();
    const now = new Date();

    return db.transaction(async (tx) => {
      const docRows = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, params.documentId), eq(documents.ownerUserId, params.userId)))
        .limit(1);

      if (docRows.length === 0) {
        throw new Error('Document not found during OCR finalization.');
      }
      const doc = docRows[0];

      const pageRows = await tx
        .select()
        .from(documentPages)
        .where(
          and(
            eq(documentPages.documentId, params.documentId),
            eq(documentPages.ownerUserId, params.userId),
          ),
        )
        .orderBy(asc(documentPages.pageNumber));

      let completedOcrPages = 0;
      let failedOcrPages = 0;
      let pendingOcrPages = 0;
      const incompletePageNums: number[] = [];
      let extractedCharCount = 0;

      const mappedPages: DocumentPageSection[] = pageRows.map((p) => {
        if (p.ocrStatus === 'completed') completedOcrPages += 1;
        else if (p.ocrStatus === 'failed') {
          failedOcrPages += 1;
          incompletePageNums.push(p.pageNumber);
        } else if (p.ocrStatus === 'pending' || p.ocrStatus === 'processing') {
          pendingOcrPages += 1;
          incompletePageNums.push(p.pageNumber);
        }

        extractedCharCount += p.content.trim().length;

        return {
          pageNumber: p.pageNumber,
          heading: p.heading,
          content: p.content,
          charCount: p.charCount,
          isEmpty: p.isEmpty,
          extractionSource: p.extractionSource as DocumentPageExtractionSource,
          ocrStatus: p.ocrStatus as PageOcrStatus,
          ocrError: p.ocrError ?? undefined,
          highlights: Array.isArray(p.highlights) ? p.highlights : undefined,
        };
      });

      const isImage = doc.mimeType === 'image/png' || doc.mimeType === 'image/jpeg';
      const totalTargetPages = completedOcrPages + failedOcrPages + pendingOcrPages;
      const allOcrComplete = failedOcrPages === 0 && pendingOcrPages === 0;
      const hasExtractableText = mappedPages.some((p) => p.content.trim().length > 0);
      const pageCount = Math.max(doc.pageCount, mappedPages.length, isImage ? 1 : 0);

      if (!allOcrComplete) {
        const nextOcrStatus: DocumentOcrStatus =
          completedOcrPages > 0 ? 'partial' : params.cancelled ? 'required' : 'failed';
        const nextDocStatus: DocumentProcessingStatus = params.cancelled
          ? 'ocr_required'
          : 'ocr_failed';

        const summary = isImage
          ? buildImageDocumentSummary('', nextOcrStatus, doc.fileName)
          : buildDocumentSummaryFromPages(mappedPages, true, pageCount, incompletePageNums);

        const stageLabel = params.cancelled
          ? `OCR cancelled · ${completedOcrPages}/${totalTargetPages} pages completed`
          : `OCR incomplete · ${failedOcrPages} failed, ${pendingOcrPages} pending`;

        await tx
          .update(documents)
          .set({
            status: nextDocStatus,
            ocrStatus: nextOcrStatus,
            ocrPagesTotal: totalTargetPages,
            ocrPagesCompleted: completedOcrPages,
            ocrPagesFailed: failedOcrPages,
            ocrRequiredPages: incompletePageNums,
            requiresOcr: true,
            hasExtractableText,
            extractedCharCount,
            pageCount,
            summary,
            processingStageLabel: stageLabel,
            errorCode: params.cancelled ? 'OCR_CANCELLED' : 'OCR_FAILED',
            errorMessage: params.cancelled
              ? 'OCR processing was cancelled. Resume anytime to process remaining pages.'
              : `${incompletePageNums.length} page(s) still require OCR before indexing.`,
            updatedAt: now,
          })
          .where(
            and(
              eq(documents.id, params.documentId),
              eq(documents.ownerUserId, params.userId),
            ),
          );

        return {
          status: nextDocStatus,
          ocrStatus: nextOcrStatus,
          chunksCreated: 0,
          extractedCharCount,
          completedOcrPages,
          failedOcrPages,
          pendingOcrPages,
          isReady: false,
        };
      }

      // All required OCR pages completed -> rebuild chunks in exact page order atomically
      const chunks = chunkDocumentPages({
        documentId: params.documentId,
        workspaceId: doc.workspaceId,
        pages: mappedPages,
      });

      await tx
        .delete(documentChunks)
        .where(
          and(
            eq(documentChunks.documentId, params.documentId),
            eq(documentChunks.ownerUserId, params.userId),
          ),
        );

      if (chunks.length > 0) {
        await tx.insert(documentChunks).values(
          chunks.map((c) => ({
            id: c.id,
            documentId: params.documentId,
            workspaceId: doc.workspaceId,
            ownerUserId: params.userId,
            pageNumber: c.pageNumber,
            chunkIndex: c.chunkIndex,
            content: c.content,
            charLength: c.charLength,
            tokenEstimate: c.tokenEstimate,
            createdAt: now,
          })),
        );
      }

      const finalOcrStatus: DocumentOcrStatus =
        totalTargetPages > 0 ? 'completed' : 'not_required';
      const summary = isImage
        ? buildImageDocumentSummary(mappedPages[0]?.content ?? '', finalOcrStatus, doc.fileName)
        : buildDocumentSummaryFromPages(mappedPages, false, pageCount, []);

      await tx
        .update(documents)
        .set({
          status: 'ready',
          uploadProgress: 100,
          ocrStatus: finalOcrStatus,
          ocrPagesTotal: totalTargetPages,
          ocrPagesCompleted: completedOcrPages,
          ocrPagesFailed: 0,
          ocrRequiredPages: [],
          requiresOcr: false,
          hasExtractableText,
          chunkCount: chunks.length,
          extractedCharCount,
          pageCount,
          summary,
          processingStageLabel:
            chunks.length > 0
              ? `Ready · ${chunks.length} chunks indexed`
              : 'Processed · No readable text detected',
          errorCode: null,
          errorMessage: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(documents.id, params.documentId),
            eq(documents.ownerUserId, params.userId),
          ),
        );

      return {
        status: 'ready' as DocumentProcessingStatus,
        ocrStatus: finalOcrStatus,
        chunksCreated: chunks.length,
        extractedCharCount,
        completedOcrPages,
        failedOcrPages: 0,
        pendingOcrPages: 0,
        isReady: true,
      };
    });
  }
}

export async function getOcrJobForUser(params: {
  userId: string;
  documentId: string;
}): Promise<OcrJobSummary | null> {
  const db = getDb();
  const rows = await db
    .select()
    .from(documentOcrJobs)
    .where(
      and(
        eq(documentOcrJobs.documentId, params.documentId),
        eq(documentOcrJobs.ownerUserId, params.userId),
      ),
    )
    .limit(1);

  return rows[0] ? mapJobRow(rows[0]) : null;
}

export async function requestOcrJobCancelForUser(params: {
  userId: string;
  documentId: string;
}): Promise<boolean> {
  const db = getDb();
  const updated = await db
    .update(documentOcrJobs)
    .set({
      cancelRequested: true,
      status: 'cancelled',
      completedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(documentOcrJobs.documentId, params.documentId),
        eq(documentOcrJobs.ownerUserId, params.userId),
      ),
    )
    .returning({ id: documentOcrJobs.id });

  return updated.length > 0;
}
