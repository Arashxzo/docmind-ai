import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import {
  chatMessages,
  conversations,
  documentChunkEmbeddings,
  documentChunks,
  documentPages,
  documents,
  user,
  workspaceSettings,
} from '@/lib/db/schema';
import type {
  ChatMessage,
  Conversation,
  DocumentOcrStatus,
  DocumentPageExtractionSource,
  DocumentPageSection,
  DocumentProcessingStatus,
  PageOcrStatus,
  PdfChunk,
  PdfDocument,
  PdfErrorCode,
  SourceCitation,
  SupportedDocumentMimeType,
  WorkspaceSettings,
} from '@/types';

type DocumentRow = typeof documents.$inferSelect;
type DocumentPageRow = typeof documentPages.$inferSelect;
type DocumentChunkRow = typeof documentChunks.$inferSelect;
type ConversationRow = typeof conversations.$inferSelect;
type ChatMessageRow = typeof chatMessages.$inferSelect;

export interface StoredDocumentWithBucket {
  document: PdfDocument;
  storageBucket: string;
}

function mapPageRow(row: DocumentPageRow): DocumentPageSection {
  return {
    pageNumber: row.pageNumber,
    heading: row.heading,
    content: row.content,
    charCount: row.charCount,
    isEmpty: row.isEmpty,
    extractionSource: (row.extractionSource as DocumentPageExtractionSource) || 'native',
    ocrStatus: (row.ocrStatus as PageOcrStatus) || 'not_required',
    ocrError: row.ocrError ?? undefined,
    highlights: Array.isArray(row.highlights) && row.highlights.length > 0 ? row.highlights : undefined,
  };
}

function mapDocumentRow(row: DocumentRow, pages: DocumentPageSection[] = []): PdfDocument {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    title: row.title,
    fileName: row.fileName,
    fileSizeBytes: Number(row.fileSizeBytes),
    pageCount: row.pageCount,
    mimeType: (row.mimeType as SupportedDocumentMimeType) || 'application/pdf',
    status: row.status as DocumentProcessingStatus,
    uploadProgress: row.uploadProgress,
    processingStageLabel: row.processingStageLabel ?? undefined,
    uploadedAt: row.uploadedAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    storageKey: row.storageKey,
    category: row.category,
    summary: row.summary,
    pages,
    errorMessage: row.errorMessage ?? undefined,
    errorCode: (row.errorCode as PdfErrorCode | null) ?? undefined,
    hasExtractableText: row.hasExtractableText,
    requiresOcr: row.requiresOcr,
    ocrStatus: (row.ocrStatus as DocumentOcrStatus) || (row.requiresOcr ? 'required' : 'not_required'),
    ocrPagesTotal: row.ocrPagesTotal ?? 0,
    ocrPagesCompleted: row.ocrPagesCompleted ?? 0,
    ocrPagesFailed: row.ocrPagesFailed ?? 0,
    ocrRequiredPages: Array.isArray(row.ocrRequiredPages) ? row.ocrRequiredPages : [],
    contentHash: row.contentHash ?? undefined,
    chunkCount: row.chunkCount,
    extractedCharCount: row.extractedCharCount,
    isSeedFixture: false,
  };
}

function mapChunkRow(row: DocumentChunkRow): PdfChunk {
  return {
    id: row.id,
    documentId: row.documentId,
    workspaceId: row.workspaceId,
    pageNumber: row.pageNumber,
    chunkIndex: row.chunkIndex,
    content: row.content,
    charLength: row.charLength,
    tokenEstimate: row.tokenEstimate,
    createdAt: row.createdAt.toISOString(),
  };
}

function mapMessageRow(row: ChatMessageRow): ChatMessage {
  return {
    id: row.id,
    conversationId: row.conversationId,
    role: row.role,
    content: row.content,
    createdAt: row.createdAt.toISOString(),
    citations: Array.isArray(row.citations) && row.citations.length > 0 ? row.citations : undefined,
    contextDocumentIds:
      Array.isArray(row.contextDocumentIds) && row.contextDocumentIds.length > 0
        ? row.contextDocumentIds
        : undefined,
    isPhase1Notice: row.isPhase1Notice || undefined,
    isError: row.isError || undefined,
    failedPrompt: row.failedPrompt ?? undefined,
  };
}

export async function listDocumentsByUser(userId: string): Promise<PdfDocument[]> {
  const db = getDb();
  const docRows = await db
    .select()
    .from(documents)
    .where(eq(documents.ownerUserId, userId))
    .orderBy(desc(documents.uploadedAt));

  if (docRows.length === 0) return [];

  const docIds = docRows.map((d) => d.id);
  const pageRows = await db
    .select()
    .from(documentPages)
    .where(and(eq(documentPages.ownerUserId, userId), inArray(documentPages.documentId, docIds)))
    .orderBy(asc(documentPages.pageNumber));

  const pagesByDoc = new Map<string, DocumentPageSection[]>();
  for (const row of pageRows) {
    const list = pagesByDoc.get(row.documentId) ?? [];
    list.push(mapPageRow(row));
    pagesByDoc.set(row.documentId, list);
  }

  return docRows.map((row) => mapDocumentRow(row, pagesByDoc.get(row.id) ?? []));
}

export async function getUserDocumentById(
  userId: string,
  documentId: string,
): Promise<StoredDocumentWithBucket | null> {
  const db = getDb();
  const rows = await db
    .select()
    .from(documents)
    .where(and(eq(documents.id, documentId), eq(documents.ownerUserId, userId)))
    .limit(1);

  if (rows.length === 0) return null;

  const pageRows = await db
    .select()
    .from(documentPages)
    .where(and(eq(documentPages.documentId, documentId), eq(documentPages.ownerUserId, userId)))
    .orderBy(asc(documentPages.pageNumber));

  return {
    document: mapDocumentRow(rows[0], pageRows.map(mapPageRow)),
    storageBucket: rows[0].storageBucket,
  };
}

export async function findDuplicateUserDocument(
  userId: string,
  candidate: { contentHash: string; fileName: string; fileSizeBytes: number },
): Promise<PdfDocument | null> {
  const db = getDb();
  const byHash = await db
    .select()
    .from(documents)
    .where(and(eq(documents.ownerUserId, userId), eq(documents.contentHash, candidate.contentHash)))
    .limit(1);

  if (byHash.length > 0) {
    return mapDocumentRow(byHash[0]);
  }

  const userDocs = await db
    .select()
    .from(documents)
    .where(eq(documents.ownerUserId, userId));

  const normalizedName = candidate.fileName.trim().toLowerCase();
  const sameNameSize = userDocs.find(
    (d) =>
      d.fileName.trim().toLowerCase() === normalizedName &&
      Number(d.fileSizeBytes) === candidate.fileSizeBytes,
  );

  return sameNameSize ? mapDocumentRow(sameNameSize) : null;
}

export async function createDocumentRecord(input: {
  id: string;
  workspaceId: string;
  ownerUserId: string;
  title: string;
  fileName: string;
  fileSizeBytes: number;
  mimeType?: SupportedDocumentMimeType;
  pageCount?: number;
  storageKey: string;
  storageBucket: string;
  category: string;
  contentHash: string;
  status?: DocumentProcessingStatus;
  uploadProgress?: number;
  processingStageLabel?: string;
  requiresOcr?: boolean;
  ocrStatus?: DocumentOcrStatus;
  ocrRequiredPages?: number[];
}): Promise<PdfDocument> {
  const db = getDb();
  const now = new Date();
  const mimeType: SupportedDocumentMimeType = input.mimeType ?? 'application/pdf';
  const isImage = mimeType === 'image/png' || mimeType === 'image/jpeg';
  const pageCount = input.pageCount ?? (isImage ? 1 : 0);
  const requiresOcr = input.requiresOcr ?? isImage;
  const ocrStatus: DocumentOcrStatus =
    input.ocrStatus ?? (isImage ? 'required' : 'not_required');
  const ocrRequiredPages = input.ocrRequiredPages ?? (isImage ? [1] : []);

  const [inserted] = await db
    .insert(documents)
    .values({
      id: input.id,
      workspaceId: input.workspaceId,
      ownerUserId: input.ownerUserId,
      title: input.title,
      fileName: input.fileName,
      fileSizeBytes: input.fileSizeBytes,
      pageCount,
      mimeType,
      status: input.status ?? 'validating',
      uploadProgress: input.uploadProgress ?? 25,
      processingStageLabel:
        input.processingStageLabel ?? 'Uploaded to object storage · Ready for extraction',
      storageKey: input.storageKey,
      storageBucket: input.storageBucket,
      category: input.category || 'Research',
      summary: isImage ? 'Image document ready for OCR text extraction.' : 'Processing PDF document…',
      contentHash: input.contentHash,
      hasExtractableText: false,
      requiresOcr,
      ocrStatus,
      ocrPagesTotal: ocrRequiredPages.length,
      ocrPagesCompleted: 0,
      ocrPagesFailed: 0,
      ocrRequiredPages,
      chunkCount: 0,
      extractedCharCount: 0,
      uploadedAt: now,
      updatedAt: now,
    })
    .returning();

  return mapDocumentRow(inserted, []);
}

export async function saveDocumentIngestionForUser(params: {
  userId: string;
  documentId: string;
  status: 'ready' | 'ocr_required' | 'failed' | 'ocr_failed';
  pageCount: number;
  summary: string;
  processingStageLabel?: string;
  hasExtractableText: boolean;
  requiresOcr: boolean;
  ocrStatus?: DocumentOcrStatus;
  ocrPagesTotal?: number;
  ocrPagesCompleted?: number;
  ocrPagesFailed?: number;
  ocrRequiredPages?: number[];
  extractedCharCount: number;
  errorCode?: PdfErrorCode;
  errorMessage?: string;
  pages: DocumentPageSection[];
  chunks: Array<{
    id: string;
    pageNumber: number;
    chunkIndex: number;
    content: string;
    charLength: number;
    tokenEstimate: number;
  }>;
}): Promise<PdfDocument | null> {
  const db = getDb();
  const now = new Date();

  return db.transaction(async (tx) => {
    const existingRows = await tx
      .select()
      .from(documents)
      .where(and(eq(documents.id, params.documentId), eq(documents.ownerUserId, params.userId)))
      .limit(1);

    if (existingRows.length === 0) {
      return null;
    }

    const docRow = existingRows[0];
    const ocrRequiredPages = params.ocrRequiredPages ?? [];
    const computedOcrStatus: DocumentOcrStatus =
      params.ocrStatus ??
      (params.status === 'ocr_required'
        ? 'required'
        : params.status === 'ocr_failed'
          ? 'failed'
          : params.requiresOcr
            ? 'required'
            : 'not_required');

    const uploadProgress =
      params.status === 'ready'
        ? 100
        : params.status === 'ocr_required'
          ? 45
          : 0;

    const shouldPersistChunks = params.status === 'ready';

    const [updatedDoc] = await tx
      .update(documents)
      .set({
        status: params.status,
        pageCount: params.pageCount,
        uploadProgress,
        processingStageLabel: params.processingStageLabel ?? null,
        summary: params.summary,
        hasExtractableText: params.hasExtractableText,
        requiresOcr: params.requiresOcr,
        ocrStatus: computedOcrStatus,
        ocrPagesTotal: params.ocrPagesTotal ?? ocrRequiredPages.length,
        ocrPagesCompleted: params.ocrPagesCompleted ?? 0,
        ocrPagesFailed: params.ocrPagesFailed ?? 0,
        ocrRequiredPages,
        chunkCount: shouldPersistChunks ? params.chunks.length : 0,
        extractedCharCount: params.extractedCharCount,
        errorCode: params.errorCode ?? null,
        errorMessage: params.errorMessage ?? null,
        updatedAt: now,
      })
      .where(and(eq(documents.id, params.documentId), eq(documents.ownerUserId, params.userId)))
      .returning();

    if (params.status === 'ready' || params.status === 'ocr_required') {
      await tx
        .delete(documentPages)
        .where(
          and(
            eq(documentPages.documentId, params.documentId),
            eq(documentPages.ownerUserId, params.userId),
          ),
        );

      await tx
        .delete(documentChunks)
        .where(
          and(
            eq(documentChunks.documentId, params.documentId),
            eq(documentChunks.ownerUserId, params.userId),
          ),
        );

      if (params.pages.length > 0) {
        await tx.insert(documentPages).values(
          params.pages.map((page) => ({
            id: `page_${params.documentId}_${page.pageNumber}`,
            documentId: params.documentId,
            ownerUserId: params.userId,
            pageNumber: page.pageNumber,
            heading: page.heading,
            content: page.content,
            charCount: page.charCount ?? page.content.length,
            isEmpty: Boolean(page.isEmpty),
            extractionSource: page.extractionSource ?? (page.isEmpty ? 'empty' : 'native'),
            ocrStatus: page.ocrStatus ?? (page.isEmpty && params.requiresOcr ? 'pending' : 'not_required'),
            ocrError: page.ocrError ?? null,
            highlights: page.highlights ?? [],
            createdAt: now,
          })),
        );
      }

      if (shouldPersistChunks && params.chunks.length > 0) {
        await tx.insert(documentChunks).values(
          params.chunks.map((chunk) => ({
            id: chunk.id,
            documentId: params.documentId,
            workspaceId: docRow.workspaceId,
            ownerUserId: params.userId,
            pageNumber: chunk.pageNumber,
            chunkIndex: chunk.chunkIndex,
            content: chunk.content,
            charLength: chunk.charLength,
            tokenEstimate: chunk.tokenEstimate,
            createdAt: now,
          })),
        );
      }
    }

    return mapDocumentRow(updatedDoc, params.pages);
  });
}

export async function deleteDocumentCascadeForUser(
  userId: string,
  documentId: string,
): Promise<{ deleted: boolean; storageKey?: string }> {
  const db = getDb();

  return db.transaction(async (tx) => {
    const existing = await tx
      .select({ id: documents.id, storageKey: documents.storageKey })
      .from(documents)
      .where(and(eq(documents.id, documentId), eq(documents.ownerUserId, userId)))
      .limit(1);

    if (existing.length === 0) {
      return { deleted: false };
    }

    await tx
      .delete(documents)
      .where(and(eq(documents.id, documentId), eq(documents.ownerUserId, userId)));

    // Clean up stale references in user's conversations
    const userConvs = await tx
      .select({ id: conversations.id, documentIds: conversations.documentIds })
      .from(conversations)
      .where(eq(conversations.ownerUserId, userId));

    for (const conv of userConvs) {
      if (Array.isArray(conv.documentIds) && conv.documentIds.includes(documentId)) {
        await tx
          .update(conversations)
          .set({
            documentIds: conv.documentIds.filter((id) => id !== documentId),
            updatedAt: new Date(),
          })
          .where(and(eq(conversations.id, conv.id), eq(conversations.ownerUserId, userId)));
      }
    }

    return {
      deleted: true,
      storageKey: existing[0].storageKey,
    };
  });
}

export async function clearAllDocumentsForUser(userId: string): Promise<string[]> {
  const db = getDb();
  return db.transaction(async (tx) => {
    const existing = await tx
      .select({ id: documents.id, storageKey: documents.storageKey })
      .from(documents)
      .where(eq(documents.ownerUserId, userId));

    if (existing.length === 0) return [];

    await tx.delete(documents).where(eq(documents.ownerUserId, userId));
    await tx
      .update(conversations)
      .set({ documentIds: [], updatedAt: new Date() })
      .where(eq(conversations.ownerUserId, userId));

    return existing.map((d) => d.storageKey);
  });
}

export async function getDocumentChunksForUser(
  userId: string,
  documentId: string,
): Promise<PdfChunk[] | null> {
  const db = getDb();
  const docExists = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.id, documentId), eq(documents.ownerUserId, userId)))
    .limit(1);

  if (docExists.length === 0) return null;

  const rows = await db
    .select()
    .from(documentChunks)
    .where(and(eq(documentChunks.documentId, documentId), eq(documentChunks.ownerUserId, userId)))
    .orderBy(asc(documentChunks.chunkIndex));

  return rows.map(mapChunkRow);
}

export async function listConversationsByUser(userId: string): Promise<Conversation[]> {
  const db = getDb();
  const convRows = await db
    .select()
    .from(conversations)
    .where(eq(conversations.ownerUserId, userId))
    .orderBy(desc(conversations.updatedAt));

  if (convRows.length === 0) return [];

  const convIds = convRows.map((c) => c.id);
  const msgRows = await db
    .select()
    .from(chatMessages)
    .where(and(eq(chatMessages.ownerUserId, userId), inArray(chatMessages.conversationId, convIds)))
    .orderBy(asc(chatMessages.createdAt));

  const messagesByConv = new Map<string, ChatMessage[]>();
  for (const row of msgRows) {
    const list = messagesByConv.get(row.conversationId) ?? [];
    list.push(mapMessageRow(row));
    messagesByConv.set(row.conversationId, list);
  }

  return convRows.map((row: ConversationRow) => ({
    id: row.id,
    workspaceId: row.workspaceId,
    title: row.title,
    documentIds: Array.isArray(row.documentIds) ? row.documentIds : [],
    messages: messagesByConv.get(row.id) ?? [],
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

export async function filterOwnedDocumentIds(
  userId: string,
  candidateIds: string[],
): Promise<string[]> {
  if (candidateIds.length === 0) return [];
  const db = getDb();
  const rows = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.ownerUserId, userId), inArray(documents.id, candidateIds)));

  const ownedSet = new Set(rows.map((r) => r.id));
  return candidateIds.filter((id) => ownedSet.has(id));
}

export async function createConversationForUser(input: {
  id: string;
  workspaceId: string;
  ownerUserId: string;
  title: string;
  documentIds: string[];
}): Promise<Conversation> {
  const db = getDb();
  const validDocIds = await filterOwnedDocumentIds(input.ownerUserId, input.documentIds);
  const now = new Date();

  const [created] = await db
    .insert(conversations)
    .values({
      id: input.id,
      workspaceId: input.workspaceId,
      ownerUserId: input.ownerUserId,
      title: input.title.trim() || 'New Document Analysis',
      documentIds: validDocIds,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning();

  if (!created) {
    const existing = await db
      .select()
      .from(conversations)
      .where(and(eq(conversations.id, input.id), eq(conversations.ownerUserId, input.ownerUserId)))
      .limit(1);
    if (existing.length > 0) {
      return {
        id: existing[0].id,
        workspaceId: existing[0].workspaceId,
        title: existing[0].title,
        documentIds: existing[0].documentIds ?? [],
        messages: [],
        createdAt: existing[0].createdAt.toISOString(),
        updatedAt: existing[0].updatedAt.toISOString(),
      };
    }
  }

  return {
    id: created.id,
    workspaceId: created.workspaceId,
    title: created.title,
    documentIds: created.documentIds ?? [],
    messages: [],
    createdAt: created.createdAt.toISOString(),
    updatedAt: created.updatedAt.toISOString(),
  };
}

export async function updateConversationForUser(
  userId: string,
  conversationId: string,
  patch: { documentIds?: string[]; title?: string },
): Promise<boolean> {
  const db = getDb();
  const validDocIds =
    patch.documentIds !== undefined
      ? await filterOwnedDocumentIds(userId, patch.documentIds)
      : undefined;

  const updated = await db
    .update(conversations)
    .set({
      ...(validDocIds !== undefined ? { documentIds: validDocIds } : {}),
      ...(patch.title !== undefined ? { title: patch.title.trim() || 'New Document Analysis' } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(conversations.id, conversationId), eq(conversations.ownerUserId, userId)))
    .returning({ id: conversations.id });

  return updated.length > 0;
}

export async function deleteConversationForUser(
  userId: string,
  conversationId: string,
): Promise<boolean> {
  const db = getDb();
  const deleted = await db
    .delete(conversations)
    .where(and(eq(conversations.id, conversationId), eq(conversations.ownerUserId, userId)))
    .returning({ id: conversations.id });

  return deleted.length > 0;
}

export async function getConversationForUser(
  userId: string,
  conversationId: string,
  workspaceId?: string,
): Promise<Conversation | null> {
  const db = getDb();
  const convRows = await db
    .select()
    .from(conversations)
    .where(
      and(
        eq(conversations.id, conversationId),
        eq(conversations.ownerUserId, userId),
        ...(workspaceId ? [eq(conversations.workspaceId, workspaceId)] : []),
      ),
    )
    .limit(1);

  if (convRows.length === 0) return null;
  const row = convRows[0];

  const msgRows = await db
    .select()
    .from(chatMessages)
    .where(
      and(
        eq(chatMessages.conversationId, conversationId),
        eq(chatMessages.ownerUserId, userId),
      ),
    )
    .orderBy(asc(chatMessages.createdAt));

  return {
    id: row.id,
    workspaceId: row.workspaceId,
    title: row.title,
    documentIds: Array.isArray(row.documentIds) ? row.documentIds : [],
    messages: msgRows.map(mapMessageRow),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function getDocumentIndexingSummaryForRag(params: {
  userId: string;
  workspaceId: string;
  documentIds: string[];
  configFingerprint: string;
}): Promise<{
  ownedIds: string[];
  readyDocIds: string[];
  unreadyDocTitles: string[];
  indexedCountByDoc: Map<string, number>;
}> {
  if (params.documentIds.length === 0) {
    return {
      ownedIds: [],
      readyDocIds: [],
      unreadyDocTitles: [],
      indexedCountByDoc: new Map(),
    };
  }

  const db = getDb();
  const docRows = await db
    .select({
      id: documents.id,
      title: documents.title,
      fileName: documents.fileName,
      status: documents.status,
    })
    .from(documents)
    .where(
      and(
        eq(documents.ownerUserId, params.userId),
        eq(documents.workspaceId, params.workspaceId),
        inArray(documents.id, params.documentIds),
      ),
    );

  const ownedIds = docRows.map((d) => d.id);
  const readyDocIds = docRows.filter((d) => d.status === 'ready').map((d) => d.id);
  const unreadyDocTitles = docRows
    .filter((d) => d.status !== 'ready')
    .map((d) => d.title || d.fileName);

  const indexedCountByDoc = new Map<string, number>();
  if (readyDocIds.length > 0) {
    const counts = await db
      .select({
        documentId: documentChunkEmbeddings.documentId,
        readyCount: sql<number>`count(*)::int`,
      })
      .from(documentChunkEmbeddings)
      .where(
        and(
          eq(documentChunkEmbeddings.ownerUserId, params.userId),
          eq(documentChunkEmbeddings.workspaceId, params.workspaceId),
          eq(documentChunkEmbeddings.configFingerprint, params.configFingerprint),
          eq(documentChunkEmbeddings.status, 'ready'),
          inArray(documentChunkEmbeddings.documentId, readyDocIds),
        ),
      )
      .groupBy(documentChunkEmbeddings.documentId);

    for (const row of counts) {
      indexedCountByDoc.set(row.documentId, Number(row.readyCount) || 0);
    }
  }

  return {
    ownedIds,
    readyDocIds,
    unreadyDocTitles,
    indexedCountByDoc,
  };
}

export async function appendConversationMessagesForUser(params: {
  userId: string;
  conversationId: string;
  messages: Array<{
    id: string;
    role: 'user' | 'assistant' | 'system';
    content: string;
    citations?: SourceCitation[];
    contextDocumentIds?: string[];
    isPhase1Notice?: boolean;
    isError?: boolean;
    failedPrompt?: string;
    createdAt?: Date;
  }>;
  nextTitle?: string;
  nextDocumentIds?: string[];
}): Promise<boolean> {
  const db = getDb();
  const validDocIds =
    params.nextDocumentIds !== undefined
      ? await filterOwnedDocumentIds(params.userId, params.nextDocumentIds)
      : undefined;

  return db.transaction(async (tx) => {
    const convRows = await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(
        and(
          eq(conversations.id, params.conversationId),
          eq(conversations.ownerUserId, params.userId),
        ),
      )
      .limit(1);

    if (convRows.length === 0) return false;

    const now = new Date();
    if (params.messages.length > 0) {
      await tx.insert(chatMessages).values(
        params.messages.map((m) => ({
          id: m.id,
          conversationId: params.conversationId,
          ownerUserId: params.userId,
          role: m.role,
          content: m.content,
          citations: Array.isArray(m.citations) ? m.citations : [],
          contextDocumentIds: m.contextDocumentIds ?? [],
          isPhase1Notice: Boolean(m.isPhase1Notice),
          isError: Boolean(m.isError),
          failedPrompt: m.failedPrompt ?? null,
          createdAt: m.createdAt ?? now,
        })),
      );
    }

    await tx
      .update(conversations)
      .set({
        ...(params.nextTitle ? { title: params.nextTitle } : {}),
        ...(validDocIds !== undefined ? { documentIds: validDocIds } : {}),
        updatedAt: now,
      })
      .where(
        and(
          eq(conversations.id, params.conversationId),
          eq(conversations.ownerUserId, params.userId),
        ),
      );

    return true;
  });
}

export async function getUserSettingsRecord(params: {
  userId: string;
  workspaceId: string;
  userName: string;
  userEmail: string;
  avatarUrl?: string | null;
}): Promise<WorkspaceSettings> {
  const db = getDb();
  const rows = await db
    .select()
    .from(workspaceSettings)
    .where(eq(workspaceSettings.userId, params.userId))
    .limit(1);

  if (rows.length === 0) {
    const now = new Date();
    const [inserted] = await db
      .insert(workspaceSettings)
      .values({
        id: `set_${params.userId}`,
        userId: params.userId,
        workspaceId: params.workspaceId,
        role: 'Workspace Owner',
        organization: 'Personal Workspace',
        avatarUrl: params.avatarUrl || '/images/avatar_workspace_user.jpg',
        updatedAt: now,
      })
      .returning();

    return {
      profile: {
        id: params.userId,
        fullName: params.userName,
        email: params.userEmail,
        role: inserted.role,
        organization: inserted.organization,
        avatarUrl: inserted.avatarUrl,
      },
      ai: {
        preferredModel: inserted.preferredModel,
        citationStrictness: inserted.citationStrictness,
        maxContextChunks: inserted.maxContextChunks,
        includePagePreviews: inserted.includePagePreviews,
        streamResponses: inserted.streamResponses,
      },
      appearance: {
        theme: inserted.theme,
        surfaceTone: inserted.surfaceTone,
        density: inserted.density,
      },
    };
  }

  const row = rows[0];
  return {
    profile: {
      id: params.userId,
      fullName: params.userName,
      email: params.userEmail,
      role: row.role,
      organization: row.organization,
      avatarUrl: row.avatarUrl,
    },
    ai: {
      preferredModel: row.preferredModel,
      citationStrictness: row.citationStrictness,
      maxContextChunks: row.maxContextChunks,
      includePagePreviews: row.includePagePreviews,
      streamResponses: row.streamResponses,
    },
    appearance: {
      theme: row.theme,
      surfaceTone: row.surfaceTone,
      density: row.density,
    },
  };
}

export async function upsertUserSettingsRecord(params: {
  userId: string;
  workspaceId: string;
  next: WorkspaceSettings;
}): Promise<WorkspaceSettings> {
  const db = getDb();
  const now = new Date();
  const { next } = params;

  const trimmedName = next.profile.fullName.trim();
  if (trimmedName) {
    await db
      .update(user)
      .set({ name: trimmedName, updatedAt: now })
      .where(eq(user.id, params.userId));
  }

  await db
    .insert(workspaceSettings)
    .values({
      id: `set_${params.userId}`,
      userId: params.userId,
      workspaceId: params.workspaceId,
      role: next.profile.role.trim() || 'Workspace Owner',
      organization: next.profile.organization.trim() || 'Personal Workspace',
      avatarUrl: next.profile.avatarUrl || '/images/avatar_workspace_user.jpg',
      preferredModel: next.ai.preferredModel,
      citationStrictness: next.ai.citationStrictness,
      maxContextChunks: Math.min(Math.max(Number(next.ai.maxContextChunks) || 8, 1), 32),
      includePagePreviews: Boolean(next.ai.includePagePreviews),
      streamResponses: Boolean(next.ai.streamResponses),
      theme: next.appearance.theme,
      surfaceTone: next.appearance.surfaceTone,
      density: next.appearance.density,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: workspaceSettings.userId,
      set: {
        role: next.profile.role.trim() || 'Workspace Owner',
        organization: next.profile.organization.trim() || 'Personal Workspace',
        avatarUrl: next.profile.avatarUrl || '/images/avatar_workspace_user.jpg',
        preferredModel: next.ai.preferredModel,
        citationStrictness: next.ai.citationStrictness,
        maxContextChunks: Math.min(Math.max(Number(next.ai.maxContextChunks) || 8, 1), 32),
        includePagePreviews: Boolean(next.ai.includePagePreviews),
        streamResponses: Boolean(next.ai.streamResponses),
        theme: next.appearance.theme,
        surfaceTone: next.appearance.surfaceTone,
        density: next.appearance.density,
        updatedAt: now,
      },
    });

  return next;
}
