import type {
  ChatMessage,
  Conversation,
  PdfDocument,
  WorkspaceSettings,
} from '@/types';

/**
 * Phase 2 Integration Contract:
 * Replace the localStorage implementation with PostgreSQL + Drizzle/Prisma
 * server actions or Next.js Route Handlers (`/api/documents`, `/api/conversations`, `/api/settings`).
 */
export interface DocumentRepository {
  list(workspaceId: string): Promise<PdfDocument[]>;
  getById(id: string): Promise<PdfDocument | null>;
  saveAll(workspaceId: string, documents: PdfDocument[]): Promise<void>;
  deleteById(id: string): Promise<void>;
}

export interface ConversationRepository {
  list(workspaceId: string): Promise<Conversation[]>;
  getById(id: string): Promise<Conversation | null>;
  saveAll(workspaceId: string, conversations: Conversation[]): Promise<void>;
  deleteById(id: string): Promise<void>;
}

export interface SettingsRepository {
  get(workspaceId: string): Promise<WorkspaceSettings | null>;
  save(workspaceId: string, settings: WorkspaceSettings): Promise<void>;
}

export interface ChatDispatchRequest {
  conversationId: string;
  prompt: string;
  selectedDocuments: PdfDocument[];
  simulateError?: boolean;
}

export interface ChatServiceAdapter {
  sendMessage(request: ChatDispatchRequest): Promise<ChatMessage>;
}
