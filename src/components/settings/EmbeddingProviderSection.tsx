'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Database,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { useWorkspace } from '@/context/WorkspaceContext';
import {
  buttonClasses,
  INPUT_CONTROL_CLASS,
  SELECT_CONTROL_CLASS,
  SURFACE_CARD_CLASS,
} from '@/components/ui/primitives';

interface ProviderDescriptor {
  id: string;
  name: string;
  description: string;
  defaultEndpointPath: string;
  requiresApiKey: boolean;
}

interface PublicProviderSummary {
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
  normalizationStrategy: 'none' | 'l2';
  embeddingVersion: string;
  configFingerprint: string;
  isEnabled: boolean;
  lastTestedAt: string | null;
  lastTestStatus: string | null;
  lastTestError: string | null;
}

interface EmbeddingSettingsResponse {
  personalProvidersAllowed: boolean;
  globalConfigured: boolean;
  globalSummary: PublicProviderSummary | null;
  personalProvider: PublicProviderSummary | null;
  activeScope: 'personal' | 'global' | 'none';
  activeFingerprint: string | null;
  adapters: ProviderDescriptor[];
}

interface DiagnosticsResult {
  ok: boolean;
  status: string;
  providerId: string;
  model: string;
  expectedDimensions: number;
  actualDimensions?: number;
  latencyMs: number;
  message: string;
  checkedAt: string;
}

interface FormState {
  providerId: string;
  displayName: string;
  baseUrl: string;
  endpointPath: string;
  apiKey: string;
  clearApiKey: boolean;
  model: string;
  dimensions: string;
  timeoutMs: string;
  batchSize: string;
  normalizationStrategy: 'none' | 'l2';
  embeddingVersion: string;
  isEnabled: boolean;
  customHeadersJson: string;
  providerOptionsJson: string;
}

const DEFAULT_FORM: FormState = {
  providerId: 'openai-compatible',
  displayName: 'OpenAI-Compatible Cloud API',
  baseUrl: 'https://api.openai.com/v1',
  endpointPath: '/embeddings',
  apiKey: '',
  clearApiKey: false,
  model: 'text-embedding-3-small',
  dimensions: '1536',
  timeoutMs: '30000',
  batchSize: '32',
  normalizationStrategy: 'none',
  embeddingVersion: 'v1',
  isEnabled: true,
  customHeadersJson: '',
  providerOptionsJson: '{}',
};

function summaryToForm(summary: PublicProviderSummary): FormState {
  return {
    providerId: summary.providerId,
    displayName: summary.displayName,
    baseUrl: summary.baseUrl,
    endpointPath: summary.endpointPath,
    apiKey: '',
    clearApiKey: false,
    model: summary.model,
    dimensions: String(summary.dimensions),
    timeoutMs: String(summary.timeoutMs),
    batchSize: String(summary.batchSize),
    normalizationStrategy: summary.normalizationStrategy,
    embeddingVersion: summary.embeddingVersion,
    isEnabled: summary.isEnabled,
    customHeadersJson: '',
    providerOptionsJson: JSON.stringify(summary.providerOptions ?? {}, null, 2),
  };
}

export function EmbeddingProviderSection() {
  const { backendMode, authStatus } = useWorkspace();

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [reembedding, setReembedding] = useState(false);

  const [payload, setPayload] = useState<EmbeddingSettingsResponse | null>(null);
  const [form, setForm] = useState<FormState>(DEFAULT_FORM);
  const [diagnostics, setDiagnostics] = useState<DiagnosticsResult | null>(null);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; message: string } | null>(null);

  const loadSettings = useCallback(async () => {
    if (!backendMode || authStatus !== 'authenticated') return;
    setLoading(true);
    try {
      const res = await fetch('/api/embeddings/providers', { cache: 'no-store' });
      const data = (await res.json().catch(() => null)) as EmbeddingSettingsResponse & {
        error?: string;
      };
      if (!res.ok) {
        setBanner({
          kind: 'error',
          message: data?.error || 'Unable to load embedding provider settings.',
        });
        return;
      }
      setPayload(data);
      if (data.personalProvider) {
        setForm(summaryToForm(data.personalProvider));
      }
    } catch {
      setBanner({
        kind: 'error',
        message: 'Network error while loading embedding provider settings.',
      });
    } finally {
      setLoading(false);
    }
  }, [backendMode, authStatus]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const parseJsonFields = (): {
    ok: true;
    customHeaders?: Record<string, string> | null;
    providerOptions?: Record<string, unknown>;
  } | { ok: false; error: string } => {
    let customHeaders: Record<string, string> | undefined = undefined;
    if (form.customHeadersJson.trim().length > 0) {
      try {
        const parsed = JSON.parse(form.customHeadersJson) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return { ok: false, error: 'Custom Headers must be a JSON object of string pairs.' };
        }
        customHeaders = Object.fromEntries(
          Object.entries(parsed as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
        );
      } catch {
        return { ok: false, error: 'Invalid JSON in Custom Headers field.' };
      }
    }

    let providerOptions: Record<string, unknown> = {};
    if (form.providerOptionsJson.trim().length > 0) {
      try {
        const parsed = JSON.parse(form.providerOptionsJson) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return { ok: false, error: 'Provider Options must be a valid JSON object.' };
        }
        providerOptions = parsed as Record<string, unknown>;
      } catch {
        return { ok: false, error: 'Invalid JSON in Provider Options field.' };
      }
    }

    return { ok: true, customHeaders, providerOptions };
  };

  const handleApplyPreset = (preset: string) => {
    setBanner(null);
    setDiagnostics(null);
    if (preset === 'openai') {
      setForm((prev) => ({
        ...prev,
        providerId: 'openai-compatible',
        displayName: 'OpenAI Embeddings',
        baseUrl: 'https://api.openai.com/v1',
        endpointPath: '/embeddings',
        model: 'text-embedding-3-small',
        dimensions: '1536',
        providerOptionsJson: '{}',
      }));
    } else if (preset === 'openai-large') {
      setForm((prev) => ({
        ...prev,
        providerId: 'openai-compatible',
        displayName: 'OpenAI 3072d (halfvec)',
        baseUrl: 'https://api.openai.com/v1',
        endpointPath: '/embeddings',
        model: 'text-embedding-3-large',
        dimensions: '3072',
        providerOptionsJson: '{}',
      }));
    } else if (preset === 'gemini-rest') {
      setForm((prev) => ({
        ...prev,
        providerId: 'http',
        displayName: 'Gemini Embeddings REST',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        endpointPath: '/models/gemini-embedding-001:batchEmbedContents',
        model: 'models/gemini-embedding-001',
        dimensions: '768',
        normalizationStrategy: 'l2',
        providerOptionsJson: JSON.stringify(
          {
            requestFormat: 'gemini_batch',
            authHeaderName: 'x-goog-api-key',
            authScheme: 'raw',
          },
          null,
          2,
        ),
      }));
    } else if (preset === 'cohere') {
      setForm((prev) => ({
        ...prev,
        providerId: 'http',
        displayName: 'Cohere Embed v2',
        baseUrl: 'https://api.cohere.com/v2',
        endpointPath: '/embed',
        model: 'embed-english-v3.0',
        dimensions: '1024',
        providerOptionsJson: JSON.stringify(
          {
            requestFormat: 'cohere',
            inputType: 'search_document',
          },
          null,
          2,
        ),
      }));
    }
  };

  const handleSaveProvider = async () => {
    setBanner(null);
    const parsed = parseJsonFields();
    if (!parsed.ok) {
      setBanner({ kind: 'error', message: parsed.error });
      return;
    }

    const dimensions = Number.parseInt(form.dimensions, 10);
    if (!Number.isFinite(dimensions) || dimensions < 1) {
      setBanner({ kind: 'error', message: 'Dimensions must be a positive integer.' });
      return;
    }

    setSaving(true);
    try {
      const res = await fetch('/api/embeddings/providers', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          providerId: form.providerId,
          displayName: form.displayName,
          baseUrl: form.baseUrl,
          endpointPath: form.endpointPath,
          apiKey: form.apiKey.trim() || undefined,
          clearApiKey: form.clearApiKey,
          model: form.model,
          dimensions,
          timeoutMs: Number.parseInt(form.timeoutMs, 10) || 30000,
          batchSize: Number.parseInt(form.batchSize, 10) || 32,
          normalizationStrategy: form.normalizationStrategy,
          embeddingVersion: form.embeddingVersion,
          isEnabled: form.isEnabled,
          customHeaders: parsed.customHeaders,
          providerOptions: parsed.providerOptions,
        }),
      });

      const data = (await res.json().catch(() => null)) as {
        settings?: EmbeddingSettingsResponse;
        error?: string;
      } | null;

      if (!res.ok || !data?.settings) {
        setBanner({
          kind: 'error',
          message: data?.error || 'Failed to save embedding provider configuration.',
        });
        return;
      }

      setPayload(data.settings);
      if (data.settings.personalProvider) {
        setForm(summaryToForm(data.settings.personalProvider));
      }
      setBanner({
        kind: 'success',
        message: 'Embedding provider settings encrypted and saved to your account.',
      });
    } catch {
      setBanner({
        kind: 'error',
        message: 'Network error while saving embedding provider settings.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTestProvider = async (scope?: 'global') => {
    setBanner(null);
    setDiagnostics(null);

    let bodyPayload: Record<string, unknown> = {};
    if (scope === 'global') {
      bodyPayload = { scope: 'global' };
    } else {
      const parsed = parseJsonFields();
      if (!parsed.ok) {
        setBanner({ kind: 'error', message: parsed.error });
        return;
      }
      bodyPayload = {
        providerId: form.providerId,
        displayName: form.displayName,
        baseUrl: form.baseUrl,
        endpointPath: form.endpointPath,
        apiKey: form.apiKey.trim() || undefined,
        model: form.model,
        dimensions: Number.parseInt(form.dimensions, 10) || 0,
        timeoutMs: Number.parseInt(form.timeoutMs, 10) || 15000,
        batchSize: Number.parseInt(form.batchSize, 10) || 16,
        normalizationStrategy: form.normalizationStrategy,
        embeddingVersion: form.embeddingVersion,
        customHeaders: parsed.customHeaders,
        providerOptions: parsed.providerOptions,
      };
    }

    setTesting(true);
    try {
      const res = await fetch('/api/embeddings/providers/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload),
      });
      const data = (await res.json().catch(() => null)) as {
        diagnostics?: DiagnosticsResult;
        error?: string;
      } | null;

      if (!res.ok || !data?.diagnostics) {
        setBanner({
          kind: 'error',
          message: data?.error || 'Live provider diagnostics failed.',
        });
        return;
      }

      setDiagnostics(data.diagnostics);
      void loadSettings();
    } catch {
      setBanner({
        kind: 'error',
        message: 'Network error while testing embedding provider connectivity.',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleDeletePersonal = async () => {
    setBanner(null);
    setDiagnostics(null);
    setRemoving(true);
    try {
      const res = await fetch('/api/embeddings/providers', { method: 'DELETE' });
      const data = (await res.json().catch(() => null)) as {
        settings?: EmbeddingSettingsResponse;
        error?: string;
      } | null;
      if (!res.ok || !data?.settings) {
        setBanner({
          kind: 'error',
          message: data?.error || 'Failed to remove personal embedding configuration.',
        });
        return;
      }
      setPayload(data.settings);
      setForm(DEFAULT_FORM);
      setBanner({
        kind: 'success',
        message: data.settings.globalConfigured
          ? 'Personal embedding configuration removed. Workspace fell back to global administrator defaults.'
          : 'Personal embedding configuration removed.',
      });
    } catch {
      setBanner({
        kind: 'error',
        message: 'Network error while removing personal embedding configuration.',
      });
    } finally {
      setRemoving(false);
    }
  };

  const handleReembedAll = async () => {
    setBanner(null);
    setReembedding(true);
    try {
      const res = await fetch('/api/embeddings/reembed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = (await res.json().catch(() => null)) as {
        queuedCount?: number;
        model?: string;
        error?: string;
      } | null;

      if (!res.ok) {
        setBanner({
          kind: 'error',
          message: data?.error || 'Failed to queue documents for re-embedding.',
        });
        return;
      }

      setBanner({
        kind: 'success',
        message:
          (data?.queuedCount ?? 0) > 0
            ? `Queued ${data?.queuedCount} ready document(s) for background embedding with ${data?.model}.`
            : 'No ready documents found in this workspace to index yet.',
      });
    } catch {
      setBanner({
        kind: 'error',
        message: 'Network error while triggering workspace re-embedding.',
      });
    } finally {
      setReembedding(false);
    }
  };

  return (
    <section
      id="embedding-providers"
      className={`${SURFACE_CARD_CLASS} overflow-hidden`}
    >
      <div className="px-4 sm:px-5 py-3.5 border-b border-[var(--dm-border)] flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Online Cloud Embedding Provider (BYO API Key)
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
            Connect any cloud-hosted embedding endpoint for pgvector indexing and semantic search. No local models or bundled keys.
          </p>
        </div>

        {payload && (
          <span className="text-xs font-mono-tabular text-zinc-600 dark:text-zinc-300 border border-[var(--dm-border)] bg-[var(--dm-bg-elevated)] rounded px-2 py-1">
            Active:{' '}
            {payload.activeScope === 'personal'
              ? 'Personal Override'
              : payload.activeScope === 'global'
                ? 'Global Default'
                : 'Not Configured'}
          </span>
        )}
      </div>

      {!backendMode ? (
        <div className="p-4 sm:p-5 space-y-3 text-xs text-zinc-600 dark:text-zinc-400">
          <div className="flex items-start gap-2.5 rounded-md border border-[var(--dm-border)] bg-[var(--dm-bg-elevated)]/60 p-3.5">
            <Database className="h-4 w-4 shrink-0 text-zinc-500 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <p className="font-medium text-zinc-800 dark:text-zinc-200">
                PostgreSQL + pgvector backend required for cloud embeddings
              </p>
              <p>
                You are currently running in browser-local IndexedDB mode. Configure{' '}
                <code className="font-mono-tabular">DATABASE_URL</code>,{' '}
                <code className="font-mono-tabular">BETTER_AUTH_SECRET</code>, and{' '}
                <code className="font-mono-tabular">S3_*</code> (or run{' '}
                <code className="font-mono-tabular">docker compose up -d</code> with{' '}
                <code className="font-mono-tabular">pgvector/pgvector:pg16</code>) to enable encrypted provider credentials and vector search.
              </p>
            </div>
          </div>
        </div>
      ) : authStatus !== 'authenticated' ? (
        <div className="p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3 text-xs text-zinc-600 dark:text-zinc-400">
          <span>Sign in to configure your personal cloud embedding credentials and vector index.</span>
          <Link href="/login" className={buttonClasses('secondary', 'sm')}>
            Sign In
          </Link>
        </div>
      ) : loading && !payload ? (
        <div className="p-5 flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>Loading embedding provider configuration...</span>
        </div>
      ) : (
        <div className="p-4 sm:p-5 space-y-5">
          {banner && (
            <div
              role={banner.kind === 'error' ? 'alert' : 'status'}
              className={`flex items-start gap-2 rounded-md border px-3.5 py-2.5 text-xs ${
                banner.kind === 'error'
                  ? 'border-red-600/30 bg-red-500/10 text-red-800 dark:text-red-200'
                  : 'border-emerald-600/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
              }`}
            >
              {banner.kind === 'error' ? (
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              )}
              <span>{banner.message}</span>
            </div>
          )}

          {/* Global Administrator Fallback Summary */}
          {payload?.globalSummary && (
            <div className="rounded-md border border-[var(--dm-border)] bg-[var(--dm-bg-elevated)]/65 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1 text-xs">
                <div className="font-medium text-zinc-800 dark:text-zinc-200 flex items-center gap-1.5">
                  <ShieldCheck className="h-3.5 w-3.5 text-zinc-500" aria-hidden="true" />
                  <span>
                    Global Administrator Provider ({payload.globalSummary.providerId})
                  </span>
                </div>
                <div className="font-mono-tabular text-zinc-500 dark:text-zinc-400 break-all">
                  {payload.globalSummary.model} · {payload.globalSummary.dimensions}d ·{' '}
                  {payload.globalSummary.baseUrl} · Key {payload.globalSummary.apiKeyHint ?? 'set'}
                </div>
              </div>
              <button
                type="button"
                disabled={testing}
                onClick={() => void handleTestProvider('global')}
                className={buttonClasses('secondary', 'sm')}
              >
                <Activity className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Test Global</span>
              </button>
            </div>
          )}

          {payload && !payload.personalProvidersAllowed ? (
            <div className="rounded-md border border-[var(--dm-border)] bg-[var(--dm-bg-elevated)]/50 p-3.5 text-xs text-zinc-600 dark:text-zinc-400">
              Personal provider overrides are disabled by the workspace administrator (
              <code className="font-mono-tabular">EMBEDDING_ALLOW_PERSONAL_PROVIDERS=false</code>).
            </div>
          ) : (
            <>
              {/* Quick Endpoint Presets */}
              <div className="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-[var(--dm-border)]">
                <span className="text-xs text-zinc-500 dark:text-zinc-400">
                  Cloud Endpoint Templates (bring your own API key):
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { id: 'openai', label: 'OpenAI-Compatible (1536d)' },
                    { id: 'openai-large', label: 'OpenAI 3072d' },
                    { id: 'gemini-rest', label: 'Gemini REST' },
                    { id: 'cohere', label: 'Cohere v2' },
                  ].map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleApplyPreset(item.id)}
                      className="min-h-[32px] rounded border border-[var(--dm-border)] bg-[var(--dm-bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-zinc-700 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-zinc-50 transition-colors cursor-pointer"
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Personal Enable Toggle */}
              <label className="flex items-center justify-between gap-4 min-h-[44px] cursor-pointer">
                <div>
                  <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                    Enable personal embedding provider override
                  </div>
                  <div className="text-xs text-zinc-500 dark:text-zinc-400">
                    When enabled, your personal online API configuration takes precedence over global environment variables.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={form.isEnabled}
                  onChange={(e) => setForm((p) => ({ ...p, isEnabled: e.target.checked }))}
                  className="h-5 w-5 sm:h-4 sm:w-4 rounded border-zinc-400 text-zinc-900 focus:ring-zinc-500 shrink-0"
                />
              </label>

              {/* Main Configuration Fields */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="space-y-1.5 block">
                  <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Provider Adapter
                  </span>
                  <select
                    value={form.providerId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      const desc = payload?.adapters.find((a) => a.id === nextId);
                      setForm((p) => ({
                        ...p,
                        providerId: nextId,
                        displayName: desc?.name ?? p.displayName,
                        endpointPath: desc?.defaultEndpointPath ?? p.endpointPath,
                      }));
                    }}
                    className={`${SELECT_CONTROL_CLASS} w-full text-sm`}
                  >
                    {(payload?.adapters ?? [
                      { id: 'openai-compatible', name: 'OpenAI-Compatible Cloud API' },
                      { id: 'http', name: 'Generic Cloud HTTP Endpoint' },
                    ]).map((adapter) => (
                      <option key={adapter.id} value={adapter.id}>
                        {adapter.name} ({adapter.id})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1.5 block">
                  <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Display Name
                  </span>
                  <input
                    type="text"
                    value={form.displayName}
                    onChange={(e) => setForm((p) => ({ ...p, displayName: e.target.value }))}
                    placeholder="My Cloud Embedding Provider"
                    className={INPUT_CONTROL_CLASS}
                  />
                </label>

                <label className="space-y-1.5 block">
                  <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Online HTTPS Base URL
                  </span>
                  <input
                    type="url"
                    value={form.baseUrl}
                    onChange={(e) => setForm((p) => ({ ...p, baseUrl: e.target.value }))}
                    placeholder="https://api.openai.com/v1"
                    className={`${INPUT_CONTROL_CLASS} font-mono-tabular`}
                  />
                </label>

                <label className="space-y-1.5 block">
                  <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Endpoint Path
                  </span>
                  <input
                    type="text"
                    value={form.endpointPath}
                    onChange={(e) => setForm((p) => ({ ...p, endpointPath: e.target.value }))}
                    placeholder="/embeddings"
                    className={`${INPUT_CONTROL_CLASS} font-mono-tabular`}
                  />
                </label>

                <div className="space-y-1.5 sm:col-span-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="embedding-api-key-input"
                      className="text-xs font-medium text-zinc-700 dark:text-zinc-300 flex items-center gap-1.5"
                    >
                      <KeyRound className="h-3.5 w-3.5 text-zinc-500" aria-hidden="true" />
                      <span>Provider API Key (Encrypted at Rest via AES-256-GCM)</span>
                    </label>
                    {payload?.personalProvider?.hasApiKey && (
                      <label className="inline-flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={form.clearApiKey}
                          onChange={(e) =>
                            setForm((p) => ({
                              ...p,
                              clearApiKey: e.target.checked,
                              apiKey: e.target.checked ? '' : p.apiKey,
                            }))
                          }
                          className="h-3.5 w-3.5 rounded border-zinc-400"
                        />
                        <span>Clear saved key ({payload.personalProvider.apiKeyHint})</span>
                      </label>
                    )}
                  </div>
                  <input
                    id="embedding-api-key-input"
                    type="password"
                    autoComplete="new-password"
                    disabled={form.clearApiKey}
                    value={form.apiKey}
                    onChange={(e) => setForm((p) => ({ ...p, apiKey: e.target.value }))}
                    placeholder={
                      payload?.personalProvider?.hasApiKey
                        ? `Saved key ${payload.personalProvider.apiKeyHint ?? '••••'} — leave blank to keep existing key`
                        : 'Paste your online provider API key'
                    }
                    className={`${INPUT_CONTROL_CLASS} font-mono-tabular`}
                  />
                </div>

                <label className="space-y-1.5 block">
                  <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Model Identifier
                  </span>
                  <input
                    type="text"
                    value={form.model}
                    onChange={(e) => setForm((p) => ({ ...p, model: e.target.value }))}
                    placeholder="text-embedding-3-small"
                    className={`${INPUT_CONTROL_CLASS} font-mono-tabular`}
                  />
                </label>

                <label className="space-y-1.5 block">
                  <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Vector Dimensions
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={16384}
                    value={form.dimensions}
                    onChange={(e) => setForm((p) => ({ ...p, dimensions: e.target.value }))}
                    className={`${INPUT_CONTROL_CLASS} font-mono-tabular`}
                  />
                </label>

                <label className="space-y-1.5 block">
                  <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Normalization Strategy
                  </span>
                  <select
                    value={form.normalizationStrategy}
                    onChange={(e) =>
                      setForm((p) => ({
                        ...p,
                        normalizationStrategy: e.target.value === 'l2' ? 'l2' : 'none',
                      }))
                    }
                    className={`${SELECT_CONTROL_CLASS} w-full text-sm`}
                  >
                    <option value="none">Provider Default (none)</option>
                    <option value="l2">Unit L2 Normalization (l2)</option>
                  </select>
                </label>

                <div className="grid grid-cols-2 gap-3">
                  <label className="space-y-1.5 block">
                    <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Timeout (ms)
                    </span>
                    <input
                      type="number"
                      min={1000}
                      max={120000}
                      value={form.timeoutMs}
                      onChange={(e) => setForm((p) => ({ ...p, timeoutMs: e.target.value }))}
                      className={`${INPUT_CONTROL_CLASS} font-mono-tabular`}
                    />
                  </label>
                  <label className="space-y-1.5 block">
                    <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Batch Size
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={256}
                      value={form.batchSize}
                      onChange={(e) => setForm((p) => ({ ...p, batchSize: e.target.value }))}
                      className={`${INPUT_CONTROL_CLASS} font-mono-tabular`}
                    />
                  </label>
                </div>
              </div>

              {/* Advanced Headers & Provider Options */}
              <details className="rounded-md border border-[var(--dm-border)] bg-[var(--dm-bg-elevated)]/40 px-3.5 py-2.5">
                <summary className="text-xs font-medium text-zinc-700 dark:text-zinc-300 cursor-pointer select-none">
                  Advanced Request Headers & Adapter Options (JSON)
                </summary>
                <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <label className="space-y-1.5 block">
                    <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Custom Headers JSON (write-only)
                    </span>
                    <textarea
                      rows={4}
                      value={form.customHeadersJson}
                      onChange={(e) =>
                        setForm((p) => ({ ...p, customHeadersJson: e.target.value }))
                      }
                      placeholder={
                        payload?.personalProvider?.customHeaderNames.length
                          ? `Saved header keys: ${payload.personalProvider.customHeaderNames.join(', ')} (leave empty to keep)`
                          : '{"HTTP-Referer": "https://your-domain.example"}'
                      }
                      className={`${INPUT_CONTROL_CLASS} font-mono-tabular text-xs min-h-[88px]`}
                    />
                  </label>

                  <label className="space-y-1.5 block">
                    <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Provider Options JSON
                    </span>
                    <textarea
                      rows={4}
                      value={form.providerOptionsJson}
                      onChange={(e) =>
                        setForm((p) => ({ ...p, providerOptionsJson: e.target.value }))
                      }
                      placeholder='{"sendDimensions": true}'
                      className={`${INPUT_CONTROL_CLASS} font-mono-tabular text-xs min-h-[88px]`}
                    />
                  </label>
                </div>
              </details>

              {/* Diagnostics Result */}
              {diagnostics && (
                <div
                  role="status"
                  className={`rounded-md border p-3.5 text-xs space-y-1 ${
                    diagnostics.ok
                      ? 'border-emerald-600/30 bg-emerald-500/10 text-emerald-900 dark:text-emerald-200'
                      : 'border-red-600/30 bg-red-500/10 text-red-900 dark:text-red-200'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 font-medium">
                    <span>
                      {diagnostics.ok ? 'Provider Connectivity Verified' : `Diagnostics: ${diagnostics.status}`}
                    </span>
                    <span className="font-mono-tabular">
                      {diagnostics.latencyMs} ms · {diagnostics.model} ({diagnostics.actualDimensions ?? diagnostics.expectedDimensions}d)
                    </span>
                  </div>
                  <p>{diagnostics.message}</p>
                </div>
              )}

              {/* Provider & Indexing Action Buttons */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-[var(--dm-border)]">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={testing || saving}
                    onClick={() => void handleTestProvider()}
                    className={buttonClasses('secondary', 'sm')}
                  >
                    {testing ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Activity className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>Test Connection</span>
                  </button>

                  <button
                    type="button"
                    disabled={saving || testing}
                    onClick={() => void handleSaveProvider()}
                    className={buttonClasses('primary', 'sm')}
                  >
                    {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                    <span>Save Provider</span>
                  </button>

                  {payload?.personalProvider && (
                    <button
                      type="button"
                      disabled={removing || saving}
                      onClick={() => void handleDeletePersonal()}
                      className={buttonClasses('danger', 'sm')}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Remove</span>
                    </button>
                  )}
                </div>

                {payload?.activeScope !== 'none' && (
                  <button
                    type="button"
                    disabled={reembedding}
                    onClick={() => void handleReembedAll()}
                    className={buttonClasses('ghost', 'sm')}
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${reembedding ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span>Re-embed Ready Documents</span>
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
