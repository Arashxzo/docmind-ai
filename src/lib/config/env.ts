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

export interface BackendReadiness {
  backendConfigured: boolean;
  databaseConfigured: boolean;
  authConfigured: boolean;
  s3Configured: boolean;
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

  return {
    backendConfigured: databaseConfigured && authConfigured && s3Configured,
    databaseConfigured,
    authConfigured,
    s3Configured,
    missingEnvVars: Array.from(missingEnvVars),
  };
}
