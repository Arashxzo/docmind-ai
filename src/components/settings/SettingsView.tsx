'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Camera, CheckCircle2, LogOut, RotateCcw, Save, Trash2 } from 'lucide-react';
import { DEFAULT_WORKSPACE_SETTINGS } from '@/data/seed';
import { useWorkspace } from '@/context/WorkspaceContext';
import { PageHeader } from '@/components/common/PageHeader';
import { getUserInitials } from '@/lib/profile';
import { ChatProviderSection } from '@/components/settings/ChatProviderSection';
import { EmbeddingProviderSection } from '@/components/settings/EmbeddingProviderSection';
import { OcrProviderSection } from '@/components/settings/OcrProviderSection';
import {
  buttonClasses,
  INPUT_CONTROL_CLASS,
  SELECT_CONTROL_CLASS,
  SURFACE_CARD_CLASS,
} from '@/components/ui/primitives';
import type { WorkspaceSettings } from '@/types';

export function SettingsView() {
  const router = useRouter();
  const {
    settings,
    updateSettings,
    backendMode,
    authStatus,
    profileLoadStatus,
    profileLoadError,
    retryProfileSettings,
    currentUser,
    signOut,
  } = useWorkspace();
  const [draft, setDraft] = useState<WorkspaceSettings>(settings);
  const [savedNotice, setSavedNotice] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const canSaveSettings =
    profileLoadStatus === 'loaded' &&
    (authStatus !== 'loading' || !backendMode);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSaveSettings) return;
    updateSettings(draft);
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 2600);
  };

  const setAvatarUrl = (avatarUrl: string) => {
    const next = {
      ...draft,
      profile: { ...draft.profile, avatarUrl },
    };
    setDraft(next);
    updateSettings(next);
  };

  const handleAvatarSelection = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setAvatarBusy(true);
    setAvatarError(null);
    try {
      if (file.type !== 'image/png' && file.type !== 'image/jpeg') {
        throw new Error('Choose a PNG or JPEG image.');
      }

      let avatarUrl: string;
      if (backendMode) {
        if (file.size > 5 * 1024 * 1024) {
          throw new Error('Profile photos must be 5 MB or smaller.');
        }
        const response = await fetch('/api/profile/avatar', {
          method: 'POST',
          headers: { 'Content-Type': file.type },
          body: file,
        });
        const payload = (await response.json()) as { avatarUrl?: string; error?: string };
        if (!response.ok || !payload.avatarUrl) {
          throw new Error(payload.error || 'Failed to upload profile photo.');
        }
        avatarUrl = payload.avatarUrl;
      } else {
        if (file.size > 512 * 1024) {
          throw new Error('Profile photos in local mode must be 512 KB or smaller.');
        }
        avatarUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => {
            if (typeof reader.result === 'string') resolve(reader.result);
            else reject(new Error('Failed to read the selected image.'));
          };
          reader.onerror = () => reject(new Error('Failed to read the selected image.'));
          reader.readAsDataURL(file);
        });
      }

      setAvatarUrl(avatarUrl);
    } catch (error) {
      setAvatarError(
        error instanceof Error ? error.message : 'Failed to upload profile photo.',
      );
    } finally {
      setAvatarBusy(false);
    }
  };

  const handleRemoveAvatar = async () => {
    setAvatarBusy(true);
    setAvatarError(null);
    try {
      if (backendMode) {
        const response = await fetch('/api/profile/avatar', { method: 'DELETE' });
        const payload = (await response.json()) as { avatarUrl?: string; error?: string };
        if (!response.ok || payload.avatarUrl !== '') {
          throw new Error(payload.error || 'Failed to remove profile photo.');
        }
      }
      setAvatarUrl('');
    } catch (error) {
      setAvatarError(
        error instanceof Error ? error.message : 'Failed to remove profile photo.',
      );
    } finally {
      setAvatarBusy(false);
    }
  };

  const handleInstantAppearanceChange = (
    patch: Partial<WorkspaceSettings['appearance']>,
  ) => {
    const next: WorkspaceSettings = {
      ...draft,
      appearance: { ...draft.appearance, ...patch },
    };
    setDraft(next);
    updateSettings(next);
  };

  const handleReset = () => {
    if (!canSaveSettings) return;
    const resetSettings =
      backendMode && authStatus === 'authenticated'
        ? { ...DEFAULT_WORKSPACE_SETTINGS, profile: settings.profile }
        : DEFAULT_WORKSPACE_SETTINGS;
    setDraft(resetSettings);
    updateSettings(resetSettings);
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 2600);
  };

  return (
    <div className="mx-auto max-w-[880px] px-3 sm:px-6 lg:px-8 py-5 sm:py-7 space-y-6">
      <form onSubmit={handleSave} className="space-y-6">
      <PageHeader
        title="Settings"
        subtitle="Manage workspace profile, AI retrieval defaults, and appearance."
        actions={
          <div className="grid grid-cols-2 sm:flex items-center gap-2 w-full sm:w-auto">
            <button
              type="button"
              onClick={handleReset}
              disabled={!canSaveSettings}
              className={buttonClasses('secondary', 'sm')}
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Reset</span>
            </button>
            <button
              type="submit"
              disabled={!canSaveSettings}
              className={buttonClasses('primary', 'sm')}
            >
              <Save className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Save Changes</span>
            </button>
          </div>
        }
      />

      {savedNotice && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-md border border-emerald-600/30 bg-emerald-500/10 px-4 py-2.5 text-xs font-medium text-emerald-800 dark:text-emerald-300"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            {backendMode
              ? 'Settings saved to your PostgreSQL account.'
              : 'Settings saved to this local browser workspace.'}
          </span>
        </div>
      )}

      {/* Account Settings */}
      <section className={`${SURFACE_CARD_CLASS} overflow-hidden`}>
        <div className="px-4 sm:px-5 py-3.5 border-b border-[var(--dm-border)] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Account
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
              {backendMode && authStatus === 'authenticated'
                ? `Signed in via Better Auth (${currentUser?.email ?? draft.profile.email}). Documents and conversations persist in PostgreSQL & S3.`
                : 'Local browser workspace mode. Configure DATABASE_URL, BETTER_AUTH_SECRET, and S3_* to enable multi-user PostgreSQL persistence.'}
            </p>
          </div>
          {backendMode && authStatus === 'authenticated' ? (
            <button
              type="button"
              onClick={async () => {
                await signOut();
                router.replace('/login');
              }}
              className={buttonClasses('secondary', 'sm')}
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Sign Out</span>
            </button>
          ) : (
            <Link href="/login" className={buttonClasses('secondary', 'sm')}>
              <span>Account Sign In</span>
            </Link>
          )}
        </div>

        <div className="p-4 sm:p-5 space-y-5">
          {profileLoadStatus === 'loading' ? (
            <div role="status" aria-label="Loading profile" className="animate-pulse space-y-4">
              <div className="flex items-center gap-3.5">
                <div className="h-12 w-12 rounded-md bg-zinc-200 dark:bg-zinc-700" />
                <div className="space-y-2">
                  <div className="h-4 w-36 rounded bg-zinc-200 dark:bg-zinc-700" />
                  <div className="h-3 w-48 rounded bg-zinc-200 dark:bg-zinc-700" />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {['Full Name', 'Work Email', 'Role', 'Organization'].map((label) => (
                  <div key={label} className="space-y-2">
                    <div className="h-3 w-20 rounded bg-zinc-200 dark:bg-zinc-700" />
                    <div className="h-9 rounded-md bg-zinc-100 dark:bg-zinc-800" />
                  </div>
                ))}
              </div>
            </div>
          ) : profileLoadStatus === 'error' ? (
            <div
              role="alert"
              className="flex flex-col items-start gap-3 rounded-md border border-red-600/25 bg-red-500/10 px-4 py-3 text-xs text-red-800 dark:text-red-200 sm:flex-row sm:items-center sm:justify-between"
            >
              <span>{profileLoadError || 'Failed to load your profile. Please retry.'}</span>
              <button
                type="button"
                onClick={retryProfileSettings}
                className={buttonClasses('secondary', 'sm')}
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Retry</span>
              </button>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-3.5">
                <div className="flex min-w-0 items-center gap-3.5">
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-md border border-[var(--dm-border)] bg-zinc-200 text-sm font-semibold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
                    {draft.profile.avatarUrl ? (
                      <img
                        src={draft.profile.avatarUrl}
                        alt={draft.profile.fullName}
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <span>{getUserInitials(draft.profile.fullName)}</span>
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                      {draft.profile.fullName}
                    </div>
                    <div className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                      {draft.profile.organization}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    ref={avatarInputRef}
                    type="file"
                    accept="image/png,image/jpeg"
                    onChange={handleAvatarSelection}
                    className="sr-only"
                    aria-label="Choose profile photo"
                  />
                  <button
                    type="button"
                    onClick={() => avatarInputRef.current?.click()}
                    disabled={avatarBusy}
                    className={buttonClasses('secondary', 'sm')}
                  >
                    <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{avatarBusy ? 'Uploading…' : 'Upload photo'}</span>
                  </button>
                  {draft.profile.avatarUrl && (
                    <button
                      type="button"
                      onClick={handleRemoveAvatar}
                      disabled={avatarBusy}
                      className={buttonClasses('secondary', 'sm')}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Use initials</span>
                    </button>
                  )}
                </div>
              </div>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                PNG or JPEG. {backendMode ? 'Maximum 5 MB.' : 'Maximum 512 KB in local mode.'}
              </p>
              {avatarError && (
                <p role="alert" className="text-xs text-red-700 dark:text-red-300">
                  {avatarError}
                </p>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="space-y-1.5 block">
                  <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Full Name
                  </span>
                  <input
                    type="text"
                    value={draft.profile.fullName}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        profile: { ...draft.profile, fullName: e.target.value },
                      })
                    }
                    className={INPUT_CONTROL_CLASS}
                  />
                </label>

                <label className="space-y-1.5 block">
                  <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Work Email
                  </span>
                  <input
                    type="email"
                    readOnly={backendMode && authStatus === 'authenticated'}
                    value={draft.profile.email}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        profile: { ...draft.profile, email: e.target.value },
                      })
                    }
                    className={`${INPUT_CONTROL_CLASS} ${backendMode && authStatus === 'authenticated' ? 'opacity-70 cursor-not-allowed' : ''}`}
                  />
                </label>

                <label className="space-y-1.5 block">
                  <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Role
                  </span>
                  <input
                    type="text"
                    value={draft.profile.role}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        profile: { ...draft.profile, role: e.target.value },
                      })
                    }
                    className={INPUT_CONTROL_CLASS}
                  />
                </label>

                <label className="space-y-1.5 block">
                  <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Organization
                  </span>
                  <input
                    type="text"
                    value={draft.profile.organization}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        profile: { ...draft.profile, organization: e.target.value },
                      })
                    }
                    className={INPUT_CONTROL_CLASS}
                  />
                </label>
              </div>
            </>
          )}
        </div>
      </section>

      {/* AI Preferences */}
      <section className={`${SURFACE_CARD_CLASS} overflow-hidden`}>
        <div className="px-4 sm:px-5 py-3.5 border-b border-[var(--dm-border)]">
          <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            AI &amp; Retrieval Preferences
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
            Control vector context retrieval, citation grounding strictness, and response streaming.
          </p>
        </div>

        <div className="p-4 sm:p-5 space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <label className="space-y-1.5 block">
              <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Model Profile
              </span>
              <select
                disabled={!canSaveSettings}
                value={draft.ai.preferredModel}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    ai: {
                      ...draft.ai,
                      preferredModel: e.target.value as WorkspaceSettings['ai']['preferredModel'],
                    },
                  })
                }
                className={`${SELECT_CONTROL_CLASS} w-full text-sm`}
              >
                <option value="balanced">Balanced Synthesis</option>
                <option value="reasoning">Deep Legal / Financial Reasoning</option>
                <option value="fast">Low-Latency Lookup</option>
              </select>
            </label>

            <label className="space-y-1.5 block">
              <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Citation Policy
              </span>
              <select
                disabled={!canSaveSettings}
                value={draft.ai.citationStrictness}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    ai: {
                      ...draft.ai,
                      citationStrictness: e.target.value as WorkspaceSettings['ai']['citationStrictness'],
                    },
                  })
                }
                className={`${SELECT_CONTROL_CLASS} w-full text-sm`}
              >
                <option value="strict">Strict Page Grounding</option>
                <option value="balanced">Balanced Summary</option>
              </select>
            </label>

            <label className="space-y-1.5 block">
              <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Context Chunk Budget
              </span>
              <select
                disabled={!canSaveSettings}
                value={draft.ai.maxContextChunks}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    ai: {
                      ...draft.ai,
                      maxContextChunks: Number(e.target.value),
                    },
                  })
                }
                className={`${SELECT_CONTROL_CLASS} w-full text-sm font-mono-tabular`}
              >
                <option value={4}>4 chunks</option>
                <option value={8}>8 chunks</option>
                <option value={12}>12 chunks</option>
                <option value={16}>16 chunks</option>
              </select>
            </label>
          </div>

          <div className="space-y-3 pt-3 border-t border-[var(--dm-border)]">
            <label className="flex items-center justify-between gap-4 min-h-[44px] cursor-pointer">
              <div>
                <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                  Include excerpt snippets in references
                </div>
                <div className="text-xs text-zinc-500 dark:text-zinc-400">
                  Show cited text excerpts alongside document name and page number
                </div>
              </div>
              <input
                type="checkbox"
                disabled={!canSaveSettings}
                checked={draft.ai.includePagePreviews}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    ai: { ...draft.ai, includePagePreviews: e.target.checked },
                  })
                }
                className="h-5 w-5 sm:h-4 sm:w-4 rounded border-zinc-400 text-zinc-900 focus:ring-zinc-500 shrink-0"
              />
            </label>

            <label className="flex items-center justify-between gap-4 min-h-[44px] cursor-pointer">
              <div>
                <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                  Stream assistant responses
                </div>
                <div className="text-xs text-zinc-500 dark:text-zinc-400">
                  Stream incremental assistant tokens live from your configured cloud LLM
                </div>
              </div>
              <input
                type="checkbox"
                disabled={!canSaveSettings}
                checked={draft.ai.streamResponses}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    ai: { ...draft.ai, streamResponses: e.target.checked },
                  })
                }
                className="h-5 w-5 sm:h-4 sm:w-4 rounded border-zinc-400 text-zinc-900 focus:ring-zinc-500 shrink-0"
              />
            </label>
          </div>
        </div>
      </section>

      {/* Appearance Settings */}
      <section className={`${SURFACE_CARD_CLASS} overflow-hidden`}>
        <div className="px-4 sm:px-5 py-3.5 border-b border-[var(--dm-border)]">
          <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Appearance
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
            Switch between warm off-white light mode and neutral graphite dark mode.
          </p>
        </div>

        <div className="p-4 sm:p-5 grid grid-cols-1 sm:grid-cols-3 gap-5">
          <div className="space-y-2">
            <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
              Theme Mode
            </span>
            <div role="group" aria-label="Theme Mode" className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: 'light', label: 'Light' },
                  { id: 'dark', label: 'Dark' },
                ] as const
              ).map((mode) => {
                const active = draft.appearance.theme === mode.id;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    disabled={!canSaveSettings}
                    aria-pressed={active}
                    onClick={() => handleInstantAppearanceChange({ theme: mode.id })}
                    className={`min-h-[44px] sm:min-h-[36px] rounded-md border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? 'border-[var(--dm-btn-primary-bg)] bg-[var(--dm-btn-primary-bg)] text-[var(--dm-btn-primary-text)]'
                        : 'border-[var(--dm-border)] bg-[var(--dm-bg-elevated)] text-zinc-600 dark:text-zinc-400'
                    }`}
                  >
                    {mode.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
              Dark Surface Tone
            </span>
            <div role="group" aria-label="Dark Surface Tone" className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: 'graphite', label: 'Graphite' },
                  { id: 'charcoal', label: 'Charcoal' },
                ] as const
              ).map((tone) => {
                const active = draft.appearance.surfaceTone === tone.id;
                return (
                  <button
                    key={tone.id}
                    type="button"
                    disabled={!canSaveSettings}
                    aria-pressed={active}
                    onClick={() => handleInstantAppearanceChange({ surfaceTone: tone.id })}
                    className={`min-h-[44px] sm:min-h-[36px] rounded-md border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? 'border-[var(--dm-btn-primary-bg)] bg-[var(--dm-btn-primary-bg)] text-[var(--dm-btn-primary-text)]'
                        : 'border-[var(--dm-border)] bg-[var(--dm-bg-elevated)] text-zinc-600 dark:text-zinc-400'
                    }`}
                  >
                    {tone.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
              Density
            </span>
            <div role="group" aria-label="Density" className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: 'comfortable', label: 'Comfortable' },
                  { id: 'compact', label: 'Compact' },
                ] as const
              ).map((density) => {
                const active = draft.appearance.density === density.id;
                return (
                  <button
                    key={density.id}
                    type="button"
                    disabled={!canSaveSettings}
                    aria-pressed={active}
                    onClick={() => handleInstantAppearanceChange({ density: density.id })}
                    className={`min-h-[44px] sm:min-h-[36px] rounded-md border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? 'border-[var(--dm-btn-primary-bg)] bg-[var(--dm-btn-primary-bg)] text-[var(--dm-btn-primary-text)]'
                        : 'border-[var(--dm-border)] bg-[var(--dm-bg-elevated)] text-zinc-600 dark:text-zinc-400'
                    }`}
                  >
                    {density.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>
      </form>

      <EmbeddingProviderSection />
      <ChatProviderSection />
      <OcrProviderSection />
    </div>
  );
}
