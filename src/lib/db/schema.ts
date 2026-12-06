import {
  bigint,
  boolean,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const pgVector = customType<{ data: number[]; driverData: string }>({
  dataType() {
    return 'vector';
  },
  toDriver(value: number[]): string {
    return `[${value.join(',')}]`;
  },
  fromDriver(value: string): number[] {
    if (Array.isArray(value)) return value.map(Number);
    const trimmed = String(value).trim();
    if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return [];
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(',').map((n) => Number(n));
  },
});
import type {
  DocumentHighlight,
  DocumentOcrStatus,
  DocumentPageExtractionSource,
  DocumentProcessingStatus,
  PageOcrStatus,
  PdfErrorCode,
  SourceCitation,
  SupportedDocumentMimeType,
} from '@/types';

// ============================================================================
// Better Auth Core Tables (aligned with better-auth v1.7.x Drizzle adapter)
// ============================================================================

export const user = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const session = pgTable(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    token: text('token').notNull().unique(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (table) => [index('session_user_id_idx').on(table.userId)],
);

export const account = pgTable(
  'account',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { withTimezone: true }),
    scope: text('scope'),
    password: text('password'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('account_user_id_idx').on(table.userId)],
);

export const verification = pgTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('verification_identifier_idx').on(table.identifier)],
);

// ============================================================================
// DocMind AI Application Tables
// ============================================================================

export const workspaces = pgTable(
  'workspaces',
  {
    id: text('id').primaryKey(),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('workspaces_owner_user_idx').on(table.ownerUserId),
    uniqueIndex('workspaces_owner_slug_uniq').on(table.ownerUserId, table.slug),
  ],
);

export const workspaceSettings = pgTable(
  'workspace_settings',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .unique()
      .references(() => user.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    role: text('role').notNull().default('Workspace Member'),
    organization: text('organization').notNull().default('Personal Workspace'),
    avatarUrl: text('avatar_url').notNull().default('/images/avatar_workspace_user.jpg'),
    preferredModel: text('preferred_model')
      .$type<'balanced' | 'reasoning' | 'fast'>()
      .notNull()
      .default('balanced'),
    citationStrictness: text('citation_strictness')
      .$type<'strict' | 'balanced'>()
      .notNull()
      .default('strict'),
    maxContextChunks: integer('max_context_chunks').notNull().default(8),
    includePagePreviews: boolean('include_page_previews').notNull().default(true),
    streamResponses: boolean('stream_responses').notNull().default(true),
    theme: text('theme').$type<'dark' | 'light'>().notNull().default('light'),
    surfaceTone: text('surface_tone')
      .$type<'graphite' | 'charcoal'>()
      .notNull()
      .default('graphite'),
    density: text('density')
      .$type<'comfortable' | 'compact'>()
      .notNull()
      .default('comfortable'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('workspace_settings_workspace_idx').on(table.workspaceId)],
);

export const documents = pgTable(
  'documents',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    fileName: text('file_name').notNull(),
    fileSizeBytes: bigint('file_size_bytes', { mode: 'number' }).notNull(),
    pageCount: integer('page_count').notNull().default(0),
    mimeType: text('mime_type')
      .$type<SupportedDocumentMimeType>()
      .notNull()
      .default('application/pdf'),
    status: text('status').$type<DocumentProcessingStatus>().notNull().default('uploading'),
    uploadProgress: integer('upload_progress').notNull().default(0),
    processingStageLabel: text('processing_stage_label'),
    storageKey: text('storage_key').notNull(),
    storageBucket: text('storage_bucket').notNull(),
    category: text('category').notNull().default('Research'),
    summary: text('summary').notNull().default(''),
    errorMessage: text('error_message'),
    errorCode: text('error_code').$type<PdfErrorCode>(),
    hasExtractableText: boolean('has_extractable_text').notNull().default(false),
    requiresOcr: boolean('requires_ocr').notNull().default(false),
    ocrStatus: text('ocr_status').$type<DocumentOcrStatus>().notNull().default('not_required'),
    ocrPagesTotal: integer('ocr_pages_total').notNull().default(0),
    ocrPagesCompleted: integer('ocr_pages_completed').notNull().default(0),
    ocrPagesFailed: integer('ocr_pages_failed').notNull().default(0),
    ocrRequiredPages: jsonb('ocr_required_pages').$type<number[]>().notNull().default([]),
    contentHash: text('content_hash'),
    chunkCount: integer('chunk_count').notNull().default(0),
    extractedCharCount: integer('extracted_char_count').notNull().default(0),
    uploadedAt: timestamp('uploaded_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('documents_owner_uploaded_idx').on(table.ownerUserId, table.uploadedAt),
    index('documents_workspace_idx').on(table.workspaceId),
    index('documents_owner_status_idx').on(table.ownerUserId, table.status),
    index('documents_owner_hash_idx').on(table.ownerUserId, table.contentHash),
    index('documents_owner_size_idx').on(table.ownerUserId, table.fileSizeBytes),
  ],
);

export const documentPages = pgTable(
  'document_pages',
  {
    id: text('id').primaryKey(),
    documentId: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    pageNumber: integer('page_number').notNull(),
    heading: text('heading').notNull(),
    content: text('content').notNull(),
    charCount: integer('char_count').notNull().default(0),
    isEmpty: boolean('is_empty').notNull().default(false),
    extractionSource: text('extraction_source')
      .$type<DocumentPageExtractionSource>()
      .notNull()
      .default('native'),
    ocrStatus: text('ocr_status')
      .$type<PageOcrStatus>()
      .notNull()
      .default('not_required'),
    ocrError: text('ocr_error'),
    highlights: jsonb('highlights').$type<DocumentHighlight[]>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('document_pages_doc_page_uniq').on(table.documentId, table.pageNumber),
    index('document_pages_owner_idx').on(table.ownerUserId),
  ],
);

export const documentChunks = pgTable(
  'document_chunks',
  {
    id: text('id').primaryKey(),
    documentId: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    pageNumber: integer('page_number').notNull(),
    chunkIndex: integer('chunk_index').notNull(),
    content: text('content').notNull(),
    charLength: integer('char_length').notNull(),
    tokenEstimate: integer('token_estimate').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('document_chunks_doc_chunk_uniq').on(table.documentId, table.chunkIndex),
    index('document_chunks_owner_doc_idx').on(table.ownerUserId, table.documentId),
  ],
);

export const conversations = pgTable(
  'conversations',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    documentIds: jsonb('document_ids').$type<string[]>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('conversations_owner_updated_idx').on(table.ownerUserId, table.updatedAt),
    index('conversations_workspace_idx').on(table.workspaceId),
  ],
);

export const chatMessages = pgTable(
  'chat_messages',
  {
    id: text('id').primaryKey(),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    role: text('role').$type<'user' | 'assistant' | 'system'>().notNull(),
    content: text('content').notNull(),
    citations: jsonb('citations').$type<SourceCitation[]>().notNull().default([]),
    contextDocumentIds: jsonb('context_document_ids').$type<string[]>().notNull().default([]),
    isPhase1Notice: boolean('is_phase1_notice').notNull().default(false),
    isError: boolean('is_error').notNull().default(false),
    failedPrompt: text('failed_prompt'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('chat_messages_conv_created_idx').on(table.conversationId, table.createdAt),
    index('chat_messages_owner_idx').on(table.ownerUserId),
  ],
);

// ============================================================================
// Phase 6 — Provider-Agnostic Cloud Embeddings & pgvector Vector Storage
// ============================================================================

export const embeddingProviders = pgTable(
  'embedding_providers',
  {
    id: text('id').primaryKey(),
    ownerUserId: text('owner_user_id')
      .notNull()
      .unique()
      .references(() => user.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    providerId: text('provider_id').notNull(),
    displayName: text('display_name').notNull(),
    baseUrl: text('base_url').notNull(),
    endpointPath: text('endpoint_path').notNull().default('/embeddings'),
    encryptedApiKey: text('encrypted_api_key'),
    apiKeyHint: text('api_key_hint'),
    model: text('model').notNull(),
    dimensions: integer('dimensions').notNull(),
    timeoutMs: integer('timeout_ms').notNull().default(30000),
    batchSize: integer('batch_size').notNull().default(32),
    encryptedCustomHeaders: text('encrypted_custom_headers'),
    customHeaderNames: jsonb('custom_header_names').$type<string[]>().notNull().default([]),
    providerOptions: jsonb('provider_options')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    normalizationStrategy: text('normalization_strategy')
      .$type<'none' | 'l2'>()
      .notNull()
      .default('none'),
    embeddingVersion: text('embedding_version').notNull().default('v1'),
    configFingerprint: text('config_fingerprint').notNull(),
    isEnabled: boolean('is_enabled').notNull().default(true),
    lastTestedAt: timestamp('last_tested_at', { withTimezone: true }),
    lastTestStatus: text('last_test_status'),
    lastTestError: text('last_test_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('embedding_providers_workspace_idx').on(table.workspaceId),
    index('embedding_providers_fingerprint_idx').on(table.configFingerprint),
  ],
);

export const embeddingCollections = pgTable(
  'embedding_collections',
  {
    id: text('id').primaryKey(),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    providerId: text('provider_id').notNull(),
    model: text('model').notNull(),
    dimensions: integer('dimensions').notNull(),
    configFingerprint: text('config_fingerprint').notNull(),
    embeddingVersion: text('embedding_version').notNull().default('v1'),
    normalizationStrategy: text('normalization_strategy')
      .$type<'none' | 'l2'>()
      .notNull()
      .default('none'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('embedding_collections_owner_ws_fp_uniq').on(
      table.ownerUserId,
      table.workspaceId,
      table.configFingerprint,
    ),
    index('embedding_collections_owner_idx').on(table.ownerUserId),
  ],
);

export const documentChunkEmbeddings = pgTable(
  'document_chunk_embeddings',
  {
    id: text('id').primaryKey(),
    collectionId: text('collection_id')
      .notNull()
      .references(() => embeddingCollections.id, { onDelete: 'cascade' }),
    documentId: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    chunkId: text('chunk_id')
      .notNull()
      .references(() => documentChunks.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    providerId: text('provider_id').notNull(),
    model: text('model').notNull(),
    dimensions: integer('dimensions').notNull(),
    configFingerprint: text('config_fingerprint').notNull(),
    embeddingVersion: text('embedding_version').notNull().default('v1'),
    contentHash: text('content_hash').notNull(),
    embedding: pgVector('embedding'),
    status: text('status').$type<'ready' | 'failed'>().notNull().default('ready'),
    errorMessage: text('error_message'),
    retryCount: integer('retry_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('doc_chunk_embeddings_chunk_fp_uniq').on(table.chunkId, table.configFingerprint),
    index('doc_chunk_embeddings_search_scope_idx').on(
      table.ownerUserId,
      table.workspaceId,
      table.configFingerprint,
      table.dimensions,
      table.status,
    ),
    index('doc_chunk_embeddings_doc_fp_idx').on(
      table.documentId,
      table.configFingerprint,
      table.status,
    ),
  ],
);

export const documentEmbeddingJobs = pgTable(
  'document_embedding_jobs',
  {
    id: text('id').primaryKey(),
    documentId: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    collectionId: text('collection_id')
      .notNull()
      .references(() => embeddingCollections.id, { onDelete: 'cascade' }),
    configFingerprint: text('config_fingerprint').notNull(),
    providerId: text('provider_id').notNull(),
    model: text('model').notNull(),
    dimensions: integer('dimensions').notNull(),
    status: text('status')
      .$type<'idle' | 'queued' | 'processing' | 'partial' | 'ready' | 'failed' | 'cancelled'>()
      .notNull()
      .default('queued'),
    totalChunks: integer('total_chunks').notNull().default(0),
    embeddedChunks: integer('embedded_chunks').notNull().default(0),
    failedChunks: integer('failed_chunks').notNull().default(0),
    lastError: text('last_error'),
    retryCount: integer('retry_count').notNull().default(0),
    cancelRequested: boolean('cancel_requested').notNull().default(false),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('doc_embedding_jobs_doc_fp_uniq').on(table.documentId, table.configFingerprint),
    index('doc_embedding_jobs_owner_ws_fp_idx').on(
      table.ownerUserId,
      table.workspaceId,
      table.configFingerprint,
    ),
    index('doc_embedding_jobs_owner_status_idx').on(table.ownerUserId, table.status),
  ],
);

// ============================================================================
// Phase 7 — Online Cloud Chat LLM Providers (BYO Cloud Credentials)
// ============================================================================

export const chatProviders = pgTable(
  'chat_providers',
  {
    id: text('id').primaryKey(),
    ownerUserId: text('owner_user_id')
      .notNull()
      .unique()
      .references(() => user.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    providerId: text('provider_id').notNull(),
    displayName: text('display_name').notNull(),
    baseUrl: text('base_url').notNull(),
    endpointPath: text('endpoint_path').notNull().default('/chat/completions'),
    encryptedApiKey: text('encrypted_api_key'),
    apiKeyHint: text('api_key_hint'),
    model: text('model').notNull(),
    timeoutMs: integer('timeout_ms').notNull().default(60000),
    maxOutputTokens: integer('max_output_tokens').notNull().default(1200),
    temperature: doublePrecision('temperature').notNull().default(0.2),
    encryptedCustomHeaders: text('encrypted_custom_headers'),
    customHeaderNames: jsonb('custom_header_names').$type<string[]>().notNull().default([]),
    providerOptions: jsonb('provider_options')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    isEnabled: boolean('is_enabled').notNull().default(true),
    lastTestedAt: timestamp('last_tested_at', { withTimezone: true }),
    lastTestStatus: text('last_test_status'),
    lastTestError: text('last_test_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('chat_providers_workspace_idx').on(table.workspaceId)],
);

// ============================================================================
// Phase 8 — Online Cloud OCR Providers & Resumable Document OCR Jobs
// ============================================================================

export const ocrProviders = pgTable(
  'ocr_providers',
  {
    id: text('id').primaryKey(),
    ownerUserId: text('owner_user_id')
      .notNull()
      .unique()
      .references(() => user.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    providerId: text('provider_id').notNull(),
    displayName: text('display_name').notNull(),
    baseUrl: text('base_url').notNull(),
    endpointPath: text('endpoint_path').notNull().default('/ocr'),
    encryptedApiKey: text('encrypted_api_key'),
    apiKeyHint: text('api_key_hint'),
    model: text('model'),
    timeoutMs: integer('timeout_ms').notNull().default(45000),
    maxRetries: integer('max_retries').notNull().default(2),
    encryptedCustomHeaders: text('encrypted_custom_headers'),
    customHeaderNames: jsonb('custom_header_names').$type<string[]>().notNull().default([]),
    providerOptions: jsonb('provider_options')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    isEnabled: boolean('is_enabled').notNull().default(true),
    lastTestedAt: timestamp('last_tested_at', { withTimezone: true }),
    lastTestStatus: text('last_test_status'),
    lastTestError: text('last_test_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('ocr_providers_workspace_idx').on(table.workspaceId)],
);

export const documentOcrJobs = pgTable(
  'document_ocr_jobs',
  {
    id: text('id').primaryKey(),
    documentId: text('document_id')
      .notNull()
      .unique()
      .references(() => documents.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    providerId: text('provider_id').notNull(),
    status: text('status')
      .$type<'queued' | 'processing' | 'partial' | 'completed' | 'failed' | 'cancelled'>()
      .notNull()
      .default('queued'),
    totalTargetPages: integer('total_target_pages').notNull().default(0),
    completedPages: integer('completed_pages').notNull().default(0),
    failedPages: integer('failed_pages').notNull().default(0),
    targetPageNumbers: jsonb('target_page_numbers').$type<number[]>().notNull().default([]),
    lastError: text('last_error'),
    retryCount: integer('retry_count').notNull().default(0),
    cancelRequested: boolean('cancel_requested').notNull().default(false),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('doc_ocr_jobs_owner_status_idx').on(table.ownerUserId, table.status),
    index('doc_ocr_jobs_workspace_idx').on(table.workspaceId),
  ],
);

export const rateLimits = pgTable(
  'rate_limits',
  {
    bucketKey: text('bucket_key').primaryKey(),
    windowStart: timestamp('window_start', { withTimezone: true }).notNull(),
    hitCount: integer('hit_count').notNull().default(1),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('rate_limits_expires_idx').on(table.expiresAt)],
);

export const schema = {
  user,
  session,
  account,
  verification,
  workspaces,
  workspaceSettings,
  documents,
  documentPages,
  documentChunks,
  conversations,
  chatMessages,
  embeddingProviders,
  embeddingCollections,
  documentChunkEmbeddings,
  documentEmbeddingJobs,
  chatProviders,
  ocrProviders,
  documentOcrJobs,
  rateLimits,
};
