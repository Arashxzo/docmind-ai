'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  FileText,
  FolderOpen,
  Info,
  Loader2,
  MessageSquare,
  Plus,
  RotateCcw,
  Send,
} from 'lucide-react';
import { useWorkspace } from '@/context/WorkspaceContext';
import { buildSuggestedQuestions } from '@/lib/metrics';
import { formatTimeLabel } from '@/lib/format';
import { EmptyState } from '@/components/common/EmptyState';
import { buttonClasses, SURFACE_CARD_CLASS } from '@/components/ui/primitives';

export function ChatWorkspaceView({ conversationId }: { conversationId: string }) {
  const router = useRouter();
  const {
    documents,
    conversations,
    loadingConversationId,
    updateConversationDocuments,
    sendMessage,
    retryFailedMessage,
    createConversation,
    openUploadModal,
  } = useWorkspace();

  const conversation = useMemo(
    () => conversations.find((c) => c.id === conversationId) ?? null,
    [conversations, conversationId],
  );

  const [prompt, setPrompt] = useState('');
  const [selectorOpen, setSelectorOpen] = useState(false);
  const [simulateNextError, setSimulateNextError] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const selectorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [conversation?.messages.length, loadingConversationId]);

  useEffect(() => {
    if (!selectorOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (selectorRef.current && !selectorRef.current.contains(e.target as Node)) {
        setSelectorOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectorOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [selectorOpen]);

  if (!conversation) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16">
        <EmptyState
          dashed={false}
          icon={<MessageSquare className="h-5 w-5" aria-hidden="true" />}
          title="Conversation not found"
          description="This research thread may have been deleted or belongs to another session."
          actions={
            <button
              type="button"
              onClick={() => {
                const next = createConversation();
                router.push(`/chat/${next.id}`);
              }}
              className={buttonClasses('primary', 'md')}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Start New Chat</span>
            </button>
          }
        />
      </div>
    );
  }

  const selectedDocIds = conversation.documentIds;
  const selectedDocuments = documents.filter((d) => selectedDocIds.includes(d.id));
  const suggestedQuestions = buildSuggestedQuestions(selectedDocuments);
  const isLoading = loadingConversationId === conversation.id;

  const toggleDocumentScope = (docId: string) => {
    const exists = selectedDocIds.includes(docId);
    const nextIds = exists
      ? selectedDocIds.filter((id) => id !== docId)
      : [...selectedDocIds, docId];
    updateConversationDocuments(conversation.id, nextIds);
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!prompt.trim() || isLoading) return;
    const text = prompt;
    setPrompt('');
    const shouldFail = simulateNextError;
    setSimulateNextError(false);
    await sendMessage(conversation.id, text, selectedDocIds, {
      simulateError: shouldFail,
    });
  };

  const handleSelectSuggestion = (question: string) => {
    setPrompt(question);
    textareaRef.current?.focus();
  };

  return (
    <div className="flex flex-col h-[calc(100dvh-3.25rem)] overflow-x-clip max-w-[880px] mx-auto px-3 sm:px-6 lg:px-8">
      {/* Thread Header & Context Selector */}
      <div className="py-3.5 border-b border-[var(--dm-border)] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shrink-0">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <h1 className="font-display text-base sm:text-lg font-semibold text-zinc-900 dark:text-zinc-100 truncate">
              {conversation.title}
            </h1>
            {conversation.isSamplePreview && (
              <span className="text-[11px] font-medium text-amber-700 dark:text-amber-400 whitespace-nowrap shrink-0">
                Sample citations
              </span>
            )}
          </div>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            {selectedDocuments.length === 0
              ? 'No documents scoped · Select PDFs to focus retrieval'
              : `${selectedDocuments.length} ${
                  selectedDocuments.length === 1 ? 'document' : 'documents'
                } in context`}
          </p>
        </div>

        {/* Context Selector Dropdown */}
        <div ref={selectorRef} className="relative shrink-0">
          <button
            type="button"
            onClick={() => setSelectorOpen((o) => !o)}
            aria-expanded={selectorOpen}
            aria-haspopup="dialog"
            className="w-full sm:w-auto min-h-[44px] sm:min-h-[34px] inline-flex items-center justify-between sm:justify-start gap-2 rounded-md border border-[var(--dm-border-strong)] bg-[var(--dm-bg-surface)] hover:bg-[var(--dm-bg-elevated)] px-3 py-1.5 text-xs font-medium text-zinc-800 dark:text-zinc-100 transition-colors cursor-pointer whitespace-nowrap"
          >
            <span className="inline-flex items-center gap-2">
              <FileText className="h-3.5 w-3.5 text-amber-700 dark:text-amber-400" aria-hidden="true" />
              <span>
                Document Context ({selectedDocuments.length}/{documents.length})
              </span>
            </span>
            <ChevronDown className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
          </button>

          {selectorOpen && (
            <div
              role="dialog"
              aria-label="Scope PDF Context"
              className="absolute left-0 right-0 sm:left-auto sm:right-0 mt-2 sm:w-96 z-40 rounded-lg border border-[var(--dm-border-strong)] bg-[var(--dm-bg-surface)] shadow-xl overflow-hidden"
            >
              <div className="flex items-center justify-between px-4 py-2 border-b border-[var(--dm-border)]">
                <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  Scope PDF Context
                </span>
                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() =>
                      updateConversationDocuments(
                        conversation.id,
                        documents.map((d) => d.id),
                      )
                    }
                    className="min-h-[44px] sm:min-h-[32px] px-1.5 text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                  >
                    Select all
                  </button>
                  <button
                    type="button"
                    onClick={() => updateConversationDocuments(conversation.id, [])}
                    className="min-h-[44px] sm:min-h-[32px] px-1.5 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200 cursor-pointer"
                  >
                    Clear
                  </button>
                </div>
              </div>

              <div className="max-h-64 overflow-y-auto divide-y divide-[var(--dm-border)]">
                {documents.length === 0 ? (
                  <div className="p-4 text-center space-y-2">
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      No PDFs in library yet.
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectorOpen(false);
                        openUploadModal();
                      }}
                      className="min-h-[44px] sm:min-h-[36px] text-xs font-medium text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                    >
                      Upload a PDF
                    </button>
                  </div>
                ) : (
                  documents.map((doc) => {
                    const checked = selectedDocIds.includes(doc.id);
                    return (
                      <button
                        key={doc.id}
                        type="button"
                        onClick={() => toggleDocumentScope(doc.id)}
                        className="w-full min-h-[44px] flex items-start gap-3 px-4 py-2.5 text-left hover:bg-[var(--dm-bg-elevated)] transition-colors cursor-pointer"
                      >
                        <span
                          className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                            checked
                              ? 'bg-zinc-900 border-zinc-900 text-white dark:bg-zinc-100 dark:border-zinc-100 dark:text-zinc-950'
                              : 'border-[var(--dm-border-strong)] bg-transparent'
                          }`}
                        >
                          {checked && <Check className="h-3 w-3" aria-hidden="true" />}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-medium text-zinc-900 dark:text-zinc-100">
                            {doc.title}
                          </div>
                          <div className="text-[11px] text-zinc-500 dark:text-zinc-400 font-mono-tabular truncate">
                            {doc.fileName} · {doc.pageCount} pp.
                          </div>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              <div className="px-4 py-2 border-t border-[var(--dm-border)] bg-[var(--dm-bg-elevated)]/60 flex justify-end">
                <button
                  type="button"
                  onClick={() => setSelectorOpen(false)}
                  className={buttonClasses('primary', 'sm')}
                >
                  Done
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Active Document Scope Links */}
      {selectedDocuments.length > 0 && (
        <div className="py-1.5 border-b border-[var(--dm-border)] flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-500 dark:text-zinc-400 shrink-0">
          <span className="font-medium text-zinc-700 dark:text-zinc-300">Sources:</span>
          {selectedDocuments.map((doc) => (
            <Link
              key={doc.id}
              href={`/documents/${doc.id}`}
              className="inline-flex min-h-[36px] sm:min-h-[28px] items-center gap-1 hover:text-amber-700 dark:hover:text-amber-400 transition-colors"
            >
              <FileText className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="truncate max-w-[200px]">{doc.fileName}</span>
            </Link>
          ))}
        </div>
      )}

      {/* Research Thread Messages (No decorative bubbles) */}
      <div className="flex-1 min-h-0 overflow-y-auto py-4 sm:py-6">
        {conversation.messages.length === 0 ? (
          <div className="py-4 sm:py-8 space-y-6">
            <div className="rounded-lg border border-[var(--dm-border)] bg-[var(--dm-bg-surface)] p-4 sm:p-5 space-y-2.5">
              <div className="flex items-start gap-3">
                <div className="flex h-8 w-8 items-center justify-center rounded-md bg-[var(--dm-bg-elevated)] border border-[var(--dm-border)] text-zinc-700 dark:text-zinc-300 shrink-0">
                  <BookOpen className="h-4 w-4" aria-hidden="true" />
                </div>
                <div className="space-y-1">
                  <h2 className="font-display text-sm sm:text-base font-semibold text-zinc-900 dark:text-zinc-100">
                    Document-scoped research thread
                  </h2>
                  <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed max-w-[66ch]">
                    Select PDFs above and enter a question below. In Phase 1, your prompt and document scope are recorded cleanly without fabricating AI answers.
                  </p>
                </div>
              </div>

              {documents.length === 0 && (
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={openUploadModal}
                    className="min-h-[44px] sm:min-h-[34px] inline-flex items-center gap-2 rounded-md border border-[var(--dm-border-strong)] bg-[var(--dm-bg-elevated)] px-3 py-1.5 text-xs font-medium text-zinc-800 dark:text-zinc-100 cursor-pointer"
                  >
                    <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Upload PDFs first</span>
                  </button>
                </div>
              )}
            </div>

            {/* Suggested Prompts */}
            <div className="space-y-2">
              <div className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Suggested prompts
              </div>
              <div className="divide-y divide-[var(--dm-border)] rounded-lg border border-[var(--dm-border)] bg-[var(--dm-bg-surface)] overflow-hidden">
                {suggestedQuestions.map((question) => (
                  <button
                    key={question}
                    type="button"
                    onClick={() => handleSelectSuggestion(question)}
                    className="w-full min-h-[44px] text-left px-4 py-3 text-sm text-zinc-800 dark:text-zinc-200 hover:bg-[var(--dm-bg-elevated)] transition-colors cursor-pointer"
                  >
                    {question}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="divide-y divide-[var(--dm-border)]">
            {conversation.messages.map((msg) => {
              const isUser = msg.role === 'user';
              return (
                <article
                  key={msg.id}
                  className={`py-5 first:pt-2 space-y-2.5 ${
                    msg.isError ? 'bg-red-500/[0.04] px-3 -mx-3 rounded-md' : ''
                  }`}
                >
                  {/* Speaker Header */}
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-2 text-xs font-medium">
                      <span
                        className={`inline-flex h-5 w-5 items-center justify-center rounded text-[11px] font-semibold ${
                          isUser
                            ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                            : msg.isError
                              ? 'bg-red-600 text-white'
                              : 'bg-[var(--dm-bg-elevated)] border border-[var(--dm-border-strong)] text-zinc-800 dark:text-zinc-200'
                        }`}
                      >
                        {isUser ? 'U' : 'D'}
                      </span>
                      <span className="text-zinc-900 dark:text-zinc-100 flex items-center gap-1.5">
                        {msg.isError && (
                          <AlertTriangle className="h-3.5 w-3.5 text-red-600 dark:text-red-400" aria-hidden="true" />
                        )}
                        {msg.isPhase1Notice && (
                          <Info className="h-3.5 w-3.5 text-amber-700 dark:text-amber-400" aria-hidden="true" />
                        )}
                        <span>
                          {isUser
                            ? 'You'
                            : msg.isError
                              ? 'Retrieval Error'
                              : msg.isPhase1Notice
                                ? 'DocMind Phase 1 Notice'
                                : 'DocMind AI'}
                        </span>
                      </span>
                    </div>

                    <span className="text-[11px] font-mono-tabular text-zinc-500 dark:text-zinc-400">
                      {formatTimeLabel(msg.createdAt)}
                    </span>
                  </div>

                  {/* Readable prose column */}
                  <div
                    className={`pl-7 max-w-[72ch] text-sm sm:text-[15px] leading-relaxed whitespace-pre-wrap break-words ${
                      isUser
                        ? 'font-medium text-zinc-900 dark:text-zinc-100'
                        : msg.isError
                          ? 'text-red-800 dark:text-red-200'
                          : 'text-zinc-700 dark:text-zinc-300'
                    }`}
                  >
                    {msg.content}
                  </div>

                  {/* Error retry control */}
                  {msg.isError && msg.failedPrompt && (
                    <div className="pl-7 pt-1">
                      <button
                        type="button"
                        onClick={() => retryFailedMessage(conversation.id, msg.id)}
                        className="min-h-[44px] sm:min-h-[32px] inline-flex items-center gap-1.5 rounded-md border border-red-600/35 bg-red-500/10 hover:bg-red-500/20 px-3 py-1.5 text-xs font-medium text-red-700 dark:text-red-200 transition-colors cursor-pointer"
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Retry Request</span>
                      </button>
                    </div>
                  )}

                  {/* Clickable Reference Citations */}
                  {msg.citations && msg.citations.length > 0 && (
                    <div className="pl-7 pt-2 space-y-2">
                      <div className="text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                        References
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-w-[72ch]">
                        {msg.citations.map((cit, idx) => (
                          <Link
                            key={cit.id}
                            href={`/documents/${cit.documentId}?page=${cit.pageNumber}${
                              cit.highlightId ? `&highlight=${cit.highlightId}` : ''
                            }`}
                            className="group min-h-[44px] rounded-md border border-[var(--dm-border)] bg-[var(--dm-bg-surface)] hover:border-[var(--dm-border-strong)] p-3 transition-colors space-y-1"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-xs font-medium text-zinc-900 dark:text-zinc-100 group-hover:text-amber-700 dark:group-hover:text-amber-400">
                                [{idx + 1}] {cit.documentName}
                              </span>
                              <span className="inline-flex items-center gap-0.5 text-[11px] font-mono-tabular text-amber-700 dark:text-amber-400 shrink-0">
                                p.{cit.pageNumber}
                                <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                              </span>
                            </div>
                            <p className="text-xs text-zinc-600 dark:text-zinc-400 line-clamp-2 leading-relaxed">
                              &ldquo;{cit.excerpt}&rdquo;
                            </p>
                          </Link>
                        ))}
                      </div>
                    </div>
                  )}
                </article>
              );
            })}

            {isLoading && (
              <div aria-live="polite" className="py-5 flex items-center gap-2.5 text-sm text-zinc-600 dark:text-zinc-300">
                <Loader2 className="h-4 w-4 animate-spin text-amber-700 dark:text-amber-400" aria-hidden="true" />
                <span>Validating document scope...</span>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>
        )}
      </div>

      {/* Fixed/Anchored Minimal Composer (positioned cleanly above mobile keyboard) */}
      <form
        onSubmit={handleSubmit}
        className="bg-[var(--dm-bg-canvas)] py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] border-t border-[var(--dm-border)] shrink-0"
      >
        <div className="rounded-lg border border-[var(--dm-border-strong)] bg-[var(--dm-bg-surface)] focus-within:ring-2 focus-within:ring-zinc-500/40 transition-shadow">
          <textarea
            ref={textareaRef}
            rows={2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            placeholder="Ask a question about your selected PDFs..."
            aria-label="Message input"
            className="w-full resize-none bg-transparent px-3.5 pt-2.5 pb-1.5 text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none"
          />

          <div className="flex items-center justify-between gap-3 px-3 pb-2 pt-1">
            <label className="min-h-[44px] sm:min-h-[36px] inline-flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={simulateNextError}
                onChange={(e) => setSimulateNextError(e.target.checked)}
                className="h-4 w-4 rounded border-zinc-400 text-zinc-900 focus:ring-zinc-500"
              />
              <span>Simulate retrieval error</span>
            </label>

            <button
              type="submit"
              disabled={!prompt.trim() || isLoading}
              className={buttonClasses('primary', 'sm', 'px-4')}
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Send</span>
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
