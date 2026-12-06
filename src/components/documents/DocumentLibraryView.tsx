'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertCircle,
  BookOpen,
  Database,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  RotateCcw,
  ScanText,
  Search,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useWorkspace } from '@/context/WorkspaceContext';
import { extractDocumentCategories, filterAndSortDocuments } from '@/lib/filters';
import { formatFileSize, formatShortDate } from '@/lib/format';
import { StatusLabel } from '@/components/common/StatusLabel';
import { PageHeader } from '@/components/common/PageHeader';
import { EmptyState } from '@/components/common/EmptyState';
import { SemanticSearchPanel } from '@/components/documents/SemanticSearchPanel';
import {
  buttonClasses,
  INPUT_CONTROL_CLASS,
  SELECT_CONTROL_CLASS,
  SURFACE_CARD_CLASS,
} from '@/components/ui/primitives';
import {
  type DocumentProcessingStatus,
  type DocumentSortField,
  isFailedStatus,
  isProcessingStatus,
  type SortDirection,
} from '@/types';

interface DocEmbeddingStatusItem {
  documentId: string;
  totalChunks: number;
  readyChunks: number;
  failedChunks: number;
  coveragePercent: number;
  jobStatus: 'idle' | 'queued' | 'processing' | 'partial' | 'ready' | 'failed' | 'cancelled';
  lastError: string | null;
  staleEmbeddingsCount: number;
}

const STATUS_TABS: { id: DocumentProcessingStatus | 'processing' | 'all'; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'ready', label: 'Ready' },
  { id: 'ocr_required', label: 'OCR Needed' },
  { id: 'processing', label: 'Processing' },
  { id: 'failed', label: 'Failed' },
];

type SortOptionValue = 'uploaded_desc' | 'title_asc' | 'pages_desc' | 'size_desc';

export function DocumentLibraryView() {
  const router = useRouter();
  const {
    documents,
    isHydrated,
    backendMode,
    backendReadiness,
    authStatus,
    storageError,
    dismissStorageError,
    openUploadModal,
    deleteDocument,
    retryDocumentProcessing,
    runDocumentOcr,
    cancelDocumentOcr,
    clearAllDocuments,
    restoreSeedWorkspace,
    createConversation,
  } = useWorkspace();

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<DocumentProcessingStatus | 'processing' | 'all'>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [sortOption, setSortOption] = useState<SortOptionValue>('uploaded_desc');
  const [embeddingByDocId, setEmbeddingByDocId] = useState<Record<string, DocEmbeddingStatusItem>>({});
  const [activeProviderConfigured, setActiveProviderConfigured] = useState(false);
  const [busyEmbeddingDocIds, setBusyEmbeddingDocIds] = useState<Record<string, boolean>>({});
  const [embeddingBannerError, setEmbeddingBannerError] = useState<string | null>(null);

  const readyDocsKey = useMemo(
    () =>
      documents
        .filter((d) => d.status === 'ready')
        .map((d) => `${d.id}:${d.chunkCount}`)
        .join(','),
    [documents],
  );

  const loadEmbeddingStatuses = useCallback(async () => {
    if (!backendMode || authStatus !== 'authenticated') {
      setEmbeddingByDocId({});
      setActiveProviderConfigured(false);
      return;
    }
    try {
      const res = await fetch('/api/embeddings/documents', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json().catch(() => null)) as {
        activeFingerprint?: string | null;
        documents?: DocEmbeddingStatusItem[];
      } | null;
      if (!data) return;
      setActiveProviderConfigured(Boolean(data.activeFingerprint));
      const map: Record<string, DocEmbeddingStatusItem> = {};
      for (const item of data.documents ?? []) {
        map[item.documentId] = item;
      }
      setEmbeddingByDocId(map);
    } catch {
      // Ignore transient status fetch failure
    }
  }, [backendMode, authStatus]);

  useEffect(() => {
    void loadEmbeddingStatuses();
  }, [loadEmbeddingStatuses, readyDocsKey]);

  const handleEmbedDocument = async (docId: string) => {
    setEmbeddingBannerError(null);
    setBusyEmbeddingDocIds((prev) => ({ ...prev, [docId]: true }));
    try {
      const res = await fetch(`/api/embeddings/documents/${encodeURIComponent(docId)}`, {
        method: 'POST',
      });
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        setEmbeddingBannerError(data?.error || 'Failed to embed document chunks.');
      }
      await loadEmbeddingStatuses();
    } catch {
      setEmbeddingBannerError('Network error while generating document embeddings.');
    } finally {
      setBusyEmbeddingDocIds((prev) => ({ ...prev, [docId]: false }));
    }
  };

  const handleCancelEmbedding = async (docId: string) => {
    setBusyEmbeddingDocIds((prev) => ({ ...prev, [docId]: true }));
    try {
      await fetch(`/api/embeddings/documents/${encodeURIComponent(docId)}`, {
        method: 'DELETE',
      });
      await loadEmbeddingStatuses();
    } finally {
      setBusyEmbeddingDocIds((prev) => ({ ...prev, [docId]: false }));
    }
  };

  const { sortField, sortDirection }: { sortField: DocumentSortField; sortDirection: SortDirection } =
    useMemo(() => {
      switch (sortOption) {
        case 'title_asc':
          return { sortField: 'title', sortDirection: 'asc' };
        case 'pages_desc':
          return { sortField: 'pageCount', sortDirection: 'desc' };
        case 'size_desc':
          return { sortField: 'fileSizeBytes', sortDirection: 'desc' };
        case 'uploaded_desc':
        default:
          return { sortField: 'uploadedAt', sortDirection: 'desc' };
      }
    }, [sortOption]);

  const categories = useMemo(() => extractDocumentCategories(documents), [documents]);

  const filteredDocuments = useMemo(
    () =>
      filterAndSortDocuments(documents, {
        search,
        status: statusFilter,
        category: categoryFilter,
        sortField,
        sortDirection,
      }),
    [documents, search, statusFilter, categoryFilter, sortField, sortDirection],
  );

  const totalPages = useMemo(
    () => documents.reduce((acc, doc) => acc + doc.pageCount, 0),
    [documents],
  );

  const failedCount = useMemo(
    () => documents.filter((d) => isFailedStatus(d.status)).length,
    [documents],
  );

  const ocrPendingCount = useMemo(
    () => documents.filter((d) => d.status === 'ocr_required').length,
    [documents],
  );

  const handleResetFilters = () => {
    setSearch('');
    setStatusFilter('all');
    setCategoryFilter('all');
    setSortOption('uploaded_desc');
  };

  const handleChatWithDoc = (docId: string, title: string) => {
    const conv = createConversation([docId], `Analysis: ${title}`);
    router.push(`/chat/${conv.id}`);
  };

  return (
    <div className="mx-auto max-w-[1160px] px-3 sm:px-6 lg:px-8 py-5 sm:py-7 space-y-5">
      <PageHeader
        title="Documents"
        subtitle={
          <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400 font-mono-tabular">
            <span>
              {documents.length} {documents.length === 1 ? 'document' : 'documents'}
            </span>
            <span aria-hidden="true">·</span>
            <span>{totalPages.toLocaleString('en-US')} pages</span>
          </div>
        }
        actions={
          <>
            {documents.length > 0 ? (
              <button
                type="button"
                onClick={clearAllDocuments}
                className={buttonClasses(
                  'ghost',
                  'sm',
                  'hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400 hover:border-red-500/30',
                )}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Clear Library</span>
              </button>
            ) : !backendMode ? (
              <button
                type="button"
                onClick={restoreSeedWorkspace}
                className={buttonClasses('secondary', 'sm')}
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Restore Samples</span>
              </button>
            ) : null}
            <button
              type="button"
              onClick={openUploadModal}
              className={buttonClasses('primary', 'sm', 'flex-1 sm:flex-none')}
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Upload Document</span>
            </button>
          </>
        }
      />

      {/* Workspace / Failed Ingestion / OCR Error Banners */}
      {storageError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-[var(--dm-radius-surface)] border border-red-600/30 bg-red-500/10 px-4 py-3 text-xs text-red-800 dark:text-red-200"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{storageError}</span>
          </div>
          <button
            type="button"
            onClick={dismissStorageError}
            aria-label="Dismiss storage warning"
            className="inline-flex min-h-[44px] min-w-[44px] sm:min-h-[28px] sm:min-w-[28px] items-center justify-center rounded hover:bg-red-500/15 cursor-pointer shrink-0"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {failedCount > 0 && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--dm-radius-surface)] border border-red-600/25 bg-red-500/8 px-4 py-2.5 text-xs text-red-800 dark:text-red-200"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {failedCount} {failedCount === 1 ? 'document' : 'documents'} failed processing or OCR. Retry or inspect affected files below.
            </span>
          </div>
          {backendMode && (
            <Link href="/settings#ocr-providers" className="font-medium underline underline-offset-2">
              OCR Settings
            </Link>
          )}
        </div>
      )}

      {ocrPendingCount > 0 && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--dm-radius-surface)] border border-amber-600/25 bg-amber-500/8 px-4 py-2.5 text-xs text-amber-900 dark:text-amber-200"
        >
          <div className="flex items-center gap-2">
            <ScanText className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
            <span>
              {ocrPendingCount} {ocrPendingCount === 1 ? 'document needs' : 'documents need'} OCR for scanned pages or images before RAG indexing.
            </span>
          </div>
          {backendMode && !backendReadiness?.ocrConfigured && (
            <Link href="/settings#ocr-providers" className="font-medium underline underline-offset-2 shrink-0">
              Configure OCR Provider
            </Link>
          )}
        </div>
      )}

      {embeddingBannerError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-[var(--dm-radius-surface)] border border-red-600/25 bg-red-500/10 px-4 py-2.5 text-xs text-red-800 dark:text-red-200"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{embeddingBannerError}</span>
          </div>
          <button
            type="button"
            onClick={() => setEmbeddingBannerError(null)}
            aria-label="Dismiss embedding error"
            className="inline-flex min-h-[28px] min-w-[28px] items-center justify-center rounded hover:bg-red-500/15 cursor-pointer shrink-0"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {backendMode && authStatus === 'authenticated' && (
        <SemanticSearchPanel documents={documents} />
      )}

      {/* Filter & search toolbar */}
      <div className={`${SURFACE_CARD_CLASS} flex flex-col xl:flex-row xl:items-center justify-between gap-3 p-2.5 sm:p-3`}>
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 flex-1 min-w-0">
          {/* Search input */}
          <div className="relative flex-1 min-w-0 sm:max-w-sm">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-zinc-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by title or filename..."
              aria-label="Search documents"
              className={`${INPUT_CONTROL_CLASS} pl-9`}
            />
          </div>

          {/* Interactive status filter tabs */}
          <div
            role="group"
            aria-label="Filter by processing status"
            className="grid grid-cols-3 sm:inline-flex flex-wrap items-center gap-1 rounded-md bg-[var(--dm-bg-elevated)] p-1 border border-[var(--dm-border)] shrink-0"
          >
            {STATUS_TABS.map((tab) => {
              const active = statusFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setStatusFilter(tab.id)}
                  className={`min-h-[44px] sm:min-h-[28px] rounded px-2 sm:px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-[var(--dm-bg-surface)] text-zinc-950 dark:text-zinc-50 shadow-2xs border border-[var(--dm-border)]'
                      : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100 border border-transparent'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Category & sort controls */}
        <div className="grid grid-cols-2 sm:flex sm:items-center gap-2 shrink-0">
          <select
            aria-label="Filter by category"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className={SELECT_CONTROL_CLASS}
          >
            <option value="all">All Collections</option>
            {categories.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>

          <select
            aria-label="Sort documents"
            value={sortOption}
            onChange={(e) => setSortOption(e.target.value as SortOptionValue)}
            className={SELECT_CONTROL_CLASS}
          >
            <option value="uploaded_desc">Newest First</option>
            <option value="title_asc">Title A–Z</option>
            <option value="pages_desc">Most Pages</option>
            <option value="size_desc">Largest File</option>
          </select>
        </div>
      </div>

      {/* Loading / Empty / Data States */}
      {!isHydrated ? (
        <div
          aria-busy="true"
          aria-label="Loading document library"
          className={`${SURFACE_CARD_CLASS} divide-y divide-[var(--dm-border)] overflow-hidden`}
        >
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} className="p-4 flex items-center justify-between gap-4 animate-pulse">
              <div className="space-y-2 flex-1 min-w-0">
                <div className="h-4 w-56 max-w-full rounded bg-zinc-200 dark:bg-zinc-800" />
                <div className="h-3 w-40 max-w-full rounded bg-zinc-200/75 dark:bg-zinc-800/75" />
              </div>
              <div className="h-7 w-20 rounded bg-zinc-200 dark:bg-zinc-800 shrink-0" />
            </div>
          ))}
        </div>
      ) : documents.length === 0 ? (
        <EmptyState
          icon={<FolderOpen className="h-5 w-5" aria-hidden="true" />}
          title="No documents in your library"
          description="Upload a PDF, PNG, or JPEG document to extract text, run OCR on scans, and search across pages."
          actions={
            <>
              <button
                type="button"
                onClick={openUploadModal}
                className={buttonClasses('primary', 'md')}
              >
                <Upload className="h-4 w-4" aria-hidden="true" />
                <span>Upload Document</span>
              </button>
              {!backendMode && (
                <button
                  type="button"
                  onClick={restoreSeedWorkspace}
                  className={buttonClasses('secondary', 'md')}
                >
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  <span>Restore Sample Documents</span>
                </button>
              )}
            </>
          }
        />
      ) : filteredDocuments.length === 0 ? (
        <EmptyState
          dashed={false}
          icon={<Search className="h-5 w-5" aria-hidden="true" />}
          title="No matching documents found"
          description="Adjust your search query or clear active filters to view all library documents."
          actions={
            <button
              type="button"
              onClick={handleResetFilters}
              className={buttonClasses('secondary', 'sm')}
            >
              Reset Filters
            </button>
          }
        />
      ) : (
        <>
          {/* Mobile Stacked List (< md: 360px, 390px, 430px) */}
          <div className={`md:hidden ${SURFACE_CARD_CLASS} divide-y divide-[var(--dm-border)] overflow-hidden`}>
            {filteredDocuments.map((doc) => (
              <div key={doc.id} className="p-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <Link
                      href={`/documents/${doc.id}`}
                      className="block text-sm font-medium text-zinc-900 dark:text-zinc-100 hover:text-amber-700 dark:hover:text-amber-400 leading-snug break-words"
                    >
                      {doc.title}
                    </Link>
                    <div className="truncate text-xs font-mono-tabular text-zinc-500 dark:text-zinc-400">
                      {doc.fileName}
                    </div>
                  </div>
                  <StatusLabel status={doc.status} progress={doc.uploadProgress} />
                </div>

                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-500 dark:text-zinc-400">
                  <span>{doc.category}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">
                    {doc.pageCount > 0 ? `${doc.pageCount} pp.` : 'Pending'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">{formatFileSize(doc.fileSizeBytes)}</span>
                  <span aria-hidden="true">·</span>
                  <span>{formatShortDate(doc.uploadedAt)}</span>
                  {doc.requiresOcr && doc.status !== 'ready' && (
                    <span className="inline-flex items-center gap-2 whitespace-nowrap text-amber-700 dark:text-amber-400 font-medium">
                      <span aria-hidden="true" className="text-zinc-500 dark:text-zinc-400 font-normal">·</span>
                      <span>
                        {doc.ocrPagesTotal
                          ? `OCR ${doc.ocrPagesCompleted ?? 0}/${doc.ocrPagesTotal} pp.`
                          : 'OCR required'}
                      </span>
                    </span>
                  )}
                  {doc.ocrStatus === 'completed' && doc.status === 'ready' && (
                    <span className="inline-flex items-center gap-2 whitespace-nowrap text-emerald-700 dark:text-emerald-400 font-medium">
                      <span aria-hidden="true" className="text-zinc-500 dark:text-zinc-400 font-normal">·</span>
                      <span>OCR text ready</span>
                    </span>
                  )}
                </div>

                {isProcessingStatus(doc.status) && doc.processingStageLabel && (
                  <div className="text-xs text-zinc-600 dark:text-zinc-400 truncate">
                    {doc.processingStageLabel}
                  </div>
                )}

                {isFailedStatus(doc.status) && (
                  <div className="text-xs text-red-700 dark:text-red-300 bg-red-500/10 border border-red-600/20 rounded px-2.5 py-1.5">
                    {doc.errorMessage ?? doc.ocrErrorMessage ?? doc.processingStageLabel ?? 'Document processing failed.'}
                  </div>
                )}

                {backendMode && authStatus === 'authenticated' && doc.status === 'ready' && (() => {
                  const emb = embeddingByDocId[doc.id];
                  if (!emb) return null;
                  return (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                      <span className="font-mono-tabular">
                        Vectors: {emb.readyChunks}/{emb.totalChunks}
                        {emb.failedChunks > 0 ? ` (${emb.failedChunks} failed)` : ''}
                        {emb.jobStatus === 'processing' ? ' · Indexing...' : ''}
                      </span>
                      {activeProviderConfigured && (
                        emb.jobStatus === 'processing' ? (
                          <button
                            type="button"
                            disabled={Boolean(busyEmbeddingDocIds[doc.id])}
                            onClick={() => void handleCancelEmbedding(doc.id)}
                            className="text-xs font-medium text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                          >
                            Cancel Indexing
                          </button>
                        ) : emb.readyChunks < emb.totalChunks || emb.failedChunks > 0 ? (
                          <button
                            type="button"
                            disabled={Boolean(busyEmbeddingDocIds[doc.id])}
                            onClick={() => void handleEmbedDocument(doc.id)}
                            className="text-xs font-medium text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                          >
                            {busyEmbeddingDocIds[doc.id] ? 'Indexing...' : 'Index Vectors'}
                          </button>
                        ) : null
                      )}
                    </div>
                  );
                })()}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {doc.status === 'ocr_processing' ? (
                    <button
                      type="button"
                      onClick={() => void cancelDocumentOcr(doc.id)}
                      className={buttonClasses('secondary', 'sm', 'flex-1 text-red-700 dark:text-red-300')}
                    >
                      <Square className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Cancel OCR</span>
                    </button>
                  ) : doc.status === 'ocr_required' && backendMode ? (
                    <button
                      type="button"
                      onClick={() => void runDocumentOcr(doc.id)}
                      className={buttonClasses('secondary', 'sm', 'flex-1')}
                    >
                      <ScanText className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Run OCR</span>
                    </button>
                  ) : doc.status === 'ocr_failed' && backendMode ? (
                    <button
                      type="button"
                      onClick={() => void runDocumentOcr(doc.id, { retryFailedOnly: true })}
                      className={buttonClasses('secondary', 'sm', 'flex-1')}
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Retry OCR</span>
                    </button>
                  ) : doc.status === 'failed' ? (
                    <button
                      type="button"
                      onClick={() => void retryDocumentProcessing(doc.id)}
                      className={buttonClasses('secondary', 'sm', 'flex-1')}
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Retry</span>
                    </button>
                  ) : (
                    <Link
                      href={`/documents/${doc.id}`}
                      aria-label={`Preview ${doc.fileName}`}
                      className={buttonClasses('secondary', 'sm', 'flex-1')}
                    >
                      <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Open Reader</span>
                    </Link>
                  )}
                  <button
                    type="button"
                    onClick={() => handleChatWithDoc(doc.id, doc.title)}
                    aria-label={`Ask AI about ${doc.fileName}`}
                    className={buttonClasses('ghost', 'sm')}
                  >
                    <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Chat</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void deleteDocument(doc.id)}
                    aria-label={`Delete ${doc.fileName}`}
                    className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-md border border-[var(--dm-border)] text-zinc-500 hover:text-red-600 dark:hover:text-red-400 cursor-pointer shrink-0"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Tablet / Laptop / Desktop Data Table (md+ with progressive columns so 768px & 1024px have zero clipping or overflow) */}
          <div className={`hidden md:block ${SURFACE_CARD_CLASS} overflow-hidden`}>
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[var(--dm-border)] text-xs font-medium text-zinc-500 dark:text-zinc-400 bg-[var(--dm-bg-elevated)]/65">
                  <th className="py-2.5 px-3.5 xl:px-4">Document</th>
                  <th className="hidden xl:table-cell py-2.5 px-4 whitespace-nowrap w-[1%]">Collection</th>
                  <th className="hidden xl:table-cell py-2.5 px-4 whitespace-nowrap w-[1%]">Uploaded</th>
                  <th className="py-2.5 px-2.5 xl:px-4 text-right whitespace-nowrap w-[1%]">Pages</th>
                  <th className="py-2.5 px-2.5 xl:px-4 text-right whitespace-nowrap w-[1%]">Size</th>
                  <th className="py-2.5 px-2.5 xl:px-4 whitespace-nowrap w-[1%]">Status</th>
                  <th className="py-2.5 px-3 xl:px-4 text-right whitespace-nowrap w-[1%]">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--dm-border)] text-sm">
                {filteredDocuments.map((doc) => (
                  <tr
                    key={doc.id}
                    className="hover:bg-[var(--dm-bg-elevated)]/55 transition-colors"
                  >
                    <td className="py-2.5 px-3.5 xl:px-4 max-w-0 w-full">
                      <div className="flex items-start gap-2.5 min-w-0">
                        {doc.mimeType === 'image/png' || doc.mimeType === 'image/jpeg' ? (
                          <ImageIcon
                            className="h-4 w-4 text-zinc-400 dark:text-zinc-500 shrink-0 mt-0.5"
                            aria-hidden="true"
                          />
                        ) : (
                          <FileText
                            className="h-4 w-4 text-zinc-400 dark:text-zinc-500 shrink-0 mt-0.5"
                            aria-hidden="true"
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          <Link
                            href={`/documents/${doc.id}`}
                            className="block truncate font-medium text-zinc-900 dark:text-zinc-100 hover:text-amber-700 dark:hover:text-amber-400 transition-colors"
                          >
                            {doc.title}
                          </Link>
                          <span className="block truncate text-xs text-zinc-500 dark:text-zinc-400 font-mono-tabular">
                            {doc.fileName}
                            <span className="xl:hidden font-sans">
                              {' '}
                              · {doc.category} · {formatShortDate(doc.uploadedAt)}
                            </span>
                            {doc.requiresOcr && doc.status !== 'ready' && (
                              <span className="font-sans text-amber-700 dark:text-amber-400">
                                {' '}
                                ·{' '}
                                {doc.ocrPagesTotal
                                  ? `OCR ${doc.ocrPagesCompleted ?? 0}/${doc.ocrPagesTotal} pp.`
                                  : 'OCR required'}
                              </span>
                            )}
                            {doc.ocrStatus === 'completed' && doc.status === 'ready' && (
                              <span className="font-sans text-emerald-700 dark:text-emerald-400">
                                {' '}
                                · OCR text ready
                              </span>
                            )}
                          </span>
                          {isFailedStatus(doc.status) &&
                            (doc.errorMessage || doc.ocrErrorMessage || doc.processingStageLabel) && (
                              <span className="block truncate text-xs text-red-700 dark:text-red-400 mt-0.5">
                                {doc.errorMessage ?? doc.ocrErrorMessage ?? doc.processingStageLabel}
                              </span>
                            )}
                          {isProcessingStatus(doc.status) && doc.processingStageLabel && (
                            <span className="block truncate text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                              {doc.processingStageLabel}
                            </span>
                          )}
                          {backendMode && authStatus === 'authenticated' && doc.status === 'ready' && (() => {
                            const emb = embeddingByDocId[doc.id];
                            if (!emb) return null;
                            return (
                              <span className="block truncate text-[11px] font-mono-tabular text-zinc-500 dark:text-zinc-400 mt-0.5">
                                Vectors: {emb.readyChunks}/{emb.totalChunks}
                                {emb.failedChunks > 0 ? ` · ${emb.failedChunks} failed` : ''}
                                {emb.jobStatus === 'processing' ? ' · Indexing...' : ''}
                              </span>
                            );
                          })()}
                        </div>
                      </div>
                    </td>
                    <td className="hidden xl:table-cell py-2.5 px-4 text-xs text-zinc-600 dark:text-zinc-300 whitespace-nowrap">
                      {doc.category}
                    </td>
                    <td className="hidden xl:table-cell py-2.5 px-4 text-xs text-zinc-500 dark:text-zinc-400 whitespace-nowrap">
                      {formatShortDate(doc.uploadedAt)}
                    </td>
                    <td className="py-2.5 px-2.5 xl:px-4 text-right text-xs font-mono-tabular text-zinc-700 dark:text-zinc-300 whitespace-nowrap">
                      {doc.pageCount > 0 ? doc.pageCount : '—'}
                    </td>
                    <td className="py-2.5 px-2.5 xl:px-4 text-right text-xs font-mono-tabular text-zinc-500 dark:text-zinc-400 whitespace-nowrap">
                      {formatFileSize(doc.fileSizeBytes)}
                    </td>
                    <td className="py-2.5 px-2.5 xl:px-4 whitespace-nowrap">
                      <StatusLabel status={doc.status} progress={doc.uploadProgress} />
                    </td>
                    <td className="py-2.5 px-3 xl:px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        {backendMode && authStatus === 'authenticated' && doc.status === 'ready' && activeProviderConfigured && (() => {
                          const emb = embeddingByDocId[doc.id];
                          const isBusy = Boolean(busyEmbeddingDocIds[doc.id]);
                          if (emb?.jobStatus === 'processing') {
                            return (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleCancelEmbedding(doc.id)}
                                aria-label={`Cancel vector indexing for ${doc.fileName}`}
                                className="inline-flex min-h-[36px] xl:min-h-[32px] items-center gap-1 rounded-md border border-red-600/30 px-2 text-xs font-medium text-red-700 dark:text-red-300 hover:bg-red-500/10 transition-colors cursor-pointer"
                              >
                                <Square className="h-3 w-3" aria-hidden="true" />
                                <span>Cancel</span>
                              </button>
                            );
                          }
                          if (!emb || emb.readyChunks < emb.totalChunks || emb.failedChunks > 0) {
                            return (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleEmbedDocument(doc.id)}
                                aria-label={`Index vectors for ${doc.fileName}`}
                                className="inline-flex min-h-[36px] xl:min-h-[32px] items-center gap-1 rounded-md border border-[var(--dm-border)] px-2 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-[var(--dm-bg-elevated)] transition-colors cursor-pointer"
                              >
                                {isBusy ? (
                                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                ) : (
                                  <Database className="h-3 w-3" aria-hidden="true" />
                                )}
                                <span>{emb?.failedChunks ? 'Retry Index' : 'Index'}</span>
                              </button>
                            );
                          }
                          return null;
                        })()}
                        {doc.status === 'ocr_processing' ? (
                          <button
                            type="button"
                            onClick={() => void cancelDocumentOcr(doc.id)}
                            aria-label={`Cancel OCR for ${doc.fileName}`}
                            className="inline-flex min-h-[36px] xl:min-h-[32px] items-center gap-1 rounded-md border border-red-600/30 px-2.5 text-xs font-medium text-red-700 dark:text-red-300 hover:bg-red-500/10 transition-colors cursor-pointer"
                          >
                            <Square className="h-3 w-3" aria-hidden="true" />
                            <span>Cancel OCR</span>
                          </button>
                        ) : doc.status === 'ocr_required' && backendMode ? (
                          <button
                            type="button"
                            onClick={() => void runDocumentOcr(doc.id)}
                            aria-label={`Run OCR for ${doc.fileName}`}
                            className="inline-flex min-h-[36px] xl:min-h-[32px] items-center gap-1 rounded-md border border-amber-600/35 bg-amber-500/10 px-2.5 text-xs font-medium text-amber-800 dark:text-amber-300 hover:bg-amber-500/20 transition-colors cursor-pointer"
                          >
                            <ScanText className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Run OCR</span>
                          </button>
                        ) : doc.status === 'ocr_failed' && backendMode ? (
                          <button
                            type="button"
                            onClick={() => void runDocumentOcr(doc.id, { retryFailedOnly: true })}
                            aria-label={`Retry failed OCR pages for ${doc.fileName}`}
                            className="inline-flex min-h-[36px] xl:min-h-[32px] items-center gap-1 rounded-md border border-red-600/30 px-2.5 text-xs font-medium text-red-700 dark:text-red-300 hover:bg-red-500/10 transition-colors cursor-pointer"
                          >
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Retry OCR</span>
                          </button>
                        ) : null}
                        {doc.status === 'failed' ? (
                          <button
                            type="button"
                            onClick={() => void retryDocumentProcessing(doc.id)}
                            aria-label={`Retry processing ${doc.fileName}`}
                            className="inline-flex min-h-[36px] xl:min-h-[32px] items-center gap-1 rounded-md border border-[var(--dm-border)] px-2.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-[var(--dm-bg-elevated)] transition-colors cursor-pointer"
                          >
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Retry</span>
                          </button>
                        ) : (
                          <Link
                            href={`/documents/${doc.id}`}
                            aria-label={`Preview ${doc.fileName}`}
                            className="inline-flex min-h-[36px] xl:min-h-[32px] items-center gap-1 rounded-md border border-[var(--dm-border)] px-2.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-[var(--dm-bg-elevated)] transition-colors"
                          >
                            <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Preview</span>
                          </Link>
                        )}
                        <button
                          type="button"
                          onClick={() => handleChatWithDoc(doc.id, doc.title)}
                          aria-label={`Ask AI about ${doc.fileName}`}
                          className="inline-flex min-h-[36px] xl:min-h-[32px] items-center gap-1 rounded-md border border-[var(--dm-border)] px-2.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-[var(--dm-bg-elevated)] transition-colors cursor-pointer"
                        >
                          <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Chat</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void deleteDocument(doc.id)}
                          aria-label={`Delete ${doc.fileName}`}
                          className="inline-flex min-h-[36px] min-w-[36px] xl:min-h-[32px] xl:min-w-[32px] items-center justify-center rounded-md text-zinc-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
