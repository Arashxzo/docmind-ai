import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { type EnvSource, getCredentialEncryptionKey } from '@/lib/config/env';

const ENVELOPE_VERSION = 'v1';
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;

export class CredentialEncryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CredentialEncryptionError';
  }
}

export function encryptSecret(plaintext: string, env: EnvSource = process.env): string {
  if (typeof plaintext !== 'string' || plaintext.length === 0) {
    throw new CredentialEncryptionError('Cannot encrypt an empty secret.');
  }

  const key = getCredentialEncryptionKey(env);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${ENVELOPE_VERSION}:${iv.toString('base64url')}:${authTag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

export function decryptSecret(envelope: string, env: EnvSource = process.env): string {
  if (typeof envelope !== 'string') {
    throw new CredentialEncryptionError('Invalid encrypted credential envelope format.');
  }
  const parts = envelope.split(':');
  if (parts.length !== 4 || parts[0] !== ENVELOPE_VERSION) {
    throw new CredentialEncryptionError('Invalid encrypted credential envelope format.');
  }

  const [, ivB64, tagB64, payloadB64] = parts;
  const key = getCredentialEncryptionKey(env);

  try {
    const iv = Buffer.from(ivB64, 'base64url');
    const authTag = Buffer.from(tagB64, 'base64url');
    const ciphertext = Buffer.from(payloadB64, 'base64url');

    if (iv.length !== IV_BYTES || authTag.length !== AUTH_TAG_BYTES) {
      throw new CredentialEncryptionError('Invalid AES-256-GCM parameter lengths.');
    }

    const decipher = createDecipheriv('aes-256-gcm', key, iv, {
      authTagLength: AUTH_TAG_BYTES,
    });
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch (err) {
    if (err instanceof CredentialEncryptionError) throw err;
    throw new CredentialEncryptionError(
      'Unable to decrypt stored AI provider credentials. Check CREDENTIAL_ENCRYPTION_KEY or BETTER_AUTH_SECRET.',
    );
  }
}

export function maskSecretPreview(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) return '';
  if (trimmed.length < 8) return '••••••••';
  return `••••${trimmed.slice(-4)}`;
}

export function redactSecretsFromText(text: string, knownSecrets: string[] = []): string {
  let sanitized = text
    .replace(/((?:Bearer|Basic|Token)\s+)[A-Za-z0-9._~+/=-]{6,}/gi, '$1[REDACTED]')
    .replace(/((?:api[_-]?key|access[_-]?token|token|secret|key)\s*[:=]\s*["']?)[^\s"'&;]{6,}/gi, '$1[REDACTED]')
    .replace(/\b(sk-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{12,}|AKIA[0-9A-Z]{16})\b/g, '[REDACTED]');

  for (const secret of knownSecrets) {
    if (secret && secret.length >= 6) {
      sanitized = sanitized.split(secret).join('[REDACTED]');
    }
  }
  return sanitized;
}
