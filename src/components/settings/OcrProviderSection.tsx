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
  ScanText,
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

interface OcrProviderDescriptor {
  id: string;
  name: string;
  description: string;
  defaultEndpointPath: string;
  requiresApiKey: boolean;
  supportsPdfDirect: boolean;
}

interface PublicOcrProviderSummary {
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

interface OcrSettingsResponse {
  personalProvidersAllowed: boolean;
  globalConfigured: boolean;
  globalSummary: PublicOcrProviderSummary | null;
  personalProvider: PublicOcrProviderSummary | null;
  activeScope: 'personal' | 'global' | 'none';
  adapters: OcrProviderDescriptor[];
}

interface OcrDiagnosticsResult {
  ok: boolean;
  status: string;
  providerId: string;
  model: string | null;
  latencyMs: number;
  message: string;
  checkedAt: string;
}

interface OcrFormState {
  providerId: string;
  displayName: string;
  baseUrl: string;
  endpointPath: string;
  apiKey: string;
  clearApiKey: boolean;
  model: string;
  timeoutMs: string;
  maxRetries: string;
  isEnabled: boolean;
  customHeadersJson: string;
  providerOptionsJson: string;
}

const DEFAULT_OCR_FORM: OcrFormState = {
  providerId: 'http',
  displayName: 'Mistral Cloud OCR',
  baseUrl: 'https://api.mistral.ai/v1',
  endpointPath: '/ocr',
  apiKey: '',
  clearApiKey: false,
  model: 'mistral-ocr-latest',
  timeoutMs: '45000',
  maxRetries: '2',
  isEnabled: true,
  customHeadersJson: '',
  providerOptionsJson: JSON.stringify(
    {
      requestFormat: 'mistral_ocr',
      supportsPdfInput: true,
    },
    null,
    2,
  ),
};

function summaryToForm(summary: PublicOcrProviderSummary): OcrFormState {
  return {
    providerId: summary.providerId,
    displayName: summary.displayName,
    baseUrl: summary.baseUrl,
    endpointPath: summary.endpointPath,
    apiKey: '',
    clearApiKey: false,
    model: summary.model ?? '',
    timeoutMs: String(summary.timeoutMs),
    maxRetries: String(summary.maxRetries),
    isEnabled: summary.isEnabled,
    customHeadersJson: '',
    providerOptionsJson: JSON.stringify(summary.providerOptions ?? {}, null, 2),
  };
}

export function OcrProviderSection() {
  const { backendMode, authStatus } = useWorkspace();

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [removing, setRemoving] = useState(false);

  const [payload, setPayload] = useState<OcrSettingsResponse | null>(null);
  const [form, setForm] = useState<OcrFormState>(DEFAULT_OCR_FORM);
  const [diagnostics, setDiagnostics] = useState<OcrDiagnosticsResult | null>(null);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; message: string } | null>(null);

  const loadSettings = useCallback(async () => {
    if (!backendMode || authStatus !== 'authenticated') return;
    setLoading(true);
    try {
      const res = await fetch('/api/ocr-providers', { cache: 'no-store' });
      const data = (await res.json().catch(() => null)) as OcrSettingsResponse & {
        error?: string;
      };
      if (!res.ok) {
        setBanner({
          kind: 'error',
          message: data?.error || 'Unable to load cloud OCR provider settings.',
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
        message: 'Network error while loading cloud OCR provider settings.',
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
    if (preset === 'mistral') {
      setForm((prev) => ({
        ...prev,
        providerId: 'http',
        displayName: 'Mistral Cloud OCR',
        baseUrl: 'https://api.mistral.ai/v1',
        endpointPath: '/ocr',
        model: 'mistral-ocr-latest',
        providerOptionsJson: JSON.stringify(
          {
            requestFormat: 'mistral_ocr',
            supportsPdfInput: true,
          },
          null,
          2,
        ),
      }));
    } else if (preset === 'ocrspace') {
      setForm((prev) => ({
        ...prev,
        providerId: 'http',
        displayName: 'OCR.space Cloud API',
        baseUrl: 'https://api.ocr.space',
        endpointPath: '/parse/image',
        model: '2',
        providerOptionsJson: JSON.stringify(
          {
            requestFormat: 'multipart_file',
            fileFieldName: 'file',
            authHeaderName: 'apikey',
            authScheme: 'raw',
            extraFormFields: { OCREngine: '2', detectOrientation: 'true' },
          },
          null,
          2,
        ),
      }));
    } else if (preset === 'openrouter_vision') {
      setForm((prev) => ({
        ...prev,
        providerId: 'openai-compatible',
        displayName: 'OpenRouter Vision OCR',
        baseUrl: 'https://openrouter.ai/api/v1',
        endpointPath: '/chat/completions',
        model: 'openai/gpt-4o-mini',
        providerOptionsJson: '{}',
      }));
    } else if (preset === 'http_custom') {
      setForm((prev) => ({
        ...prev,
        providerId: 'http',
        displayName: 'Custom Cloud HTTP OCR',
        baseUrl: 'https://ocr.example.com/v1',
        endpointPath: '/ocr',
        model: '',
        providerOptionsJson: JSON.stringify(
          {
            requestFormat: 'multipart_file',
            fileFieldName: 'file',
            authHeaderName: 'Authorization',
            authScheme: 'Bearer',
            responseTextPath: 'text',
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

    setSaving(true);
    try {
      const res = await fetch('/api/ocr-providers', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          providerId: form.providerId,
          displayName: form.displayName,
          baseUrl: form.baseUrl,
          endpointPath: form.endpointPath,
          apiKey: form.apiKey.trim() || undefined,
          clearApiKey: form.clearApiKey,
          model: form.model.trim() || null,
          timeoutMs: Number.parseInt(form.timeoutMs, 10) || 45000,
          maxRetries: Number.parseInt(form.maxRetries, 10) ?? 2,
          isEnabled: form.isEnabled,
          customHeaders: parsed.customHeaders,
          providerOptions: parsed.providerOptions,
        }),
      });

      const data = (await res.json().catch(() => null)) as {
        settings?: OcrSettingsResponse;
        error?: string;
      } | null;

      if (!res.ok || !data?.settings) {
        setBanner({
          kind: 'error',
          message: data?.error || 'Failed to save cloud OCR provider configuration.',
        });
        return;
      }

      setPayload(data.settings);
      if (data.settings.personalProvider) {
        setForm(summaryToForm(data.settings.personalProvider));
      }
      setBanner({
        kind: 'success',
        message: 'Cloud OCR provider credentials encrypted and saved to your account.',
      });
    } catch {
      setBanner({
        kind: 'error',
        message: 'Network error while saving cloud OCR provider settings.',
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
        model: form.model.trim() || null,
        timeoutMs: Number.parseInt(form.timeoutMs, 10) || 45000,
        maxRetries: Number.parseInt(form.maxRetries, 10) ?? 2,
        customHeaders: parsed.customHeaders,
        providerOptions: parsed.providerOptions,
      };
    }

    setTesting(true);
    try {
      const res = await fetch('/api/ocr-providers/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload),
      });
      const data = (await res.json().catch(() => null)) as {
        diagnostics?: OcrDiagnosticsResult;
        error?: string;
      } | null;

      if (!res.ok || !data?.diagnostics) {
        setBanner({
          kind: 'error',
          message: data?.error || 'Cloud OCR diagnostics check failed.',
        });
        return;
      }

      setDiagnostics(data.diagnostics);
      void loadSettings();
    } catch {
      setBanner({
        kind: 'error',
        message: 'Network error while testing cloud OCR provider connectivity.',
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
      const res = await fetch('/api/ocr-providers', { method: 'DELETE' });
      const data = (await res.json().catch(() => null)) as {
        settings?: OcrSettingsResponse;
        error?: string;
      } | null;
      if (!res.ok || !data?.settings) {
        setBanner({
          kind: 'error',
          message: data?.error || 'Failed to remove personal OCR configuration.',
        });
        return;
      }
      setPayload(data.settings);
      setForm(DEFAULT_OCR_FORM);
      setBanner({
        kind: 'success',
        message: data.settings.globalConfigured
          ? 'Personal OCR configuration removed. Workspace fell back to administrator defaults.'
          : 'Personal OCR configuration removed.',
      });
    } catch {
      setBanner({
        kind: 'error',
        message: 'Network error while removing personal OCR configuration.',
      });
    } finally {
      setRemoving(false);
    }
  };

  return (
    <section
      id="ocr-providers"
      className={`${SURFACE_CARD_CLASS} overflow-hidden`}
    >
      <div className="px-4 sm:px-5 py-3.5 border-b border-[var(--dm-border)] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <ScanText className="h-4 w-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Online Cloud OCR Provider (Scanned PDFs &amp; Images)
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
              Bring your own HTTPS cloud OCR API (Mistral OCR, OCR.space, Vision OCR, or custom endpoint) for scanned pages and PNG/JPEG images. Isolated from chat &amp; embedding keys.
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
                PostgreSQL + RustFS backend required for resumable cloud OCR
              </p>
              <p>
                Configure <code className="font-mono-tabular">DATABASE_URL</code>,{' '}
                <code className="font-mono-tabular">BETTER_AUTH_SECRET</code>, and{' '}
                <code className="font-mono-tabular">S3_*</code> to enable encrypted BYO OCR credentials and per-page scanned document extraction.
              </p>
            </div>
          </div>
        </div>
      ) : authStatus !== 'authenticated' ? (
        <div className="p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3 text-xs text-zinc-600 dark:text-zinc-400">
          <span>Sign in to configure your personal cloud OCR credentials.</span>
          <Link href="/login" className={buttonClasses('secondary', 'sm')}>
            Sign In
          </Link>
        </div>
      ) : loading && !payload ? (
        <div className="p-5 flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>Loading cloud OCR provider configuration...</span>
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
                  <span>Global Administrator OCR Provider ({payload.globalSummary.providerId})</span>
                </div>
                <div className="font-mono-tabular text-zinc-500 dark:text-zinc-400 break-all">
                  {payload.globalSummary.model ? `${payload.globalSummary.model} · ` : ''}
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
              Personal OCR overrides are disabled by the workspace administrator (
              <code className="font-mono-tabular">OCR_ALLOW_PERSONAL_PROVIDERS=false</code>).
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-[var(--dm-border)]">
                <span className="text-xs text-zinc-500 dark:text-zinc-400">
                  Cloud OCR Endpoint Presets (HTTPS Only):
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { id: 'mistral', label: 'Mistral OCR' },
                    { id: 'ocrspace', label: 'OCR.space' },
                    { id: 'openrouter_vision', label: 'Vision OCR' },
                    { id: 'http_custom', label: 'Custom HTTPS' },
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
                    Enable personal cloud OCR provider override
                  </div>
                  <div className="text-xs text-zinc-500 dark:text-zinc-400">
                    Only scanned pages without a readable native PDF text layer and uploaded images are sent to OCR.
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
                    OCR Adapter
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
                      { id: 'http', name: 'Cloud HTTP OCR Endpoint' },
                      { id: 'openai-compatible', name: 'OpenAI-Compatible Vision OCR' },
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
                    placeholder="Mistral Cloud OCR"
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
                    placeholder="https://api.mistral.ai/v1"
                    className={`${INPUT_CONTROL_CLASS} font-mono-tabular`}
                  />
                </label>

                <label className="space-y-1.5 block">
                  <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    OCR Endpoint Path
                  </span>
                  <input
                    type="text"
                    value={form.endpointPath}
                    onChange={(e) => setForm((p) => ({ ...p, endpointPath: e.target.value }))}
                    placeholder="/ocr"
                    className={`${INPUT_CONTROL_CLASS} font-mono-tabular`}
                  />
                </label>

                <div className="space-y-1.5 sm:col-span-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="ocr-api-key-input"
                      className="text-xs font-medium text-zinc-700 dark:text-zinc-300 flex items-center gap-1.5"
                    >
                      <KeyRound className="h-3.5 w-3.5 text-zinc-500" aria-hidden="true" />
                      <span>OCR API Key (Encrypted at Rest via AES-256-GCM)</span>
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
                    id="ocr-api-key-input"
                    type="password"
                    autoComplete="new-password"
                    disabled={form.clearApiKey}
                    value={form.apiKey}
                    onChange={(e) => setForm((p) => ({ ...p, apiKey: e.target.value }))}
                    placeholder={
                      payload?.personalProvider?.hasApiKey
                        ? `Saved key ${payload.personalProvider.apiKeyHint ?? '••••'} — leave blank to keep existing key`
                        : 'Paste your cloud OCR provider API key'
                    }
                    className={`${INPUT_CONTROL_CLASS} font-mono-tabular`}
                  />
                </div>

                <label className="space-y-1.5 block">
                  <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    OCR Model / Engine (Optional)
                  </span>
                  <input
                    type="text"
                    value={form.model}
                    onChange={(e) => setForm((p) => ({ ...p, model: e.target.value }))}
                    placeholder="mistral-ocr-latest"
                    className={`${INPUT_CONTROL_CLASS} font-mono-tabular`}
                  />
                </label>

                <div className="grid grid-cols-2 gap-2.5">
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

                  <label className="space-y-1.5 block">
                    <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Max Retries
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={5}
                      value={form.maxRetries}
                      onChange={(e) => setForm((p) => ({ ...p, maxRetries: e.target.value }))}
                      className={`${INPUT_CONTROL_CLASS} font-mono-tabular`}
                    />
                  </label>
                </div>
              </div>

              <details className="rounded-md border border-[var(--dm-border)] bg-[var(--dm-bg-elevated)]/40 px-3.5 py-2.5">
                <summary className="text-xs font-medium text-zinc-700 dark:text-zinc-300 cursor-pointer select-none">
                  Advanced Request Headers &amp; OCR Format Options (JSON)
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
                          : '{"Ocp-Apim-Subscription-Key": "..."}'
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
                      placeholder='{"requestFormat": "multipart_file", "responseTextPath": "text"}'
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
                        ? 'Cloud OCR Connectivity Verified'
                        : `Diagnostics: ${diagnostics.status}`}
                    </span>
                    <span className="font-mono-tabular">
                      {diagnostics.latencyMs} ms{diagnostics.model ? ` · ${diagnostics.model}` : ''}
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
                  <span>Save OCR Provider</span>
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
