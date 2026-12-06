'use client';

import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';
import { type DocumentProcessingStatus, isProcessingStatus } from '@/types';

const STATUS_META: Record<
  DocumentProcessingStatus,
  { label: string; textClass: string; icon: 'check' | 'spin' | 'error' }
> = {
  ready: {
    label: 'Ready',
    textClass: 'text-emerald-700 dark:text-emerald-400',
    icon: 'check',
  },
  uploading: {
    label: 'Uploading',
    textClass: 'text-zinc-700 dark:text-zinc-300',
    icon: 'spin',
  },
  validating: {
    label: 'Validating',
    textClass: 'text-amber-700 dark:text-amber-400',
    icon: 'spin',
  },
  extracting: {
    label: 'Extracting',
    textClass: 'text-amber-700 dark:text-amber-400',
    icon: 'spin',
  },
  ocr_required: {
    label: 'OCR Required',
    textClass: 'text-amber-700 dark:text-amber-400',
    icon: 'error',
  },
  ocr_processing: {
    label: 'Running OCR',
    textClass: 'text-amber-700 dark:text-amber-400',
    icon: 'spin',
  },
  ocr_completed: {
    label: 'OCR Done',
    textClass: 'text-emerald-700 dark:text-emerald-400',
    icon: 'check',
  },
  indexing: {
    label: 'Indexing',
    textClass: 'text-amber-700 dark:text-amber-400',
    icon: 'spin',
  },
  saving: {
    label: 'Saving',
    textClass: 'text-zinc-700 dark:text-zinc-300',
    icon: 'spin',
  },
  ocr_failed: {
    label: 'OCR Failed',
    textClass: 'text-red-700 dark:text-red-400',
    icon: 'error',
  },
  failed: {
    label: 'Failed',
    textClass: 'text-red-700 dark:text-red-400',
    icon: 'error',
  },
};

export function StatusLabel({
  status,
  progress,
}: {
  status: DocumentProcessingStatus;
  progress?: number;
}) {
  const meta = STATUS_META[status] ?? STATUS_META.failed;
  const showPercent = isProcessingStatus(status) && typeof progress === 'number' && progress > 0;

  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${meta.textClass}`}>
      {meta.icon === 'check' && <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
      {meta.icon === 'spin' && (
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />
      )}
      {meta.icon === 'error' && <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
      <span>
        {meta.label}
        {showPercent ? ` (${progress}%)` : ''}
      </span>
    </span>
  );
}
