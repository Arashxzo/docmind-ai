import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CredentialEncryptionError,
  decryptSecret,
  encryptSecret,
  maskSecretPreview,
  redactSecretsFromText,
} from './encryption';

const ENV_KEY_A = {
  CREDENTIAL_ENCRYPTION_KEY: 'docmind_test_encryption_key_alpha_32chars_minimum',
};

const ENV_KEY_B = {
  CREDENTIAL_ENCRYPTION_KEY: 'docmind_test_encryption_key_bravo_32chars_minimum',
};

test('encryptSecret and decryptSecret perform authenticated AES-256-GCM round-trip', () => {
  const secret = 'sk-live-super-secret-token-987654';
  const envelope = encryptSecret(secret, ENV_KEY_A);

  assert.ok(envelope.startsWith('v1:'));
  assert.ok(!envelope.includes(secret));
  assert.equal(decryptSecret(envelope, ENV_KEY_A), secret);
});

test('decryptSecret falls back to BETTER_AUTH_SECRET HKDF when CREDENTIAL_ENCRYPTION_KEY is absent', () => {
  const env = {
    BETTER_AUTH_SECRET: 'better_auth_fallback_secret_at_least_32_characters_long',
  };
  const envelope = encryptSecret('provider-secret-value', env);
  assert.equal(decryptSecret(envelope, env), 'provider-secret-value');
});

test('decryptSecret rejects wrong key or tampered envelope', () => {
  const envelope = encryptSecret('my-secret-api-key', ENV_KEY_A);

  assert.throws(() => decryptSecret(envelope, ENV_KEY_B), CredentialEncryptionError);
  assert.throws(() => decryptSecret('invalid-format', ENV_KEY_A), CredentialEncryptionError);

  const tampered = `${envelope.slice(0, -2)}aa`;
  assert.throws(() => decryptSecret(tampered, ENV_KEY_A), CredentialEncryptionError);
});

test('encryptSecret rejects empty secrets and missing env keys', () => {
  assert.throws(() => encryptSecret('', ENV_KEY_A), CredentialEncryptionError);
  assert.throws(() => encryptSecret('secret', {}), /Missing CREDENTIAL_ENCRYPTION_KEY/);
});

test('maskSecretPreview and redactSecretsFromText prevent credential leakage', () => {
  assert.equal(maskSecretPreview(''), '');
  assert.equal(maskSecretPreview('short'), '••••••••');
  assert.equal(maskSecretPreview('sk-proj-abcdef1234'), '••••1234');

  const rawError =
    'Authorization: Bearer my-secret-token-xyz failed for sk-testkey123456 and custom-key-999';
  const redacted = redactSecretsFromText(rawError, ['custom-key-999']);

  assert.ok(!redacted.includes('my-secret-token-xyz'));
  assert.ok(!redacted.includes('sk-testkey123456'));
  assert.ok(!redacted.includes('custom-key-999'));
  assert.ok(redacted.includes('[REDACTED]'));
});
