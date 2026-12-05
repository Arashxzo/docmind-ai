import type { Conversation, PdfDocument, WorkspaceSettings } from '@/types';
import type {
  ConversationRepository,
  DocumentRepository,
  SettingsRepository,
} from './interfaces';

const DOCS_KEY = 'docmind_phase1_documents_v1';
const CONVS_KEY = 'docmind_phase1_conversations_v1';
const SETTINGS_KEY = 'docmind_phase1_settings_v2';

function canUseStorage(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

export class LocalDocumentRepository implements DocumentRepository {
  async list(): Promise<PdfDocument[]> {
    if (!canUseStorage()) return [];
    const raw = window.localStorage.getItem(DOCS_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as PdfDocument[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  async getById(id: string): Promise<PdfDocument | null> {
    const docs = await this.list();
    return docs.find((d) => d.id === id) ?? null;
  }

  async saveAll(_workspaceId: string, documents: PdfDocument[]): Promise<void> {
    if (!canUseStorage()) return;
    // Strip transient blob objectUrls before persisting to localStorage
    const serializable = documents.map(({ objectUrl: _transient, ...rest }) => rest);
    window.localStorage.setItem(DOCS_KEY, JSON.stringify(serializable));
  }

  async deleteById(id: string): Promise<void> {
    const docs = await this.list();
    await this.saveAll('default', docs.filter((d) => d.id !== id));
  }
}

export class LocalConversationRepository implements ConversationRepository {
  async list(): Promise<Conversation[]> {
    if (!canUseStorage()) return [];
    const raw = window.localStorage.getItem(CONVS_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as Conversation[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  async getById(id: string): Promise<Conversation | null> {
    const conversations = await this.list();
    return conversations.find((c) => c.id === id) ?? null;
  }

  async saveAll(_workspaceId: string, conversations: Conversation[]): Promise<void> {
    if (!canUseStorage()) return;
    window.localStorage.setItem(CONVS_KEY, JSON.stringify(conversations));
  }

  async deleteById(id: string): Promise<void> {
    const conversations = await this.list();
    await this.saveAll('default', conversations.filter((c) => c.id !== id));
  }
}

export class LocalSettingsRepository implements SettingsRepository {
  async get(): Promise<WorkspaceSettings | null> {
    if (!canUseStorage()) return null;
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as WorkspaceSettings;
    } catch {
      return null;
    }
  }

  async save(_workspaceId: string, settings: WorkspaceSettings): Promise<void> {
    if (!canUseStorage()) return;
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  }
}
