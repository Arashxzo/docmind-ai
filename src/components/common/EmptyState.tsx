'use client';

import React from 'react';
import { SURFACE_CARD_CLASS } from '@/components/ui/primitives';

interface EmptyStateProps {
  icon: React.ReactNode;
  title: string;
  description: string;
  actions?: React.ReactNode;
  dashed?: boolean;
  className?: string;
}

export function EmptyState({
  icon,
  title,
  description,
  actions,
  dashed = true,
  className = '',
}: EmptyStateProps) {
  return (
    <section
      className={`${SURFACE_CARD_CLASS} ${
        dashed ? 'border-dashed border-[var(--dm-border-strong)]' : ''
      } px-5 py-12 text-center ${className}`.trim()}
    >
      <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-md bg-[var(--dm-bg-elevated)] border border-[var(--dm-border)] text-zinc-600 dark:text-zinc-300">
        {icon}
      </div>
      <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
        {title}
      </h2>
      <p className="mx-auto mt-1.5 max-w-md text-sm text-zinc-600 dark:text-zinc-400 leading-relaxed">
        {description}
      </p>
      {actions && (
        <div className="mt-5 flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-2.5">
          {actions}
        </div>
      )}
    </section>
  );
}
