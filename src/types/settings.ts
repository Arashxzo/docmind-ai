export interface UserProfile {
  id: string;
  fullName: string;
  email: string;
  role: string;
  organization: string;
  avatarUrl: string;
}

export interface AiPreferences {
  preferredModel: 'balanced' | 'reasoning' | 'fast';
  citationStrictness: 'strict' | 'balanced';
  maxContextChunks: number;
  includePagePreviews: boolean;
  streamResponses: boolean;
}

export interface AppearanceSettings {
  theme: 'dark' | 'light';
  surfaceTone: 'graphite' | 'charcoal';
  density: 'comfortable' | 'compact';
}

export interface WorkspaceSettings {
  profile: UserProfile;
  ai: AiPreferences;
  appearance: AppearanceSettings;
}
