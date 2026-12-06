import { redactSecretsFromText } from './encryption';

export type SecurityLogLevel = 'info' | 'warn' | 'error';

const FORBIDDEN_LOG_KEYS = new Set([
  'apikey',
  'api_key',
  'authorization',
  'cookie',
  'set-cookie',
  'password',
  'secret',
  'token',
  'encryptedapikey',
  'encryptedcustomheaders',
  'credential',
]);

function sanitizeContextValue(
  key: string,
  value: unknown,
  knownSecrets: string[],
): unknown {
  if (FORBIDDEN_LOG_KEYS.has(key.toLowerCase())) {
    return '[REDACTED]';
  }
  if (typeof value === 'string') {
    const clean = redactSecretsFromText(value, knownSecrets);
    return clean.length > 300 ? `${clean.slice(0, 297)}...` : clean;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 12).map((item) => sanitizeContextValue(key, item, knownSecrets));
  }
  return undefined;
}

export function formatSafeSecurityEvent(
  level: SecurityLogLevel,
  event: string,
  context: Record<string, unknown> = {},
  knownSecrets: string[] = [],
): string {
  const safeContext: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(context)) {
    if (value === undefined) continue;
    const sanitized = sanitizeContextValue(key, value, knownSecrets);
    if (sanitized !== undefined) {
      safeContext[key] = sanitized;
    }
  }

  return JSON.stringify({
    ts: new Date().toISOString(),
    service: 'docmind-security',
    level,
    event: redactSecretsFromText(event, knownSecrets),
    ...safeContext,
  });
}

export function logSecurityEvent(
  level: SecurityLogLevel,
  event: string,
  context: Record<string, unknown> = {},
  knownSecrets: string[] = [],
): void {
  const line = formatSafeSecurityEvent(level, event, context, knownSecrets);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.info(line);
  }
}
