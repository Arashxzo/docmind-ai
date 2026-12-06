'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  DEFAULT_WORKSPACE_SETTINGS,
  SEED_CONVERSATIONS,
  SEED_DOCUMENTS,
} from '@/data/seed';
import { authClient } from '@/lib/auth/client';
import type { BackendReadiness, OcrLimitsConfig } from '@/lib/config/env';
import { computeWorkspaceMetrics, type WorkspaceMetrics } from '@/lib/metrics';
import {
  createInitialUploadDocument,
  precheckPdfUploadFiles,
  processPdfDocumentPipeline,
  processRemotePdfDocumentPipeline,
  retryRemotePdfDocumentPipeline,
  retryStoredPdfDocumentPipeline,
  runRemoteDocumentOcrPipeline,
} from '@/lib/pdf/processor';
import { DEFAULT_MAX_PDF_SIZE_BYTES, sanitizePdfError } from '@/lib/pdf/validation';
import { indexedDbDocumentRepo } from '@/lib/repositories/indexedDbRepository';
import {
  LocalConversationRepository,
  LocalDocumentRepository,
  LocalSettingsRepository,
} from '@/lib/repositories/localStorageRepository';
import {
  type ChatMessage,
  type Conversation,
  isProcessingStatus,
  type PdfChunk,
  type PdfDocument,
  type SourceCitation,
  type WorkspaceSettings,
} from '@/types';

const INIT_FLAG_KEY = 'docmind_phase1_initialized_v1';
const LEGACY_DOCS_KEY = 'docmind_phase1_documents_v1';

function removeLegacySampleProfile(settings: WorkspaceSettings): WorkspaceSettings {
  const { profile } = settings;
  const isLegacySample =
    profile.id === 'usr_phase1_lead' &&
    profile.fullName === 'Elena Vance' &&
    profile.email === 'elena.vance@northstarlabs.io' &&
    profile.role === 'Principal Product Counsel' &&
    profile.organization === 'Northstar Research Group';

  if (isLegacySample) {
    return { ...settings, profile: DEFAULT_WORKSPACE_SETTINGS.profile };
  }
  if (profile.avatarUrl === '/images/avatar_workspace_user.jpg') {
    return { ...settings, profile: { ...profile, avatarUrl: '' } };
  }
  return settings;
}

export interface UploadResult {
  accepted: number;
  errors: string[];
  duplicates: string[];
}

export interface SessionUserInfo {
  id: string;
  name: string;
  email: string;
  image?: string | null;
}

export type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated' | 'local_fallback';
export type ProfileLoadStatus = 'loading' | 'loaded' | 'error';

export type SystemReadinessPayload = BackendReadiness & { limits?: OcrLimitsConfig };

interface WorkspaceContextValue {
  documents: PdfDocument[];
  conversations: Conversation[];
  settings: WorkspaceSettings;
  metrics: WorkspaceMetrics;
  isHydrated: boolean;
  backendMode: boolean;
  backendReadiness: SystemReadinessPayload | null;
  authStatus: AuthStatus;
  profileLoadStatus: ProfileLoadStatus;
  profileLoadError: string | null;
  currentUser: SessionUserInfo | null;
  maxUploadSizeBytes: number;
  maxOcrPages: number;
  storageError: string | null;
  dismissStorageError: () => void;
  isUploadModalOpen: boolean;
  loadingConversationId: string | null;
  openUploadModal: () => void;
  closeUploadModal: () => void;
  refreshWorkspace: () => Promise<void>;
  retryProfileSettings: () => void;
  signOut: () => Promise<void>;
  uploadPdfFiles: (files: File[], category: string) => Promise<UploadResult>;
  retryDocumentProcessing: (id: string) => Promise<void>;
  runDocumentOcr: (id: string, options?: { retryFailedOnly?: boolean }) => Promise<void>;
  cancelDocumentOcr: (id: string) => Promise<void>;
  deleteDocument: (id: string) => Promise<void>;
  clearAllDocuments: () => Promise<void>;
  restoreSeedWorkspace: () => Promise<void>;
  getDocumentBlob: (id: string) => Promise<Blob | null>;
  getDocumentChunks: (id: string) => Promise<PdfChunk[]>;
  createConversation: (documentIds?: string[], title?: string) => Conversation;
  deleteConversation: (id: string) => Promise<void>;
  updateConversationDocuments: (conversationId: string, documentIds: string[]) => void;
  sendMessage: (
    conversationId: string,
    prompt: string,
    selectedDocumentIds: string[],
  ) => Promise<void>;
  stopGeneration: (conversationId: string) => void;
  retryFailedMessage: (conversationId: string, failedMessageId: string) => Promise<void>;
  updateSettings: (next: WorkspaceSettings) => void;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

const legacyDocRepo = new LocalDocumentRepository();
const convRepo = new LocalConversationRepository();
const settingsRepo = new LocalSettingsRepository();

export function WorkspaceProvider({ children }: { children: React.ReactNode }) {
  const [documents, setDocuments] = useState<PdfDocument[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [settings, setSettings] = useState<WorkspaceSettings>(DEFAULT_WORKSPACE_SETTINGS);
  const [isHydrated, setIsHydrated] = useState(false);
  const [backendMode, setBackendMode] = useState(false);
  const [backendReadiness, setBackendReadiness] = useState<SystemReadinessPayload | null>(null);
  const [authStatus, setAuthStatus] = useState<AuthStatus>('loading');
  const [profileLoadStatus, setProfileLoadStatus] = useState<ProfileLoadStatus>('loading');
  const [profileLoadError, setProfileLoadError] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<SessionUserInfo | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [isUploadModalOpen, setIsUploadModalOpen] = useState(false);
  const [loadingConversationId, setLoadingConversationId] = useState<string | null>(null);

  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const chatAbortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const documentsRef = useRef<PdfDocument[]>(documents);
  const conversationsRef = useRef<Conversation[]>(conversations);
  const settingsRef = useRef<WorkspaceSettings>(settings);
  const backendModeRef = useRef(backendMode);
  const profileLoadStatusRef = useRef(profileLoadStatus);
  const profileRequestIdRef = useRef(0);
  const pendingConvCreatesRef = useRef<Map<string, Promise<void>>>(new Map());

  useEffect(() => {
    documentsRef.current = documents;
  }, [documents]);

  useEffect(() => {
    conversationsRef.current = conversations;
  }, [conversations]);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    backendModeRef.current = backendMode;
  }, [backendMode]);

  useEffect(() => {
    profileLoadStatusRef.current = profileLoadStatus;
  }, [profileLoadStatus]);

  // Apply theme & surface tone to <html>
  useEffect(() => {
    const root = document.documentElement;
    if (settings.appearance.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    root.setAttribute('data-surface', settings.appearance.surfaceTone);
  }, [settings.appearance.theme, settings.appearance.surfaceTone]);

  const hydrateLocalFallback = useCallback(async (activeCheck: () => boolean) => {
    const initialized =
      typeof window !== 'undefined' && window.localStorage.getItem(INIT_FLAG_KEY) === '1';

    const [storedConvs, storedSettings] = await Promise.all([
      convRepo.list(),
      settingsRepo.get(),
    ]);

    let resolvedDocs: PdfDocument[] = [];

    if (indexedDbDocumentRepo.isAvailable()) {
      const idbDocs = await indexedDbDocumentRepo.listDocuments();

      if (idbDocs.length > 0) {
        const reconciled: PdfDocument[] = [];
        for (const doc of idbDocs) {
          if (!doc.isSeedFixture && isProcessingStatus(doc.status)) {
            const hasBlob = await indexedDbDocumentRepo.hasPdfBlob(doc.id);
            const message = hasBlob
              ? 'Processing was interrupted before completion. Click Retry to extract this PDF again.'
              : 'Processing was interrupted before the PDF file could be saved. Remove and upload this file again.';
            const failedDoc: PdfDocument = {
              ...doc,
              status: 'failed',
              uploadProgress: 0,
              processingStageLabel: message,
              errorCode: 'PROCESSING_INTERRUPTED',
              errorMessage: message,
              updatedAt: new Date().toISOString(),
            };
            await indexedDbDocumentRepo.saveDocumentMetadata(failedDoc);
            reconciled.push(failedDoc);
          } else {
            reconciled.push(doc);
          }
        }
        resolvedDocs = reconciled;
      } else if (initialized) {
        const legacyDocs = await legacyDocRepo.list();
        if (legacyDocs.length > 0) {
          const marked = legacyDocs.map((d) => ({
            ...d,
            isSeedFixture: d.id.startsWith('doc_') && SEED_DOCUMENTS.some((s) => s.id === d.id),
          }));
          await indexedDbDocumentRepo.seedDocuments(marked);
          resolvedDocs = marked;
        } else {
          resolvedDocs = [];
        }
        if (typeof window !== 'undefined') {
          window.localStorage.removeItem(LEGACY_DOCS_KEY);
        }
      } else {
        const seeded = SEED_DOCUMENTS.map((d) => ({ ...d, isSeedFixture: true }));
        await indexedDbDocumentRepo.seedDocuments(seeded);
        resolvedDocs = seeded;
        await convRepo.saveAll('ws_default', SEED_CONVERSATIONS);
        if (typeof window !== 'undefined') {
          window.localStorage.setItem(INIT_FLAG_KEY, '1');
        }
      }
    } else {
      resolvedDocs = initialized ? [] : SEED_DOCUMENTS;
      setStorageError(
        'IndexedDB is unavailable in this browser. Uploaded PDFs will not persist across reloads.',
      );
    }

    if (!activeCheck()) return;

    setDocuments(resolvedDocs);
    setConversations(initialized ? storedConvs : SEED_CONVERSATIONS);
    if (storedSettings) {
      setSettings(removeLegacySampleProfile(storedSettings));
    }
    setAuthStatus('local_fallback');
    profileLoadStatusRef.current = 'loaded';
    setProfileLoadStatus('loaded');
    setProfileLoadError(null);
    setCurrentUser(null);
  }, []);

  const loadProfileSettings = useCallback(
    async (userId: string, activeCheck: () => boolean = () => true) => {
      const requestId = ++profileRequestIdRef.current;
      profileLoadStatusRef.current = 'loading';
      setProfileLoadStatus('loading');
      setProfileLoadError(null);

      try {
        const response = await fetch('/api/settings', { cache: 'no-store' });
        const payload = (await response.json().catch(() => null)) as {
          settings?: WorkspaceSettings;
          error?: string;
        } | null;

        if (!activeCheck() || requestId !== profileRequestIdRef.current) return;

        if (response.status === 401) {
          setAuthStatus('unauthenticated');
          setCurrentUser(null);
          setDocuments([]);
          setConversations([]);
          throw new Error('Your session expired. Please sign in again.');
        }
        if (!response.ok || !payload?.settings) {
          throw new Error(payload?.error || 'Failed to load your profile. Please retry.');
        }

        const sessionRes = await authClient.getSession();
        if (!activeCheck() || requestId !== profileRequestIdRef.current) return;
        if (sessionRes.data?.user?.id !== userId) {
          setAuthStatus('unauthenticated');
          setCurrentUser(null);
          setSettings(DEFAULT_WORKSPACE_SETTINGS);
          throw new Error('Your session changed. Please sign in again.');
        }

        setSettings(payload.settings);
        profileLoadStatusRef.current = 'loaded';
        setProfileLoadStatus('loaded');
      } catch (err) {
        if (!activeCheck() || requestId !== profileRequestIdRef.current) return;
        setProfileLoadError(
          err instanceof Error ? err.message : 'Failed to load your profile. Please retry.',
        );
        profileLoadStatusRef.current = 'error';
        setProfileLoadStatus('error');
      }
    },
    [],
  );

  const hydrateBackendWorkspace = useCallback(async (activeCheck: () => boolean) => {
    const sessionRes = await authClient.getSession();
    const sessionUser = sessionRes.data?.user;

    if (!activeCheck()) return;

    if (!sessionUser) {
      profileRequestIdRef.current += 1;
      setAuthStatus('unauthenticated');
      profileLoadStatusRef.current = 'loaded';
      setProfileLoadStatus('loaded');
      setProfileLoadError(null);
      setCurrentUser(null);
      setDocuments([]);
      setConversations([]);
      setSettings(DEFAULT_WORKSPACE_SETTINGS);
      return;
    }

    setAuthStatus('authenticated');
    setCurrentUser({
      id: sessionUser.id,
      name: sessionUser.name,
      email: sessionUser.email,
      image: sessionUser.image,
    });
    setSettings((prev) => ({
      ...prev,
      profile: {
        id: sessionUser.id,
        fullName: sessionUser.name,
        email: sessionUser.email,
        role: '',
        organization: '',
        avatarUrl: '',
      },
    }));
    profileLoadStatusRef.current = 'loading';
    setProfileLoadStatus('loading');
    setProfileLoadError(null);

    const profileSettingsPromise = loadProfileSettings(sessionUser.id, activeCheck);
    const [docsRes, convsRes] = await Promise.all([
      fetch('/api/documents', { cache: 'no-store' }),
      fetch('/api/conversations', { cache: 'no-store' }),
    ]);
    await profileSettingsPromise;

    if (!activeCheck()) return;

    if (docsRes.status === 401 || convsRes.status === 401) {
      profileRequestIdRef.current += 1;
      setAuthStatus('unauthenticated');
      profileLoadStatusRef.current = 'loaded';
      setProfileLoadStatus('loaded');
      setProfileLoadError(null);
      setCurrentUser(null);
      setDocuments([]);
      setConversations([]);
      setSettings(DEFAULT_WORKSPACE_SETTINGS);
      return;
    }

    const docsJson = (await docsRes.json().catch(() => null)) as {
      documents?: PdfDocument[];
      error?: string;
    } | null;
    const convsJson = (await convsRes.json().catch(() => null)) as {
      conversations?: Conversation[];
    } | null;

    if (docsRes.ok && Array.isArray(docsJson?.documents)) {
      setDocuments(docsJson.documents);
    } else if (docsJson?.error) {
      setStorageError(docsJson.error);
    }

    if (convsRes.ok && Array.isArray(convsJson?.conversations)) {
      setConversations(convsJson.conversations);
    }
  }, [loadProfileSettings]);

  const refreshWorkspace = useCallback(async () => {
    let active = true;
    profileRequestIdRef.current += 1;
    profileLoadStatusRef.current = 'loading';
    setProfileLoadStatus('loading');
    setProfileLoadError(null);
    try {
      const statusRes = await fetch('/api/system/status', { cache: 'no-store' });
      const readiness = (await statusRes.json().catch(() => null)) as SystemReadinessPayload | null;
      const isConfigured = Boolean(readiness?.backendConfigured);

      setBackendReadiness(readiness);
      setBackendMode(isConfigured);
      backendModeRef.current = isConfigured;

      if (isConfigured) {
        await hydrateBackendWorkspace(() => active);
      } else {
        await hydrateLocalFallback(() => active);
      }
    } catch (err) {
      const sanitized = sanitizePdfError(err);
      setStorageError(sanitized.message || 'Unable to initialize workspace state.');
      setProfileLoadError(sanitized.message || 'Unable to load your profile. Please retry.');
      profileLoadStatusRef.current = 'error';
      setProfileLoadStatus('error');
    } finally {
      setIsHydrated(true);
    }
  }, [hydrateBackendWorkspace, hydrateLocalFallback]);

  useEffect(() => {
    let active = true;
    async function init() {
      try {
        const statusRes = await fetch('/api/system/status', { cache: 'no-store' });
        const readiness = (await statusRes.json().catch(() => null)) as SystemReadinessPayload | null;
        if (!active) return;

        const isConfigured = Boolean(readiness?.backendConfigured);
        setBackendReadiness(readiness);
        setBackendMode(isConfigured);
        backendModeRef.current = isConfigured;

        if (isConfigured) {
          await hydrateBackendWorkspace(() => active);
        } else {
          await hydrateLocalFallback(() => active);
        }
      } catch (err) {
        if (!active) return;
        const sanitized = sanitizePdfError(err);
        setStorageError(
          sanitized.message ||
            'Workspace storage could not be accessed. Using in-memory session state.',
        );
        setProfileLoadError(sanitized.message || 'Unable to load your profile. Please retry.');
        profileLoadStatusRef.current = 'error';
        setProfileLoadStatus('error');
      } finally {
        if (active) setIsHydrated(true);
      }
    }

    void init();
    return () => {
      active = false;
    };
  }, [hydrateBackendWorkspace, hydrateLocalFallback]);

  // Abort active PDF.js & chat stream controllers if provider unmounts
  useEffect(() => {
    const controllers = abortControllersRef.current;
    const chatControllers = chatAbortControllersRef.current;
    return () => {
      for (const controller of controllers.values()) {
        controller.abort();
      }
      controllers.clear();
      for (const controller of chatControllers.values()) {
        controller.abort();
      }
      chatControllers.clear();
    };
  }, []);

  // Persist local conversations & settings only when running in local fallback mode
  useEffect(() => {
    if (!isHydrated || backendMode) return;
    void convRepo.saveAll('ws_default', conversations);
  }, [conversations, isHydrated, backendMode]);

  useEffect(() => {
    if (!isHydrated || backendMode) return;
    void settingsRepo.save('ws_default', settings);
  }, [settings, isHydrated, backendMode]);

  const metrics = useMemo(
    () => computeWorkspaceMetrics(documents, conversations),
    [documents, conversations],
  );

  const openUploadModal = useCallback(() => setIsUploadModalOpen(true), []);
  const closeUploadModal = useCallback(() => setIsUploadModalOpen(false), []);
  const dismissStorageError = useCallback(() => setStorageError(null), []);
  const retryProfileSettings = useCallback(() => {
    if (currentUser) {
      void loadProfileSettings(currentUser.id);
    } else {
      void refreshWorkspace();
    }
  }, [currentUser, loadProfileSettings, refreshWorkspace]);

  const signOut = useCallback(async () => {
    profileRequestIdRef.current += 1;
    profileLoadStatusRef.current = 'loading';
    setProfileLoadStatus('loading');
    setProfileLoadError(null);
    for (const controller of abortControllersRef.current.values()) {
      controller.abort();
    }
    abortControllersRef.current.clear();

    if (backendModeRef.current) {
      await authClient.signOut().catch(() => undefined);
    }
    setAuthStatus(backendModeRef.current ? 'unauthenticated' : 'local_fallback');
    setCurrentUser(null);
    setDocuments([]);
    setConversations([]);
    setSettings(DEFAULT_WORKSPACE_SETTINGS);
  }, []);

  const applyDocumentPatch = useCallback((documentId: string, patch: Partial<PdfDocument>) => {
    setDocuments((prev) =>
      prev.map((doc) => (doc.id === documentId ? { ...doc, ...patch } : doc)),
    );
    if (patch.errorCode === 'QUOTA_EXCEEDED' && patch.errorMessage) {
      setStorageError(patch.errorMessage);
    }
  }, []);

  const maxUploadSizeBytes =
    backendReadiness?.limits?.maxFileSizeBytes ?? DEFAULT_MAX_PDF_SIZE_BYTES;
  const maxOcrPages = backendReadiness?.limits?.maxPagesPerDocument ?? 100;
  const minNativePageChars = backendReadiness?.limits?.minNativePageChars ?? 25;

  const uploadPdfFiles = useCallback(
    async (files: File[], category: string): Promise<UploadResult> => {
      const precheck = await precheckPdfUploadFiles(
        files,
        documentsRef.current,
        maxUploadSizeBytes,
      );

      if (precheck.acceptedFiles.length === 0) {
        return {
          accepted: 0,
          errors: precheck.errors,
          duplicates: precheck.duplicates,
        };
      }

      const stagedEntries = precheck.acceptedFiles.map((item) => {
        const id = `doc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const initialDoc = createInitialUploadDocument({
          id,
          file: item.file,
          category,
          contentHash: item.contentHash,
          mimeType: item.mimeType,
        });
        return {
          ...item,
          doc: initialDoc,
        };
      });

      setDocuments((prev) => [...stagedEntries.map((e) => e.doc), ...prev]);

      const isRemote = backendModeRef.current;

      void (async () => {
        for (const entry of stagedEntries) {
          const controller = new AbortController();
          abortControllersRef.current.set(entry.doc.id, controller);
          try {
            if (isRemote) {
              await processRemotePdfDocumentPipeline({
                document: entry.doc,
                file: entry.file,
                buffer: entry.buffer,
                maxPages: maxOcrPages,
                minNativePageChars,
                signal: controller.signal,
                onUpdate: applyDocumentPatch,
              });
            } else {
              await processPdfDocumentPipeline({
                document: entry.doc,
                blob: entry.file,
                buffer: entry.buffer,
                maxPages: maxOcrPages,
                minNativePageChars,
                signal: controller.signal,
                onUpdate: applyDocumentPatch,
              });
            }
          } finally {
            abortControllersRef.current.delete(entry.doc.id);
          }
        }
      })();

      return {
        accepted: stagedEntries.length,
        errors: precheck.errors,
        duplicates: precheck.duplicates,
      };
    },
    [applyDocumentPatch, maxOcrPages, maxUploadSizeBytes, minNativePageChars],
  );

  const retryDocumentProcessing = useCallback(
    async (id: string) => {
      const target = documentsRef.current.find((d) => d.id === id);
      if (!target) return;

      const existingController = abortControllersRef.current.get(id);
      if (existingController) {
        existingController.abort();
      }

      const controller = new AbortController();
      abortControllersRef.current.set(id, controller);

      try {
        if (backendModeRef.current) {
          await retryRemotePdfDocumentPipeline({
            document: target,
            maxPages: maxOcrPages,
            minNativePageChars,
            signal: controller.signal,
            onUpdate: applyDocumentPatch,
          });
        } else {
          await retryStoredPdfDocumentPipeline({
            document: target,
            maxPages: maxOcrPages,
            minNativePageChars,
            signal: controller.signal,
            onUpdate: applyDocumentPatch,
          });
        }
      } finally {
        abortControllersRef.current.delete(id);
      }
    },
    [applyDocumentPatch, maxOcrPages, minNativePageChars],
  );

  const runDocumentOcr = useCallback(
    async (id: string, options?: { retryFailedOnly?: boolean }) => {
      const target = documentsRef.current.find((d) => d.id === id);
      if (!target) return;
      if (!backendModeRef.current) {
        applyDocumentPatch(id, {
          processingStageLabel:
            'Cloud OCR requires PostgreSQL + RustFS backend and an online OCR provider in Settings.',
        });
        return;
      }

      if (abortControllersRef.current.has(id)) {
        return;
      }

      const controller = new AbortController();
      abortControllersRef.current.set(id, controller);
      try {
        await runRemoteDocumentOcrPipeline({
          document: target,
          retryFailedOnly: options?.retryFailedOnly,
          signal: controller.signal,
          onUpdate: applyDocumentPatch,
        });
      } finally {
        abortControllersRef.current.delete(id);
      }
    },
    [applyDocumentPatch],
  );

  const cancelDocumentOcr = useCallback(
    async (id: string) => {
      const controller = abortControllersRef.current.get(id);
      if (controller) {
        controller.abort();
        abortControllersRef.current.delete(id);
      }
      if (!backendModeRef.current) return;
      const res = await fetch(`/api/documents/${encodeURIComponent(id)}/ocr`, {
        method: 'DELETE',
      }).catch(() => null);
      if (res?.ok) {
        const data = (await res.json().catch(() => null)) as { document?: PdfDocument } | null;
        if (data?.document) {
          applyDocumentPatch(id, data.document);
        }
      }
    },
    [applyDocumentPatch],
  );

  const deleteDocument = useCallback(async (id: string) => {
    const controller = abortControllersRef.current.get(id);
    if (controller) {
      controller.abort();
      abortControllersRef.current.delete(id);
    }

    setDocuments((prev) => prev.filter((d) => d.id !== id));
    setConversations((prev) =>
      prev.map((conv) => ({
        ...conv,
        documentIds: conv.documentIds.filter((docId) => docId !== id),
      })),
    );

    if (backendModeRef.current) {
      try {
        const res = await fetch(`/api/documents/${encodeURIComponent(id)}`, {
          method: 'DELETE',
        });
        if (!res.ok && res.status !== 404) {
          const payload = (await res.json().catch(() => null)) as { error?: string } | null;
          setStorageError(payload?.error || 'Failed to delete document from server storage.');
        }
      } catch {
        setStorageError('Network error while deleting document from server.');
      }
      return;
    }

    if (indexedDbDocumentRepo.isAvailable()) {
      try {
        await indexedDbDocumentRepo.deleteDocumentCascade(id);
      } catch (err) {
        setStorageError(sanitizePdfError(err).message);
      }
    }
  }, []);

  const clearAllDocuments = useCallback(async () => {
    for (const controller of abortControllersRef.current.values()) {
      controller.abort();
    }
    abortControllersRef.current.clear();

    setDocuments([]);
    setConversations((prev) =>
      prev.map((conv) => ({
        ...conv,
        documentIds: [],
      })),
    );

    if (backendModeRef.current) {
      try {
        const res = await fetch('/api/documents', { method: 'DELETE' });
        if (!res.ok) {
          const payload = (await res.json().catch(() => null)) as { error?: string } | null;
          setStorageError(payload?.error || 'Failed to clear documents from server storage.');
        }
      } catch {
        setStorageError('Network error while clearing documents from server.');
      }
      return;
    }

    if (indexedDbDocumentRepo.isAvailable()) {
      try {
        await indexedDbDocumentRepo.clearAllDocumentsCascade();
      } catch (err) {
        setStorageError(sanitizePdfError(err).message);
      }
    }
  }, []);

  const restoreSeedWorkspace = useCallback(async () => {
    if (backendModeRef.current) return;

    const seeded = SEED_DOCUMENTS.map((d) => ({ ...d, isSeedFixture: true }));
    setDocuments(seeded);
    setConversations(SEED_CONVERSATIONS);

    if (indexedDbDocumentRepo.isAvailable()) {
      try {
        await indexedDbDocumentRepo.clearAllDocumentsCascade();
        await indexedDbDocumentRepo.seedDocuments(seeded);
      } catch (err) {
        setStorageError(sanitizePdfError(err).message);
      }
    }
  }, []);

  const getDocumentBlob = useCallback(async (id: string): Promise<Blob | null> => {
    if (backendModeRef.current) {
      try {
        const res = await fetch(`/api/documents/${encodeURIComponent(id)}/file`, {
          cache: 'no-store',
        });
        if (!res.ok) return null;
        return await res.blob();
      } catch {
        return null;
      }
    }

    if (!indexedDbDocumentRepo.isAvailable()) return null;
    try {
      return await indexedDbDocumentRepo.getPdfBlob(id);
    } catch {
      return null;
    }
  }, []);

  const getDocumentChunks = useCallback(async (id: string): Promise<PdfChunk[]> => {
    if (backendModeRef.current) {
      try {
        const res = await fetch(`/api/documents/${encodeURIComponent(id)}/chunks`, {
          cache: 'no-store',
        });
        if (!res.ok) return [];
        const data = (await res.json().catch(() => null)) as { chunks?: PdfChunk[] } | null;
        return Array.isArray(data?.chunks) ? data.chunks : [];
      } catch {
        return [];
      }
    }

    if (!indexedDbDocumentRepo.isAvailable()) return [];
    try {
      return await indexedDbDocumentRepo.getDocumentChunks(id);
    } catch {
      return [];
    }
  }, []);

  const createConversation = useCallback(
    (documentIds: string[] = [], title?: string): Conversation => {
      const now = new Date().toISOString();
      const newConv: Conversation = {
        id: `conv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        workspaceId: 'ws_default',
        title: title?.trim() || 'New Document Analysis',
        documentIds,
        messages: [],
        createdAt: now,
        updatedAt: now,
      };
      setConversations((prev) => [newConv, ...prev]);

      if (backendModeRef.current) {
        const createPromise = fetch('/api/conversations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: newConv.id,
            title: newConv.title,
            documentIds: newConv.documentIds,
          }),
        })
          .then(async (res) => {
            if (!res.ok) return;
            const json = (await res.json().catch(() => null)) as {
              conversation?: Conversation;
            } | null;
            if (json?.conversation) {
              setConversations((prev) =>
                prev.map((c) =>
                  c.id === newConv.id ? { ...c, workspaceId: json.conversation!.workspaceId } : c,
                ),
              );
            }
          })
          .catch(() => undefined)
          .finally(() => {
            pendingConvCreatesRef.current.delete(newConv.id);
          });

        pendingConvCreatesRef.current.set(newConv.id, createPromise);
      }

      return newConv;
    },
    [],
  );

  const deleteConversation = useCallback(async (id: string) => {
    if (backendModeRef.current) {
      const pending = pendingConvCreatesRef.current.get(id);
      if (pending) await pending;

      const response = await fetch(`/api/conversations/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (!response.ok && response.status !== 404) {
        const payload = (await response.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(payload?.error || 'Failed to delete conversation. Please retry.');
      }
    } else {
      const remaining = conversationsRef.current.filter((conversation) => conversation.id !== id);
      await convRepo.saveAll('ws_default', remaining);
      conversationsRef.current = remaining;
    }

    setConversations((prev) => prev.filter((conversation) => conversation.id !== id));
  }, []);

  const updateConversationDocuments = useCallback(
    (conversationId: string, documentIds: string[]) => {
      setConversations((prev) =>
        prev.map((c) =>
          c.id === conversationId
            ? { ...c, documentIds, updatedAt: new Date().toISOString() }
            : c,
        ),
      );

      if (backendModeRef.current) {
        void (async () => {
          const pending = pendingConvCreatesRef.current.get(conversationId);
          if (pending) await pending;
          await fetch(`/api/conversations/${encodeURIComponent(conversationId)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ documentIds }),
          }).catch(() => undefined);
        })();
      }
    },
    [],
  );

  const stopGeneration = useCallback((conversationId: string) => {
    const controller = chatAbortControllersRef.current.get(conversationId);
    if (controller) {
      controller.abort();
      chatAbortControllersRef.current.delete(conversationId);
    }
  }, []);

  const executeChatTurn = useCallback(
    async (params: {
      conversationId: string;
      prompt: string;
      selectedDocumentIds: string[];
      appendUserMessage: boolean;
    }) => {
      const { conversationId, prompt, selectedDocumentIds, appendUserMessage } = params;
      const trimmed = prompt.trim();
      if (!trimmed) return;

      const existingAbort = chatAbortControllersRef.current.get(conversationId);
      if (existingAbort) {
        existingAbort.abort();
      }

      const now = new Date().toISOString();
      const optimisticUserId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const streamingAssistantId = `msg_stream_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

      const userMessage: ChatMessage = {
        id: optimisticUserId,
        conversationId,
        role: 'user',
        content: trimmed,
        createdAt: now,
        contextDocumentIds: selectedDocumentIds,
      };

      if (appendUserMessage) {
        setConversations((prev) =>
          prev.map((c) => {
            if (c.id !== conversationId) return c;
            const hasRealMessages = c.messages.some((m) => !m.isError && !m.isPhase1Notice);
            const nextTitle = !hasRealMessages
              ? trimmed.length > 54
                ? `${trimmed.slice(0, 51)}...`
                : trimmed
              : c.title;
            return {
              ...c,
              title: nextTitle,
              documentIds: selectedDocumentIds,
              messages: [...c.messages, userMessage],
              updatedAt: now,
            };
          }),
        );
      }

      if (!backendModeRef.current) {
        const noticeMsg: ChatMessage = {
          id: `msg_notice_${Date.now()}`,
          conversationId,
          role: 'assistant',
          content:
            'Live RAG synthesis requires PostgreSQL + pgvector backend persistence and configured cloud AI providers. Configure DATABASE_URL, BETTER_AUTH_SECRET, S3_*, and your cloud embedding & chat keys in Settings to query PDFs.',
          createdAt: new Date().toISOString(),
          isError: true,
          errorCode: 'BACKEND_NOT_CONFIGURED',
          failedPrompt: trimmed,
          contextDocumentIds: selectedDocumentIds,
        };
        setConversations((prev) =>
          prev.map((c) =>
            c.id === conversationId
              ? { ...c, messages: [...c.messages, noticeMsg], updatedAt: noticeMsg.createdAt }
              : c,
          ),
        );
        return;
      }

      const controller = new AbortController();
      chatAbortControllersRef.current.set(conversationId, controller);
      setLoadingConversationId(conversationId);

      const streamingPlaceholder: ChatMessage = {
        id: streamingAssistantId,
        conversationId,
        role: 'assistant',
        content: '',
        createdAt: new Date().toISOString(),
        contextDocumentIds: selectedDocumentIds,
        isStreaming: true,
      };

      const wantStream = settingsRef.current.ai.streamResponses;
      if (wantStream) {
        setConversations((prev) =>
          prev.map((c) =>
            c.id === conversationId
              ? { ...c, messages: [...c.messages, streamingPlaceholder] }
              : c,
          ),
        );
      }

      try {
        const pending = pendingConvCreatesRef.current.get(conversationId);
        if (pending) await pending;

        const res = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            conversationId,
            prompt: trimmed,
            documentIds: selectedDocumentIds,
            stream: wantStream,
          }),
          signal: controller.signal,
        });

        const contentType = (res.headers.get('content-type') ?? '').toLowerCase();

        if (!res.ok) {
          const payload = (await res.json().catch(() => null)) as {
            error?: string;
            code?: string;
          } | null;
          const err = new Error(
            payload?.error || `RAG chat request failed with HTTP ${res.status}.`,
          ) as Error & { code?: string };
          err.code = payload?.code;
          throw err;
        }

        if (contentType.includes('text/event-stream') && res.body) {
          const reader = res.body.getReader();
          const decoder = new TextDecoder('utf-8');
          let buffer = '';
          let finalized = false;

          const handleEvent = (rawJson: string) => {
            const event = JSON.parse(rawJson) as {
              type?: 'meta' | 'delta' | 'done' | 'error';
              citations?: SourceCitation[];
              delta?: string;
              userMessage?: ChatMessage;
              assistantMessage?: ChatMessage;
              nextTitle?: string;
              error?: string;
              code?: string;
            };

            if (event.type === 'meta') {
              setConversations((prev) =>
                prev.map((c) => {
                  if (c.id !== conversationId) return c;
                  const updatedMsgs = c.messages.map((m) => {
                    if (m.id === optimisticUserId && event.userMessage) {
                      return event.userMessage;
                    }
                    if (m.id === streamingAssistantId) {
                      return {
                        ...m,
                        citations: event.citations?.length ? event.citations : m.citations,
                      };
                    }
                    return m;
                  });
                  return {
                    ...c,
                    title: event.nextTitle || c.title,
                    messages: updatedMsgs,
                  };
                }),
              );
            } else if (event.type === 'delta' && typeof event.delta === 'string') {
              const deltaText = event.delta;
              setConversations((prev) =>
                prev.map((c) =>
                  c.id === conversationId
                    ? {
                        ...c,
                        messages: c.messages.map((m) =>
                          m.id === streamingAssistantId
                            ? { ...m, content: `${m.content}${deltaText}` }
                            : m,
                        ),
                      }
                    : c,
                ),
              );
            } else if (event.type === 'done' && event.assistantMessage) {
              finalized = true;
              const finalAssistant = event.assistantMessage;
              setConversations((prev) =>
                prev.map((c) =>
                  c.id === conversationId
                    ? {
                        ...c,
                        title: event.nextTitle || c.title,
                        messages: c.messages.map((m) =>
                          m.id === streamingAssistantId ? finalAssistant : m,
                        ),
                        updatedAt: finalAssistant.createdAt,
                      }
                    : c,
                ),
              );
            } else if (event.type === 'error') {
              const streamErr = new Error(
                event.error || 'Streaming generation interrupted.',
              ) as Error & { code?: string };
              streamErr.code = event.code;
              throw streamErr;
            }
          };

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const blocks = buffer.split(/\r?\n\r?\n/);
            buffer = blocks.pop() ?? '';

            for (const block of blocks) {
              for (const line of block.split(/\r?\n/)) {
                if (!line.startsWith('data:')) continue;
                const dataStr = line.slice(5).trimStart();
                if (!dataStr || dataStr === '[DONE]') continue;
                handleEvent(dataStr);
              }
            }
          }

          if (!finalized) {
            throw new Error('Response stream ended unexpectedly before completion.');
          }
        } else {
          const data = (await res.json()) as {
            userMessage?: ChatMessage;
            assistantMessage?: ChatMessage;
            nextTitle?: string;
          };

          if (!data.assistantMessage) {
            throw new Error('Chat server returned an empty completion payload.');
          }

          const finalAssistant = data.assistantMessage;
          setConversations((prev) =>
            prev.map((c) => {
              if (c.id !== conversationId) return c;
              const replacedMsgs = c.messages
                .filter((m) => m.id !== streamingAssistantId)
                .map((m) =>
                  m.id === optimisticUserId && data.userMessage ? data.userMessage : m,
                );
              return {
                ...c,
                title: data.nextTitle || c.title,
                messages: [...replacedMsgs, finalAssistant],
                updatedAt: finalAssistant.createdAt,
              };
            }),
          );
        }
      } catch (err) {
        const isAborted =
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError');
        const errorCode =
          err && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
            ? err.code
            : isAborted
              ? 'STREAM_CANCELLED'
              : undefined;
        const messageText = isAborted
          ? 'Response generation was stopped before completion.'
          : err instanceof Error
            ? err.message
            : 'Unable to reach the RAG chat service.';

        const errorMessage: ChatMessage = {
          id: `msg_err_${Date.now()}`,
          conversationId,
          role: 'assistant',
          content: messageText,
          createdAt: new Date().toISOString(),
          isError: true,
          errorCode,
          failedPrompt: trimmed,
          contextDocumentIds: selectedDocumentIds,
        };

        setConversations((prev) =>
          prev.map((c) =>
            c.id === conversationId
              ? {
                  ...c,
                  messages: [
                    ...c.messages.filter((m) => m.id !== streamingAssistantId),
                    errorMessage,
                  ],
                  updatedAt: errorMessage.createdAt,
                }
              : c,
          ),
        );
      } finally {
        if (chatAbortControllersRef.current.get(conversationId) === controller) {
          chatAbortControllersRef.current.delete(conversationId);
        }
        setLoadingConversationId((curr) => (curr === conversationId ? null : curr));
      }
    },
    [],
  );

  const sendMessage = useCallback(
    async (
      conversationId: string,
      prompt: string,
      selectedDocumentIds: string[],
    ) => {
      await executeChatTurn({
        conversationId,
        prompt,
        selectedDocumentIds,
        appendUserMessage: true,
      });
    },
    [executeChatTurn],
  );

  const retryFailedMessage = useCallback(
    async (conversationId: string, failedMessageId: string) => {
      const conv = conversationsRef.current.find((c) => c.id === conversationId);
      const target = conv?.messages.find((m) => m.id === failedMessageId);
      if (!conv || !target?.failedPrompt) return;

      const docIds = target.contextDocumentIds ?? conv.documentIds;
      const promptToRetry = target.failedPrompt;

      setConversations((prev) =>
        prev.map((c) =>
          c.id === conversationId
            ? {
                ...c,
                messages: c.messages.filter((m) => m.id !== failedMessageId),
              }
            : c,
        ),
      );

      await executeChatTurn({
        conversationId,
        prompt: promptToRetry,
        selectedDocumentIds: docIds,
        appendUserMessage: false,
      });
    },
    [executeChatTurn],
  );

  const updateSettings = useCallback((next: WorkspaceSettings) => {
    if (backendModeRef.current && profileLoadStatusRef.current !== 'loaded') return;

    setSettings(next);

    if (backendModeRef.current) {
      setCurrentUser((prev) =>
        prev ? { ...prev, name: next.profile.fullName || prev.name } : prev,
      );
      void fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: next }),
      }).catch(() => undefined);
    }
  }, []);

  const value: WorkspaceContextValue = {
    documents,
    conversations,
    settings,
    metrics,
    isHydrated,
    backendMode,
    backendReadiness,
    authStatus,
    profileLoadStatus,
    profileLoadError,
    currentUser,
    maxUploadSizeBytes,
    maxOcrPages,
    storageError,
    dismissStorageError,
    isUploadModalOpen,
    loadingConversationId,
    openUploadModal,
    closeUploadModal,
    refreshWorkspace,
    retryProfileSettings,
    signOut,
    uploadPdfFiles,
    retryDocumentProcessing,
    runDocumentOcr,
    cancelDocumentOcr,
    deleteDocument,
    clearAllDocuments,
    restoreSeedWorkspace,
    getDocumentBlob,
    getDocumentChunks,
    createConversation,
    deleteConversation,
    updateConversationDocuments,
    sendMessage,
    stopGeneration,
    retryFailedMessage,
    updateSettings,
  };

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) {
    throw new Error('useWorkspace must be used inside WorkspaceProvider');
  }
  return ctx;
}
