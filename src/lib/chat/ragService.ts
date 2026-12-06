import {
  resolveEffectiveEmbeddingConfig,
  type ResolvedEmbeddingConfiguration,
} from '@/lib/embeddings/configResolver';
import { semanticSearchDocuments, type SemanticSearchResult } from '@/lib/rag/search';
import {
  appendConversationMessagesForUser,
  getConversationForUser,
  getDocumentIndexingSummaryForRag,
} from '@/lib/repositories/postgresRepository';
import type { ChatMessage, Conversation, SourceCitation, WorkspaceSettings } from '@/types';
import { resolveEffectiveChatConfig, type ResolvedChatConfiguration } from './configResolver';
import { buildRagCompletionMessages, resolveFinalCitations } from './prompt';
import { getChatProviderRegistry } from './registry';
import {
  type ChatAdapterRuntimeOptions,
  type ChatProviderAdapter,
  ChatProviderError,
  type ChatTokenUsage,
} from './types';

export const MAX_CHAT_PROMPT_CHARS = 8_000;

export interface RagStreamEvent {
  type: 'meta' | 'delta' | 'done' | 'error';
  citations?: SourceCitation[];
  model?: string;
  providerId?: string;
  delta?: string;
  userMessage?: ChatMessage;
  assistantMessage?: ChatMessage;
  nextTitle?: string;
  warning?: string;
  usage?: ChatTokenUsage;
  error?: string;
  code?: string;
}

export interface ExecuteRagChatInput {
  userId: string;
  workspaceId: string;
  conversationId: string;
  prompt: string;
  documentIds?: string[];
  settings: WorkspaceSettings;
  stream: boolean;
  signal?: AbortSignal;
}

export interface RagServiceDependencies {
  getConversation: (
    userId: string,
    conversationId: string,
    workspaceId: string,
  ) => Promise<Conversation | null>;
  resolveChatConfig: (userId: string, workspaceId: string) => Promise<ResolvedChatConfiguration>;
  resolveEmbeddingConfig: (
    userId: string,
    workspaceId: string,
  ) => Promise<ResolvedEmbeddingConfiguration>;
  getDocumentIndexingSummary: (params: {
    userId: string;
    workspaceId: string;
    documentIds: string[];
    configFingerprint: string;
  }) => Promise<{
    ownedIds: string[];
    readyDocIds: string[];
    unreadyDocTitles: string[];
    indexedCountByDoc: Map<string, number>;
  }>;
  semanticSearch: (
    params: {
      userId: string;
      workspaceId: string;
      query: string;
      topK: number;
      documentIds: string[];
    },
    runtimeOptions?: { signal?: AbortSignal },
  ) => Promise<SemanticSearchResult>;
  getChatAdapter: (providerId: string) => ChatProviderAdapter;
  persistTurn: (params: {
    userId: string;
    conversationId: string;
    messages: Array<{
      id: string;
      role: 'user' | 'assistant' | 'system';
      content: string;
      citations?: SourceCitation[];
      contextDocumentIds?: string[];
      createdAt?: Date;
    }>;
    nextTitle?: string;
    nextDocumentIds?: string[];
  }) => Promise<boolean>;
}

const defaultDeps: RagServiceDependencies = {
  getConversation: (userId, conversationId, workspaceId) =>
    getConversationForUser(userId, conversationId, workspaceId),
  resolveChatConfig: (userId, workspaceId) => resolveEffectiveChatConfig(userId, workspaceId),
  resolveEmbeddingConfig: (userId, workspaceId) =>
    resolveEffectiveEmbeddingConfig(userId, workspaceId),
  getDocumentIndexingSummary: (params) => getDocumentIndexingSummaryForRag(params),
  semanticSearch: (params, runtimeOptions) => semanticSearchDocuments(params, runtimeOptions),
  getChatAdapter: (providerId) => getChatProviderRegistry().get(providerId),
  persistTurn: (params) => appendConversationMessagesForUser(params),
};

export interface PreparedRagTurn {
  conversation: Conversation;
  scopedDocIds: string[];
  chatResolved: ResolvedChatConfiguration;
  adapter: ChatProviderAdapter;
  citations: SourceCitation[];
  promptMessages: ReturnType<typeof buildRagCompletionMessages>['messages'];
  noRelevantChunks: boolean;
  warning?: string;
  nextTitle?: string;
  userMessageId: string;
  assistantMessageId: string;
  userCreatedAt: Date;
}

export class RagAuthorizationError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'RagAuthorizationError';
    this.status = status;
    this.code = code;
  }
}

export async function prepareRagTurn(
  input: ExecuteRagChatInput,
  deps: RagServiceDependencies = defaultDeps,
): Promise<PreparedRagTurn> {
  const trimmedPrompt = input.prompt.trim();
  if (!trimmedPrompt) {
    throw new ChatProviderError({
      code: 'INVALID_CONFIG',
      providerId: 'rag',
      message: 'Message prompt cannot be empty.',
    });
  }
  if (trimmedPrompt.length > MAX_CHAT_PROMPT_CHARS) {
    throw new ChatProviderError({
      code: 'INVALID_CONFIG',
      providerId: 'rag',
      message: `Message prompt exceeds maximum length of ${MAX_CHAT_PROMPT_CHARS} characters.`,
    });
  }

  const conversation = await deps.getConversation(
    input.userId,
    input.conversationId,
    input.workspaceId,
  );
  if (!conversation) {
    throw new RagAuthorizationError(
      'Conversation not found or access denied.',
      404,
      'CONVERSATION_NOT_FOUND',
    );
  }

  const rawDocIds = input.documentIds ?? conversation.documentIds;
  const requestedDocIds = Array.from(
    new Set(rawDocIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)),
  );

  if (requestedDocIds.length === 0) {
    throw new ChatProviderError({
      code: 'EMPTY_DOCUMENT_CONTEXT',
      providerId: 'rag',
      message:
        'Select at least one indexed PDF document in Document Context before asking a question.',
    });
  }

  // Verify cloud chat provider BEFORE spending retrieval tokens
  const chatResolved = await deps.resolveChatConfig(input.userId, input.workspaceId);
  const adapter = deps.getChatAdapter(chatResolved.config.providerId);

  // Verify active embedding provider & indexing coverage for scoped documents
  const embeddingResolved = await deps.resolveEmbeddingConfig(input.userId, input.workspaceId);

  const indexSummary = await deps.getDocumentIndexingSummary({
    userId: input.userId,
    workspaceId: input.workspaceId,
    documentIds: requestedDocIds,
    configFingerprint: embeddingResolved.fingerprint,
  });

  if (indexSummary.ownedIds.length !== requestedDocIds.length) {
    throw new RagAuthorizationError(
      'One or more selected documents do not exist in your workspace.',
      403,
      'DOCUMENT_ACCESS_DENIED',
    );
  }

  if (indexSummary.readyDocIds.length === 0) {
    throw new ChatProviderError({
      code: 'DOCUMENT_NOT_INDEXED',
      providerId: 'rag',
      message:
        indexSummary.unreadyDocTitles.length > 0
          ? `Selected document(s) (${indexSummary.unreadyDocTitles.join(', ')}) are still processing or failed extraction.`
          : 'No ready documents are selected for retrieval.',
    });
  }

  let totalIndexedChunks = 0;
  const unindexedDocCount = indexSummary.readyDocIds.filter((docId) => {
    const count = indexSummary.indexedCountByDoc.get(docId) ?? 0;
    totalIndexedChunks += count;
    return count === 0;
  }).length;

  if (totalIndexedChunks === 0) {
    throw new ChatProviderError({
      code: 'DOCUMENT_NOT_INDEXED',
      providerId: 'rag',
      message:
        'Selected PDF(s) have not been vector-indexed yet under your active embedding model. Index them in Documents before asking questions.',
    });
  }

  const warnings: string[] = [];
  if (indexSummary.unreadyDocTitles.length > 0) {
    warnings.push(
      `Skipped unready document(s): ${indexSummary.unreadyDocTitles.join(', ')}.`,
    );
  }
  if (unindexedDocCount > 0) {
    warnings.push(
      `${unindexedDocCount} selected document(s) have no embeddings under the active model and were skipped.`,
    );
  }

  const topK = Math.min(Math.max(Math.trunc(input.settings.ai.maxContextChunks || 8), 1), 16);
  const searchResult = await deps.semanticSearch(
    {
      userId: input.userId,
      workspaceId: input.workspaceId,
      query: trimmedPrompt,
      topK,
      documentIds: indexSummary.readyDocIds,
    },
    { signal: input.signal },
  );

  const userCreatedAt = new Date();
  const userMessageId = `msg_${crypto.randomUUID()}`;
  const assistantMessageId = `msg_${crypto.randomUUID()}`;
  const isFirstRealTurn =
    conversation.messages.filter((m) => !m.isError && !m.isPhase1Notice).length === 0;
  const nextTitle = isFirstRealTurn
    ? trimmedPrompt.length > 54
      ? `${trimmedPrompt.slice(0, 51)}...`
      : trimmedPrompt
    : undefined;

  if (searchResult.matches.length === 0) {
    return {
      conversation,
      scopedDocIds: requestedDocIds,
      chatResolved,
      adapter,
      citations: [],
      promptMessages: [],
      noRelevantChunks: true,
      warning: warnings.length > 0 ? warnings.join(' ') : undefined,
      nextTitle,
      userMessageId,
      assistantMessageId,
      userCreatedAt,
    };
  }

  const { messages, citations } = buildRagCompletionMessages({
    prompt: trimmedPrompt,
    matches: searchResult.matches,
    history: conversation.messages,
    aiSettings: input.settings.ai,
  });

  return {
    conversation,
    scopedDocIds: requestedDocIds,
    chatResolved,
    adapter,
    citations,
    promptMessages: messages,
    noRelevantChunks: false,
    warning: warnings.length > 0 ? warnings.join(' ') : undefined,
    nextTitle,
    userMessageId,
    assistantMessageId,
    userCreatedAt,
  };
}

function buildUserMessage(prepared: PreparedRagTurn, prompt: string): ChatMessage {
  return {
    id: prepared.userMessageId,
    conversationId: prepared.conversation.id,
    role: 'user',
    content: prompt.trim(),
    createdAt: prepared.userCreatedAt.toISOString(),
    contextDocumentIds: prepared.scopedDocIds,
  };
}

export async function runRagChatCompletion(
  input: ExecuteRagChatInput,
  runtimeOptions?: ChatAdapterRuntimeOptions,
  deps: RagServiceDependencies = defaultDeps,
): Promise<{
  userMessage: ChatMessage;
  assistantMessage: ChatMessage;
  nextTitle?: string;
  warning?: string;
  model: string;
  providerId: string;
  usage?: ChatTokenUsage;
}> {
  const prepared = await prepareRagTurn(input, deps);
  const userMessage = buildUserMessage(prepared, input.prompt);

  let content: string;
  let finalCitations: SourceCitation[] = [];
  let model = prepared.chatResolved.config.model;
  let usage: ChatTokenUsage | undefined;

  if (prepared.noRelevantChunks) {
    content =
      'I could not find any matching passages in the selected indexed documents to answer your question.';
  } else {
    const completion = await prepared.adapter.complete(
      { messages: prepared.promptMessages },
      prepared.chatResolved.config,
      { ...runtimeOptions, signal: input.signal },
    );
    content = completion.content.trim();
    model = completion.model;
    usage = completion.usage;
    finalCitations = resolveFinalCitations(content, prepared.citations);
  }

  const assistantCreatedAt = new Date(Math.max(Date.now(), prepared.userCreatedAt.getTime() + 1));
  const assistantMessage: ChatMessage = {
    id: prepared.assistantMessageId,
    conversationId: prepared.conversation.id,
    role: 'assistant',
    content,
    createdAt: assistantCreatedAt.toISOString(),
    citations: finalCitations.length > 0 ? finalCitations : undefined,
    contextDocumentIds: prepared.scopedDocIds,
  };

  await deps.persistTurn({
    userId: input.userId,
    conversationId: prepared.conversation.id,
    nextTitle: prepared.nextTitle,
    nextDocumentIds: prepared.scopedDocIds,
    messages: [
      {
        id: userMessage.id,
        role: 'user',
        content: userMessage.content,
        contextDocumentIds: prepared.scopedDocIds,
        createdAt: prepared.userCreatedAt,
      },
      {
        id: assistantMessage.id,
        role: 'assistant',
        content: assistantMessage.content,
        citations: finalCitations,
        contextDocumentIds: prepared.scopedDocIds,
        createdAt: assistantCreatedAt,
      },
    ],
  });

  return {
    userMessage,
    assistantMessage,
    nextTitle: prepared.nextTitle,
    warning: prepared.warning,
    model,
    providerId: prepared.chatResolved.config.providerId,
    usage,
  };
}

export async function* streamRagChatEvents(
  input: ExecuteRagChatInput,
  runtimeOptions?: ChatAdapterRuntimeOptions,
  deps: RagServiceDependencies = defaultDeps,
): AsyncIterable<RagStreamEvent> {
  const prepared = await prepareRagTurn(input, deps);
  const userMessage = buildUserMessage(prepared, input.prompt);

  yield {
    type: 'meta',
    citations: prepared.citations,
    model: prepared.chatResolved.config.model,
    providerId: prepared.chatResolved.config.providerId,
    userMessage,
    nextTitle: prepared.nextTitle,
    warning: prepared.warning,
  };

  if (prepared.noRelevantChunks) {
    const content =
      'I could not find any matching passages in the selected indexed documents to answer your question.';
    yield { type: 'delta', delta: content };

    const assistantCreatedAt = new Date(Math.max(Date.now(), prepared.userCreatedAt.getTime() + 1));
    const assistantMessage: ChatMessage = {
      id: prepared.assistantMessageId,
      conversationId: prepared.conversation.id,
      role: 'assistant',
      content,
      createdAt: assistantCreatedAt.toISOString(),
      contextDocumentIds: prepared.scopedDocIds,
    };

    await deps.persistTurn({
      userId: input.userId,
      conversationId: prepared.conversation.id,
      nextTitle: prepared.nextTitle,
      nextDocumentIds: prepared.scopedDocIds,
      messages: [
        {
          id: userMessage.id,
          role: 'user',
          content: userMessage.content,
          contextDocumentIds: prepared.scopedDocIds,
          createdAt: prepared.userCreatedAt,
        },
        {
          id: assistantMessage.id,
          role: 'assistant',
          content: assistantMessage.content,
          citations: [],
          contextDocumentIds: prepared.scopedDocIds,
          createdAt: assistantCreatedAt,
        },
      ],
    });

    yield {
      type: 'done',
      assistantMessage,
      userMessage,
      citations: [],
      model: prepared.chatResolved.config.model,
      providerId: prepared.chatResolved.config.providerId,
      nextTitle: prepared.nextTitle,
      warning: prepared.warning,
    };
    return;
  }

  let accumulated = '';
  let resolvedModel = prepared.chatResolved.config.model;
  let latestUsage: ChatTokenUsage | undefined;

  for await (const chunk of prepared.adapter.stream(
    { messages: prepared.promptMessages },
    prepared.chatResolved.config,
    { ...runtimeOptions, signal: input.signal },
  )) {
    if (input.signal?.aborted) {
      throw new ChatProviderError({
        code: 'STREAM_INTERRUPTED',
        providerId: prepared.chatResolved.config.providerId,
        message: 'Chat generation was cancelled before completion.',
      });
    }
    if (chunk.model) resolvedModel = chunk.model;
    if (chunk.usage) latestUsage = chunk.usage;
    if (chunk.delta) {
      accumulated += chunk.delta;
      yield { type: 'delta', delta: chunk.delta };
    }
  }

  if (input.signal?.aborted) {
    throw new ChatProviderError({
      code: 'STREAM_INTERRUPTED',
      providerId: prepared.chatResolved.config.providerId,
      message: 'Chat generation was cancelled before completion.',
    });
  }

  const finalContent = accumulated.trim();
  if (!finalContent) {
    throw new ChatProviderError({
      code: 'INVALID_RESPONSE',
      providerId: prepared.chatResolved.config.providerId,
      message: 'Chat provider completed stream without generating any text.',
    });
  }

  const finalCitations = resolveFinalCitations(finalContent, prepared.citations);
  const assistantCreatedAt = new Date(Math.max(Date.now(), prepared.userCreatedAt.getTime() + 1));

  const assistantMessage: ChatMessage = {
    id: prepared.assistantMessageId,
    conversationId: prepared.conversation.id,
    role: 'assistant',
    content: finalContent,
    createdAt: assistantCreatedAt.toISOString(),
    citations: finalCitations.length > 0 ? finalCitations : undefined,
    contextDocumentIds: prepared.scopedDocIds,
  };

  // Only persist finalized, non-cancelled responses to PostgreSQL
  await deps.persistTurn({
    userId: input.userId,
    conversationId: prepared.conversation.id,
    nextTitle: prepared.nextTitle,
    nextDocumentIds: prepared.scopedDocIds,
    messages: [
      {
        id: userMessage.id,
        role: 'user',
        content: userMessage.content,
        contextDocumentIds: prepared.scopedDocIds,
        createdAt: prepared.userCreatedAt,
      },
      {
        id: assistantMessage.id,
        role: 'assistant',
        content: assistantMessage.content,
        citations: finalCitations,
        contextDocumentIds: prepared.scopedDocIds,
        createdAt: assistantCreatedAt,
      },
    ],
  });

  yield {
    type: 'done',
    assistantMessage,
    userMessage,
    citations: finalCitations,
    model: resolvedModel,
    providerId: prepared.chatResolved.config.providerId,
    nextTitle: prepared.nextTitle,
    warning: prepared.warning,
    usage: latestUsage,
  };
}
