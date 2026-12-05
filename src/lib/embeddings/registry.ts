import { GenericHttpEmbeddingAdapter } from './adapters/genericHttp';
import { OpenAiCompatibleEmbeddingAdapter } from './adapters/openaiCompatible';
import {
  type EmbeddingProviderAdapter,
  type EmbeddingProviderDescriptor,
  EmbeddingProviderError,
} from './types';

export class EmbeddingProviderRegistry {
  private readonly adapters = new Map<string, EmbeddingProviderAdapter>();

  constructor(initialAdapters: EmbeddingProviderAdapter[] = []) {
    for (const adapter of initialAdapters) {
      this.register(adapter);
    }
  }

  register(adapter: EmbeddingProviderAdapter): void {
    const id = adapter.descriptor.id.trim().toLowerCase();
    if (!id) {
      throw new EmbeddingProviderError({
        code: 'INVALID_CONFIG',
        providerId: 'unknown',
        message: 'Cannot register an embedding adapter with an empty ID.',
      });
    }
    this.adapters.set(id, adapter);
  }

  has(providerId: string): boolean {
    return this.adapters.has(providerId.trim().toLowerCase());
  }

  get(providerId: string): EmbeddingProviderAdapter {
    const normalized = providerId.trim().toLowerCase();
    const found = this.adapters.get(normalized);
    if (!found) {
      throw new EmbeddingProviderError({
        code: 'INVALID_CONFIG',
        providerId: normalized || 'unknown',
        message: `Unsupported embedding provider "${providerId}". Registered online providers: ${Array.from(this.adapters.keys()).join(', ')}.`,
      });
    }
    return found;
  }

  listDescriptors(): EmbeddingProviderDescriptor[] {
    return Array.from(this.adapters.values()).map((a) => a.descriptor);
  }
}

const globalRegistry = new EmbeddingProviderRegistry([
  new OpenAiCompatibleEmbeddingAdapter(),
  new GenericHttpEmbeddingAdapter(),
]);

export function getEmbeddingProviderRegistry(): EmbeddingProviderRegistry {
  return globalRegistry;
}

export function registerEmbeddingProviderAdapter(adapter: EmbeddingProviderAdapter): void {
  globalRegistry.register(adapter);
}

export function getEmbeddingProviderAdapter(providerId: string): EmbeddingProviderAdapter {
  return globalRegistry.get(providerId);
}

export function listEmbeddingProviderAdapters(): EmbeddingProviderDescriptor[] {
  return globalRegistry.listDescriptors();
}
