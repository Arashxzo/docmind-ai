import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EnvironmentConfigurationError,
  getAuthConfig,
  getBackendReadiness,
  getDatabaseConfig,
  getS3Config,
} from './env';

test('getDatabaseConfig rejects missing or invalid DATABASE_URL without leaking secrets', () => {
  assert.throws(
    () => getDatabaseConfig({}),
    (err: unknown) =>
      err instanceof EnvironmentConfigurationError &&
      err.missingVars.includes('DATABASE_URL') &&
      err.message.includes('DATABASE_URL'),
  );

  assert.throws(
    () => getDatabaseConfig({ DATABASE_URL: 'mysql://localhost/db' }),
    EnvironmentConfigurationError,
  );

  const valid = getDatabaseConfig({
    DATABASE_URL: 'postgresql://docmind:secret@localhost:5432/docmind',
  });
  assert.equal(valid.databaseUrl, 'postgresql://docmind:secret@localhost:5432/docmind');
});

test('getAuthConfig validates BETTER_AUTH_SECRET length and trusted origins', () => {
  assert.throws(
    () => getAuthConfig({}),
    (err: unknown) =>
      err instanceof EnvironmentConfigurationError &&
      err.missingVars.includes('BETTER_AUTH_SECRET'),
  );

  assert.throws(
    () => getAuthConfig({ BETTER_AUTH_SECRET: 'too-short' }),
    EnvironmentConfigurationError,
  );

  const config = getAuthConfig({
    BETTER_AUTH_SECRET: 'a_very_long_random_secret_with_at_least_32_characters',
    BETTER_AUTH_URL: 'https://docmind.example.com/',
  });

  assert.equal(config.baseUrl, 'https://docmind.example.com');
  assert.equal(config.isHttps, true);
  assert.ok(config.trustedOrigins.includes('https://docmind.example.com'));
  assert.ok(config.trustedOrigins.includes('https://*.run.app'));
});

test('getS3Config validates required bucket/keys and defaults forcePathStyle for custom endpoints', () => {
  assert.throws(
    () => getS3Config({}),
    (err: unknown) =>
      err instanceof EnvironmentConfigurationError &&
      err.missingVars.includes('S3_BUCKET') &&
      err.missingVars.includes('S3_ACCESS_KEY_ID') &&
      err.missingVars.includes('S3_SECRET_ACCESS_KEY'),
  );

  const minio = getS3Config({
    S3_ENDPOINT: 'http://localhost:9000',
    S3_BUCKET: 'docmind-pdfs',
    S3_ACCESS_KEY_ID: 'minio_key',
    S3_SECRET_ACCESS_KEY: 'minio_secret',
  });

  assert.equal(minio.endpoint, 'http://localhost:9000');
  assert.equal(minio.region, 'us-east-1');
  assert.equal(minio.forcePathStyle, true);

  const aws = getS3Config({
    S3_REGION: 'eu-central-1',
    S3_BUCKET: 'prod-bucket',
    S3_ACCESS_KEY_ID: 'aws_key',
    S3_SECRET_ACCESS_KEY: 'aws_secret',
  });

  assert.equal(aws.endpoint, undefined);
  assert.equal(aws.region, 'eu-central-1');
  assert.equal(aws.forcePathStyle, false);
});

test('getBackendReadiness summarizes configuration status accurately', () => {
  const empty = getBackendReadiness({});
  assert.equal(empty.backendConfigured, false);
  assert.equal(empty.databaseConfigured, false);
  assert.equal(empty.authConfigured, false);
  assert.equal(empty.s3Configured, false);
  assert.ok(empty.missingEnvVars.includes('DATABASE_URL'));
  assert.ok(empty.missingEnvVars.includes('BETTER_AUTH_SECRET'));
  assert.ok(empty.missingEnvVars.includes('S3_BUCKET'));

  const full = getBackendReadiness({
    DATABASE_URL: 'postgresql://docmind:pw@localhost:5432/docmind',
    BETTER_AUTH_SECRET: '0123456789abcdef0123456789abcdef',
    BETTER_AUTH_URL: 'http://localhost:3000',
    S3_ENDPOINT: 'http://localhost:9000',
    S3_BUCKET: 'docmind-pdfs',
    S3_ACCESS_KEY_ID: 'key',
    S3_SECRET_ACCESS_KEY: 'secret',
  });
  assert.equal(full.backendConfigured, true);
  assert.deepEqual(full.missingEnvVars, []);
});
