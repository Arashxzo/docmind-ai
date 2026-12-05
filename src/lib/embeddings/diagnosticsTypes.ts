import type {
  EmbeddingAdapterRuntimeOptions,
  EmbeddingProviderAdapter,
  EmbeddingProviderConfig,
  EmbeddingProviderDiagnostics,
} from './types';

export type {
  EmbeddingAdapterRuntimeOptions,
  EmbeddingProviderConfig,
  EmbeddingProviderDiagnostics,
};

export interface EmbeddingProviderRegistryLike {
  get(providerId: string): EmbeddingProviderAdapter;
}
