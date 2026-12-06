'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  FileText,
  Info,
  Loader2,
  MessageSquare,
  RotateCcw,
  ScanText,
  Send,
  Settings,
  Square,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useWorkspace } from '@/context/WorkspaceContext';
import { clampPageNumber, formatFileSize, formatShortDate, formatTimeLabel } from '@/lib/format';
import { StatusLabel } from '@/components/common/StatusLabel';
import { EmptyState } from '@/components/common/EmptyState';
import { MarkdownRenderer } from '@/components/chat/MarkdownRenderer';
import { buttonClasses, SURFACE_CARD_CLASS } from '@/components/ui/primitives';
import { isProcessingStatus, type SourceCitation } from '@/types';

export function DocumentViewerView({ documentId }: { documentId: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const {
    documents,
    conversations,
    backendMode,
    loadingConversationId,
    getDocumentBlob,
    retryDocumentProcessing,
    runDocumentOcr,
    cancelDocumentOcr,
    createConversation,
    sendMessage,
    stopGeneration,
    retryFailedMessage,
  } = useWorkspace();

  const document = useMemo(
    () => documents.find((d) => d.id === documentId) ?? null,
    [documents, documentId],
  );

  const initialPageParam = Number(searchParams.get('page') ?? '1');
  const highlightParam = searchParams.get('highlight') ?? '';

  const [currentPage, setCurrentPage] = useState<number>(
    Number.isFinite(initialPageParam) && initialPageParam > 0 ? initialPageParam : 1,
  );
  const [activeHighlightId, setActiveHighlightId] = useState<string>(highlightParam);
  const [zoomPercent, setZoomPercent] = useState<number>(100);
  const [previewMode, setPreviewMode] = useState<'structured' | 'native'>('structured');
  const [mobilePanel, setMobilePanel] = useState<'reader' | 'sources' | 'chat'>('reader');
  const [desktopSideTab, setDesktopSideTab] = useState<'sources' | 'chat'>('sources');
  const [splitPrompt, setSplitPrompt] = useState('');
  const [splitConvId, setSplitConvId] = useState<string | null>(null);

  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [blobStatus, setBlobStatus] = useState<'idle' | 'loading' | 'ready' | 'missing' | 'error'>('idle');

  // Load PDF binary blob from IndexedDB on demand and clean up object URL on unmount/change
  useEffect(() => {
    if (!document) return;

    let active = true;
    let createdUrl: string | null = null;

    if (document.isSeedFixture) {
      setBlobUrl(null);
      setBlobStatus('missing');
      setPreviewMode('structured');
      return;
    }

    setBlobStatus('loading');
    void getDocumentBlob(document.id)
      .then((blob) => {
        if (!active) return;
        if (!blob || blob.size === 0) {
          setBlobUrl(null);
          setBlobStatus('missing');
          setPreviewMode('structured');
          return;
        }
        createdUrl = URL.createObjectURL(blob);
        setBlobUrl(createdUrl);
        setBlobStatus('ready');
      })
      .catch(() => {
        if (!active) return;
        setBlobUrl(null);
        setBlobStatus('error');
        setPreviewMode('structured');
      });

    return () => {
      active = false;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [document?.id, document?.isSeedFixture, document?.status, getDocumentBlob]);

  useEffect(() => {
    if (document) {
      const target = clampPageNumber(initialPageParam || 1, Math.max(1, document.pageCount));
      setCurrentPage(target);
    }
  }, [document?.id, document?.pageCount, initialPageParam]);

  useEffect(() => {
    if (highlightParam) {
      setActiveHighlightId(highlightParam);
    }
  }, [highlightParam]);

  const activeSplitConversation = useMemo(() => {
    if (splitConvId) {
      return conversations.find((c) => c.id === splitConvId) ?? null;
    }
    return conversations.find((c) => c.documentIds.includes(documentId)) ?? null;
  }, [conversations, documentId, splitConvId]);

  if (!document) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16">
        <EmptyState
          dashed={false}
          icon={<FileText className="h-5 w-5" aria-hidden="true" />}
          title="Document not found"
          description="This PDF may have been removed from your local workspace library."
          actions={
            <Link href="/documents" className={buttonClasses('primary', 'md')}>
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              <span>Back to Documents</span>
            </Link>
          }
        />
      </div>
    );
  }

  const isImageDocument =
    document.mimeType === 'image/png' || document.mimeType === 'image/jpeg';
  const totalPages = Math.max(1, document.pageCount);
  const allHighlights = document.pages.flatMap((page) => page.highlights ?? []);
  const currentSection = document.pages.find((p) => p.pageNumber === currentPage) ?? null;

  const handlePageChange = (nextPage: number) => {
    setCurrentPage(clampPageNumber(nextPage, totalPages));
  };

  const handleSelectHighlight = (hlId: string, pageNumber: number) => {
    setActiveHighlightId(hlId);
    handlePageChange(pageNumber);
    setPreviewMode('structured');
    setMobilePanel('reader');
  };

  const handleCitationNavigate = (cit: SourceCitation) => {
    if (cit.documentId === document.id) {
      handleSelectHighlight(cit.highlightId ?? '', cit.pageNumber);
    } else {
      router.push(
        `/documents/${encodeURIComponent(cit.documentId)}?page=${cit.pageNumber}${
          cit.highlightId ? `&highlight=${encodeURIComponent(cit.highlightId)}` : ''
        }`,
      );
    }
  };

  const handleOpenFullChat = () => {
    if (activeSplitConversation) {
      router.push(`/chat/${activeSplitConversation.id}`);
      return;
    }
    const conv = createConversation([document.id], `Review: ${document.title}`);
    router.push(`/chat/${conv.id}`);
  };

  const handleSendSplitMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = splitPrompt.trim();
    if (!trimmed) return;
    setSplitPrompt('');

    let targetConv = activeSplitConversation;
    if (!targetConv) {
      targetConv = createConversation([document.id], `Review: ${document.title}`);
      setSplitConvId(targetConv.id);
    }

    await sendMessage(targetConv.id, trimmed, [document.id]);
  };

  const renderHighlightedContent = (text: string, highlights = currentSection?.highlights ?? []) => {
    const activeHl =
      highlights.find((h) => h.id === activeHighlightId) ?? highlights[0] ?? null;

    if (!activeHl) {
      return <span>{text}</span>;
    }

    const idx = text.toLowerCase().indexOf(activeHl.excerpt.slice(0, 28).toLowerCase());
    if (idx === -1) {
      return (
        <>
          <span>{text}</span>
          <div className="mt-4 rounded-md border border-amber-700/25 bg-amber-500/10 p-3.5 text-sm text-zinc-900 dark:text-zinc-100">
            <div className="text-xs font-medium text-amber-800 dark:text-amber-300 mb-1">
              Referenced Passage · {activeHl.label}
            </div>
            <p className="leading-relaxed">{activeHl.excerpt}</p>
          </div>
        </>
      );
    }

    const before = text.slice(0, idx);
    let matchEnd = Math.min(text.length, idx + activeHl.excerpt.length);
    while (matchEnd < text.length && !/\s/.test(text[matchEnd])) {
      matchEnd += 1;
    }
    const matched = text.slice(idx, matchEnd);
    const after = text.slice(matchEnd);

    return (
      <>
        <span>{before}</span>
        <mark className="rounded-xs bg-amber-200/75 dark:bg-amber-500/25 text-zinc-950 dark:text-amber-50 px-1 py-0.5 ring-1 ring-amber-700/25 dark:ring-amber-400/35">
          {matched}
        </mark>
        <span>{after}</span>
      </>
    );
  };

  const splitLoading =
    activeSplitConversation != null && loadingConversationId === activeSplitConversation.id;

  const sourcesAndInfoPanel = (
    <div className="space-y-4">
      {/* Source References */}
      <div className="rounded-lg border border-[var(--dm-border)] bg-[var(--dm-bg-surface)] overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--dm-border)]">
          <div className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-amber-700 dark:text-amber-400" aria-hidden="true" />
            <h2 className="font-display text-xs font-semibold uppercase tracking-wide text-zinc-700 dark:text-zinc-300">
              Source References
            </h2>
          </div>
          <span className="font-mono-tabular text-xs text-zinc-500 dark:text-zinc-400">
            {allHighlights.length}
          </span>
        </div>

        {allHighlights.length === 0 ? (
          <div className="p-4 text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
            No source passages anchored yet. Once retrieval queries match chunks from this document, cited page spans will appear here.
          </div>
        ) : (
          <div className="divide-y divide-[var(--dm-border)]">
            {allHighlights.map((hl) => {
              const isActive =
                activeHighlightId === hl.id ||
                (!activeHighlightId && hl.pageNumber === currentPage);
              return (
                <button
                  key={hl.id}
                  type="button"
                  onClick={() => handleSelectHighlight(hl.id, hl.pageNumber)}
                  className={`w-full min-h-[44px] text-left px-4 py-3 transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-amber-500/10'
                      : 'hover:bg-[var(--dm-bg-elevated)]/65'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="text-xs font-medium text-amber-800 dark:text-amber-300">
                      {hl.label}
                    </span>
                    <span className="text-[11px] font-mono-tabular text-zinc-500 dark:text-zinc-400">
                      Page {hl.pageNumber}
                    </span>
                  </div>
                  <p className="text-xs text-zinc-600 dark:text-zinc-300 leading-relaxed line-clamp-3">
                    &ldquo;{hl.excerpt}&rdquo;
                  </p>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Document Information */}
      <div className="rounded-lg border border-[var(--dm-border)] bg-[var(--dm-bg-surface)] overflow-hidden">
        <div className="flex items-center gap-2 px-4 py-3 border-b border-[var(--dm-border)]">
          <FileText className="h-4 w-4 text-zinc-500 dark:text-zinc-400" aria-hidden="true" />
          <h2 className="font-display text-xs font-semibold uppercase tracking-wide text-zinc-700 dark:text-zinc-300">
            Document Details
          </h2>
        </div>

        <dl className="divide-y divide-[var(--dm-border)] text-xs">
          <div className="flex items-center justify-between gap-4 px-4 py-2.5">
            <dt className="text-zinc-500 dark:text-zinc-400">File Name</dt>
            <dd className="font-mono-tabular text-zinc-900 dark:text-zinc-100 truncate max-w-[190px]">
              {document.fileName}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4 px-4 py-2.5">
            <dt className="text-zinc-500 dark:text-zinc-400">Collection</dt>
            <dd className="text-zinc-900 dark:text-zinc-100">{document.category}</dd>
          </div>
          <div className="flex items-center justify-between gap-4 px-4 py-2.5">
            <dt className="text-zinc-500 dark:text-zinc-400">Page Count</dt>
            <dd className="font-mono-tabular text-zinc-900 dark:text-zinc-100">
              {document.pageCount > 0
                ? `${document.pageCount} ${document.pageCount === 1 ? 'page' : 'pages'}`
                : 'Pending'}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4 px-4 py-2.5">
            <dt className="text-zinc-500 dark:text-zinc-400">File Size</dt>
            <dd className="font-mono-tabular text-zinc-900 dark:text-zinc-100">
              {formatFileSize(document.fileSizeBytes)}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4 px-4 py-2.5">
            <dt className="text-zinc-500 dark:text-zinc-400">Format</dt>
            <dd className="font-mono-tabular text-zinc-900 dark:text-zinc-100">
              {document.mimeType === 'image/png'
                ? 'PNG Image'
                : document.mimeType === 'image/jpeg'
                  ? 'JPEG Image'
                  : 'PDF Document'}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4 px-4 py-2.5">
            <dt className="text-zinc-500 dark:text-zinc-400">Extraction / OCR</dt>
            <dd className="text-zinc-900 dark:text-zinc-100">
              {document.status === 'ocr_failed' ? (
                <span className="text-red-700 dark:text-red-400 font-medium">
                  OCR failed ({document.ocrPagesCompleted ?? 0}/{document.ocrPagesTotal ?? document.ocrRequiredPages?.length ?? 1})
                </span>
              ) : document.status === 'ocr_processing' ? (
                <span className="text-amber-700 dark:text-amber-400 font-medium">
                  Running OCR ({document.ocrPagesCompleted ?? 0}/{document.ocrPagesTotal ?? document.ocrRequiredPages?.length ?? 1})
                </span>
              ) : document.requiresOcr && document.status !== 'ready' ? (
                <span className="text-amber-700 dark:text-amber-400 font-medium">
                  OCR required
                </span>
              ) : document.ocrStatus === 'completed' ? (
                <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                  OCR completed ({document.ocrPagesCompleted ?? document.ocrPagesTotal ?? 1} pp.)
                </span>
              ) : document.isSeedFixture ? (
                'Sample fixture'
              ) : (
                'Native PDF text'
              )}
            </dd>
          </div>
          {typeof document.chunkCount === 'number' && !document.isSeedFixture && (
            <div className="flex items-center justify-between gap-4 px-4 py-2.5">
              <dt className="text-zinc-500 dark:text-zinc-400">Text Chunks</dt>
              <dd className="font-mono-tabular text-zinc-900 dark:text-zinc-100">
                {document.chunkCount} {document.chunkCount === 1 ? 'chunk' : 'chunks'}
              </dd>
            </div>
          )}
          <div className="flex items-center justify-between gap-4 px-4 py-2.5">
            <dt className="text-zinc-500 dark:text-zinc-400">Uploaded</dt>
            <dd className="text-zinc-900 dark:text-zinc-100">
              {formatShortDate(document.uploadedAt)}
            </dd>
          </div>
          <div className="px-4 py-2.5 space-y-1">
            <dt className="text-zinc-500 dark:text-zinc-400">
              {backendMode ? 'Object Storage Key' : 'Local Storage Ref'}
            </dt>
            <dd
              title={document.storageKey}
              className="font-mono-tabular text-[11px] text-zinc-600 dark:text-zinc-300 truncate"
            >
              {document.storageKey}
            </dd>
          </div>
        </dl>
      </div>
    </div>
  );

  const splitChatPanel = (
    <div className="rounded-lg border border-[var(--dm-border)] bg-[var(--dm-bg-surface)] flex flex-col h-[520px] lg:h-[620px] overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--dm-border)] shrink-0">
        <div className="min-w-0">
          <h2 className="font-display text-xs font-semibold uppercase tracking-wide text-zinc-700 dark:text-zinc-300">
            Document Research Chat
          </h2>
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate mt-0.5">
            Scoped to {document.fileName}
          </p>
        </div>
        <button
          type="button"
          onClick={handleOpenFullChat}
          className="min-h-[36px] text-xs font-medium text-amber-700 dark:text-amber-400 hover:underline shrink-0 cursor-pointer"
        >
          Full view
        </button>
      </div>

      <div className="flex-1 overflow-y-auto divide-y divide-[var(--dm-border)]">
        {!activeSplitConversation || activeSplitConversation.messages.length === 0 ? (
          <div className="p-4 text-xs text-zinc-500 dark:text-zinc-400 space-y-2 leading-relaxed">
            <p>
              Ask a question while reading this document side-by-side. DocMind retrieves matching chunks from this PDF and jumps directly to cited pages.
            </p>
          </div>
        ) : (
          activeSplitConversation.messages.map((msg) => (
            <div
              key={msg.id}
              className={`p-4 space-y-2 ${msg.isError ? 'bg-red-500/[0.04]' : ''}`}
            >
              <div className="flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400">
                <span className="font-medium text-zinc-800 dark:text-zinc-200 inline-flex items-center gap-1">
                  {msg.isError && <AlertTriangle className="h-3 w-3 text-red-600 dark:text-red-400" />}
                  {msg.isPhase1Notice && <Info className="h-3 w-3 text-amber-600 dark:text-amber-400" />}
                  {msg.role === 'user'
                    ? 'You'
                    : msg.isError
                      ? 'RAG Error'
                      : 'DocMind AI'}
                  {msg.isStreaming && (
                    <Loader2 className="h-3 w-3 animate-spin text-amber-600 dark:text-amber-400" />
                  )}
                </span>
                <span className="font-mono-tabular">{formatTimeLabel(msg.createdAt)}</span>
              </div>
              {msg.role === 'user' || msg.isError ? (
                <p
                  className={`text-xs leading-relaxed whitespace-pre-wrap ${
                    msg.isError
                      ? 'text-red-800 dark:text-red-200'
                      : 'text-zinc-800 dark:text-zinc-200 font-medium'
                  }`}
                >
                  {msg.content}
                </p>
              ) : msg.content.length === 0 && msg.isStreaming ? (
                <p className="text-xs text-zinc-500 dark:text-zinc-400 italic">
                  Searching document vectors...
                </p>
              ) : (
                <MarkdownRenderer
                  content={msg.content}
                  citations={msg.citations}
                  onCitationClick={handleCitationNavigate}
                  className="text-xs leading-relaxed text-zinc-700 dark:text-zinc-300"
                />
              )}
              {msg.isError && msg.failedPrompt && activeSplitConversation && (
                <button
                  type="button"
                  onClick={() => void retryFailedMessage(activeSplitConversation.id, msg.id)}
                  className="inline-flex min-h-[36px] items-center gap-1 rounded border border-red-600/35 bg-red-500/10 px-2.5 py-1 text-[11px] font-medium text-red-700 dark:text-red-200 hover:bg-red-500/20 cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                  <span>Retry</span>
                </button>
              )}
              {msg.citations && msg.citations.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {msg.citations.map((cit, idx) => (
                    <button
                      key={cit.id}
                      type="button"
                      onClick={() => handleCitationNavigate(cit)}
                      className="inline-flex min-h-[44px] sm:min-h-[32px] items-center gap-1 rounded border border-[var(--dm-border)] bg-[var(--dm-bg-elevated)] px-2.5 py-1 text-[11px] font-mono-tabular text-amber-800 dark:text-amber-300 hover:border-amber-600/40 cursor-pointer"
                    >
                      <span>
                        [{idx + 1}] p.{cit.pageNumber}
                        {cit.extractionSource === 'ocr' ? ' · OCR' : ''}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))
        )}
        {splitLoading && !activeSplitConversation?.messages.some((m) => m.isStreaming) && (
          <div className="p-4 flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>Searching document vectors...</span>
          </div>
        )}
      </div>

      <form
        onSubmit={handleSendSplitMessage}
        className="p-3 border-t border-[var(--dm-border)] bg-[var(--dm-bg-elevated)]/50 shrink-0"
      >
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={splitPrompt}
            onChange={(e) => setSplitPrompt(e.target.value)}
            placeholder="Ask about this document..."
            aria-label="Ask about this document"
            className="flex-1 min-w-0 min-h-[44px] sm:min-h-[36px] rounded-md bg-[var(--dm-bg-surface)] border border-[var(--dm-border)] px-3 text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-500"
          />
          {splitLoading && activeSplitConversation ? (
            <button
              type="button"
              onClick={() => stopGeneration(activeSplitConversation.id)}
              aria-label="Stop generating"
              className="min-h-[44px] min-w-[44px] sm:min-h-[36px] sm:min-w-[36px] inline-flex items-center justify-center rounded-md border border-[var(--dm-border-strong)] bg-[var(--dm-bg-surface)] hover:bg-[var(--dm-bg-elevated)] text-zinc-800 dark:text-zinc-100 transition-colors cursor-pointer shrink-0"
            >
              <Square className="h-3 w-3 fill-current" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!splitPrompt.trim() || splitLoading}
              aria-label="Send split chat prompt"
              className="min-h-[44px] min-w-[44px] sm:min-h-[36px] sm:min-w-[36px] inline-flex items-center justify-center rounded-md bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white disabled:opacity-40 text-white dark:text-zinc-950 transition-colors cursor-pointer shrink-0"
            >
              <Send className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </form>
    </div>
  );

  return (
    <div className="mx-auto max-w-[1360px] px-3 sm:px-6 lg:px-8 py-4 sm:py-6 space-y-4">
      {/* Compact Viewer Toolbar */}
      <div className={`${SURFACE_CARD_CLASS} flex flex-col lg:flex-row lg:items-center justify-between gap-3 px-3.5 sm:px-4 py-3`}>
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          <Link
            href="/documents"
            aria-label="Back to Documents"
            className="inline-flex min-h-[44px] min-w-[44px] lg:min-h-[34px] lg:min-w-[34px] items-center justify-center rounded-md border border-[var(--dm-border)] bg-[var(--dm-bg-elevated)] text-zinc-700 dark:text-zinc-200 hover:bg-black/[0.05] dark:hover:bg-white/[0.06] transition-colors shrink-0"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2.5 min-w-0">
              <h1 className="font-display text-sm sm:text-base font-semibold text-zinc-900 dark:text-zinc-100 truncate max-w-full">
                {document.title}
              </h1>
              <StatusLabel status={document.status} progress={document.uploadProgress} />
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              <span className="font-mono-tabular truncate max-w-[200px] sm:max-w-none">
                {document.fileName}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono-tabular">
                {document.pageCount > 0 ? `${document.pageCount} pp.` : 'Pending'}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono-tabular">{formatFileSize(document.fileSizeBytes)}</span>
            </div>
          </div>
        </div>

        {/* Page, zoom, and split controls */}
        <div className="flex flex-wrap items-center justify-between lg:justify-end gap-2 shrink-0">
          <div className="inline-flex items-center gap-1 rounded-md border border-[var(--dm-border)] bg-[var(--dm-bg-elevated)] p-0.5">
            <button
              type="button"
              onClick={() => handlePageChange(currentPage - 1)}
              disabled={currentPage <= 1}
              aria-label="Previous page"
              className="inline-flex min-h-[44px] min-w-[44px] sm:min-h-[30px] sm:min-w-[30px] items-center justify-center rounded text-zinc-700 dark:text-zinc-200 disabled:opacity-40 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] cursor-pointer disabled:cursor-not-allowed"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span className="px-2 text-xs font-mono-tabular text-zinc-700 dark:text-zinc-200 whitespace-nowrap">
              {currentPage} / {totalPages}
            </span>
            <button
              type="button"
              onClick={() => handlePageChange(currentPage + 1)}
              disabled={currentPage >= totalPages}
              aria-label="Next page"
              className="inline-flex min-h-[44px] min-w-[44px] sm:min-h-[30px] sm:min-w-[30px] items-center justify-center rounded text-zinc-700 dark:text-zinc-200 disabled:opacity-40 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] cursor-pointer disabled:cursor-not-allowed"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          <div className="hidden sm:inline-flex items-center gap-1 rounded-md border border-[var(--dm-border)] bg-[var(--dm-bg-elevated)] p-0.5">
            <button
              type="button"
              onClick={() => setZoomPercent((z) => Math.max(85, z - 10))}
              aria-label="Zoom out"
              className="inline-flex min-h-[44px] min-w-[44px] lg:min-h-[30px] lg:min-w-[30px] items-center justify-center rounded text-zinc-700 dark:text-zinc-200 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] cursor-pointer"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <span className="px-1.5 text-xs font-mono-tabular text-zinc-700 dark:text-zinc-200 w-11 text-center">
              {zoomPercent}%
            </span>
            <button
              type="button"
              onClick={() => setZoomPercent((z) => Math.min(125, z + 10))}
              aria-label="Zoom in"
              className="inline-flex min-h-[44px] min-w-[44px] lg:min-h-[30px] lg:min-w-[30px] items-center justify-center rounded text-zinc-700 dark:text-zinc-200 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] cursor-pointer"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={handleOpenFullChat}
            className={buttonClasses('primary', 'sm')}
          >
            <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Open in Chat</span>
          </button>
        </div>
      </div>

      {/* Narrow-screen Mobile Switcher (< lg) */}
      <div
        role="tablist"
        aria-label="Document viewer sections"
        className={`lg:hidden grid grid-cols-3 gap-1 ${SURFACE_CARD_CLASS} p-1`}
      >
        {(
          [
            { id: 'reader', label: 'Reader' },
            { id: 'sources', label: `Sources (${allHighlights.length})` },
            { id: 'chat', label: 'Split Chat' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={mobilePanel === tab.id}
            onClick={() => setMobilePanel(tab.id)}
            className={`min-h-[44px] rounded text-xs font-medium transition-colors cursor-pointer ${
              mobilePanel === tab.id
                ? 'bg-[var(--dm-btn-primary-bg)] text-[var(--dm-btn-primary-text)]'
                : 'text-zinc-600 dark:text-zinc-400'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Responsive Split-Screen Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* PDF Preview Surface */}
        <section
          aria-label="PDF preview surface"
          className={`lg:col-span-7 xl:col-span-8 rounded-lg border border-[var(--dm-border)] bg-[var(--dm-bg-surface)] overflow-hidden ${
            mobilePanel === 'reader' ? 'block' : 'hidden lg:block'
          }`}
        >
          {/* Mode bar when binary is stored in S3 or IndexedDB */}
          {blobStatus === 'ready' && blobUrl && (
            <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-[var(--dm-border)] bg-[var(--dm-bg-elevated)]/65">
              <span className="text-xs text-zinc-600 dark:text-zinc-400 truncate">
                {backendMode
                  ? `Stored ${isImageDocument ? 'image' : 'PDF binary'} loaded from S3 object storage`
                  : `Stored ${isImageDocument ? 'image' : 'PDF binary'} loaded from IndexedDB`}
              </span>
              <div className="inline-flex items-center gap-1 rounded bg-[var(--dm-bg-surface)] p-0.5 border border-[var(--dm-border)] shrink-0">
                <button
                  type="button"
                  onClick={() => setPreviewMode('structured')}
                  className={`rounded px-2.5 py-1 text-xs font-medium cursor-pointer ${
                    previewMode === 'structured'
                      ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                      : 'text-zinc-600 dark:text-zinc-400'
                  }`}
                >
                  {isImageDocument ? 'OCR Text' : 'Page Text'}
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewMode('native')}
                  className={`rounded px-2.5 py-1 text-xs font-medium cursor-pointer ${
                    previewMode === 'native'
                      ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                      : 'text-zinc-600 dark:text-zinc-400'
                  }`}
                >
                  {isImageDocument ? 'Original Image' : 'Native PDF'}
                </button>
              </div>
            </div>
          )}

          {blobStatus === 'loading' && !document.isSeedFixture && (
            <div className="flex items-center gap-2 px-4 py-2 text-xs text-zinc-500 dark:text-zinc-400 border-b border-[var(--dm-border)] bg-[var(--dm-bg-elevated)]/40">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              <span>
                {backendMode
                  ? 'Loading document file from object storage...'
                  : 'Loading stored file from IndexedDB...'}
              </span>
            </div>
          )}

          {blobStatus === 'error' && !document.isSeedFixture && (
            <div className="flex items-center gap-2 px-4 py-2.5 text-xs text-red-700 dark:text-red-300 border-b border-[var(--dm-border)] bg-red-500/10">
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                Unable to load the stored source binary. Extracted page text remains viewable below.
              </span>
            </div>
          )}

          {blobUrl && previewMode === 'native' ? (
            isImageDocument ? (
              <div className="min-h-[420px] sm:min-h-[600px] w-full bg-zinc-950 p-4 sm:p-6 flex items-center justify-center">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={blobUrl}
                  alt={document.fileName}
                  className="max-h-[620px] w-auto max-w-full object-contain rounded border border-zinc-800"
                />
              </div>
            ) : (
              <div className="h-[520px] sm:h-[660px] w-full bg-zinc-950">
                <object
                  key={`${blobUrl}-${currentPage}`}
                  data={`${blobUrl}#page=${currentPage}`}
                  type="application/pdf"
                  className="h-full w-full"
                >
                  <div className="p-6 text-center text-sm text-zinc-400">
                    Browser PDF viewer unavailable. Switch to &ldquo;Page Text&rdquo; view above.
                  </div>
                </object>
              </div>
            )
          ) : (
            <div className="p-3 sm:p-8 bg-[var(--dm-bg-elevated)]/55 min-h-[480px] sm:min-h-[600px] flex justify-center">
              <article
                style={{
                  fontSize: `${Math.round((15 * zoomPercent) / 100)}px`,
                }}
                className="w-full max-w-[68ch] rounded-md border border-[var(--dm-border)] bg-[var(--dm-bg-surface)] p-5 sm:p-10 space-y-5"
              >
                <div className="flex items-center justify-between gap-2 border-b border-[var(--dm-border)] pb-3 text-xs text-zinc-500 dark:text-zinc-400">
                  <span className="truncate font-medium">{document.fileName}</span>
                  <div className="inline-flex items-center gap-2 shrink-0 font-mono-tabular">
                    {currentSection?.ocrStatus === 'completed' ||
                    currentSection?.extractionSource === 'ocr' ? (
                      <span className="text-amber-700 dark:text-amber-400 font-medium">OCR</span>
                    ) : currentSection?.ocrStatus === 'failed' ? (
                      <span className="text-red-700 dark:text-red-400 font-medium">OCR Failed</span>
                    ) : currentSection?.ocrStatus === 'pending' ||
                      currentSection?.ocrStatus === 'processing' ? (
                      <span className="text-amber-700 dark:text-amber-400 font-medium">
                        OCR Pending
                      </span>
                    ) : currentSection?.extractionSource === 'native' ? (
                      <span>Native PDF</span>
                    ) : null}
                    <span>
                      Page {currentPage} of {totalPages}
                    </span>
                  </div>
                </div>

                {/* Processing / Failure / OCR Control Banners */}
                {document.status === 'failed' && (
                  <div
                    role="alert"
                    className="rounded-md border border-red-600/25 bg-red-500/10 p-4 space-y-3 text-xs text-red-800 dark:text-red-200"
                  >
                    <div className="flex items-start gap-2.5">
                      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                      <div className="space-y-1">
                        <div className="font-medium">Document extraction failed</div>
                        <p className="leading-relaxed">
                          {document.errorMessage ??
                            document.processingStageLabel ??
                            'Unable to extract text from this document.'}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void retryDocumentProcessing(document.id)}
                      className={buttonClasses('secondary', 'sm')}
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Retry Extraction</span>
                    </button>
                  </div>
                )}

                {document.status === 'ocr_failed' && (
                  <div
                    role="alert"
                    className="rounded-md border border-red-600/25 bg-red-500/10 p-4 space-y-3 text-xs text-red-800 dark:text-red-200"
                  >
                    <div className="flex items-start gap-2.5">
                      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                      <div className="space-y-1">
                        <div className="font-medium">
                          OCR failed or partially completed (
                          {document.ocrPagesCompleted ?? 0}/
                          {document.ocrPagesTotal ??
                            document.ocrRequiredPages?.length ??
                            totalPages}{' '}
                          pages)
                        </div>
                        <p className="leading-relaxed">
                          {document.ocrErrorMessage ??
                            document.errorMessage ??
                            'One or more pages failed OCR extraction. Retry only the failed pages without repeating succeeded pages.'}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {backendMode && (
                        <button
                          type="button"
                          onClick={() => void runDocumentOcr(document.id, { retryFailedOnly: true })}
                          className={buttonClasses('primary', 'sm')}
                        >
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Retry Failed Pages</span>
                        </button>
                      )}
                      {backendMode && (
                        <Link
                          href="/settings#ocr-providers"
                          className={buttonClasses('secondary', 'sm')}
                        >
                          <Settings className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>OCR Settings</span>
                        </Link>
                      )}
                      {blobUrl && (
                        <button
                          type="button"
                          onClick={() => setPreviewMode('native')}
                          className={buttonClasses('secondary', 'sm')}
                        >
                          <span>{isImageDocument ? 'View Original Image' : 'View Native PDF'}</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {isProcessingStatus(document.status) && !document.isSeedFixture && (
                  <div className="rounded-md border border-amber-600/25 bg-amber-500/10 p-4 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-800 dark:text-amber-300">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Loader2 className="h-4 w-4 animate-spin shrink-0" aria-hidden="true" />
                      <span>
                        {document.processingStageLabel ?? 'Processing document pages...'}
                        {document.status === 'ocr_processing' && document.ocrPagesTotal
                          ? ` (${document.ocrPagesCompleted ?? 0}/${document.ocrPagesTotal} pages)`
                          : ''}
                      </span>
                    </div>
                    {document.status === 'ocr_processing' && (
                      <button
                        type="button"
                        onClick={() => void cancelDocumentOcr(document.id)}
                        className={buttonClasses('secondary', 'sm', 'text-red-700 dark:text-red-300')}
                      >
                        <Square className="h-3 w-3" aria-hidden="true" />
                        <span>Cancel OCR</span>
                      </button>
                    )}
                  </div>
                )}

                {document.status === 'ocr_required' && (
                  <div
                    role="status"
                    className="rounded-md border border-amber-600/25 bg-amber-500/10 p-4 space-y-3 text-xs text-amber-900 dark:text-amber-200"
                  >
                    <div className="flex items-start gap-2.5">
                      <ScanText
                        className="h-4 w-4 shrink-0 mt-0.5 text-amber-700 dark:text-amber-400"
                        aria-hidden="true"
                      />
                      <div className="space-y-1">
                        <div className="font-medium">
                          {isImageDocument
                            ? 'Image uploaded — ready for cloud OCR extraction'
                            : 'Scanned or low-text PDF pages detected — OCR required'}
                        </div>
                        <p className="leading-relaxed text-amber-800/90 dark:text-amber-200/90">
                          {isImageDocument
                            ? 'Run OCR with your configured online OCR provider to extract text, generate embeddings, and cite this image in research chat.'
                            : backendMode
                              ? `Pages needing OCR: ${
                                  document.ocrRequiredPages && document.ocrRequiredPages.length > 0
                                    ? document.ocrRequiredPages.join(', ')
                                    : `1–${totalPages}`
                                }. Native PDF pages with embedded text are preserved automatically without redundant OCR.`
                              : 'This PDF contains scanned pages without an embedded text layer. Connect the self-hosted backend and an online OCR provider in Settings to run OCR.'}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {backendMode && (
                        <button
                          type="button"
                          onClick={() => void runDocumentOcr(document.id)}
                          className={buttonClasses('primary', 'sm')}
                        >
                          <ScanText className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Run OCR</span>
                        </button>
                      )}
                      {backendMode && (
                        <Link
                          href="/settings#ocr-providers"
                          className={buttonClasses('secondary', 'sm')}
                        >
                          <Settings className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>OCR Settings</span>
                        </Link>
                      )}
                      {blobUrl && (
                        <button
                          type="button"
                          onClick={() => setPreviewMode('native')}
                          className={buttonClasses('secondary', 'sm')}
                        >
                          <span>
                            {isImageDocument ? 'View Original Image' : 'View Native PDF Pages'}
                          </span>
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Extracted Page Content */}
                <div className="space-y-3.5">
                  <h2 className="font-display text-lg sm:text-xl font-semibold text-zinc-900 dark:text-zinc-100 break-words">
                    {currentSection?.heading ?? `Page ${currentPage} · ${document.title}`}
                  </h2>

                  {currentSection ? (
                    currentSection.isEmpty || currentSection.content.trim().length === 0 ? (
                      <p className="text-sm italic text-zinc-500 dark:text-zinc-400 leading-relaxed">
                        {currentSection.ocrError
                          ? `Page ${currentPage} OCR failed: ${currentSection.ocrError}`
                          : document.requiresOcr
                            ? `Page ${currentPage} has no extracted text yet.`
                            : `Page ${currentPage} has no extractable text content.`}
                      </p>
                    ) : (
                      <div className="leading-relaxed text-zinc-700 dark:text-zinc-300 break-words whitespace-pre-wrap">
                        {renderHighlightedContent(
                          currentSection.content,
                          currentSection.highlights,
                        )}
                      </div>
                    )
                  ) : (
                    <p className="text-sm text-zinc-500 dark:text-zinc-400 leading-relaxed">
                      {document.isSeedFixture
                        ? 'This sample fixture only stores representative excerpt pages.'
                        : 'Extracted text for this page is not available.'}
                    </p>
                  )}
                </div>

                <div className="pt-5 border-t border-[var(--dm-border)] space-y-2 text-xs text-zinc-500 dark:text-zinc-400">
                  <div className="font-medium text-zinc-700 dark:text-zinc-300">
                    Document Summary
                  </div>
                  <p className="leading-relaxed">{document.summary}</p>
                </div>
              </article>
            </div>
          )}
        </section>

        {/* Right Split-Screen Panel (Sources & Info OR Split Chat on Desktop; Tabbed on Mobile) */}
        <aside className="lg:col-span-5 xl:col-span-4 space-y-4">
          <div
            role="tablist"
            aria-label="Inspector panel mode"
            className="hidden lg:grid grid-cols-2 gap-1 rounded-md border border-[var(--dm-border)] bg-[var(--dm-bg-surface)] p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={desktopSideTab === 'sources'}
              onClick={() => setDesktopSideTab('sources')}
              className={`min-h-[34px] rounded text-xs font-medium transition-colors cursor-pointer ${
                desktopSideTab === 'sources'
                  ? 'bg-[var(--dm-bg-elevated)] text-zinc-950 dark:text-zinc-50 border border-[var(--dm-border)]'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 border border-transparent'
              }`}
            >
              Sources & Details
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={desktopSideTab === 'chat'}
              onClick={() => setDesktopSideTab('chat')}
              className={`min-h-[34px] rounded text-xs font-medium transition-colors cursor-pointer ${
                desktopSideTab === 'chat'
                  ? 'bg-[var(--dm-bg-elevated)] text-zinc-950 dark:text-zinc-50 border border-[var(--dm-border)]'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 border border-transparent'
              }`}
            >
              Split Research Chat
            </button>
          </div>

          <div className={mobilePanel === 'sources' ? 'block lg:hidden' : 'hidden'}>
            {sourcesAndInfoPanel}
          </div>
          <div className={mobilePanel === 'chat' ? 'block lg:hidden' : 'hidden'}>
            {splitChatPanel}
          </div>

          <div className="hidden lg:block">
            {desktopSideTab === 'sources' ? sourcesAndInfoPanel : splitChatPanel}
          </div>
        </aside>
      </div>
    </div>
  );
}
