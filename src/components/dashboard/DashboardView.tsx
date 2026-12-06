'use client';

import React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowRight,
  BookOpen,
  FileText,
  FolderOpen,
  MessageSquare,
  Plus,
  RotateCcw,
  Upload,
} from 'lucide-react';
import { useWorkspace } from '@/context/WorkspaceContext';
import { formatFileSize, formatShortDate } from '@/lib/format';
import { StatusLabel } from '@/components/common/StatusLabel';
import { PageHeader } from '@/components/common/PageHeader';
import { EmptyState } from '@/components/common/EmptyState';
import { buttonClasses, SURFACE_CARD_CLASS } from '@/components/ui/primitives';

export function DashboardView() {
  const router = useRouter();
  const {
    documents,
    conversations,
    settings,
    metrics,
    isHydrated,
    backendMode,
    profileLoadStatus,
    openUploadModal,
    createConversation,
    restoreSeedWorkspace,
  } = useWorkspace();

  const isCompact = settings.appearance.density === 'compact';
  const rowPad = isCompact ? 'px-4 py-2.5' : 'px-4 sm:px-5 py-3.5';
  const recentDocuments = documents.slice(0, 5);
  const recentConversations = [...conversations]
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
    .slice(0, 4);
  const firstName = settings.profile.fullName.trim().split(/\s+/)[0];
  const dashboardTitle =
    profileLoadStatus === 'loading' ? (
      <span
        role="status"
        aria-label="Loading profile"
        className="inline-flex items-center gap-2"
      >
        <span>Welcome back,</span>
        <span className="h-6 w-24 animate-pulse rounded bg-zinc-200 dark:bg-zinc-700" />
      </span>
    ) : profileLoadStatus === 'error' || !firstName ? (
      'Welcome back'
    ) : (
      `Welcome back, ${firstName}`
    );

  const handleStartScopedChat = (docId: string, title: string) => {
    const conv = createConversation([docId], `Review: ${title}`);
    router.push(`/chat/${conv.id}`);
  };

  const handleNewChat = () => {
    const conv = createConversation();
    router.push(`/chat/${conv.id}`);
  };

  const summaryCells = [
    {
      label: 'Documents',
      value: metrics.totalDocuments.toString(),
      sub: `${metrics.readyDocuments} ready`,
    },
    {
      label: 'Total Pages',
      value: metrics.totalPages.toLocaleString('en-US'),
      sub: formatFileSize(metrics.totalStorageBytes),
    },
    {
      label: 'Conversations',
      value: metrics.totalConversations.toString(),
      sub: `${metrics.totalMessages} messages`,
    },
    {
      label: 'Processing',
      value: metrics.processingDocuments.toString(),
      sub: `${new Set(documents.map((d) => d.category)).size} collections`,
    },
  ];

  return (
    <div className="mx-auto max-w-[1160px] px-3 sm:px-6 lg:px-8 py-5 sm:py-7 space-y-6">
      {/* Compact Workspace Header */}
      <PageHeader
        title={dashboardTitle}
        subtitle="Manage your PDF library, inspect source passages, and prepare document-scoped research threads."
        actions={
          <div className="grid grid-cols-2 sm:flex sm:items-center gap-2.5 w-full sm:w-auto">
            <button
              type="button"
              onClick={openUploadModal}
              className={buttonClasses('primary', 'md')}
            >
              <Upload className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Upload Document</span>
            </button>
            <button
              type="button"
              onClick={handleNewChat}
              className={buttonClasses('secondary', 'md')}
            >
              <Plus className="h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
              <span>New Chat</span>
            </button>
          </div>
        }
      />

      {/* Restrained Linear-style summary bar */}
      <section aria-label="Workspace statistics">
        {!isHydrated ? (
          <div className="h-[74px] rounded-lg border border-[var(--dm-border)] bg-[var(--dm-bg-surface)] animate-pulse" />
        ) : (
          <div className="grid grid-cols-2 md:grid-cols-4 divide-y md:divide-y-0 md:divide-x divide-[var(--dm-border)] rounded-lg border border-[var(--dm-border)] bg-[var(--dm-bg-surface)] overflow-hidden">
            {summaryCells.map((cell, index) => (
              <div
                key={cell.label}
                className={`px-4 py-3 ${
                  index % 2 === 1 ? 'border-l md:border-l-0 border-[var(--dm-border)]' : ''
                }`}
              >
                <div className="text-xs text-zinc-500 dark:text-zinc-400">{cell.label}</div>
                <div className="mt-1 flex items-baseline justify-between gap-2">
                  <span className="font-mono-tabular text-lg font-semibold text-zinc-900 dark:text-zinc-100">
                    {cell.value}
                  </span>
                  <span className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                    {cell.sub}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Loading / Empty Library vs Populated Workspace */}
      {!isHydrated ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className={`lg:col-span-7 ${SURFACE_CARD_CLASS} h-[280px] animate-pulse`} />
          <div className={`lg:col-span-5 ${SURFACE_CARD_CLASS} h-[240px] animate-pulse`} />
        </div>
      ) : documents.length === 0 ? (
        <EmptyState
          icon={<FolderOpen className="h-5 w-5" aria-hidden="true" />}
          title="Your document library is empty"
          description="Upload a PDF contract, specification, or report to test document reading, library organization, and scoped research threads."
          actions={
            <>
              <button
                type="button"
                onClick={openUploadModal}
                className={buttonClasses('primary', 'md')}
              >
                <Upload className="h-4 w-4" aria-hidden="true" />
                <span>Upload First PDF</span>
              </button>
              {!backendMode && (
                <button
                  type="button"
                  onClick={restoreSeedWorkspace}
                  className={buttonClasses('secondary', 'md')}
                >
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  <span>Load Sample Documents</span>
                </button>
              )}
            </>
          }
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Recent Documents */}
          <section className={`lg:col-span-7 ${SURFACE_CARD_CLASS} overflow-hidden`}>
            <div className="flex items-center justify-between px-4 sm:px-5 py-3 border-b border-[var(--dm-border)]">
              <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Recent Documents
              </h2>
              <Link
                href="/documents"
                className="inline-flex min-h-[36px] items-center gap-1 text-xs font-medium text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100 whitespace-nowrap"
              >
                <span>View all</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>

            <div className="divide-y divide-[var(--dm-border)]">
              {recentDocuments.map((doc) => (
                <div
                  key={doc.id}
                  className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${rowPad} hover:bg-[var(--dm-bg-elevated)]/65 transition-colors`}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText
                        className="h-4 w-4 text-zinc-400 dark:text-zinc-500 shrink-0"
                        aria-hidden="true"
                      />
                      <Link
                        href={`/documents/${doc.id}`}
                        className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100 hover:text-amber-700 dark:hover:text-amber-400 transition-colors"
                      >
                        {doc.title}
                      </Link>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-zinc-500 dark:text-zinc-400 pl-6">
                      <span>{doc.category}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular">
                        {doc.pageCount > 0 ? `${doc.pageCount} pp.` : 'Pending'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular">{formatFileSize(doc.fileSizeBytes)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatShortDate(doc.uploadedAt)}</span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-2.5 pl-6 sm:pl-0 shrink-0">
                    <StatusLabel status={doc.status} progress={doc.uploadProgress} />
                    <div className="flex items-center gap-1.5">
                      <Link
                        href={`/documents/${doc.id}`}
                        aria-label={`Read ${doc.title}`}
                        className="inline-flex min-h-[44px] sm:min-h-[32px] items-center gap-1.5 rounded-md border border-[var(--dm-border)] px-3 sm:px-2.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-[var(--dm-bg-elevated)] transition-colors whitespace-nowrap"
                      >
                        <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Read</span>
                      </Link>
                      <button
                        type="button"
                        onClick={() => handleStartScopedChat(doc.id, doc.title)}
                        aria-label={`Ask AI about ${doc.title}`}
                        className="inline-flex min-h-[44px] sm:min-h-[32px] items-center gap-1.5 rounded-md border border-[var(--dm-border)] px-3 sm:px-2.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-[var(--dm-bg-elevated)] transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Ask</span>
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Recent Conversations */}
          <section className={`lg:col-span-5 ${SURFACE_CARD_CLASS} overflow-hidden`}>
            <div className="flex items-center justify-between px-4 sm:px-5 py-3 border-b border-[var(--dm-border)]">
              <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Recent Conversations
              </h2>
              <Link
                href="/chat"
                className="inline-flex min-h-[36px] items-center gap-1 text-xs font-medium text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100 whitespace-nowrap"
              >
                <span>All threads</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>

            {recentConversations.length === 0 ? (
              <div className="px-5 py-8 text-center space-y-3">
                <p className="text-sm text-zinc-600 dark:text-zinc-400">
                  No active conversations yet.
                </p>
                <button
                  type="button"
                  onClick={handleNewChat}
                  className="min-h-[44px] sm:min-h-[36px] inline-flex items-center gap-2 rounded-md border border-[var(--dm-border-strong)] px-3.5 py-2 text-xs font-medium text-zinc-800 dark:text-zinc-100 hover:bg-[var(--dm-bg-elevated)] transition-colors cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Start Conversation</span>
                </button>
              </div>
            ) : (
              <div className="divide-y divide-[var(--dm-border)]">
                {recentConversations.map((conv) => (
                  <Link
                    key={conv.id}
                    href={`/chat/${conv.id}`}
                    className={`block ${rowPad} min-h-[44px] hover:bg-[var(--dm-bg-elevated)]/65 transition-colors`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                          {conv.title}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                          <span className="font-mono-tabular">
                            {conv.messages.length} {conv.messages.length === 1 ? 'msg' : 'msgs'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono-tabular">
                            {conv.documentIds.length} {conv.documentIds.length === 1 ? 'PDF' : 'PDFs'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{formatShortDate(conv.updatedAt)}</span>
                        </div>
                      </div>
                      <ArrowRight
                        className="h-4 w-4 text-zinc-400 shrink-0 mt-0.5"
                        aria-hidden="true"
                      />
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
