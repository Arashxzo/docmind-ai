import React from 'react';

export function DocMindLogo({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5 shrink-0">
      <div className="flex h-7 w-7 items-center justify-center rounded-md bg-[var(--dm-bg-surface)] border border-[var(--dm-border-strong)] text-zinc-900 dark:text-zinc-100 shrink-0">
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M6 3.5h8.2L18.5 7.8V20.5H6V3.5Z"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
          <path
            d="M14 3.5V8h4.5"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
          <path
            d="M9 12.5h6M9 16h4"
            stroke="var(--dm-accent)"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
        </svg>
      </div>
      {!compact && (
        <span className="font-display text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 whitespace-nowrap shrink-0">
          DocMind AI
        </span>
      )}
    </div>
  );
}
