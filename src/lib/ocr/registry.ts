import { GenericHttpOcrAdapter } from './adapters/genericHttp';
import { OpenAiVisionOcrAdapter } from './adapters/openaiVisionOcr';
import {
  type OcrProviderAdapter,
  type OcrProviderDescriptor,
  OcrProviderError,
} from './types';

export class OcrProviderRegistry {
  private readonly adapters = new Map<string, OcrProviderAdapter>();

  constructor(initialAdapters: OcrProviderAdapter[] = []) {
    for (const adapter of initialAdapters) {
      this.register(adapter);
    }
  }

  register(adapter: OcrProviderAdapter): void {
    this.adapters.set(adapter.descriptor.id.toLowerCase(), adapter);
  }

  get(providerId: string): OcrProviderAdapter {
    const normalized = providerId.trim().toLowerCase();
    const found = this.adapters.get(normalized);
    if (!found) {
      throw new OcrProviderError({
        code: 'INVALID_CONFIG',
        providerId: normalized || 'unknown',
        message: `Unsupported online OCR provider "${providerId}". Available adapters: ${this.listDescriptors()
          .map((d) => d.id)
          .join(', ')}.`,
      });
    }
    return found;
  }

  listDescriptors(): OcrProviderDescriptor[] {
    return Array.from(this.adapters.values()).map((a) => a.descriptor);
  }
}

let defaultRegistry: OcrProviderRegistry | null = null;

export function getOcrProviderRegistry(): OcrProviderRegistry {
  if (!defaultRegistry) {
    defaultRegistry = new OcrProviderRegistry([
      new GenericHttpOcrAdapter(),
      new OpenAiVisionOcrAdapter(),
    ]);
  }
  return defaultRegistry;
}

export function getOcrProviderAdapter(providerId: string): OcrProviderAdapter {
  return getOcrProviderRegistry().get(providerId);
}

export function listOcrProviderAdapters(): OcrProviderDescriptor[] {
  return getOcrProviderRegistry().listDescriptors();
}
