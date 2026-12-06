import { GenericHttpChatAdapter } from './adapters/genericHttp';
import { OpenAiCompatibleChatAdapter } from './adapters/openaiCompatible';
import {
  type ChatProviderAdapter,
  type ChatProviderDescriptor,
  ChatProviderError,
} from './types';

export class ChatProviderRegistry {
  private readonly adapters = new Map<string, ChatProviderAdapter>();

  constructor(initialAdapters: ChatProviderAdapter[] = []) {
    for (const adapter of initialAdapters) {
      this.register(adapter);
    }
  }

  register(adapter: ChatProviderAdapter): void {
    const key = adapter.descriptor.id.trim().toLowerCase();
    this.adapters.set(key, adapter);
  }

  get(providerId: string): ChatProviderAdapter {
    const key = providerId.trim().toLowerCase();
    const adapter = this.adapters.get(key);
    if (!adapter) {
      throw new ChatProviderError({
        code: 'INVALID_CONFIG',
        providerId: providerId || 'unknown',
        message: `Unsupported chat LLM provider adapter "${providerId}". Supported adapters: ${Array.from(
          this.adapters.keys(),
        ).join(', ')}.`,
      });
    }
    return adapter;
  }

  listDescriptors(): ChatProviderDescriptor[] {
    return Array.from(this.adapters.values()).map((a) => a.descriptor);
  }
}

const defaultChatRegistry = new ChatProviderRegistry([
  new OpenAiCompatibleChatAdapter(),
  new GenericHttpChatAdapter(),
]);

export function getChatProviderRegistry(): ChatProviderRegistry {
  return defaultChatRegistry;
}

export function getChatProviderAdapter(providerId: string): ChatProviderAdapter {
  return defaultChatRegistry.get(providerId);
}

export function listChatProviderAdapters(): ChatProviderDescriptor[] {
  return defaultChatRegistry.listDescriptors();
}
