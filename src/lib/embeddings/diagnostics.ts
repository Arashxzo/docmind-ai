import { mapErrorToDiagnostics } from './adapters/openaiCompatible';
import { getEmbeddingProviderRegistry } from './registry';
import {
  type EmbeddingAdapterRuntimeOptions,
  type EmbeddingProviderConfig,
  type EmbeddingProviderDiagnostics,
  type EmbeddingProviderRegistryLike,
} from './diagnosticsTypes';

export async function runEmbeddingProviderDiagnostics(
  config: EmbeddingProviderConfig,
  options?: EmbeddingAdapterRuntimeOptions & {
    registry?: EmbeddingProviderRegistryLike;
  },
): Promise<EmbeddingProviderDiagnostics> {
  const startedAt = Date.now();
  const checkedAt = new Date().toISOString();

  try {
    const registry = options?.registry ?? getEmbeddingProviderRegistry();
    const adapter = registry.get(config.providerId);
    adapter.validateConfig(config, {
      allowPrivateUrlsForTest: options?.allowPrivateUrlsForTest,
    });
    return await adapter.checkHealth(config, options);
  } catch (err) {
    return mapErrorToDiagnostics(err, config, startedAt, checkedAt);
  }
}
