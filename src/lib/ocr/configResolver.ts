import { and, eq } from 'drizzle-orm';
import {
  type EnvSource,
  getGlobalOcrEnvConfig,
  isOcrPersonalProvidersAllowed,
} from '@/lib/config/env';
import { getDb } from '@/lib/db';
import { ocrProviders } from '@/lib/db/schema';
import {
  decryptSecret,
  encryptSecret,
  maskSecretPreview,
  redactSecretsFromText,
} from '@/lib/security/encryption';
import { getOcrProviderAdapter, listOcrProviderAdapters } from './registry';
import {
  type OcrProviderConfig,
  type OcrProviderDescriptor,
  type OcrProviderDiagnostics,
  OcrProviderError,
} from './types';
import { normalizeOcrEndpointPath, validateOcrCustomHeaders } from './validation';

export type OcrProviderRow = typeof ocrProviders.$inferSelect;

export interface ResolvedOcrConfiguration {
  config: OcrProviderConfig;
  scope: 'personal' | 'global';
  providerRowId?: string;
}

export interface PublicOcrProviderSummary {
  scope: 'personal' | 'global';
  providerId: string;
  displayName: string;
  baseUrl: string;
  endpointPath: string;
  hasApiKey: boolean;
  apiKeyHint: string | null;
  model: string | null;
  timeoutMs: number;
  maxRetries: number;
  customHeaderNames: string[];
  providerOptions: Record<string, unknown>;
  isEnabled: boolean;
  lastTestedAt: string | null;
  lastTestStatus: string | null;
  lastTestError: string | null;
}

export interface OcrSettingsPayload {
  personalProvidersAllowed: boolean;
  globalConfigured: boolean;
  globalSummary: PublicOcrProviderSummary | null;
  personalProvider: PublicOcrProviderSummary | null;
  activeScope: 'personal' | 'global' | 'none';
  adapters: OcrProviderDescriptor[];
}

export interface UpsertPersonalOcrProviderInput {
  providerId: string;
  displayName?: string;
  baseUrl: string;
  endpointPath?: string;
  apiKey?: string;
  clearApiKey?: boolean;
  model?: string | null;
  timeoutMs?: number;
  maxRetries?: number;
  customHeaders?: Record<string, string> | null;
  providerOptions?: Record<string, unknown>;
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

export function mapPersonalOcrRowToPublicSummary(
  row: OcrProviderRow,
): PublicOcrProviderSummary {
  return {
    scope: 'personal',
    providerId: row.providerId,
    displayName: row.displayName,
    baseUrl: row.baseUrl,
    endpointPath: row.endpointPath,
    hasApiKey: Boolean(row.encryptedApiKey),
    apiKeyHint: row.apiKeyHint ?? null,
    model: row.model ?? null,
    timeoutMs: row.timeoutMs,
    maxRetries: row.maxRetries,
    customHeaderNames: Array.isArray(row.customHeaderNames) ? row.customHeaderNames : [],
    providerOptions:
      row.providerOptions && typeof row.providerOptions === 'object' ? row.providerOptions : {},
    isEnabled: row.isEnabled,
    lastTestedAt: row.lastTestedAt ? row.lastTestedAt.toISOString() : null,
    lastTestStatus: row.lastTestStatus ?? null,
    lastTestError: row.lastTestError ?? null,
  };
}

export function mapGlobalOcrEnvToPublicSummary(
  env: EnvSource = process.env,
): PublicOcrProviderSummary | null {
  try {
    const globalCfg = getGlobalOcrEnvConfig(env);
    if (!globalCfg) return null;
    return {
      scope: 'global',
      providerId: globalCfg.providerId,
      displayName: globalCfg.displayName,
      baseUrl: globalCfg.baseUrl,
      endpointPath: globalCfg.endpointPath,
      hasApiKey: Boolean(globalCfg.apiKey),
      apiKeyHint: maskSecretPreview(globalCfg.apiKey),
      model: globalCfg.model ?? null,
      timeoutMs: globalCfg.timeoutMs,
      maxRetries: globalCfg.maxRetries,
      customHeaderNames: globalCfg.customHeaders ? Object.keys(globalCfg.customHeaders) : [],
      providerOptions: globalCfg.providerOptions ?? {},
      isEnabled: true,
      lastTestedAt: null,
      lastTestStatus: null,
      lastTestError: null,
    };
  } catch {
    return null;
  }
}

export function resolveEffectiveOcrConfigFromSources(params: {
  personalRow: OcrProviderRow | null;
  env?: EnvSource;
  allowPrivateUrlsForTest?: boolean;
}): ResolvedOcrConfiguration {
  const env = params.env ?? process.env;
  const allowPersonal = isOcrPersonalProvidersAllowed(env);

  if (allowPersonal && params.personalRow && params.personalRow.isEnabled) {
    const row = params.personalRow;
    const apiKey = row.encryptedApiKey ? decryptSecret(row.encryptedApiKey, env) : undefined;
    const customHeaders = parseStoredCustomHeaders(row.encryptedCustomHeaders, env);

    const config: OcrProviderConfig = {
      providerId: row.providerId,
      displayName: row.displayName,
      baseUrl: row.baseUrl,
      endpointPath: row.endpointPath,
      apiKey,
      model: row.model ?? undefined,
      timeoutMs: row.timeoutMs,
      maxRetries: row.maxRetries,
      customHeaders,
      providerOptions:
        row.providerOptions && typeof row.providerOptions === 'object' ? row.providerOptions : {},
    };

    const adapter = getOcrProviderAdapter(config.providerId);
    adapter.validateConfig(config, {
      allowPrivateUrlsForTest: params.allowPrivateUrlsForTest,
    });

    return {
      config,
      scope: 'personal',
      providerRowId: row.id,
    };
  }

  const globalCfg = getGlobalOcrEnvConfig(env);
  if (globalCfg) {
    const adapter = getOcrProviderAdapter(globalCfg.providerId);
    adapter.validateConfig(globalCfg, {
      allowPrivateUrlsForTest: params.allowPrivateUrlsForTest,
    });
    return {
      config: globalCfg,
      scope: 'global',
    };
  }

  throw new OcrProviderError({
    code: 'OCR_NOT_CONFIGURED',
    providerId: 'none',
    message: allowPersonal
      ? 'No online OCR provider is configured. Add your personal cloud OCR provider in Settings or configure OCR_* environment variables.'
      : 'No global OCR provider is configured by the workspace administrator.',
  });
}

export async function resolveEffectiveOcrConfig(
  userId: string,
  workspaceId: string,
  options?: { env?: EnvSource; allowPrivateUrlsForTest?: boolean },
): Promise<ResolvedOcrConfiguration> {
  const env = options?.env ?? process.env;
  let personalRow: OcrProviderRow | null = null;

  if (isOcrPersonalProvidersAllowed(env)) {
    const db = getDb();
    const rows = await db
      .select()
      .from(ocrProviders)
      .where(
        and(
          eq(ocrProviders.ownerUserId, userId),
          eq(ocrProviders.workspaceId, workspaceId),
        ),
      )
      .limit(1);
    personalRow = rows[0] ?? null;
  }

  return resolveEffectiveOcrConfigFromSources({
    personalRow,
    env,
    allowPrivateUrlsForTest: options?.allowPrivateUrlsForTest,
  });
}

export async function getUserOcrSettings(
  userId: string,
  workspaceId: string,
  env: EnvSource = process.env,
): Promise<OcrSettingsPayload> {
  const db = getDb();
  const rows = await db
    .select()
    .from(ocrProviders)
    .where(
      and(
        eq(ocrProviders.ownerUserId, userId),
        eq(ocrProviders.workspaceId, workspaceId),
      ),
    )
    .limit(1);

  const personalRow = rows[0] ?? null;
  const personalProvidersAllowed = isOcrPersonalProvidersAllowed(env);
  const globalSummary = mapGlobalOcrEnvToPublicSummary(env);
  const personalProvider = personalRow ? mapPersonalOcrRowToPublicSummary(personalRow) : null;

  let activeScope: 'personal' | 'global' | 'none' = 'none';
  if (personalProvidersAllowed && personalProvider && personalProvider.isEnabled) {
    activeScope = 'personal';
  } else if (globalSummary) {
    activeScope = 'global';
  }

  return {
    personalProvidersAllowed,
    globalConfigured: globalSummary !== null,
    globalSummary,
    personalProvider,
    activeScope,
    adapters: listOcrProviderAdapters(),
  };
}

export async function upsertPersonalOcrProviderConfig(params: {
  userId: string;
  workspaceId: string;
  input: UpsertPersonalOcrProviderInput;
  env?: EnvSource;
  allowPrivateUrlsForTest?: boolean;
}): Promise<PublicOcrProviderSummary> {
  const env = params.env ?? process.env;
  if (!isOcrPersonalProvidersAllowed(env)) {
    throw new OcrProviderError({
      code: 'INVALID_CONFIG',
      providerId: params.input.providerId || 'policy',
      message:
        'Personal OCR provider configurations are disabled by the administrator (OCR_ALLOW_PERSONAL_PROVIDERS=false).',
    });
  }

  const db = getDb();
  const existingRows = await db
    .select()
    .from(ocrProviders)
    .where(eq(ocrProviders.ownerUserId, params.userId))
    .limit(1);
  const existing = existingRows[0] ?? null;

  const providerId = params.input.providerId.trim().toLowerCase();
  const adapter = getOcrProviderAdapter(providerId);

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
    resolvedHeaders = validateOcrCustomHeaders(params.input.customHeaders, providerId);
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

  const endpointPath = normalizeOcrEndpointPath(
    params.input.endpointPath ?? adapter.descriptor.defaultEndpointPath,
    providerId,
    adapter.descriptor.defaultEndpointPath,
  );
  const timeoutMs = Math.min(
    Math.max(Math.trunc(params.input.timeoutMs ?? 45_000), 1_000),
    180_000,
  );
  const maxRetries = Math.min(Math.max(Math.trunc(params.input.maxRetries ?? 2), 0), 5);
  const model = params.input.model?.trim() || undefined;
  const providerOptions =
    params.input.providerOptions &&
    typeof params.input.providerOptions === 'object' &&
    !Array.isArray(params.input.providerOptions)
      ? params.input.providerOptions
      : {};

  const candidateConfig: OcrProviderConfig = {
    providerId,
    displayName: params.input.displayName?.trim() || adapter.descriptor.name,
    baseUrl: params.input.baseUrl.trim().replace(/\/+$/, ''),
    endpointPath,
    apiKey: resolvedApiKey,
    model,
    timeoutMs,
    maxRetries,
    customHeaders: resolvedHeaders,
    providerOptions,
  };

  adapter.validateConfig(candidateConfig, {
    allowPrivateUrlsForTest: params.allowPrivateUrlsForTest,
  });

  const now = new Date();
  const isEnabled = params.input.isEnabled ?? true;

  const [saved] = await db
    .insert(ocrProviders)
    .values({
      id: existing?.id ?? `ocrprov_${params.userId}`,
      ownerUserId: params.userId,
      workspaceId: params.workspaceId,
      providerId: candidateConfig.providerId,
      displayName: candidateConfig.displayName,
      baseUrl: candidateConfig.baseUrl,
      endpointPath: candidateConfig.endpointPath,
      encryptedApiKey,
      apiKeyHint,
      model: candidateConfig.model ?? null,
      timeoutMs: candidateConfig.timeoutMs,
      maxRetries: candidateConfig.maxRetries,
      encryptedCustomHeaders,
      customHeaderNames,
      providerOptions: candidateConfig.providerOptions ?? {},
      isEnabled,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: ocrProviders.ownerUserId,
      set: {
        workspaceId: params.workspaceId,
        providerId: candidateConfig.providerId,
        displayName: candidateConfig.displayName,
        baseUrl: candidateConfig.baseUrl,
        endpointPath: candidateConfig.endpointPath,
        encryptedApiKey,
        apiKeyHint,
        model: candidateConfig.model ?? null,
        timeoutMs: candidateConfig.timeoutMs,
        maxRetries: candidateConfig.maxRetries,
        encryptedCustomHeaders,
        customHeaderNames,
        providerOptions: candidateConfig.providerOptions ?? {},
        isEnabled,
        updatedAt: now,
      },
    })
    .returning();

  return mapPersonalOcrRowToPublicSummary(saved);
}

export async function deletePersonalOcrProviderConfig(userId: string): Promise<boolean> {
  const db = getDb();
  const deleted = await db
    .delete(ocrProviders)
    .where(eq(ocrProviders.ownerUserId, userId))
    .returning({ id: ocrProviders.id });
  return deleted.length > 0;
}

export async function buildOcrProviderConfigForTest(params: {
  userId: string;
  workspaceId: string;
  draft?: Partial<UpsertPersonalOcrProviderInput> & { scope?: 'personal' | 'global' };
  env?: EnvSource;
}): Promise<{ config: OcrProviderConfig; persistDiagnosticsForPersonal: boolean }> {
  const env = params.env ?? process.env;
  const draft = params.draft;

  if (!draft || draft.scope === 'global') {
    const resolved = await resolveEffectiveOcrConfig(params.userId, params.workspaceId, { env });
    return {
      config: resolved.config,
      persistDiagnosticsForPersonal: resolved.scope === 'personal',
    };
  }

  const db = getDb();
  const existingRows = await db
    .select()
    .from(ocrProviders)
    .where(
      and(
        eq(ocrProviders.ownerUserId, params.userId),
        eq(ocrProviders.workspaceId, params.workspaceId),
      ),
    )
    .limit(1);
  const existing = existingRows[0] ?? null;

  const providerId = (draft.providerId ?? existing?.providerId ?? 'http')
    .trim()
    .toLowerCase();

  let apiKey = draft.apiKey?.trim();
  if (!apiKey && existing?.encryptedApiKey) {
    apiKey = decryptSecret(existing.encryptedApiKey, env);
  }

  let customHeaders: Record<string, string> | undefined;
  if (draft.customHeaders && typeof draft.customHeaders === 'object') {
    customHeaders = validateOcrCustomHeaders(draft.customHeaders, providerId);
  } else if (draft.customHeaders === undefined && existing?.encryptedCustomHeaders) {
    customHeaders = parseStoredCustomHeaders(existing.encryptedCustomHeaders, env);
  }

  const fallbackPath = providerId === 'openai-compatible' ? '/chat/completions' : '/ocr';

  const config: OcrProviderConfig = {
    providerId,
    displayName: draft.displayName?.trim() || existing?.displayName || providerId,
    baseUrl: (draft.baseUrl ?? existing?.baseUrl ?? '').trim().replace(/\/+$/, ''),
    endpointPath: (draft.endpointPath ?? existing?.endpointPath ?? fallbackPath).trim() || fallbackPath,
    apiKey,
    model: (draft.model ?? existing?.model ?? '').trim() || undefined,
    timeoutMs: Number(draft.timeoutMs ?? existing?.timeoutMs ?? 45_000),
    maxRetries: Number(draft.maxRetries ?? existing?.maxRetries ?? 2),
    customHeaders,
    providerOptions:
      draft.providerOptions ??
      (existing?.providerOptions && typeof existing.providerOptions === 'object'
        ? existing.providerOptions
        : {}),
  };

  return {
    config,
    persistDiagnosticsForPersonal: Boolean(existing),
  };
}

export async function recordPersonalOcrProviderDiagnostics(
  userId: string,
  diagnostics: OcrProviderDiagnostics,
): Promise<void> {
  const db = getDb();
  await db
    .update(ocrProviders)
    .set({
      lastTestedAt: new Date(diagnostics.checkedAt),
      lastTestStatus: diagnostics.status,
      lastTestError: diagnostics.ok
        ? null
        : redactSecretsFromText(diagnostics.message).slice(0, 400),
      updatedAt: new Date(),
    })
    .where(eq(ocrProviders.ownerUserId, userId));
}
