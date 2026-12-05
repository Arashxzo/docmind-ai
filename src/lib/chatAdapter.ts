import type { ChatMessage } from '../types';
import type { ChatDispatchRequest, ChatServiceAdapter } from './repositories/interfaces';

/**
 * Phase 1 Chat Adapter:
 * Does NOT fabricate fake AI answers or pretend RAG/LLM retrieval is running.
 * Instead, it records the user's prompt and scoped documents cleanly and
 * returns a transparent Phase 1 pipeline notice (or simulated error state when requested)
 * until Phase 2 connects PostgreSQL pgvector + LLM synthesis.
 */
export class Phase1ChatAdapter implements ChatServiceAdapter {
  async sendMessage(request: ChatDispatchRequest): Promise<ChatMessage> {
    await new Promise((resolve) => setTimeout(resolve, 650));

    if (request.simulateError) {
      throw new Error(
        'RAG retrieval backend is offline in Phase 1. Connect the Phase 2 inference endpoint (/api/chat) to execute vector search and synthesis.',
      );
    }

    const docScopeLabel =
      request.selectedDocuments.length > 0
        ? request.selectedDocuments.map((d) => `${d.fileName} (${d.pageCount} pp.)`).join(', ')
        : 'No documents selected in context scope';

    return {
      id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      conversationId: request.conversationId,
      role: 'assistant',
      createdAt: new Date().toISOString(),
      isPhase1Notice: true,
      contextDocumentIds: request.selectedDocuments.map((d) => d.id),
      content:
        `Phase 1 Frontend Preview — Live AI synthesis and vector retrieval are not connected yet.\n\n` +
        `Your question ("${request.prompt}") and context scope (${docScopeLabel}) have been captured cleanly in the conversation state. ` +
        `In Phase 2, this request will dispatch to the PostgreSQL pgvector retrieval pipeline and return grounded answers with clickable page-level citations.`,
    };
  }
}

export const phase1ChatAdapter = new Phase1ChatAdapter();
