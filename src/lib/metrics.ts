import { isFailedStatus, type Conversation, type PdfDocument } from '../types';
import { DEFAULT_MAX_PDF_SIZE_BYTES, validatePdfFileMetadata } from './pdf/validation';

export interface WorkspaceMetrics {
  totalDocuments: number;
  readyDocuments: number;
  processingDocuments: number;
  failedDocuments: number;
  totalPages: number;
  totalStorageBytes: number;
  totalConversations: number;
  totalMessages: number;
}

export function computeWorkspaceMetrics(
  documents: PdfDocument[],
  conversations: Conversation[],
): WorkspaceMetrics {
  let readyDocuments = 0;
  let processingDocuments = 0;
  let failedDocuments = 0;
  let totalPages = 0;
  let totalStorageBytes = 0;

  for (const doc of documents) {
    if (doc.status === 'ready') {
      readyDocuments += 1;
    } else if (isFailedStatus(doc.status)) {
      failedDocuments += 1;
    } else {
      processingDocuments += 1;
    }
    totalPages += Math.max(0, doc.pageCount);
    totalStorageBytes += Math.max(0, doc.fileSizeBytes);
  }

  let totalMessages = 0;
  for (const conv of conversations) {
    totalMessages += conv.messages.length;
  }

  return {
    totalDocuments: documents.length,
    readyDocuments,
    processingDocuments,
    failedDocuments,
    totalPages,
    totalStorageBytes,
    totalConversations: conversations.length,
    totalMessages,
  };
}

export function buildSuggestedQuestions(selectedDocuments: PdfDocument[]): string[] {
  if (selectedDocuments.length === 0) {
    return [
      'Which uploaded documents define termination clauses or notice periods?',
      'Summarize the primary financial risks across my indexed PDFs.',
      'Compare architectural milestones and compliance deadlines.',
    ];
  }

  if (selectedDocuments.length === 1) {
    const doc = selectedDocuments[0];
    return [
      `Summarize the key findings and obligations in ${doc.title}.`,
      `List all dates, metrics, and deadlines referenced in ${doc.fileName}.`,
      `Which sections in ${doc.title} require legal or executive sign-off?`,
    ];
  }

  const primary = selectedDocuments[0];
  const secondary = selectedDocuments[1];
  return [
    `Compare key commitments between ${primary.title} and ${secondary.title}.`,
    `Extract shared risk factors across the ${selectedDocuments.length} selected documents.`,
    `Identify any conflicting figures or timelines across this document set.`,
  ];
}

export function validatePdfFile(
  file: { name: string; type: string; size: number },
  maxFileSizeBytes: number = DEFAULT_MAX_PDF_SIZE_BYTES,
): {
  valid: boolean;
  reason?: string;
} {
  const result = validatePdfFileMetadata(file, maxFileSizeBytes);
  return { valid: result.valid, reason: result.reason };
}
