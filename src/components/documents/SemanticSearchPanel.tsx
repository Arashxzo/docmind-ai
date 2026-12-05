'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  BookOpen,
  Loader2,
  Search,
  Settings,
} from 'lucide-react';
import {
  buttonClasses,
  INPUT_CONTROL_CLASS,
  SELECT_CONTROL_CLASS,
  SURFACE_CARD_CLASS,
} from '@/components/ui/primitives';
import type { PdfDocument } from '@/types';

interface SemanticMatchItem {
  chunkId: string;
  documentId: string;
  documentTitle: string;
  fileName: string;
  pageNumber: number;
  chunkIndex: number;
  content: string;
  similarity: number;
  providerId: string;
  model: string;
  dimensions: number;
}

interface SemanticSearchApiResponse {
  query: string;
  providerId: string;
  model: string;
  dimensions: number;
  matches: SemanticMatchItem[];
  error?: string;
  code?: string;
}

export function SemanticSearchPanel({ documents }: { documents: PdfDocument[] }) {
  const [query, setQuery] = useState('');
  const [topK, setTopK] = useState('8');
  const [scopeDocId, setScopeDocId] = useState('all');
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [result, setResult] = useState<SemanticSearchApiResponse | null>(null);

  const readyDocs = documents.filter((d) => d.status === 'ready');

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;

    setSearching(true);
    setError(null);
    try {
      const res = await fetch('/api/rag/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: trimmed,
          topK: Number.parseInt(topK, 10) || 8,
          documentIds: scopeDocId === 'all' ? undefined : [scopeDocId],
        }),
      });

      const data = (await res.json().catch(() => null)) as SemanticSearchApiResponse | null;
      if (!res.ok || !data) {
        setResult(null);
        setError({
          message: data?.error || 'Semantic retrieval request failed.',
          code: data?.code,
        });
        return;
      }

      setResult(data);
    } catch {
      setResult(null);
      setError({ message: 'Network error while running semantic vector search.' });
    } finally {
      setSearching(false);
    }
  };

  return (
    <section
      aria-label="Semantic Vector Search"
      className={`${SURFACE_CARD_CLASS} p-3.5 sm:p-4 space-y-3.5`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-xs sm:text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Semantic Vector Search
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Search indexed PDF passages by meaning across your workspace using pgvector cosine similarity.
          </p>
        </div>
        {result && (
          <span className="text-[11px] font-mono-tabular text-zinc-500 dark:text-zinc-400">
            {result.model} · {result.dimensions}d · {result.matches.length}{' '}
            {result.matches.length === 1 ? 'match' : 'matches'}
          </span>
        )}
      </div>

      <form onSubmit={handleSearch} className="flex flex-col lg:flex-row gap-2.5">
        <div className="relative flex-1 min-w-0">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-zinc-400"
            aria-hidden="true"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Ask or search a concept across indexed PDFs (e.g., termination liability cap)..."
            aria-label="Semantic search query"
            className={`${INPUT_CONTROL_CLASS} pl-9`}
          />
        </div>

        <div className="grid grid-cols-2 sm:flex items-center gap-2 shrink-0">
          <select
            aria-label="Scope semantic search by document"
            value={scopeDocId}
            onChange={(e) => setScopeDocId(e.target.value)}
            className={`${SELECT_CONTROL_CLASS} max-w-[200px]`}
          >
            <option value="all">All Indexed PDFs</option>
            {readyDocs.map((doc) => (
              <option key={doc.id} value={doc.id}>
                {doc.title}
              </option>
            ))}
          </select>

          <select
            aria-label="Top K matches"
            value={topK}
            onChange={(e) => setTopK(e.target.value)}
            className={`${SELECT_CONTROL_CLASS} font-mono-tabular`}
          >
            <option value="5">Top 5</option>
            <option value="8">Top 8</option>
            <option value="12">Top 12</option>
            <option value="20">Top 20</option>
          </select>

          <button
            type="submit"
            disabled={searching || !query.trim()}
            className={buttonClasses('primary', 'sm', 'col-span-2 sm:col-span-1')}
          >
            {searching ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Search className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>Search</span>
          </button>
        </div>
      </form>

      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-600/25 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-800 dark:text-red-200"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error.message}</span>
          </div>
          {error.code === 'EMBEDDING_NOT_CONFIGURED' && (
            <Link href="/settings#embedding-providers" className={buttonClasses('secondary', 'sm')}>
              <Settings className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Configure Provider</span>
            </Link>
          )}
        </div>
      )}

      {result && result.matches.length === 0 && (
        <div className="rounded-md border border-[var(--dm-border)] bg-[var(--dm-bg-elevated)]/60 px-3.5 py-3 text-xs text-zinc-600 dark:text-zinc-400">
          No indexed chunks matched your query under the active embedding model ({result.model}). Ensure your ready documents are indexed for this model.
        </div>
      )}

      {result && result.matches.length > 0 && (
        <div className="divide-y divide-[var(--dm-border)] rounded-md border border-[var(--dm-border)] bg-[var(--dm-bg-elevated)]/45 overflow-hidden">
          {result.matches.map((match) => (
            <div key={match.chunkId} className="p-3 sm:p-3.5 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 flex items-center gap-2 text-xs">
                  <span className="font-medium text-zinc-900 dark:text-zinc-100 truncate">
                    {match.documentTitle}
                  </span>
                  <span className="font-mono-tabular text-zinc-500 dark:text-zinc-400 shrink-0">
                    p. {match.pageNumber}
                  </span>
                  <span className="font-mono-tabular text-amber-700 dark:text-amber-400 shrink-0">
                    sim {match.similarity.toFixed(3)}
                  </span>
                </div>
                <Link
                  href={`/documents/${match.documentId}?page=${match.pageNumber}`}
                  className="inline-flex items-center gap-1 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:text-amber-700 dark:hover:text-amber-400 shrink-0"
                >
                  <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Open Page {match.pageNumber}</span>
                </Link>
              </div>
              <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-300 line-clamp-3">
                {match.content}
              </p>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
