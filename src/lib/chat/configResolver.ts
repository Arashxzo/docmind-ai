import { and, eq } from 'drizzle-orm';
import {
  type EnvSource,
  getGlobalChatEnvConfig,
  isChatPersonalProvidersAllowed,
} from '@/lib/config/env';
import { getDb } from '@/lib/db';
import { chatProviders } from '@/lib/db/schema';
import {
  decryptSecret,
  encryptSecret,
  maskSecretPreview,
  redactSecretsFromText,
} from '@/lib/security/encryption';
import { getChatProviderAdapter, listChatProviderAdapters } from './registry';
import {
  type ChatProviderConfig,
  type ChatProviderDescriptor,
  type ChatProviderDiagnostics,
  ChatProviderError,
} from './types';
import { normalizeChatEndpointPath, validateChatCustomHeaders } from './validation';

export type ChatProviderRow = typeof chatProviders.$inferSelect;

export interface ResolvedChatConfiguration {
  config: ChatProviderConfig;
  scope: 'personal' | 'global';
  providerRowId?: string;
}

export interface PublicChatProviderSummary {
  scope: 'personal' | 'global';
  providerId: string;
  displayName: string;
  baseUrl: string;
  endpointPath: string;
  hasApiKey: boolean;
  apiKeyHint: string | null;
  model: string;
  timeoutMs: number;
  maxOutputTokens: number;
  temperature: number;
  customHeaderNames: string[];
  providerOptions: Record<string, unknown>;
  isEnabled: boolean;
  lastTestedAt: string | null;
  lastTestStatus: string | null;
  lastTestError: string | null;
}

export interface ChatSettingsPayload {
  personalProvidersAllowed: boolean;
  globalConfigured: boolean;
  globalSummary: PublicChatProviderSummary | null;
  personalProvider: PublicChatProviderSummary | null;
  activeScope: 'personal' | 'global' | 'none';
  adapters: ChatProviderDescriptor[];
}

export interface UpsertPersonalChatProviderInput {
  providerId: string;
  displayName?: string;
  baseUrl: string;
  endpointPath?: string;
  apiKey?: string;
  clearApiKey?: boolean;
  model: string;
  timeoutMs?: number;
  maxOutputTokens?: number;
  temperature?: number;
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

export function mapPersonalChatRowToPublicSummary(
  row: ChatProviderRow,
): PublicChatProviderSummary {
  return {
    scope: 'personal',
    providerId: row.providerId,
    displayName: row.displayName,
    baseUrl: row.baseUrl,
    endpointPath: row.endpointPath,
    hasApiKey: Boolean(row.encryptedApiKey),
    apiKeyHint: row.apiKeyHint ?? null,
    model: row.model,
    timeoutMs: row.timeoutMs,
    maxOutputTokens: row.maxOutputTokens,
    temperature: Number(row.temperature),
    customHeaderNames: Array.isArray(row.customHeaderNames) ? row.customHeaderNames : [],
    providerOptions:
      row.providerOptions && typeof row.providerOptions === 'object' ? row.providerOptions : {},
    isEnabled: row.isEnabled,
    lastTestedAt: row.lastTestedAt ? row.lastTestedAt.toISOString() : null,
    lastTestStatus: row.lastTestStatus ?? null,
    lastTestError: row.lastTestError ?? null,
  };
}

export function mapGlobalChatEnvToPublicSummary(
  env: EnvSource = process.env,
): PublicChatProviderSummary | null {
  try {
    const globalCfg = getGlobalChatEnvConfig(env);
    if (!globalCfg) return null;
    return {
      scope: 'global',
      providerId: globalCfg.providerId,
      displayName: globalCfg.displayName,
      baseUrl: globalCfg.baseUrl,
      endpointPath: globalCfg.endpointPath,
      hasApiKey: Boolean(globalCfg.apiKey),
      apiKeyHint: maskSecretPreview(globalCfg.apiKey),
      model: globalCfg.model,
      timeoutMs: globalCfg.timeoutMs,
      maxOutputTokens: globalCfg.maxOutputTokens,
      temperature: globalCfg.temperature,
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

export function resolveEffectiveChatConfigFromSources(params: {
  personalRow: ChatProviderRow | null;
  env?: EnvSource;
  allowPrivateUrlsForTest?: boolean;
}): ResolvedChatConfiguration {
  const env = params.env ?? process.env;
  const allowPersonal = isChatPersonalProvidersAllowed(env);

  if (allowPersonal && params.personalRow && params.personalRow.isEnabled) {
    const row = params.personalRow;
    const apiKey = row.encryptedApiKey ? decryptSecret(row.encryptedApiKey, env) : undefined;
    const customHeaders = parseStoredCustomHeaders(row.encryptedCustomHeaders, env);

    const config: ChatProviderConfig = {
      providerId: row.providerId,
      displayName: row.displayName,
      baseUrl: row.baseUrl,
      endpointPath: row.endpointPath,
      apiKey,
      model: row.model,
      timeoutMs: row.timeoutMs,
      maxOutputTokens: row.maxOutputTokens,
      temperature: Number(row.temperature),
      customHeaders,
      providerOptions:
        row.providerOptions && typeof row.providerOptions === 'object' ? row.providerOptions : {},
    };

    const adapter = getChatProviderAdapter(config.providerId);
    adapter.validateConfig(config, {
      allowPrivateUrlsForTest: params.allowPrivateUrlsForTest,
    });

    return {
      config,
      scope: 'personal',
      providerRowId: row.id,
    };
  }

  const globalCfg = getGlobalChatEnvConfig(env);
  if (globalCfg) {
    const adapter = getChatProviderAdapter(globalCfg.providerId);
    adapter.validateConfig(globalCfg, {
      allowPrivateUrlsForTest: params.allowPrivateUrlsForTest,
    });
    return {
      config: globalCfg,
      scope: 'global',
    };
  }

  throw new ChatProviderError({
    code: 'CHAT_NOT_CONFIGURED',
    providerId: 'none',
    message: allowPersonal
      ? 'No online chat LLM provider is configured. Add your personal cloud LLM provider in Settings or configure CHAT_* environment variables.'
      : 'No global chat LLM provider is configured by the workspace administrator.',
  });
}

export async function resolveEffectiveChatConfig(
  userId: string,
  workspaceId: string,
  options?: { env?: EnvSource; allowPrivateUrlsForTest?: boolean },
): Promise<ResolvedChatConfiguration> {
  const env = options?.env ?? process.env;
  let personalRow: ChatProviderRow | null = null;

  if (isChatPersonalProvidersAllowed(env)) {
    const db = getDb();
    const rows = await db
      .select()
      .from(chatProviders)
      .where(
        and(
          eq(chatProviders.ownerUserId, userId),
          eq(chatProviders.workspaceId, workspaceId),
        ),
      )
      .limit(1);
    personalRow = rows[0] ?? null;
  }

  return resolveEffectiveChatConfigFromSources({
    personalRow,
    env,
    allowPrivateUrlsForTest: options?.allowPrivateUrlsForTest,
  });
}

export async function getUserChatSettings(
  userId: string,
  workspaceId: string,
  env: EnvSource = process.env,
): Promise<ChatSettingsPayload> {
  const db = getDb();
  const rows = await db
    .select()
    .from(chatProviders)
    .where(
      and(
        eq(chatProviders.ownerUserId, userId),
        eq(chatProviders.workspaceId, workspaceId),
      ),
    )
    .limit(1);

  const personalRow = rows[0] ?? null;
  const personalProvidersAllowed = isChatPersonalProvidersAllowed(env);
  const globalSummary = mapGlobalChatEnvToPublicSummary(env);
  const personalProvider = personalRow ? mapPersonalChatRowToPublicSummary(personalRow) : null;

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
    adapters: listChatProviderAdapters(),
  };
}

export async function upsertPersonalChatProviderConfig(params: {
  userId: string;
  workspaceId: string;
  input: UpsertPersonalChatProviderInput;
  env?: EnvSource;
  allowPrivateUrlsForTest?: boolean;
}): Promise<PublicChatProviderSummary> {
  const env = params.env ?? process.env;
  if (!isChatPersonalProvidersAllowed(env)) {
    throw new ChatProviderError({
      code: 'INVALID_CONFIG',
      providerId: params.input.providerId || 'policy',
      message:
        'Personal chat LLM provider configurations are disabled by the administrator (CHAT_ALLOW_PERSONAL_PROVIDERS=false).',
    });
  }

  const db = getDb();
  const existingRows = await db
    .select()
    .from(chatProviders)
    .where(eq(chatProviders.ownerUserId, params.userId))
    .limit(1);
  const existing = existingRows[0] ?? null;

  const providerId = params.input.providerId.trim().toLowerCase();
  const adapter = getChatProviderAdapter(providerId);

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
    resolvedHeaders = validateChatCustomHeaders(params.input.customHeaders, providerId);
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

  const endpointPath = normalizeChatEndpointPath(
    params.input.endpointPath ?? adapter.descriptor.defaultEndpointPath,
    providerId,
  );
  const timeoutMs = Math.min(
    Math.max(Math.trunc(params.input.timeoutMs ?? 60_000), 1_000),
    180_000,
  );
  const maxOutputTokens = Math.min(
    Math.max(Math.trunc(params.input.maxOutputTokens ?? 1_200), 64),
    32_768,
  );
  const rawTemp = params.input.temperature ?? 0.2;
  const temperature = Number.isFinite(rawTemp)
    ? Math.min(Math.max(Number(rawTemp), 0), 2)
    : 0.2;

  const providerOptions =
    params.input.providerOptions &&
    typeof params.input.providerOptions === 'object' &&
    !Array.isArray(params.input.providerOptions)
      ? params.input.providerOptions
      : {};

  const candidateConfig: ChatProviderConfig = {
    providerId,
    displayName: params.input.displayName?.trim() || adapter.descriptor.name,
    baseUrl: params.input.baseUrl.trim().replace(/\/+$/, ''),
    endpointPath,
    apiKey: resolvedApiKey,
    model: params.input.model.trim(),
    timeoutMs,
    maxOutputTokens,
    temperature,
    customHeaders: resolvedHeaders,
    providerOptions,
  };

  adapter.validateConfig(candidateConfig, {
    allowPrivateUrlsForTest: params.allowPrivateUrlsForTest,
  });

  const now = new Date();
  const isEnabled = params.input.isEnabled ?? true;

  const [saved] = await db
    .insert(chatProviders)
    .values({
      id: existing?.id ?? `chatprov_${params.userId}`,
      ownerUserId: params.userId,
      workspaceId: params.workspaceId,
      providerId: candidateConfig.providerId,
      displayName: candidateConfig.displayName,
      baseUrl: candidateConfig.baseUrl,
      endpointPath: candidateConfig.endpointPath,
      encryptedApiKey,
      apiKeyHint,
      model: candidateConfig.model,
      timeoutMs: candidateConfig.timeoutMs,
      maxOutputTokens: candidateConfig.maxOutputTokens,
      temperature: candidateConfig.temperature,
      encryptedCustomHeaders,
      customHeaderNames,
      providerOptions: candidateConfig.providerOptions ?? {},
      isEnabled,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: chatProviders.ownerUserId,
      set: {
        workspaceId: params.workspaceId,
        providerId: candidateConfig.providerId,
        displayName: candidateConfig.displayName,
        baseUrl: candidateConfig.baseUrl,
        endpointPath: candidateConfig.endpointPath,
        encryptedApiKey,
        apiKeyHint,
        model: candidateConfig.model,
        timeoutMs: candidateConfig.timeoutMs,
        maxOutputTokens: candidateConfig.maxOutputTokens,
        temperature: candidateConfig.temperature,
        encryptedCustomHeaders,
        customHeaderNames,
        providerOptions: candidateConfig.providerOptions ?? {},
        isEnabled,
        updatedAt: now,
      },
    })
    .returning();

  return mapPersonalChatRowToPublicSummary(saved);
}

export async function deletePersonalChatProviderConfig(userId: string): Promise<boolean> {
  const db = getDb();
  const deleted = await db
    .delete(chatProviders)
    .where(eq(chatProviders.ownerUserId, userId))
    .returning({ id: chatProviders.id });
  return deleted.length > 0;
}

export async function buildChatProviderConfigForTest(params: {
  userId: string;
  workspaceId: string;
  draft?: Partial<UpsertPersonalChatProviderInput> & { scope?: 'personal' | 'global' };
  env?: EnvSource;
}): Promise<{ config: ChatProviderConfig; persistDiagnosticsForPersonal: boolean }> {
  const env = params.env ?? process.env;
  const draft = params.draft;

  if (!draft || draft.scope === 'global') {
    const resolved = await resolveEffectiveChatConfig(params.userId, params.workspaceId, { env });
    return {
      config: resolved.config,
      persistDiagnosticsForPersonal: resolved.scope === 'personal',
    };
  }

  const db = getDb();
  const existingRows = await db
    .select()
    .from(chatProviders)
    .where(
      and(
        eq(chatProviders.ownerUserId, params.userId),
        eq(chatProviders.workspaceId, params.workspaceId),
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
    customHeaders = validateChatCustomHeaders(draft.customHeaders, providerId);
  } else if (draft.customHeaders === undefined && existing?.encryptedCustomHeaders) {
    customHeaders = parseStoredCustomHeaders(existing.encryptedCustomHeaders, env);
  }

  const config: ChatProviderConfig = {
    providerId,
    displayName: draft.displayName?.trim() || existing?.displayName || providerId,
    baseUrl: (draft.baseUrl ?? existing?.baseUrl ?? '').trim().replace(/\/+$/, ''),
    endpointPath:
      (draft.endpointPath ?? existing?.endpointPath ?? '/chat/completions').trim() ||
      '/chat/completions',
    apiKey,
    model: (draft.model ?? existing?.model ?? '').trim(),
    timeoutMs: Number(draft.timeoutMs ?? existing?.timeoutMs ?? 60_000),
    maxOutputTokens: Number(draft.maxOutputTokens ?? existing?.maxOutputTokens ?? 1_200),
    temperature: Number(draft.temperature ?? existing?.temperature ?? 0.2),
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

export async function recordPersonalChatProviderDiagnostics(
  userId: string,
  diagnostics: ChatProviderDiagnostics,
): Promise<void> {
  const db = getDb();
  await db
    .update(chatProviders)
    .set({
      lastTestedAt: new Date(diagnostics.checkedAt),
      lastTestStatus: diagnostics.status,
      lastTestError: diagnostics.ok ? null : redactSecretsFromText(diagnostics.message).slice(0, 400),
      updatedAt: new Date(),
    })
    .where(eq(chatProviders.ownerUserId, userId));
}
