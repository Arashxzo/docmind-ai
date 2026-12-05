import type { DocumentPageSection, PdfChunk, PdfDocument } from '../../types';
import { PdfProcessingError } from '../pdf/validation';

export const DOCMIND_IDB_NAME = 'docmind_workspace_db';
export const DOCMIND_IDB_VERSION = 1;

export const STORE_DOCUMENTS = 'documents';
export const STORE_PDF_BLOBS = 'pdfBlobs';
export const STORE_EXTRACTED_PAGES = 'extractedPages';
export const STORE_DOCUMENT_CHUNKS = 'documentChunks';

interface StoredPdfBlobRecord {
  documentId: string;
  workspaceId: string;
  blob: Blob;
  mimeType: string;
  fileSizeBytes: number;
  updatedAt: string;
}

interface StoredExtractedPagesRecord {
  documentId: string;
  workspaceId: string;
  pages: DocumentPageSection[];
  updatedAt: string;
}

function isIndexedDbSupported(): boolean {
  return typeof window !== 'undefined' && typeof window.indexedDB !== 'undefined';
}

function mapStorageError(err: unknown): PdfProcessingError {
  if (err instanceof PdfProcessingError) return err;
  const name =
    typeof err === 'object' && err !== null && 'name' in err
      ? String((err as { name: unknown }).name)
      : '';
  const msg =
    typeof err === 'object' && err !== null && 'message' in err
      ? String((err as { message: unknown }).message).toLowerCase()
      : '';
  if (name === 'QuotaExceededError' || msg.includes('quota')) {
    return new PdfProcessingError(
      'QUOTA_EXCEEDED',
      'Browser storage quota exceeded. Delete unused PDFs to free space.',
    );
  }
  return new PdfProcessingError(
    'UNKNOWN_ERROR',
    'Local IndexedDB storage operation failed.',
  );
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(mapStorageError(tx.error));
    tx.onabort = () => reject(mapStorageError(tx.error));
  });
}

export class IndexedDbDocumentRepository {
  private dbPromise: Promise<IDBDatabase> | null = null;

  isAvailable(): boolean {
    return isIndexedDbSupported();
  }

  private openDb(): Promise<IDBDatabase> {
    if (!isIndexedDbSupported()) {
      return Promise.reject(
        new PdfProcessingError('UNKNOWN_ERROR', 'IndexedDB is unavailable in this environment.'),
      );
    }
    if (this.dbPromise) return this.dbPromise;

    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = window.indexedDB.open(DOCMIND_IDB_NAME, DOCMIND_IDB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;

        if (!db.objectStoreNames.contains(STORE_DOCUMENTS)) {
          const docStore = db.createObjectStore(STORE_DOCUMENTS, { keyPath: 'id' });
          docStore.createIndex('workspaceId', 'workspaceId', { unique: false });
          docStore.createIndex('uploadedAt', 'uploadedAt', { unique: false });
          docStore.createIndex('contentHash', 'contentHash', { unique: false });
        }

        if (!db.objectStoreNames.contains(STORE_PDF_BLOBS)) {
          db.createObjectStore(STORE_PDF_BLOBS, { keyPath: 'documentId' });
        }

        if (!db.objectStoreNames.contains(STORE_EXTRACTED_PAGES)) {
          db.createObjectStore(STORE_EXTRACTED_PAGES, { keyPath: 'documentId' });
        }

        if (!db.objectStoreNames.contains(STORE_DOCUMENT_CHUNKS)) {
          const chunkStore = db.createObjectStore(STORE_DOCUMENT_CHUNKS, { keyPath: 'id' });
          chunkStore.createIndex('documentId', 'documentId', { unique: false });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          this.dbPromise = null;
        };
        resolve(db);
      };

      request.onerror = () => {
        this.dbPromise = null;
        reject(mapStorageError(request.error));
      };
    });

    return this.dbPromise;
  }

  async listDocuments(): Promise<PdfDocument[]> {
    const db = await this.openDb();
    const tx = db.transaction([STORE_DOCUMENTS, STORE_EXTRACTED_PAGES], 'readonly');
    const docStore = tx.objectStore(STORE_DOCUMENTS);
    const pagesStore = tx.objectStore(STORE_EXTRACTED_PAGES);

    const [rawDocs, rawPages] = await Promise.all([
      requestToPromise(docStore.getAll() as IDBRequest<PdfDocument[]>),
      requestToPromise(pagesStore.getAll() as IDBRequest<StoredExtractedPagesRecord[]>),
    ]);
    await transactionDone(tx);

    const pagesMap = new Map<string, DocumentPageSection[]>();
    for (const rec of rawPages) {
      pagesMap.set(rec.documentId, rec.pages);
    }

    return rawDocs
      .map((doc) => ({
        ...doc,
        objectUrl: undefined,
        pages: pagesMap.get(doc.id) ?? doc.pages ?? [],
      }))
      .sort((a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime());
  }

  async getDocumentById(id: string): Promise<PdfDocument | null> {
    const db = await this.openDb();
    const tx = db.transaction([STORE_DOCUMENTS, STORE_EXTRACTED_PAGES], 'readonly');
    const doc = await requestToPromise(
      tx.objectStore(STORE_DOCUMENTS).get(id) as IDBRequest<PdfDocument | undefined>,
    );
    const pagesRec = await requestToPromise(
      tx.objectStore(STORE_EXTRACTED_PAGES).get(id) as IDBRequest<StoredExtractedPagesRecord | undefined>,
    );
    await transactionDone(tx);

    if (!doc) return null;
    return {
      ...doc,
      objectUrl: undefined,
      pages: pagesRec?.pages ?? doc.pages ?? [],
    };
  }

  async saveDocumentMetadata(doc: PdfDocument): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction([STORE_DOCUMENTS], 'readwrite');
    const { objectUrl: _transient, pages: _pages, ...metadataOnly } = doc;
    tx.objectStore(STORE_DOCUMENTS).put({ ...metadataOnly, pages: [] });
    await transactionDone(tx);
  }

  async savePdfBlob(documentId: string, workspaceId: string, blob: Blob): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction([STORE_PDF_BLOBS], 'readwrite');
    const record: StoredPdfBlobRecord = {
      documentId,
      workspaceId,
      blob,
      mimeType: blob.type || 'application/pdf',
      fileSizeBytes: blob.size,
      updatedAt: new Date().toISOString(),
    };
    tx.objectStore(STORE_PDF_BLOBS).put(record);
    await transactionDone(tx);
  }

  async getPdfBlob(documentId: string): Promise<Blob | null> {
    const db = await this.openDb();
    const tx = db.transaction([STORE_PDF_BLOBS], 'readonly');
    const record = await requestToPromise(
      tx.objectStore(STORE_PDF_BLOBS).get(documentId) as IDBRequest<StoredPdfBlobRecord | undefined>,
    );
    await transactionDone(tx);
    return record?.blob ?? null;
  }

  async hasPdfBlob(documentId: string): Promise<boolean> {
    const blob = await this.getPdfBlob(documentId);
    return blob !== null && blob.size > 0;
  }

  async saveDocumentIngestionResult(params: {
    document: PdfDocument;
    pages: DocumentPageSection[];
    chunks: PdfChunk[];
    blob?: Blob;
  }): Promise<void> {
    const db = await this.openDb();
    const storeNames = [
      STORE_DOCUMENTS,
      STORE_EXTRACTED_PAGES,
      STORE_DOCUMENT_CHUNKS,
      ...(params.blob ? [STORE_PDF_BLOBS] : []),
    ];
    const tx = db.transaction(storeNames, 'readwrite');

    // Strip transient objectUrl and store pages in dedicated extractedPages store
    const { objectUrl: _transient, pages: _inlinePages, ...metadataOnly } = params.document;
    tx.objectStore(STORE_DOCUMENTS).put({ ...metadataOnly, pages: [] });

    const pagesRecord: StoredExtractedPagesRecord = {
      documentId: params.document.id,
      workspaceId: params.document.workspaceId,
      pages: params.pages,
      updatedAt: params.document.updatedAt,
    };
    tx.objectStore(STORE_EXTRACTED_PAGES).put(pagesRecord);

    if (params.blob) {
      const blobRecord: StoredPdfBlobRecord = {
        documentId: params.document.id,
        workspaceId: params.document.workspaceId,
        blob: params.blob,
        mimeType: params.blob.type || 'application/pdf',
        fileSizeBytes: params.blob.size,
        updatedAt: params.document.updatedAt,
      };
      tx.objectStore(STORE_PDF_BLOBS).put(blobRecord);
    }

    // Replace existing chunks for this document cleanly
    const chunkStore = tx.objectStore(STORE_DOCUMENT_CHUNKS);
    const existingKeys = await requestToPromise(
      chunkStore.index('documentId').getAllKeys(params.document.id),
    );
    for (const key of existingKeys) {
      chunkStore.delete(key);
    }
    for (const chunk of params.chunks) {
      chunkStore.put(chunk);
    }

    await transactionDone(tx);
  }

  async getDocumentChunks(documentId: string): Promise<PdfChunk[]> {
    const db = await this.openDb();
    const tx = db.transaction([STORE_DOCUMENT_CHUNKS], 'readonly');
    const chunks = await requestToPromise(
      tx.objectStore(STORE_DOCUMENT_CHUNKS).index('documentId').getAll(documentId) as IDBRequest<
        PdfChunk[]
      >,
    );
    await transactionDone(tx);
    return chunks.sort((a, b) => a.chunkIndex - b.chunkIndex);
  }

  async seedDocuments(seedDocs: PdfDocument[]): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction([STORE_DOCUMENTS, STORE_EXTRACTED_PAGES], 'readwrite');
    const docStore = tx.objectStore(STORE_DOCUMENTS);
    const pagesStore = tx.objectStore(STORE_EXTRACTED_PAGES);

    for (const doc of seedDocs) {
      const { objectUrl: _transient, pages, ...metadataOnly } = doc;
      docStore.put({ ...metadataOnly, isSeedFixture: true, pages: [] });
      pagesStore.put({
        documentId: doc.id,
        workspaceId: doc.workspaceId,
        pages,
        updatedAt: doc.updatedAt,
      });
    }

    await transactionDone(tx);
  }

  async deleteDocumentCascade(documentId: string): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction(
      [STORE_DOCUMENTS, STORE_PDF_BLOBS, STORE_EXTRACTED_PAGES, STORE_DOCUMENT_CHUNKS],
      'readwrite',
    );

    tx.objectStore(STORE_DOCUMENTS).delete(documentId);
    tx.objectStore(STORE_PDF_BLOBS).delete(documentId);
    tx.objectStore(STORE_EXTRACTED_PAGES).delete(documentId);

    const chunkStore = tx.objectStore(STORE_DOCUMENT_CHUNKS);
    const keys = await requestToPromise(chunkStore.index('documentId').getAllKeys(documentId));
    for (const key of keys) {
      chunkStore.delete(key);
    }

    await transactionDone(tx);
  }

  async clearAllDocumentsCascade(): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction(
      [STORE_DOCUMENTS, STORE_PDF_BLOBS, STORE_EXTRACTED_PAGES, STORE_DOCUMENT_CHUNKS],
      'readwrite',
    );
    tx.objectStore(STORE_DOCUMENTS).clear();
    tx.objectStore(STORE_PDF_BLOBS).clear();
    tx.objectStore(STORE_EXTRACTED_PAGES).clear();
    tx.objectStore(STORE_DOCUMENT_CHUNKS).clear();
    await transactionDone(tx);
  }
}

export const indexedDbDocumentRepo = new IndexedDbDocumentRepository();
