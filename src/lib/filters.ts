import {
  type Conversation,
  type DocumentFilterQuery,
  isFailedStatus,
  isProcessingStatus,
  type PdfDocument,
} from '../types';

export function filterAndSortDocuments(
  documents: PdfDocument[],
  query: DocumentFilterQuery,
): PdfDocument[] {
  const normalizedSearch = query.search.trim().toLowerCase();

  const filtered = documents.filter((doc) => {
    if (query.status === 'processing') {
      if (!isProcessingStatus(doc.status) && doc.status !== 'ocr_required') {
        return false;
      }
    } else if (query.status === 'failed') {
      if (!isFailedStatus(doc.status)) {
        return false;
      }
    } else if (query.status !== 'all' && doc.status !== query.status) {
      return false;
    }
    if (query.category !== 'all' && doc.category !== query.category) {
      return false;
    }
    if (normalizedSearch.length > 0) {
      const haystack = `${doc.title} ${doc.fileName} ${doc.category} ${doc.summary}`.toLowerCase();
      if (!haystack.includes(normalizedSearch)) {
        return false;
      }
    }
    return true;
  });

  const sorted = [...filtered].sort((a, b) => {
    let comparison = 0;
    switch (query.sortField) {
      case 'title':
        comparison = a.title.localeCompare(b.title);
        break;
      case 'pageCount':
        comparison = a.pageCount - b.pageCount;
        break;
      case 'fileSizeBytes':
        comparison = a.fileSizeBytes - b.fileSizeBytes;
        break;
      case 'uploadedAt':
      default:
        comparison = new Date(a.uploadedAt).getTime() - new Date(b.uploadedAt).getTime();
        break;
    }
    return query.sortDirection === 'asc' ? comparison : -comparison;
  });

  return sorted;
}

export function extractDocumentCategories(documents: PdfDocument[]): string[] {
  const unique = new Set<string>();
  for (const doc of documents) {
    if (doc.category) {
      unique.add(doc.category);
    }
  }
  return Array.from(unique).sort((a, b) => a.localeCompare(b));
}

export function filterConversations(
  conversations: Conversation[],
  search: string,
): Conversation[] {
  const normalized = search.trim().toLowerCase();
  if (!normalized) {
    return [...conversations].sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
    );
  }
  return conversations
    .filter((conv) => {
      if (conv.title.toLowerCase().includes(normalized)) return true;
      return conv.messages.some((m) => m.content.toLowerCase().includes(normalized));
    })
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
}
