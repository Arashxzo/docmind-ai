'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight, MessageSquare, Plus, Search, Trash2 } from 'lucide-react';
import { useWorkspace } from '@/context/WorkspaceContext';
import { filterConversations } from '@/lib/filters';
import { formatShortDate } from '@/lib/format';
import { PageHeader } from '@/components/common/PageHeader';
import { EmptyState } from '@/components/common/EmptyState';
import { buttonClasses, INPUT_CONTROL_CLASS, SURFACE_CARD_CLASS } from '@/components/ui/primitives';

export function ChatIndexView() {
  const router = useRouter();
  const { conversations, createConversation, deleteConversation } = useWorkspace();
  const [search, setSearch] = useState('');
  const [deletingConversationId, setDeletingConversationId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const filtered = useMemo(
    () => filterConversations(conversations, search),
    [conversations, search],
  );

  const handleCreateChat = () => {
    const conv = createConversation();
    router.push(`/chat/${conv.id}`);
  };

  return (
    <div className="mx-auto max-w-[960px] px-3 sm:px-6 lg:px-8 py-5 sm:py-7 space-y-5">
      <PageHeader
        title="Conversations"
        subtitle="Review document research threads or start a new scoped session."
        actions={
          <button
            type="button"
            onClick={handleCreateChat}
            className={buttonClasses('primary', 'md')}
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>New Chat</span>
          </button>
        }
      />

      {deleteError && (
        <p role="alert" className="rounded-md border border-red-600/25 bg-red-500/10 px-4 py-2.5 text-xs text-red-800 dark:text-red-200">
          {deleteError}
        </p>
      )}

      <div className="relative max-w-md">
        <Search
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-zinc-400"
          aria-hidden="true"
        />
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search conversations..."
          aria-label="Search conversations"
          className={`${INPUT_CONTROL_CLASS} bg-[var(--dm-bg-surface)] pl-9`}
        />
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          icon={<MessageSquare className="h-5 w-5" aria-hidden="true" />}
          title={
            conversations.length === 0
              ? 'No conversations started yet'
              : 'No matching conversations'
          }
          description={
            conversations.length === 0
              ? 'Create a conversation to select PDF context and draft queries.'
              : 'Try a different keyword or start a new thread.'
          }
          actions={
            <button
              type="button"
              onClick={handleCreateChat}
              className={buttonClasses('primary', 'md')}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Start New Chat</span>
            </button>
          }
        />
      ) : (
        <div className={`${SURFACE_CARD_CLASS} divide-y divide-[var(--dm-border)] overflow-hidden`}>
          {filtered.map((conv) => (
            <div
              key={conv.id}
              className="flex items-center justify-between gap-3 px-4 py-3.5 hover:bg-[var(--dm-bg-elevated)]/65 transition-colors"
            >
              <Link href={`/chat/${conv.id}`} className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                    {conv.title}
                  </span>
                  {conv.isSamplePreview && (
                    <span className="text-[11px] font-medium text-amber-700 dark:text-amber-400 shrink-0">
                      Sample citations
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                  <span className="font-mono-tabular">
                    {conv.messages.length} {conv.messages.length === 1 ? 'message' : 'messages'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">
                    {conv.documentIds.length} {conv.documentIds.length === 1 ? 'PDF' : 'PDFs'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>Updated {formatShortDate(conv.updatedAt)}</span>
                </div>
              </Link>

              <div className="flex items-center gap-1.5 shrink-0">
                <Link
                  href={`/chat/${conv.id}`}
                  className="min-h-[44px] sm:min-h-[32px] inline-flex items-center gap-1 rounded-md border border-[var(--dm-border)] px-3 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-[var(--dm-bg-elevated)] transition-colors"
                >
                  <span>Open</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
                <button
                  type="button"
                  disabled={deletingConversationId !== null}
                  onClick={async () => {
                    setDeletingConversationId(conv.id);
                    setDeleteError(null);
                    try {
                      await deleteConversation(conv.id);
                    } catch (error) {
                      setDeleteError(
                        error instanceof Error
                          ? error.message
                          : 'Failed to delete conversation. Please retry.',
                      );
                    } finally {
                      setDeletingConversationId(null);
                    }
                  }}
                  aria-label={`Delete conversation ${conv.title}`}
                  className="min-h-[44px] min-w-[44px] sm:min-h-[32px] sm:min-w-[32px] inline-flex items-center justify-center rounded-md text-zinc-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer disabled:cursor-wait disabled:opacity-50"
                >
                  <Trash2 className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
