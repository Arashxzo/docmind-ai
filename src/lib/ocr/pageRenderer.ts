import { PdfProcessingError, sanitizePdfError } from '@/lib/pdf/validation';

export interface RenderPdfPagesOptions {
  signal?: AbortSignal;
  preferredScale?: number;
  maxDimensionPx?: number;
  imageMimeType?: 'image/png' | 'image/jpeg';
  jpegQuality?: number;
}

export interface RenderedPdfPageImage {
  pageNumber: number;
  bytes: Uint8Array;
  mimeType: 'image/png' | 'image/jpeg';
  fileName: string;
  width: number;
  height: number;
}

const DEFAULT_PREFERRED_SCALE = 1.85;
const DEFAULT_MAX_DIMENSION_PX = 2200;

function createAbortError(): Error {
  const err = new Error('PDF page rendering cancelled');
  err.name = 'AbortError';
  return err;
}

/**
 * Renders a single PDF page onto an offscreen canvas, converts it to PNG/JPEG bytes,
 * and immediately releases canvas and PDF.js page resources to keep memory usage bounded.
 */
export async function renderSinglePdfPageToImage(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pdfDocument: any,
  pageNumber: number,
  options: RenderPdfPagesOptions = {},
): Promise<RenderedPdfPageImage> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    throw new PdfProcessingError(
      'UNKNOWN_ERROR',
      'PDF page rendering can only run in the browser.',
    );
  }

  if (options.signal?.aborted) {
    throw createAbortError();
  }

  const mimeType = options.imageMimeType ?? 'image/png';
  const preferredScale = options.preferredScale ?? DEFAULT_PREFERRED_SCALE;
  const maxDim = options.maxDimensionPx ?? DEFAULT_MAX_DIMENSION_PX;

  const page = await pdfDocument.getPage(pageNumber);
  const canvas = document.createElement('canvas');

  try {
    const baseViewport = page.getViewport({ scale: 1 });
    const largestSide = Math.max(baseViewport.width, baseViewport.height, 1);
    const clampedScale = Math.min(preferredScale, maxDim / largestSide);
    const scale = Math.max(0.75, clampedScale);
    const viewport = page.getViewport({ scale });

    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));

    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) {
      throw new PdfProcessingError(
        'UNKNOWN_ERROR',
        `Unable to initialize 2D canvas context for page ${pageNumber}.`,
      );
    }

    // Fill crisp white background so transparent PDF scans render cleanly
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const renderTask = page.render({
      canvasContext: ctx,
      canvas,
      viewport,
    });

    const onAbort = () => {
      try {
        renderTask.cancel();
      } catch {
        // Ignore cancel failure
      }
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      await renderTask.promise;
    } finally {
      options.signal?.removeEventListener('abort', onAbort);
    }

    if (options.signal?.aborted) {
      throw createAbortError();
    }

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) => {
          if (result) {
            resolve(result);
          } else {
            reject(new Error(`Failed to encode rendered image for page ${pageNumber}.`));
          }
        },
        mimeType,
        mimeType === 'image/jpeg' ? (options.jpegQuality ?? 0.9) : undefined,
      );
    });

    const bytes = new Uint8Array(await blob.arrayBuffer());
    const ext = mimeType === 'image/jpeg' ? 'jpg' : 'png';

    return {
      pageNumber,
      bytes,
      mimeType,
      fileName: `page-${pageNumber}.${ext}`,
      width: canvas.width,
      height: canvas.height,
    };
  } finally {
    try {
      page.cleanup();
    } catch {
      // Ignore cleanup errors
    }
    // Zero canvas dimensions so backing bitmap memory is released immediately
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Loads a PDF once and sequentially renders ONLY the requested target page numbers
 * one at a time, yielding each page image to `onPageRendered` before rendering the next.
 */
export async function renderPdfPagesSequentially(
  arrayBuffer: ArrayBuffer,
  pageNumbers: number[],
  onPageRendered: (rendered: RenderedPdfPageImage) => Promise<void>,
  options: RenderPdfPagesOptions = {},
): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    throw new PdfProcessingError(
      'UNKNOWN_ERROR',
      'PDF page rendering can only run in the browser.',
    );
  }

  const sortedTargets = Array.from(
    new Set(pageNumbers.filter((n) => Number.isInteger(n) && n >= 1)),
  ).sort((a, b) => a - b);

  if (sortedTargets.length === 0) return;

  if (options.signal?.aborted) {
    throw createAbortError();
  }

  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';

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

    for (const pageNumber of sortedTargets) {
      if (options.signal?.aborted) {
        throw createAbortError();
      }
      if (pageNumber > totalPages) continue;

      const rendered = await renderSinglePdfPageToImage(pdfDocument, pageNumber, options);
      await onPageRendered(rendered);
    }
  } catch (err) {
    if (options.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw createAbortError();
    }
    if (err instanceof PdfProcessingError) {
      throw err;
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
