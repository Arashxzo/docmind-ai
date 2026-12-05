import { and, eq } from 'drizzle-orm';
import {
  type EnvSource,
  getGlobalEmbeddingEnvConfig,
  isPersonalProvidersAllowed,
} from '@/lib/config/env';
import { getDb } from '@/lib/db';
import { embeddingProviders } from '@/lib/db/schema';
import {
  decryptSecret,
  encryptSecret,
  maskSecretPreview,
  redactSecretsFromText,
} from '@/lib/security/encryption';
import {
  computeEmbeddingFingerprint,
  normalizeEndpointPath,
  validateCustomHeaders,
} from './fingerprint';
import {
  getEmbeddingProviderAdapter,
  listEmbeddingProviderAdapters,
} from './registry';
import {
  type EmbeddingNormalizationStrategy,
  type EmbeddingProviderConfig,
  type EmbeddingProviderDescriptor,
  type EmbeddingProviderDiagnostics,
  EmbeddingProviderError,
} from './types';

export type EmbeddingProviderRow = typeof embeddingProviders.$inferSelect;

export interface ResolvedEmbeddingConfiguration {
  config: EmbeddingProviderConfig;
  fingerprint: string;
  scope: 'personal' | 'global';
  providerRowId?: string;
}

export interface PublicEmbeddingProviderSummary {
  scope: 'personal' | 'global';
  providerId: string;
  displayName: string;
  baseUrl: string;
  endpointPath: string;
  hasApiKey: boolean;
  apiKeyHint: string | null;
  model: string;
  dimensions: number;
  timeoutMs: number;
  batchSize: number;
  customHeaderNames: string[];
  providerOptions: Record<string, unknown>;
  normalizationStrategy: EmbeddingNormalizationStrategy;
  embeddingVersion: string;
  configFingerprint: string;
  isEnabled: boolean;
  lastTestedAt: string | null;
  lastTestStatus: string | null;
  lastTestError: string | null;
}

export interface EmbeddingSettingsPayload {
  personalProvidersAllowed: boolean;
  globalConfigured: boolean;
  globalSummary: PublicEmbeddingProviderSummary | null;
  personalProvider: PublicEmbeddingProviderSummary | null;
  activeScope: 'personal' | 'global' | 'none';
  activeFingerprint: string | null;
  adapters: EmbeddingProviderDescriptor[];
}

export interface UpsertPersonalProviderInput {
  providerId: string;
  displayName?: string;
  baseUrl: string;
  endpointPath?: string;
  apiKey?: string;
  clearApiKey?: boolean;
  model: string;
  dimensions: number;
  timeoutMs?: number;
  batchSize?: number;
  customHeaders?: Record<string, string> | null;
  providerOptions?: Record<string, unknown>;
  normalizationStrategy?: EmbeddingNormalizationStrategy;
  embeddingVersion?: string;
  isEnabled?: boolean;
}

function parseStoredCustomHeaders(
  encryptedHeaders: string | null,
  env: EnvSource,
): Record<string, string> | undefined {
  if (!encryptedHeaders) return undefined;
  const raw = decryptSecret(encryptedHeaders, env);
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return undefined;
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    out[k] = String(v);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function mapPersonalRowToPublicSummary(
  row: EmbeddingProviderRow,
): PublicEmbeddingProviderSummary {
  return {
    scope: 'personal',
    providerId: row.providerId,
    displayName: row.displayName,
    baseUrl: row.baseUrl,
    endpointPath: row.endpointPath,
    hasApiKey: Boolean(row.encryptedApiKey),
    apiKeyHint: row.apiKeyHint ?? null,
    model: row.model,
    dimensions: row.dimensions,
    timeoutMs: row.timeoutMs,
    batchSize: row.batchSize,
    customHeaderNames: Array.isArray(row.customHeaderNames) ? row.customHeaderNames : [],
    providerOptions:
      row.providerOptions && typeof row.providerOptions === 'object' ? row.providerOptions : {},
    normalizationStrategy: row.normalizationStrategy === 'l2' ? 'l2' : 'none',
    embeddingVersion: row.embeddingVersion,
    configFingerprint: row.configFingerprint,
    isEnabled: row.isEnabled,
    lastTestedAt: row.lastTestedAt ? row.lastTestedAt.toISOString() : null,
    lastTestStatus: row.lastTestStatus ?? null,
    lastTestError: row.lastTestError ?? null,
  };
}

export function mapGlobalEnvToPublicSummary(
  env: EnvSource = process.env,
): PublicEmbeddingProviderSummary | null {
  try {
    const globalCfg = getGlobalEmbeddingEnvConfig(env);
    if (!globalCfg) return null;
    const fingerprint = computeEmbeddingFingerprint(globalCfg);
    return {
      scope: 'global',
      providerId: globalCfg.providerId,
      displayName: globalCfg.displayName,
      baseUrl: globalCfg.baseUrl,
      endpointPath: globalCfg.endpointPath,
      hasApiKey: Boolean(globalCfg.apiKey),
      apiKeyHint: maskSecretPreview(globalCfg.apiKey),
      model: globalCfg.model,
      dimensions: globalCfg.dimensions,
      timeoutMs: globalCfg.timeoutMs,
      batchSize: globalCfg.batchSize,
      customHeaderNames: globalCfg.customHeaders ? Object.keys(globalCfg.customHeaders) : [],
      providerOptions: globalCfg.providerOptions ?? {},
      normalizationStrategy: globalCfg.normalizationStrategy,
      embeddingVersion: globalCfg.embeddingVersion,
      configFingerprint: fingerprint,
      isEnabled: true,
      lastTestedAt: null,
      lastTestStatus: null,
      lastTestError: null,
    };
  } catch {
    return null;
  }
}

export function resolveEffectiveConfigFromSources(params: {
  personalRow: EmbeddingProviderRow | null;
  env?: EnvSource;
  allowPrivateUrlsForTest?: boolean;
}): ResolvedEmbeddingConfiguration {
  const env = params.env ?? process.env;
  const allowPersonal = isPersonalProvidersAllowed(env);

  if (allowPersonal && params.personalRow && params.personalRow.isEnabled) {
    const row = params.personalRow;
    const apiKey = row.encryptedApiKey ? decryptSecret(row.encryptedApiKey, env) : undefined;
    const customHeaders = parseStoredCustomHeaders(row.encryptedCustomHeaders, env);

    const config: EmbeddingProviderConfig = {
      providerId: row.providerId,
      displayName: row.displayName,
      baseUrl: row.baseUrl,
      endpointPath: row.endpointPath,
      apiKey,
      model: row.model,
      dimensions: row.dimensions,
      timeoutMs: row.timeoutMs,
      batchSize: row.batchSize,
      customHeaders,
      providerOptions:
        row.providerOptions && typeof row.providerOptions === 'object' ? row.providerOptions : {},
      normalizationStrategy: row.normalizationStrategy === 'l2' ? 'l2' : 'none',
      embeddingVersion: row.embeddingVersion,
    };

    const adapter = getEmbeddingProviderAdapter(config.providerId);
    adapter.validateConfig(config, {
      allowPrivateUrlsForTest: params.allowPrivateUrlsForTest,
    });

    return {
      config,
      fingerprint: row.configFingerprint || computeEmbeddingFingerprint(config),
      scope: 'personal',
      providerRowId: row.id,
    };
  }

  const globalCfg = getGlobalEmbeddingEnvConfig(env);
  if (globalCfg) {
    const adapter = getEmbeddingProviderAdapter(globalCfg.providerId);
    adapter.validateConfig(globalCfg, {
      allowPrivateUrlsForTest: params.allowPrivateUrlsForTest,
    });
    return {
      config: globalCfg,
      fingerprint: computeEmbeddingFingerprint(globalCfg),
      scope: 'global',
    };
  }

  throw new EmbeddingProviderError({
    code: 'EMBEDDING_NOT_CONFIGURED',
    providerId: 'none',
    message: allowPersonal
      ? 'No online embedding provider is configured. Add your personal cloud API provider in Settings or ask an administrator to set EMBEDDING_* environment variables.'
      : 'No global embedding provider is configured by the workspace administrator.',
  });
}

export async function resolveEffectiveEmbeddingConfig(
  userId: string,
  workspaceId: string,
  options?: { env?: EnvSource; allowPrivateUrlsForTest?: boolean },
): Promise<ResolvedEmbeddingConfiguration> {
  const env = options?.env ?? process.env;
  let personalRow: EmbeddingProviderRow | null = null;

  if (isPersonalProvidersAllowed(env)) {
    const db = getDb();
    const rows = await db
      .select()
      .from(embeddingProviders)
      .where(
        and(
          eq(embeddingProviders.ownerUserId, userId),
          eq(embeddingProviders.workspaceId, workspaceId),
        ),
      )
      .limit(1);
    personalRow = rows[0] ?? null;
  }

  return resolveEffectiveConfigFromSources({
    personalRow,
    env,
    allowPrivateUrlsForTest: options?.allowPrivateUrlsForTest,
  });
}

export async function getUserEmbeddingSettings(
  userId: string,
  workspaceId: string,
  env: EnvSource = process.env,
): Promise<EmbeddingSettingsPayload> {
  const db = getDb();
  const rows = await db
    .select()
    .from(embeddingProviders)
    .where(
      and(
        eq(embeddingProviders.ownerUserId, userId),
        eq(embeddingProviders.workspaceId, workspaceId),
      ),
    )
    .limit(1);

  const personalRow = rows[0] ?? null;
  const personalProvidersAllowed = isPersonalProvidersAllowed(env);
  const globalSummary = mapGlobalEnvToPublicSummary(env);
  const personalProvider = personalRow ? mapPersonalRowToPublicSummary(personalRow) : null;

  let activeScope: 'personal' | 'global' | 'none' = 'none';
  let activeFingerprint: string | null = null;

  if (personalProvidersAllowed && personalProvider && personalProvider.isEnabled) {
    activeScope = 'personal';
    activeFingerprint = personalProvider.configFingerprint;
  } else if (globalSummary) {
    activeScope = 'global';
    activeFingerprint = globalSummary.configFingerprint;
  }

  return {
    personalProvidersAllowed,
    globalConfigured: globalSummary !== null,
    globalSummary,
    personalProvider,
    activeScope,
    activeFingerprint,
    adapters: listEmbeddingProviderAdapters(),
  };
}

export async function upsertPersonalProviderConfig(params: {
  userId: string;
  workspaceId: string;
  input: UpsertPersonalProviderInput;
  env?: EnvSource;
  allowPrivateUrlsForTest?: boolean;
}): Promise<PublicEmbeddingProviderSummary> {
  const env = params.env ?? process.env;
  if (!isPersonalProvidersAllowed(env)) {
    throw new EmbeddingProviderError({
      code: 'INVALID_CONFIG',
      providerId: params.input.providerId || 'policy',
      message:
        'Personal embedding provider configurations are disabled by the administrator (EMBEDDING_ALLOW_PERSONAL_PROVIDERS=false).',
    });
  }

  const db = getDb();
  const existingRows = await db
    .select()
    .from(embeddingProviders)
    .where(eq(embeddingProviders.ownerUserId, params.userId))
    .limit(1);
  const existing = existingRows[0] ?? null;

  const providerId = params.input.providerId.trim().toLowerCase();
  const adapter = getEmbeddingProviderAdapter(providerId);

  let resolvedApiKey: string | undefined;
  let encryptedApiKey: string | null = null;
  let apiKeyHint: string | null = null;

  const trimmedNewKey = params.input.apiKey?.trim();
  if (params.input.clearApiKey) {
    resolvedApiKey = undefined;
    encryptedApiKey = null;
    apiKeyHint = null;
  } else if (trimmedNewKey) {
    resolvedApiKey = trimmedNewKey;
    encryptedApiKey = encryptSecret(trimmedNewKey, env);
    apiKeyHint = maskSecretPreview(trimmedNewKey);
  } else if (existing?.encryptedApiKey) {
    resolvedApiKey = decryptSecret(existing.encryptedApiKey, env);
    encryptedApiKey = existing.encryptedApiKey;
    apiKeyHint = existing.apiKeyHint;
  }

  let resolvedHeaders: Record<string, string> | undefined;
  let encryptedCustomHeaders: string | null = null;
  let customHeaderNames: string[] = [];

  if (params.input.customHeaders === null) {
    resolvedHeaders = undefined;
    encryptedCustomHeaders = null;
    customHeaderNames = [];
  } else if (params.input.customHeaders !== undefined) {
    resolvedHeaders = validateCustomHeaders(params.input.customHeaders, providerId);
    if (resolvedHeaders && Object.keys(resolvedHeaders).length > 0) {
      encryptedCustomHeaders = encryptSecret(JSON.stringify(resolvedHeaders), env);
      customHeaderNames = Object.keys(resolvedHeaders);
    }
  } else if (existing?.encryptedCustomHeaders) {
    resolvedHeaders = parseStoredCustomHeaders(existing.encryptedCustomHeaders, env);
    encryptedCustomHeaders = existing.encryptedCustomHeaders;
    customHeaderNames = Array.isArray(existing.customHeaderNames)
      ? existing.customHeaderNames
      : [];
  }

  const endpointPath = normalizeEndpointPath(
    params.input.endpointPath ?? adapter.descriptor.defaultEndpointPath,
    providerId,
  );
  const normalizationStrategy: EmbeddingNormalizationStrategy =
    params.input.normalizationStrategy === 'l2' ? 'l2' : 'none';
  const embeddingVersion = (params.input.embeddingVersion ?? 'v1').trim() || 'v1';
  const timeoutMs = Math.min(Math.max(Math.trunc(params.input.timeoutMs ?? 30_000), 1_000), 120_000);
  const batchSize = Math.min(Math.max(Math.trunc(params.input.batchSize ?? 32), 1), 256);
  const dimensions = Math.trunc(params.input.dimensions);
  const providerOptions =
    params.input.providerOptions &&
    typeof params.input.providerOptions === 'object' &&
    !Array.isArray(params.input.providerOptions)
      ? params.input.providerOptions
      : {};

  const candidateConfig: EmbeddingProviderConfig = {
    providerId,
    displayName: params.input.displayName?.trim() || adapter.descriptor.name,
    baseUrl: params.input.baseUrl.trim().replace(/\/+$/, ''),
    endpointPath,
    apiKey: resolvedApiKey,
    model: params.input.model.trim(),
    dimensions,
    timeoutMs,
    batchSize,
    customHeaders: resolvedHeaders,
    providerOptions,
    normalizationStrategy,
    embeddingVersion,
  };

  adapter.validateConfig(candidateConfig, {
    allowPrivateUrlsForTest: params.allowPrivateUrlsForTest,
  });

  const configFingerprint = computeEmbeddingFingerprint(candidateConfig);
  const now = new Date();
  const isEnabled = params.input.isEnabled ?? true;

  const [saved] = await db
    .insert(embeddingProviders)
    .values({
      id: existing?.id ?? `embprov_${params.userId}`,
      ownerUserId: params.userId,
      workspaceId: params.workspaceId,
      providerId: candidateConfig.providerId,
      displayName: candidateConfig.displayName,
      baseUrl: candidateConfig.baseUrl,
      endpointPath: candidateConfig.endpointPath,
      encryptedApiKey,
      apiKeyHint,
      model: candidateConfig.model,
      dimensions: candidateConfig.dimensions,
      timeoutMs: candidateConfig.timeoutMs,
      batchSize: candidateConfig.batchSize,
      encryptedCustomHeaders,
      customHeaderNames,
      providerOptions: candidateConfig.providerOptions ?? {},
      normalizationStrategy: candidateConfig.normalizationStrategy,
      embeddingVersion: candidateConfig.embeddingVersion,
      configFingerprint,
      isEnabled,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: embeddingProviders.ownerUserId,
      set: {
        workspaceId: params.workspaceId,
        providerId: candidateConfig.providerId,
        displayName: candidateConfig.displayName,
        baseUrl: candidateConfig.baseUrl,
        endpointPath: candidateConfig.endpointPath,
        encryptedApiKey,
        apiKeyHint,
        model: candidateConfig.model,
        dimensions: candidateConfig.dimensions,
        timeoutMs: candidateConfig.timeoutMs,
        batchSize: candidateConfig.batchSize,
        encryptedCustomHeaders,
        customHeaderNames,
        providerOptions: candidateConfig.providerOptions ?? {},
        normalizationStrategy: candidateConfig.normalizationStrategy,
        embeddingVersion: candidateConfig.embeddingVersion,
        configFingerprint,
        isEnabled,
        updatedAt: now,
      },
    })
    .returning();

  return mapPersonalRowToPublicSummary(saved);
}

export async function deletePersonalProviderConfig(userId: string): Promise<boolean> {
  const db = getDb();
  const deleted = await db
    .delete(embeddingProviders)
    .where(eq(embeddingProviders.ownerUserId, userId))
    .returning({ id: embeddingProviders.id });
  return deleted.length > 0;
}

export async function buildProviderConfigForTest(params: {
  userId: string;
  workspaceId: string;
  draft?: Partial<UpsertPersonalProviderInput> & { useSavedCredentials?: boolean; scope?: 'personal' | 'global' };
  env?: EnvSource;
}): Promise<{ config: EmbeddingProviderConfig; persistDiagnosticsForPersonal: boolean }> {
  const env = params.env ?? process.env;
  const draft = params.draft;

  if (!draft || draft.scope === 'global') {
    const resolved = await resolveEffectiveEmbeddingConfig(params.userId, params.workspaceId, { env });
    return {
      config: resolved.config,
      persistDiagnosticsForPersonal: resolved.scope === 'personal',
    };
  }

  const db = getDb();
  const existingRows = await db
    .select()
    .from(embeddingProviders)
    .where(
      and(
        eq(embeddingProviders.ownerUserId, params.userId),
        eq(embeddingProviders.workspaceId, params.workspaceId),
      ),
    )
    .limit(1);
  const existing = existingRows[0] ?? null;

  const providerId = (draft.providerId ?? existing?.providerId ?? 'openai-compatible')
    .trim()
    .toLowerCase();

  let apiKey = draft.apiKey?.trim();
  if (!apiKey && existing?.encryptedApiKey) {
    apiKey = decryptSecret(existing.encryptedApiKey, env);
  }

  let customHeaders: Record<string, string> | undefined;
  if (draft.customHeaders && typeof draft.customHeaders === 'object') {
    customHeaders = validateCustomHeaders(draft.customHeaders, providerId);
  } else if (draft.customHeaders === undefined && existing?.encryptedCustomHeaders) {
    customHeaders = parseStoredCustomHeaders(existing.encryptedCustomHeaders, env);
  }

  const config: EmbeddingProviderConfig = {
    providerId,
    displayName: draft.displayName?.trim() || existing?.displayName || providerId,
    baseUrl: (draft.baseUrl ?? existing?.baseUrl ?? '').trim().replace(/\/+$/, ''),
    endpointPath: (draft.endpointPath ?? existing?.endpointPath ?? '/embeddings').trim() || '/embeddings',
    apiKey,
    model: (draft.model ?? existing?.model ?? '').trim(),
    dimensions: Number(draft.dimensions ?? existing?.dimensions ?? 0),
    timeoutMs: Number(draft.timeoutMs ?? existing?.timeoutMs ?? 15_000),
    batchSize: Number(draft.batchSize ?? existing?.batchSize ?? 16),
    customHeaders,
    providerOptions:
      draft.providerOptions ??
      (existing?.providerOptions && typeof existing.providerOptions === 'object'
        ? existing.providerOptions
        : {}),
    normalizationStrategy:
      draft.normalizationStrategy === 'l2' || existing?.normalizationStrategy === 'l2'
        ? 'l2'
        : 'none',
    embeddingVersion: (draft.embeddingVersion ?? existing?.embeddingVersion ?? 'v1').trim() || 'v1',
  };

  return {
    config,
    persistDiagnosticsForPersonal: Boolean(existing),
  };
}

export async function recordPersonalProviderDiagnostics(
  userId: string,
  diagnostics: EmbeddingProviderDiagnostics,
): Promise<void> {
  const db = getDb();
  await db
    .update(embeddingProviders)
    .set({
      lastTestedAt: new Date(diagnostics.checkedAt),
      lastTestStatus: diagnostics.status,
      lastTestError: diagnostics.ok ? null : redactSecretsFromText(diagnostics.message).slice(0, 400),
      updatedAt: new Date(),
    })
    .where(eq(embeddingProviders.ownerUserId, userId));
}
