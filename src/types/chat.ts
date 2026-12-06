export type MessageRole = 'user' | 'assistant' | 'system';

export interface SourceCitation {
  id: string;
  documentId: string;
  documentName: string;
  pageNumber: number;
  excerpt: string;
  highlightId?: string;
  extractionSource?: 'native' | 'ocr';
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  role: MessageRole;
  content: string;
  createdAt: string;
  citations?: SourceCitation[];
  contextDocumentIds?: string[];
  isPhase1Notice?: boolean;
  isError?: boolean;
  errorCode?: string;
  failedPrompt?: string;
  isStreaming?: boolean;
}

export interface Conversation {
  id: string;
  workspaceId: string;
  title: string;
  documentIds: string[];
  messages: ChatMessage[];
  createdAt: string;
  updatedAt: string;
  isSamplePreview?: boolean;
}
