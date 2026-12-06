'use client';

import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, FileUp, Upload, X } from 'lucide-react';
import { useWorkspace } from '@/context/WorkspaceContext';
import { formatFileSize } from '@/lib/format';
import { formatLimitMb } from '@/lib/pdf/validation';
import { StatusLabel } from '@/components/common/StatusLabel';
import { buttonClasses, SELECT_CONTROL_CLASS } from '@/components/ui/primitives';
import { isFailedStatus, isProcessingStatus } from '@/types';

const CATEGORIES = ['Financial', 'Legal', 'Technical', 'Research', 'Operations'];

export function UploadDocumentModal() {
  const {
    isUploadModalOpen,
    closeUploadModal,
    uploadPdfFiles,
    documents,
    backendMode,
    maxUploadSizeBytes,
    maxOcrPages,
  } = useWorkspace();
  const [selectedCategory, setSelectedCategory] = useState<string>('Research');
  const [isDragging, setIsDragging] = useState(false);
  const [isCheckingFiles, setIsCheckingFiles] = useState(false);
  const [feedback, setFeedback] = useState<{
    accepted: number;
    errors: string[];
    duplicates: string[];
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const categorySelectId = useId();

  const handleClose = useCallback(() => {
    setFeedback(null);
    closeUploadModal();
  }, [closeUploadModal]);

  useEffect(() => {
    if (!isUploadModalOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isUploadModalOpen, handleClose]);

  if (!isUploadModalOpen) return null;

  const activeQueue = documents
    .filter(
      (d) =>
        !d.isSeedFixture &&
        (isProcessingStatus(d.status) || isFailedStatus(d.status) || d.status === 'ocr_required'),
    )
    .slice(0, 4);

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setIsCheckingFiles(true);
    try {
      const files = Array.from(fileList);
      const result = await uploadPdfFiles(files, selectedCategory);
      setFeedback(result);
    } finally {
      setIsCheckingFiles(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/50"
      role="dialog"
      aria-modal="true"
      aria-labelledby="upload-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div className="w-full sm:max-w-lg rounded-t-xl sm:rounded-lg bg-[var(--dm-bg-surface)] border-t sm:border border-[var(--dm-border-strong)] shadow-xl overflow-hidden max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-[var(--dm-border)] shrink-0">
          <div>
            <h2
              id="upload-modal-title"
              className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100"
            >
              Upload Documents
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
              Validate PDFs and images, extract native text, and prepare OCR for scanned pages.
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close upload dialog"
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-black/[0.05] dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 space-y-4 overflow-y-auto">
          {/* Category selector */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <label
              htmlFor={categorySelectId}
              className="text-xs font-medium text-zinc-700 dark:text-zinc-300"
            >
              Collection
            </label>
            <select
              id={categorySelectId}
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
              className={`${SELECT_CONTROL_CLASS} w-full sm:w-auto text-sm`}
            >
              {CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>

          {/* Full-width mobile dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              void handleFiles(e.dataTransfer.files);
            }}
            className={`rounded-lg border border-dashed p-5 sm:p-7 text-center transition-colors ${
              isDragging
                ? 'border-amber-600 bg-amber-500/10'
                : 'border-[var(--dm-border-strong)] bg-[var(--dm-bg-elevated)]'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
              multiple
              aria-label="Select PDF or image files"
              className="sr-only"
              onChange={(e) => {
                void handleFiles(e.target.files);
                e.target.value = '';
              }}
            />

            <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-md bg-[var(--dm-bg-surface)] border border-[var(--dm-border)] text-zinc-700 dark:text-zinc-300">
              <FileUp className="h-5 w-5" aria-hidden="true" />
            </div>

            <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
              Drop PDF, PNG, or JPEG files here, or choose from device
            </p>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
              Supports .pdf, .png, .jpg, and .jpeg up to {formatLimitMb(maxUploadSizeBytes)} per file
              {maxOcrPages ? ` · up to ${maxOcrPages} pages` : ''}
            </p>

            <button
              type="button"
              disabled={isCheckingFiles}
              onClick={() => fileInputRef.current?.click()}
              className={buttonClasses('primary', 'md', 'mt-4 w-full sm:w-auto px-5')}
            >
              <Upload className="h-4 w-4" aria-hidden="true" />
              <span>{isCheckingFiles ? 'Validating files...' : 'Choose Files'}</span>
            </button>
          </div>

          {/* Feedback */}
          {feedback && (
            <div className="space-y-2">
              {feedback.accepted > 0 && (
                <div className="flex items-start gap-2.5 rounded-md border border-emerald-600/25 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-800 dark:text-emerald-300">
                  <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>
                    Started processing {feedback.accepted}{' '}
                    {feedback.accepted === 1 ? 'document' : 'documents'}.
                  </span>
                </div>
              )}
              {feedback.duplicates.map((dup, index) => (
                <div
                  key={`dup_${index}`}
                  role="alert"
                  className="flex items-start gap-2.5 rounded-md border border-amber-600/25 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300"
                >
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{dup}</span>
                </div>
              ))}
              {feedback.errors.map((err, index) => (
                <div
                  key={`err_${index}`}
                  role="alert"
                  className="flex items-start gap-2.5 rounded-md border border-red-600/25 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-800 dark:text-red-300"
                >
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{err}</span>
                </div>
              ))}
            </div>
          )}

          {/* Live queue preview */}
          {activeQueue.length > 0 && (
            <div className="space-y-2 pt-1">
              <div className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Active ingestion queue
              </div>
              <div className="divide-y divide-[var(--dm-border)] rounded-md border border-[var(--dm-border)] bg-[var(--dm-bg-elevated)]">
                {activeQueue.map((doc) => {
                  const failed = isFailedStatus(doc.status);
                  const needsOcr = doc.status === 'ocr_required';
                  return (
                    <div key={doc.id} className="px-3.5 py-2.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-3">
                        <span className="truncate text-xs font-medium text-zinc-900 dark:text-zinc-100">
                          {doc.fileName}
                        </span>
                        <StatusLabel status={doc.status} progress={doc.uploadProgress} />
                      </div>
                      <div className="h-1 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                        <div
                          className={`h-full transition-all duration-200 ${
                            failed
                              ? 'bg-red-600 dark:bg-red-500'
                              : needsOcr
                                ? 'bg-amber-600 dark:bg-amber-500'
                                : 'bg-zinc-900 dark:bg-zinc-100'
                          }`}
                          style={{
                            width: `${failed ? 100 : needsOcr ? 100 : doc.uploadProgress}%`,
                          }}
                        />
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                        <span className="truncate">
                          {doc.errorMessage ??
                            doc.ocrErrorMessage ??
                            doc.processingStageLabel ??
                            'Processing'}
                        </span>
                        <span className="font-mono-tabular shrink-0">
                          {formatFileSize(doc.fileSizeBytes)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Honest ingestion notice */}
          <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed border-t border-[var(--dm-border)] pt-3">
            {backendMode
              ? 'Native PDF text is extracted directly via PDF.js without unnecessary OCR. Scanned pages and uploaded PNG/JPEG images are stored privately in S3 object storage and can be processed with your configured online OCR provider.'
              : 'In browser-only mode, PDFs, extracted page text, and chunks are stored in IndexedDB. Scanned PDFs and uploaded images require backend mode with an online OCR provider.'}
          </p>
        </div>
      </div>
    </div>
  );
}
