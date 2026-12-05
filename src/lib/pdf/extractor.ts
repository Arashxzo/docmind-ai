import type { DocumentPageSection } from '../../types';
import {
  assessDocumentTextLayer,
  buildDocumentSummaryFromPages,
  type PdfTextItemLike,
  reconstructPageTextFromItems,
} from './normalize';
import { PdfProcessingError, sanitizePdfError } from './validation';

export interface PdfExtractionProgress {
  currentPage: number;
  totalPages: number;
}

export interface PdfExtractionOptions {
  documentTitle: string;
  signal?: AbortSignal;
  onProgress?: (progress: PdfExtractionProgress) => void;
}

export interface PdfExtractionResult {
  pageCount: number;
  pages: DocumentPageSection[];
  hasExtractableText: boolean;
  requiresOcr: boolean;
  totalChars: number;
  summary: string;
  pdfTitle?: string;
}

function createAbortError(): Error {
  const err = new Error('PDF extraction aborted');
  err.name = 'AbortError';
  return err;
}

/**
 * Extracts actual page-by-page text from a PDF buffer in the browser using PDF.js.
 * Clones the input ArrayBuffer so worker transfer never detaches caller buffers.
 */
export async function extractPdfDocument(
  arrayBuffer: ArrayBuffer,
  options: PdfExtractionOptions,
): Promise<PdfExtractionResult> {
  if (typeof window === 'undefined') {
    throw new PdfProcessingError(
      'UNKNOWN_ERROR',
      'PDF extraction can only run in the browser.',
    );
  }

  if (options.signal?.aborted) {
    throw createAbortError();
  }

  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';

  // Clone buffer so PDF.js worker transfer does not detach the caller's bytes
  const safeBytes = new Uint8Array(arrayBuffer.slice(0));
  const loadingTask = pdfjs.getDocument({
    data: safeBytes,
    useWorkerFetch: false,
  });

  const handleAbort = () => {
    void loadingTask.destroy();
  };
  options.signal?.addEventListener('abort', handleAbort, { once: true });

  let pdfDocument: Awaited<typeof loadingTask.promise> | null = null;

  try {
    pdfDocument = await loadingTask.promise;
    const totalPages = pdfDocument.numPages;

    if (!Number.isFinite(totalPages) || totalPages <= 0) {
      throw new PdfProcessingError(
        'CORRUPTED_PDF',
        'This PDF has zero readable pages or an invalid page tree.',
      );
    }

    let pdfTitle: string | undefined;
    try {
      const metadata = await pdfDocument.getMetadata();
      const info = metadata?.info as Record<string, unknown> | undefined;
      if (info && typeof info.Title === 'string' && info.Title.trim().length > 0) {
        pdfTitle = info.Title.trim();
      }
    } catch {
      // Optional metadata failure must not block text extraction
    }

    const pages: DocumentPageSection[] = [];

    for (let pageNumber = 1; pageNumber <= totalPages; pageNumber += 1) {
      if (options.signal?.aborted) {
        throw createAbortError();
      }

      const page = await pdfDocument.getPage(pageNumber);
      try {
        const textContent = await page.getTextContent();
        const reconstructed = reconstructPageTextFromItems(
          textContent.items as PdfTextItemLike[],
        );

        pages.push({
          pageNumber,
          heading: `Page ${pageNumber} · ${options.documentTitle}`,
          content: reconstructed,
          charCount: reconstructed.length,
          isEmpty: reconstructed.trim().length === 0,
        });
      } finally {
        page.cleanup();
      }

      options.onProgress?.({ currentPage: pageNumber, totalPages });
    }

    const assessment = assessDocumentTextLayer(pages);
    const summary = buildDocumentSummaryFromPages(
      pages,
      assessment.requiresOcr,
      totalPages,
    );

    return {
      pageCount: totalPages,
      pages,
      hasExtractableText: assessment.hasExtractableText,
      requiresOcr: assessment.requiresOcr,
      totalChars: assessment.totalChars,
      summary,
      pdfTitle,
    };
  } catch (err) {
    if (options.signal?.aborted) {
      throw createAbortError();
    }
    const sanitized = sanitizePdfError(err);
    throw new PdfProcessingError(sanitized.code, sanitized.message);
  } finally {
    options.signal?.removeEventListener('abort', handleAbort);
    try {
      if (pdfDocument) {
        await pdfDocument.cleanup();
      }
      await loadingTask.destroy();
    } catch {
      // Ignore cleanup errors
    }
  }
}
