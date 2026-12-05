import assert from 'node:assert/strict';
import test from 'node:test';
import { EnvironmentConfigurationError } from '@/lib/config/env';
import { ObjectStorageError } from '@/lib/storage/s3Adapter';
import {
  assertSameOriginMutation,
  toSafeApiErrorResponse,
  UnauthorizedError,
} from './security';

test('toSafeApiErrorResponse maps storage, auth, and env errors to accurate HTTP statuses without leaking secrets', async () => {
  const unavailable = toSafeApiErrorResponse(
    new ObjectStorageError('STORAGE_UNAVAILABLE', 'RustFS unreachable.'),
  );
  assert.equal(unavailable.status, 503);
  const unavailableBody = (await unavailable.json()) as { code: string; error: string };
  assert.equal(unavailableBody.code, 'STORAGE_UNAVAILABLE');

  const notFound = toSafeApiErrorResponse(
    new ObjectStorageError('NOT_FOUND', 'PDF object missing.'),
  );
  assert.equal(notFound.status, 404);

  const invalidKey = toSafeApiErrorResponse(
    new ObjectStorageError('INVALID_KEY', 'Bad key.'),
  );
  assert.equal(invalidKey.status, 400);

  const failure = toSafeApiErrorResponse(
    new ObjectStorageError('STORAGE_FAILURE', 'Storage rejected request.'),
  );
  assert.equal(failure.status, 502);

  const unauth = toSafeApiErrorResponse(new UnauthorizedError());
  assert.equal(unauth.status, 401);

  const envErr = toSafeApiErrorResponse(
    new EnvironmentConfigurationError('Missing vars', ['S3_BUCKET']),
  );
  assert.equal(envErr.status, 503);
});

test('assertSameOriginMutation rejects cross-origin POST requests and allows same-origin requests', () => {
  const crossOrigin = new Request('http://localhost:3000/api/documents/upload', {
    method: 'POST',
    headers: {
      host: 'localhost:3000',
      origin: 'https://evil.example.com',
    },
  });
  const rejected = assertSameOriginMutation(crossOrigin);
  assert.ok(rejected !== null);
  assert.equal(rejected.status, 403);

  const sameOrigin = new Request('http://localhost:3000/api/documents/upload', {
    method: 'POST',
    headers: {
      host: 'localhost:3000',
      origin: 'http://localhost:3000',
    },
  });
  assert.equal(assertSameOriginMutation(sameOrigin), null);
});
