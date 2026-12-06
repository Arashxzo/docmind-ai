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
  MessageSquare,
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

interface ChatProviderDescriptor {
  id: string;
  name: string;
  description: string;
  defaultEndpointPath: string;
  requiresApiKey: boolean;
}

interface PublicChatProviderSummary {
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

interface ChatSettingsResponse {
  personalProvidersAllowed: boolean;
  globalConfigured: boolean;
  globalSummary: PublicChatProviderSummary | null;
  personalProvider: PublicChatProviderSummary | null;
  activeScope: 'personal' | 'global' | 'none';
  adapters: ChatProviderDescriptor[];
}

interface ChatDiagnosticsResult {
  ok: boolean;
  status: string;
  providerId: string;
  model: string;
  latencyMs: number;
  message: string;
  checkedAt: string;
  sampleReplyPreview?: string;
}

interface ChatFormState {
  providerId: string;
  displayName: string;
  baseUrl: string;
  endpointPath: string;
  apiKey: string;
  clearApiKey: boolean;
  model: string;
  timeoutMs: string;
  maxOutputTokens: string;
  temperature: string;
  isEnabled: boolean;
  customHeadersJson: string;
  providerOptionsJson: string;
}

const DEFAULT_CHAT_FORM: ChatFormState = {
  providerId: 'openai-compatible',
  displayName: 'OpenRouter Cloud Chat',
  baseUrl: 'https://openrouter.ai/api/v1',
  endpointPath: '/chat/completions',
  apiKey: '',
  clearApiKey: false,
  model: 'openai/gpt-4o-mini',
  timeoutMs: '60000',
  maxOutputTokens: '1200',
  temperature: '0.2',
  isEnabled: true,
  customHeadersJson: '',
  providerOptionsJson: '{}',
};

function summaryToForm(summary: PublicChatProviderSummary): ChatFormState {
  return {
    providerId: summary.providerId,
    displayName: summary.displayName,
    baseUrl: summary.baseUrl,
    endpointPath: summary.endpointPath,
    apiKey: '',
    clearApiKey: false,
    model: summary.model,
    timeoutMs: String(summary.timeoutMs),
    maxOutputTokens: String(summary.maxOutputTokens),
    temperature: String(summary.temperature),
    isEnabled: summary.isEnabled,
    customHeadersJson: '',
    providerOptionsJson: JSON.stringify(summary.providerOptions ?? {}, null, 2),
  };
}

export function ChatProviderSection() {
  const { backendMode, authStatus } = useWorkspace();

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [removing, setRemoving] = useState(false);

  const [payload, setPayload] = useState<ChatSettingsResponse | null>(null);
  const [form, setForm] = useState<ChatFormState>(DEFAULT_CHAT_FORM);
  const [diagnostics, setDiagnostics] = useState<ChatDiagnosticsResult | null>(null);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; message: string } | null>(null);

  const loadSettings = useCallback(async () => {
    if (!backendMode || authStatus !== 'authenticated') return;
    setLoading(true);
    try {
      const res = await fetch('/api/chat-providers', { cache: 'no-store' });
      const data = (await res.json().catch(() => null)) as ChatSettingsResponse & {
        error?: string;
      };
      if (!res.ok) {
        setBanner({
          kind: 'error',
          message: data?.error || 'Unable to load chat LLM provider settings.',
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
        message: 'Network error while loading chat LLM provider settings.',
      });
    } finally {
      setLoading(false);
    }
  }, [backendMode, authStatus]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const parseJsonFields = ():
    | {
        ok: true;
        customHeaders?: Record<string, string> | null;
        providerOptions?: Record<string, unknown>;
      }
    | { ok: false; error: string } => {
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
    if (preset === 'openrouter') {
      setForm((prev) => ({
        ...prev,
        providerId: 'openai-compatible',
        displayName: 'OpenRouter Cloud Chat',
        baseUrl: 'https://openrouter.ai/api/v1',
        endpointPath: '/chat/completions',
        model: 'openai/gpt-4o-mini',
        providerOptionsJson: '{}',
      }));
    } else if (preset === 'openai') {
      setForm((prev) => ({
        ...prev,
        providerId: 'openai-compatible',
        displayName: 'OpenAI Chat LLM',
        baseUrl: 'https://api.openai.com/v1',
        endpointPath: '/chat/completions',
        model: 'gpt-4o-mini',
        providerOptionsJson: '{}',
      }));
    } else if (preset === 'together') {
      setForm((prev) => ({
        ...prev,
        providerId: 'openai-compatible',
        displayName: 'Together AI Chat',
        baseUrl: 'https://api.together.xyz/v1',
        endpointPath: '/chat/completions',
        model: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
        providerOptionsJson: '{}',
      }));
    } else if (preset === 'http') {
      setForm((prev) => ({
        ...prev,
        providerId: 'http',
        displayName: 'Custom HTTPS Chat API',
        baseUrl: 'https://api.example.com/v1',
        endpointPath: '/chat/completions',
        model: 'default-chat-model',
        providerOptionsJson: JSON.stringify(
          {
            authHeaderName: 'Authorization',
            authScheme: 'Bearer',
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

    const maxOutputTokens = Number.parseInt(form.maxOutputTokens, 10);
    const temperature = Number.parseFloat(form.temperature);
    if (!Number.isFinite(maxOutputTokens) || maxOutputTokens < 1) {
      setBanner({ kind: 'error', message: 'Max output tokens must be a positive integer.' });
      return;
    }
    if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
      setBanner({ kind: 'error', message: 'Temperature must be between 0 and 2.' });
      return;
    }

    setSaving(true);
    try {
      const res = await fetch('/api/chat-providers', {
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
          timeoutMs: Number.parseInt(form.timeoutMs, 10) || 60000,
          maxOutputTokens,
          temperature,
          isEnabled: form.isEnabled,
          customHeaders: parsed.customHeaders,
          providerOptions: parsed.providerOptions,
        }),
      });

      const data = (await res.json().catch(() => null)) as {
        settings?: ChatSettingsResponse;
        error?: string;
      } | null;

      if (!res.ok || !data?.settings) {
        setBanner({
          kind: 'error',
          message: data?.error || 'Failed to save chat LLM provider configuration.',
        });
        return;
      }

      setPayload(data.settings);
      if (data.settings.personalProvider) {
        setForm(summaryToForm(data.settings.personalProvider));
      }
      setBanner({
        kind: 'success',
        message: 'Chat LLM provider credentials encrypted and saved to your account.',
      });
    } catch {
      setBanner({
        kind: 'error',
        message: 'Network error while saving chat LLM provider settings.',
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
        timeoutMs: Number.parseInt(form.timeoutMs, 10) || 60000,
        maxOutputTokens: Number.parseInt(form.maxOutputTokens, 10) || 1200,
        temperature: Number.parseFloat(form.temperature) || 0.2,
        customHeaders: parsed.customHeaders,
        providerOptions: parsed.providerOptions,
      };
    }

    setTesting(true);
    try {
      const res = await fetch('/api/chat-providers/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload),
      });
      const data = (await res.json().catch(() => null)) as {
        diagnostics?: ChatDiagnosticsResult;
        error?: string;
      } | null;

      if (!res.ok || !data?.diagnostics) {
        setBanner({
          kind: 'error',
          message: data?.error || 'Live chat LLM diagnostics failed.',
        });
        return;
      }

      setDiagnostics(data.diagnostics);
      void loadSettings();
    } catch {
      setBanner({
        kind: 'error',
        message: 'Network error while testing chat LLM provider connectivity.',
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
      const res = await fetch('/api/chat-providers', { method: 'DELETE' });
      const data = (await res.json().catch(() => null)) as {
        settings?: ChatSettingsResponse;
        error?: string;
      } | null;
      if (!res.ok || !data?.settings) {
        setBanner({
          kind: 'error',
          message: data?.error || 'Failed to remove personal chat LLM configuration.',
        });
        return;
      }
      setPayload(data.settings);
      setForm(DEFAULT_CHAT_FORM);
      setBanner({
        kind: 'success',
        message: data.settings.globalConfigured
          ? 'Personal chat LLM configuration removed. Workspace fell back to global administrator defaults.'
          : 'Personal chat LLM configuration removed.',
      });
    } catch {
      setBanner({
        kind: 'error',
        message: 'Network error while removing personal chat LLM configuration.',
      });
    } finally {
      setRemoving(false);
    }
  };

  return (
    <section
      id="chat-providers"
      className={`${SURFACE_CARD_CLASS} overflow-hidden`}
    >
      <div className="px-4 sm:px-5 py-3.5 border-b border-[var(--dm-border)] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <MessageSquare className="h-4 w-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Online Cloud Chat LLM Provider (BYO API Key)
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
              Connect OpenRouter, OpenAI, or any OpenAI-compatible HTTPS chat completion endpoint for grounded RAG answers. Kept separate from your embedding model.
            </p>
          </div>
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
                PostgreSQL + pgvector backend required for live RAG chat
              </p>
              <p>
                Configure <code className="font-mono-tabular">DATABASE_URL</code>,{' '}
                <code className="font-mono-tabular">BETTER_AUTH_SECRET</code>, and{' '}
                <code className="font-mono-tabular">S3_*</code> to enable encrypted BYO chat LLM credentials and vector-grounded synthesis.
              </p>
            </div>
          </div>
        </div>
      ) : authStatus !== 'authenticated' ? (
        <div className="p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3 text-xs text-zinc-600 dark:text-zinc-400">
          <span>Sign in to configure your personal online chat LLM credentials.</span>
          <Link href="/login" className={buttonClasses('secondary', 'sm')}>
            Sign In
          </Link>
        </div>
      ) : loading && !payload ? (
        <div className="p-5 flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>Loading chat LLM provider configuration...</span>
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

          {payload?.globalSummary && (
            <div className="rounded-md border border-[var(--dm-border)] bg-[var(--dm-bg-elevated)]/65 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1 text-xs">
                <div className="font-medium text-zinc-800 dark:text-zinc-200 flex items-center gap-1.5">
                  <ShieldCheck className="h-3.5 w-3.5 text-zinc-500" aria-hidden="true" />
                  <span>Global Administrator Chat LLM ({payload.globalSummary.providerId})</span>
                </div>
                <div className="font-mono-tabular text-zinc-500 dark:text-zinc-400 break-all">
                  {payload.globalSummary.model} · {payload.globalSummary.baseUrl} · Key{' '}
                  {payload.globalSummary.apiKeyHint ?? 'set'}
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
              Personal chat LLM overrides are disabled by the workspace administrator (
              <code className="font-mono-tabular">CHAT_ALLOW_PERSONAL_PROVIDERS=false</code>).
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-[var(--dm-border)]">
                <span className="text-xs text-zinc-500 dark:text-zinc-400">
                  Cloud Chat Endpoint Templates (BYO API Key):
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { id: 'openrouter', label: 'OpenRouter' },
                    { id: 'openai', label: 'OpenAI' },
                    { id: 'together', label: 'Together AI' },
                    { id: 'http', label: 'Custom HTTPS' },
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

              <label className="flex items-center justify-between gap-4 min-h-[44px] cursor-pointer">
                <div>
                  <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                    Enable personal chat LLM provider override
                  </div>
                  <div className="text-xs text-zinc-500 dark:text-zinc-400">
                    When enabled, your personal online chat LLM credentials are used for document Q&amp;A.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={form.isEnabled}
                  onChange={(e) => setForm((p) => ({ ...p, isEnabled: e.target.checked }))}
                  className="h-5 w-5 sm:h-4 sm:w-4 rounded border-zinc-400 text-zinc-900 focus:ring-zinc-500 shrink-0"
                />
              </label>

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
                      { id: 'openai-compatible', name: 'OpenAI-Compatible Cloud LLM' },
                      { id: 'http', name: 'Generic Cloud HTTP Chat Endpoint' },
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
                    placeholder="OpenRouter Cloud Chat"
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
                    placeholder="https://openrouter.ai/api/v1"
                    className={`${INPUT_CONTROL_CLASS} font-mono-tabular`}
                  />
                </label>

                <label className="space-y-1.5 block">
                  <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Completion Endpoint Path
                  </span>
                  <input
                    type="text"
                    value={form.endpointPath}
                    onChange={(e) => setForm((p) => ({ ...p, endpointPath: e.target.value }))}
                    placeholder="/chat/completions"
                    className={`${INPUT_CONTROL_CLASS} font-mono-tabular`}
                  />
                </label>

                <div className="space-y-1.5 sm:col-span-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="chat-api-key-input"
                      className="text-xs font-medium text-zinc-700 dark:text-zinc-300 flex items-center gap-1.5"
                    >
                      <KeyRound className="h-3.5 w-3.5 text-zinc-500" aria-hidden="true" />
                      <span>Chat LLM API Key (Encrypted at Rest via AES-256-GCM)</span>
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
                    id="chat-api-key-input"
                    type="password"
                    autoComplete="new-password"
                    disabled={form.clearApiKey}
                    value={form.apiKey}
                    onChange={(e) => setForm((p) => ({ ...p, apiKey: e.target.value }))}
                    placeholder={
                      payload?.personalProvider?.hasApiKey
                        ? `Saved key ${payload.personalProvider.apiKeyHint ?? '••••'} — leave blank to keep existing key`
                        : 'Paste your online chat LLM provider API key'
                    }
                    className={`${INPUT_CONTROL_CLASS} font-mono-tabular`}
                  />
                </div>

                <label className="space-y-1.5 block">
                  <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Chat Model Identifier
                  </span>
                  <input
                    type="text"
                    value={form.model}
                    onChange={(e) => setForm((p) => ({ ...p, model: e.target.value }))}
                    placeholder="openai/gpt-4o-mini"
                    className={`${INPUT_CONTROL_CLASS} font-mono-tabular`}
                  />
                </label>

                <div className="grid grid-cols-3 gap-2.5">
                  <label className="space-y-1.5 block">
                    <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Max Tokens
                    </span>
                    <input
                      type="number"
                      min={64}
                      max={32768}
                      value={form.maxOutputTokens}
                      onChange={(e) =>
                        setForm((p) => ({ ...p, maxOutputTokens: e.target.value }))
                      }
                      className={`${INPUT_CONTROL_CLASS} font-mono-tabular`}
                    />
                  </label>
                  <label className="space-y-1.5 block">
                    <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Temp
                    </span>
                    <input
                      type="number"
                      step="0.1"
                      min={0}
                      max={2}
                      value={form.temperature}
                      onChange={(e) => setForm((p) => ({ ...p, temperature: e.target.value }))}
                      className={`${INPUT_CONTROL_CLASS} font-mono-tabular`}
                    />
                  </label>
                  <label className="space-y-1.5 block">
                    <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Timeout (ms)
                    </span>
                    <input
                      type="number"
                      min={1000}
                      max={180000}
                      value={form.timeoutMs}
                      onChange={(e) => setForm((p) => ({ ...p, timeoutMs: e.target.value }))}
                      className={`${INPUT_CONTROL_CLASS} font-mono-tabular`}
                    />
                  </label>
                </div>
              </div>

              <details className="rounded-md border border-[var(--dm-border)] bg-[var(--dm-bg-elevated)]/40 px-3.5 py-2.5">
                <summary className="text-xs font-medium text-zinc-700 dark:text-zinc-300 cursor-pointer select-none">
                  Advanced Request Headers &amp; Adapter Options (JSON)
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
                          : '{"HTTP-Referer": "https://your-domain.example", "X-Title": "DocMind AI"}'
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
                      placeholder='{"extraBody": {"top_p": 0.9}}'
                      className={`${INPUT_CONTROL_CLASS} font-mono-tabular text-xs min-h-[88px]`}
                    />
                  </label>
                </div>
              </details>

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
                      {diagnostics.ok
                        ? 'Chat LLM Connectivity Verified'
                        : `Diagnostics: ${diagnostics.status}`}
                    </span>
                    <span className="font-mono-tabular">
                      {diagnostics.latencyMs} ms · {diagnostics.model}
                    </span>
                  </div>
                  <p>{diagnostics.message}</p>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--dm-border)]">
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
                  <span>Save Chat Provider</span>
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
            </>
          )}
        </div>
      )}
    </section>
  );
}
