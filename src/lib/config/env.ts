import { hkdfSync } from 'node:crypto';

export class EnvironmentConfigurationError extends Error {
  readonly missingVars: string[];
  readonly code = 'ENV_NOT_CONFIGURED';

  constructor(message: string, missingVars: string[] = []) {
    super(message);
    this.name = 'EnvironmentConfigurationError';
    this.missingVars = missingVars;
  }
}

export interface DatabaseConfig {
  databaseUrl: string;
}

export interface AuthConfig {
  secret: string;
  baseUrl: string;
  trustedOrigins: string[];
  isHttps: boolean;
}

export interface S3StorageConfig {
  endpoint?: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}

export interface GlobalEmbeddingEnvConfig {
  providerId: string;
  displayName: string;
  baseUrl: string;
  endpointPath: string;
  apiKey: string;
  model: string;
  dimensions: number;
  timeoutMs: number;
  batchSize: number;
  customHeaders?: Record<string, string>;
  providerOptions?: Record<string, unknown>;
  normalizationStrategy: 'none' | 'l2';
  embeddingVersion: string;
}

export interface GlobalChatEnvConfig {
  providerId: string;
  displayName: string;
  baseUrl: string;
  endpointPath: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
  maxOutputTokens: number;
  temperature: number;
  customHeaders?: Record<string, string>;
  providerOptions?: Record<string, unknown>;
}

export interface GlobalOcrEnvConfig {
  providerId: string;
  displayName: string;
  baseUrl: string;
  endpointPath: string;
  apiKey: string;
  model?: string;
  timeoutMs: number;
  maxRetries: number;
  customHeaders?: Record<string, string>;
  providerOptions?: Record<string, unknown>;
}

export interface OcrLimitsConfig {
  maxFileSizeBytes: number;
  maxPagesPerDocument: number;
  minNativePageChars: number;
  defaultTimeoutMs: number;
  defaultMaxRetries: number;
}

export interface RateLimitSettings {
  enabled: boolean;
  windowMs: number;
  authLimit: number;
  chatLimit: number;
  uploadLimit: number;
  ingestionLimit: number;
  embeddingLimit: number;
  ocrLimit: number;
  providerTestLimit: number;
  searchLimit: number;
}

export interface BackendReadiness {
  backendConfigured: boolean;
  databaseConfigured: boolean;
  authConfigured: boolean;
  s3Configured: boolean;
  embeddingConfigured: boolean;
  personalProvidersAllowed: boolean;
  chatConfigured: boolean;
  chatPersonalProvidersAllowed: boolean;
  ocrConfigured: boolean;
  ocrPersonalProvidersAllowed: boolean;
  credentialEncryptionConfigured: boolean;
  missingEnvVars: string[];
}

export type EnvSource = Record<string, string | undefined>;

function readTrimmed(env: EnvSource, key: string): string | undefined {
  const raw = env[key];
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseBooleanFlag(raw: string | undefined, defaultValue: boolean): boolean {
  if (!raw) return defaultValue;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
  if (normalized === 'false' || normalized === '0' || normalized === 'no') return false;
  return defaultValue;
}

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function isValidPostgresUrl(value: string): boolean {
  return value.startsWith('postgres://') || value.startsWith('postgresql://');
}

function parseOptionalJsonRecord<T extends Record<string, unknown>>(
  raw: string | undefined,
  varName: string,
): T | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('Expected JSON object');
    }
    return parsed as T;
  } catch {
    throw new EnvironmentConfigurationError(
      `Invalid ${varName} JSON format. Expected a JSON object.`,
      [varName],
    );
  }
}

export function getDatabaseConfig(env: EnvSource = process.env): DatabaseConfig {
  const databaseUrl = readTrimmed(env, 'DATABASE_URL');
  if (!databaseUrl) {
    throw new EnvironmentConfigurationError(
      'Missing required environment variable DATABASE_URL. Configure a PostgreSQL connection string (e.g., postgresql://postgres:postgres@localhost:5432/docmind) in .env.local.',
      ['DATABASE_URL'],
    );
  }
  if (!isValidPostgresUrl(databaseUrl)) {
    throw new EnvironmentConfigurationError(
      'Invalid DATABASE_URL format. Expected a PostgreSQL connection string starting with postgresql:// or postgres://.',
      ['DATABASE_URL'],
    );
  }
  return { databaseUrl };
}

export function getAuthConfig(env: EnvSource = process.env): AuthConfig {
  const missing: string[] = [];
  const secret = readTrimmed(env, 'BETTER_AUTH_SECRET');
  if (!secret) {
    missing.push('BETTER_AUTH_SECRET');
  }

  const rawBaseUrl =
    readTrimmed(env, 'BETTER_AUTH_URL') ??
    readTrimmed(env, 'APP_URL') ??
    'http://localhost:3000';

  if (!isValidHttpUrl(rawBaseUrl)) {
    throw new EnvironmentConfigurationError(
      'Invalid BETTER_AUTH_URL (or APP_URL). Expected a full http:// or https:// base URL such as http://localhost:3000.',
      ['BETTER_AUTH_URL'],
    );
  }

  if (missing.length > 0) {
    throw new EnvironmentConfigurationError(
      `Missing required authentication environment variable(s): ${missing.join(', ')}. Generate a random secret (at least 32 characters) and set BETTER_AUTH_SECRET in .env.local.`,
      missing,
    );
  }

  if (secret!.length < 32) {
    throw new EnvironmentConfigurationError(
      'BETTER_AUTH_SECRET must be at least 32 characters long for secure session signing.',
      ['BETTER_AUTH_SECRET'],
    );
  }

  const baseUrl = rawBaseUrl.replace(/\/+$/, '');
  const trustedOrigins = new Set<string>([
    baseUrl,
    'http://localhost:3000',
    'http://127.0.0.1:3000',
  ]);

  const appUrl = readTrimmed(env, 'APP_URL');
  if (appUrl && isValidHttpUrl(appUrl)) {
    trustedOrigins.add(new URL(appUrl).origin);
  }

  const extraOrigins = readTrimmed(env, 'BETTER_AUTH_TRUSTED_ORIGINS');
  if (extraOrigins) {
    for (const candidate of extraOrigins.split(',')) {
      const cleaned = candidate.trim();
      if (cleaned) trustedOrigins.add(cleaned);
    }
  }

  // Allow Cloud Run AI Studio preview subdomains when hosted over HTTPS
  if (baseUrl.startsWith('https://') || (appUrl && appUrl.startsWith('https://'))) {
    trustedOrigins.add('https://*.run.app');
  }

  return {
    secret: secret!,
    baseUrl,
    trustedOrigins: Array.from(trustedOrigins),
    isHttps: baseUrl.startsWith('https://'),
  };
}

export function getCredentialEncryptionKey(env: EnvSource = process.env): Buffer {
  const dedicated =
    readTrimmed(env, 'CREDENTIAL_ENCRYPTION_KEY') ?? readTrimmed(env, 'ENCRYPTION_KEY');

  if (dedicated) {
    if (dedicated.length < 32) {
      throw new EnvironmentConfigurationError(
        'CREDENTIAL_ENCRYPTION_KEY must be at least 32 characters long for AES-256-GCM encryption.',
        ['CREDENTIAL_ENCRYPTION_KEY'],
      );
    }
    return Buffer.from(
      hkdfSync(
        'sha256',
        Buffer.from(dedicated, 'utf8'),
        Buffer.from('docmind-credential-encryption-v1', 'utf8'),
        Buffer.from('aes-256-gcm', 'utf8'),
        32,
      ),
    );
  }

  const authSecret = readTrimmed(env, 'BETTER_AUTH_SECRET');
  if (authSecret && authSecret.length >= 32) {
    return Buffer.from(
      hkdfSync(
        'sha256',
        Buffer.from(authSecret, 'utf8'),
        Buffer.from('docmind-embedding-credentials-salt', 'utf8'),
        Buffer.from('embedding-api-keys-v1', 'utf8'),
        32,
      ),
    );
  }

  throw new EnvironmentConfigurationError(
    'Missing CREDENTIAL_ENCRYPTION_KEY (or BETTER_AUTH_SECRET >= 32 chars) required to encrypt stored AI provider credentials.',
    ['CREDENTIAL_ENCRYPTION_KEY'],
  );
}

export function isPersonalProvidersAllowed(env: EnvSource = process.env): boolean {
  return parseBooleanFlag(readTrimmed(env, 'EMBEDDING_ALLOW_PERSONAL_PROVIDERS'), true);
}

export function getGlobalEmbeddingEnvConfig(
  env: EnvSource = process.env,
): GlobalEmbeddingEnvConfig | null {
  const providerId = readTrimmed(env, 'EMBEDDING_PROVIDER');
  const baseUrl = readTrimmed(env, 'EMBEDDING_BASE_URL');
  const apiKey = readTrimmed(env, 'EMBEDDING_API_KEY');
  const model = readTrimmed(env, 'EMBEDDING_MODEL');
  const rawDimensions = readTrimmed(env, 'EMBEDDING_DIMENSIONS');

  const anyPrimarySet = Boolean(providerId || baseUrl || apiKey || model || rawDimensions);
  if (!anyPrimarySet) {
    return null;
  }

  const missing: string[] = [];
  if (!providerId) missing.push('EMBEDDING_PROVIDER');
  if (!baseUrl) missing.push('EMBEDDING_BASE_URL');
  if (!apiKey) missing.push('EMBEDDING_API_KEY');
  if (!model) missing.push('EMBEDDING_MODEL');
  if (!rawDimensions) missing.push('EMBEDDING_DIMENSIONS');

  if (missing.length > 0) {
    throw new EnvironmentConfigurationError(
      `Global embedding provider configuration is incomplete. Missing: ${missing.join(', ')}.`,
      missing,
    );
  }

  const dimensions = Number.parseInt(rawDimensions!, 10);
  if (!Number.isFinite(dimensions) || dimensions < 1 || dimensions > 16384) {
    throw new EnvironmentConfigurationError(
      'EMBEDDING_DIMENSIONS must be a positive integer between 1 and 16384.',
      ['EMBEDDING_DIMENSIONS'],
    );
  }

  const rawTimeout = readTrimmed(env, 'EMBEDDING_TIMEOUT');
  const parsedTimeout = rawTimeout ? Number.parseInt(rawTimeout, 10) : 30_000;
  const timeoutMs = Number.isFinite(parsedTimeout)
    ? Math.min(Math.max(parsedTimeout, 2_000), 120_000)
    : 30_000;

  const rawBatch = readTrimmed(env, 'EMBEDDING_BATCH_SIZE');
  const parsedBatch = rawBatch ? Number.parseInt(rawBatch, 10) : 32;
  const batchSize = Number.isFinite(parsedBatch)
    ? Math.min(Math.max(parsedBatch, 1), 256)
    : 32;

  const rawHeaders = parseOptionalJsonRecord<Record<string, unknown>>(
    readTrimmed(env, 'EMBEDDING_CUSTOM_HEADERS'),
    'EMBEDDING_CUSTOM_HEADERS',
  );
  const customHeaders = rawHeaders
    ? Object.fromEntries(
        Object.entries(rawHeaders).map(([k, v]) => [k, String(v)]),
      )
    : undefined;

  const providerOptions = parseOptionalJsonRecord<Record<string, unknown>>(
    readTrimmed(env, 'EMBEDDING_PROVIDER_OPTIONS'),
    'EMBEDDING_PROVIDER_OPTIONS',
  );

  const rawNorm = (readTrimmed(env, 'EMBEDDING_NORMALIZATION') ?? 'none').toLowerCase();
  const normalizationStrategy = rawNorm === 'l2' ? 'l2' : 'none';

  return {
    providerId: providerId!.toLowerCase(),
    displayName: readTrimmed(env, 'EMBEDDING_DISPLAY_NAME') ?? `Global (${providerId})`,
    baseUrl: baseUrl!.replace(/\/+$/, ''),
    endpointPath: readTrimmed(env, 'EMBEDDING_ENDPOINT_PATH') ?? '/embeddings',
    apiKey: apiKey!,
    model: model!,
    dimensions,
    timeoutMs,
    batchSize,
    customHeaders,
    providerOptions,
    normalizationStrategy,
    embeddingVersion: readTrimmed(env, 'EMBEDDING_VERSION') ?? 'v1',
  };
}

export function isChatPersonalProvidersAllowed(env: EnvSource = process.env): boolean {
  return parseBooleanFlag(readTrimmed(env, 'CHAT_ALLOW_PERSONAL_PROVIDERS'), true);
}

export function getGlobalChatEnvConfig(
  env: EnvSource = process.env,
): GlobalChatEnvConfig | null {
  const providerId = readTrimmed(env, 'CHAT_PROVIDER');
  const baseUrl = readTrimmed(env, 'CHAT_BASE_URL');
  const apiKey = readTrimmed(env, 'CHAT_API_KEY');
  const model = readTrimmed(env, 'CHAT_MODEL');

  const anyPrimarySet = Boolean(providerId || baseUrl || apiKey || model);
  if (!anyPrimarySet) {
    return null;
  }

  const missing: string[] = [];
  if (!providerId) missing.push('CHAT_PROVIDER');
  if (!baseUrl) missing.push('CHAT_BASE_URL');
  if (!apiKey) missing.push('CHAT_API_KEY');
  if (!model) missing.push('CHAT_MODEL');

  if (missing.length > 0) {
    throw new EnvironmentConfigurationError(
      `Global chat provider configuration is incomplete. Missing: ${missing.join(', ')}.`,
      missing,
    );
  }

  const rawTimeout = readTrimmed(env, 'CHAT_TIMEOUT');
  const parsedTimeout = rawTimeout ? Number.parseInt(rawTimeout, 10) : 60_000;
  const timeoutMs = Number.isFinite(parsedTimeout)
    ? Math.min(Math.max(parsedTimeout, 1_000), 180_000)
    : 60_000;

  const rawMaxTokens = readTrimmed(env, 'CHAT_MAX_OUTPUT_TOKENS');
  const parsedMaxTokens = rawMaxTokens ? Number.parseInt(rawMaxTokens, 10) : 1_200;
  const maxOutputTokens = Number.isFinite(parsedMaxTokens)
    ? Math.min(Math.max(parsedMaxTokens, 64), 32_768)
    : 1_200;

  const rawTemp = readTrimmed(env, 'CHAT_TEMPERATURE');
  const parsedTemp = rawTemp !== undefined ? Number.parseFloat(rawTemp) : 0.2;
  const temperature = Number.isFinite(parsedTemp)
    ? Math.min(Math.max(parsedTemp, 0), 2)
    : 0.2;

  const rawHeaders = parseOptionalJsonRecord<Record<string, unknown>>(
    readTrimmed(env, 'CHAT_CUSTOM_HEADERS'),
    'CHAT_CUSTOM_HEADERS',
  );
  const customHeaders = rawHeaders
    ? Object.fromEntries(
        Object.entries(rawHeaders).map(([k, v]) => [k, String(v)]),
      )
    : undefined;

  const providerOptions = parseOptionalJsonRecord<Record<string, unknown>>(
    readTrimmed(env, 'CHAT_PROVIDER_OPTIONS'),
    'CHAT_PROVIDER_OPTIONS',
  );

  return {
    providerId: providerId!.toLowerCase(),
    displayName: readTrimmed(env, 'CHAT_DISPLAY_NAME') ?? `Global (${providerId})`,
    baseUrl: baseUrl!.replace(/\/+$/, ''),
    endpointPath: readTrimmed(env, 'CHAT_ENDPOINT_PATH') ?? '/chat/completions',
    apiKey: apiKey!,
    model: model!,
    timeoutMs,
    maxOutputTokens,
    temperature,
    customHeaders,
    providerOptions,
  };
}

export function isOcrPersonalProvidersAllowed(env: EnvSource = process.env): boolean {
  return parseBooleanFlag(readTrimmed(env, 'OCR_ALLOW_PERSONAL_PROVIDERS'), true);
}

export function getOcrLimitsConfig(env: EnvSource = process.env): OcrLimitsConfig {
  const parseClampedInt = (key: string, fallback: number, min: number, max: number): number => {
    const raw = readTrimmed(env, key);
    if (!raw) return fallback;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(Math.max(parsed, min), max);
  };

  return {
    maxFileSizeBytes: parseClampedInt('OCR_MAX_FILE_SIZE_BYTES', 25 * 1024 * 1024, 1024, 100 * 1024 * 1024),
    maxPagesPerDocument: parseClampedInt('OCR_MAX_PAGES', 100, 1, 1000),
    minNativePageChars: parseClampedInt('OCR_MIN_NATIVE_PAGE_CHARS', 25, 1, 500),
    defaultTimeoutMs: parseClampedInt('OCR_TIMEOUT', 45_000, 1_000, 180_000),
    defaultMaxRetries: parseClampedInt('OCR_MAX_RETRIES', 2, 0, 5),
  };
}

export function getRateLimitConfig(env: EnvSource = process.env): RateLimitSettings {
  const parseClampedInt = (key: string, fallback: number, min: number, max: number): number => {
    const raw = readTrimmed(env, key);
    if (!raw) return fallback;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(Math.max(parsed, min), max);
  };

  return {
    enabled: parseBooleanFlag(readTrimmed(env, 'RATE_LIMIT_ENABLED'), true),
    windowMs: parseClampedInt('RATE_LIMIT_WINDOW_MS', 60_000, 1_000, 3_600_000),
    authLimit: parseClampedInt('RATE_LIMIT_AUTH_PER_WINDOW', 20, 1, 1_000),
    chatLimit: parseClampedInt('RATE_LIMIT_CHAT_PER_WINDOW', 25, 1, 1_000),
    uploadLimit: parseClampedInt('RATE_LIMIT_UPLOAD_PER_WINDOW', 20, 1, 1_000),
    ingestionLimit: parseClampedInt('RATE_LIMIT_INGESTION_PER_WINDOW', 30, 1, 1_000),
    embeddingLimit: parseClampedInt('RATE_LIMIT_EMBEDDING_PER_WINDOW', 25, 1, 1_000),
    ocrLimit: parseClampedInt('RATE_LIMIT_OCR_PER_WINDOW', 20, 1, 1_000),
    providerTestLimit: parseClampedInt('RATE_LIMIT_PROVIDER_TEST_PER_WINDOW', 15, 1, 1_000),
    searchLimit: parseClampedInt('RATE_LIMIT_SEARCH_PER_WINDOW', 60, 1, 2_000),
  };
}

export function getGlobalOcrEnvConfig(
  env: EnvSource = process.env,
): GlobalOcrEnvConfig | null {
  const providerId = readTrimmed(env, 'OCR_PROVIDER');
  const baseUrl = readTrimmed(env, 'OCR_BASE_URL');
  const apiKey = readTrimmed(env, 'OCR_API_KEY');
  const model = readTrimmed(env, 'OCR_MODEL');

  const anyPrimarySet = Boolean(providerId || baseUrl || apiKey);
  if (!anyPrimarySet) {
    return null;
  }

  const missing: string[] = [];
  if (!providerId) missing.push('OCR_PROVIDER');
  if (!baseUrl) missing.push('OCR_BASE_URL');
  if (!apiKey) missing.push('OCR_API_KEY');

  if (missing.length > 0) {
    throw new EnvironmentConfigurationError(
      `Global OCR provider configuration is incomplete. Missing: ${missing.join(', ')}.`,
      missing,
    );
  }

  const limits = getOcrLimitsConfig(env);
  const rawHeaders = parseOptionalJsonRecord<Record<string, unknown>>(
    readTrimmed(env, 'OCR_CUSTOM_HEADERS'),
    'OCR_CUSTOM_HEADERS',
  );
  const customHeaders = rawHeaders
    ? Object.fromEntries(
        Object.entries(rawHeaders).map(([k, v]) => [k, String(v)]),
      )
    : undefined;

  const providerOptions = parseOptionalJsonRecord<Record<string, unknown>>(
    readTrimmed(env, 'OCR_PROVIDER_OPTIONS'),
    'OCR_PROVIDER_OPTIONS',
  );

  const normalizedId = providerId!.toLowerCase();
  const defaultPath = normalizedId === 'openai-compatible' ? '/chat/completions' : '/ocr';

  return {
    providerId: normalizedId,
    displayName: readTrimmed(env, 'OCR_DISPLAY_NAME') ?? `Global (${providerId})`,
    baseUrl: baseUrl!.replace(/\/+$/, ''),
    endpointPath: readTrimmed(env, 'OCR_ENDPOINT_PATH') ?? defaultPath,
    apiKey: apiKey!,
    model,
    timeoutMs: limits.defaultTimeoutMs,
    maxRetries: limits.defaultMaxRetries,
    customHeaders,
    providerOptions,
  };
}

export function getS3Config(env: EnvSource = process.env): S3StorageConfig {
  const endpoint = readTrimmed(env, 'S3_ENDPOINT');
  const region = readTrimmed(env, 'S3_REGION') ?? 'us-east-1';
  const bucket = readTrimmed(env, 'S3_BUCKET');
  const accessKeyId = readTrimmed(env, 'S3_ACCESS_KEY_ID');
  const secretAccessKey = readTrimmed(env, 'S3_SECRET_ACCESS_KEY');

  const missing: string[] = [];
  if (!bucket) missing.push('S3_BUCKET');
  if (!accessKeyId) missing.push('S3_ACCESS_KEY_ID');
  if (!secretAccessKey) missing.push('S3_SECRET_ACCESS_KEY');

  if (missing.length > 0) {
    throw new EnvironmentConfigurationError(
      `Missing required S3 object storage environment variable(s): ${missing.join(', ')}. Configure S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY in .env.local.`,
      missing,
    );
  }

  if (endpoint && !isValidHttpUrl(endpoint)) {
    throw new EnvironmentConfigurationError(
      'Invalid S3_ENDPOINT URL. Expected an http:// or https:// endpoint such as http://localhost:9000.',
      ['S3_ENDPOINT'],
    );
  }

  // Default forcePathStyle to true when a custom S3_ENDPOINT (e.g. RustFS) is provided
  const forcePathStyle = parseBooleanFlag(
    readTrimmed(env, 'S3_FORCE_PATH_STYLE'),
    Boolean(endpoint),
  );

  return {
    endpoint,
    region,
    bucket: bucket!,
    accessKeyId: accessKeyId!,
    secretAccessKey: secretAccessKey!,
    forcePathStyle,
  };
}

export function getBackendReadiness(env: EnvSource = process.env): BackendReadiness {
  const missingEnvVars = new Set<string>();
  let databaseConfigured = false;
  let authConfigured = false;
  let s3Configured = false;
  let embeddingConfigured = false;
  let chatConfigured = false;
  let ocrConfigured = false;
  let credentialEncryptionConfigured = false;

  try {
    getDatabaseConfig(env);
    databaseConfigured = true;
  } catch (err) {
    if (err instanceof EnvironmentConfigurationError) {
      for (const v of err.missingVars) missingEnvVars.add(v);
    }
  }

  try {
    getAuthConfig(env);
    authConfigured = true;
  } catch (err) {
    if (err instanceof EnvironmentConfigurationError) {
      for (const v of err.missingVars) missingEnvVars.add(v);
    }
  }

  try {
    getS3Config(env);
    s3Configured = true;
  } catch (err) {
    if (err instanceof EnvironmentConfigurationError) {
      for (const v of err.missingVars) missingEnvVars.add(v);
    }
  }

  try {
    embeddingConfigured = getGlobalEmbeddingEnvConfig(env) !== null;
  } catch {
    embeddingConfigured = false;
  }

  try {
    chatConfigured = getGlobalChatEnvConfig(env) !== null;
  } catch {
    chatConfigured = false;
  }

  try {
    ocrConfigured = getGlobalOcrEnvConfig(env) !== null;
  } catch {
    ocrConfigured = false;
  }

  try {
    getCredentialEncryptionKey(env);
    credentialEncryptionConfigured = true;
  } catch {
    credentialEncryptionConfigured = false;
  }

  return {
    backendConfigured: databaseConfigured && authConfigured && s3Configured,
    databaseConfigured,
    authConfigured,
    s3Configured,
    embeddingConfigured,
    personalProvidersAllowed: isPersonalProvidersAllowed(env),
    chatConfigured,
    chatPersonalProvidersAllowed: isChatPersonalProvidersAllowed(env),
    ocrConfigured,
    ocrPersonalProvidersAllowed: isOcrPersonalProvidersAllowed(env),
    credentialEncryptionConfigured,
    missingEnvVars: Array.from(missingEnvVars),
  };
}
