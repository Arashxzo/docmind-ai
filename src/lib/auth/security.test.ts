import assert from 'node:assert/strict';
import test from 'node:test';
import { assertSameOriginMutation, toSafeApiErrorResponse, UnauthorizedError } from './security';
import { EnvironmentConfigurationError } from '../config/env';

test('assertSameOriginMutation allows safe methods and matching origins, rejects cross-origin POSTs', async () => {
  const getReq = new Request('http://localhost:3000/api/documents', {
    method: 'GET',
    headers: { origin: 'https://evil.example' },
  });
  assert.equal(assertSameOriginMutation(getReq), null);

  const sameOriginPost = new Request('http://localhost:3000/api/documents/upload', {
    method: 'POST',
    headers: {
      origin: 'http://localhost:3000',
      host: 'localhost:3000',
    },
  });
  assert.equal(assertSameOriginMutation(sameOriginPost), null);

  const crossOriginPost = new Request('http://localhost:3000/api/documents/upload', {
    method: 'POST',
    headers: {
      origin: 'https://attacker.example',
      host: 'localhost:3000',
    },
  });
  const rejected = assertSameOriginMutation(crossOriginPost);
  assert.ok(rejected);
  assert.equal(rejected.status, 403);
});

test('toSafeApiErrorResponse maps EnvironmentConfigurationError to 503 and UnauthorizedError to 401 without raw stacks', async () => {
  const unconfigured = toSafeApiErrorResponse(
    new EnvironmentConfigurationError('Missing DATABASE_URL', ['DATABASE_URL']),
  );
  assert.equal(unconfigured.status, 503);
  const unconfBody = (await unconfigured.json()) as { code: string; missingEnvVars: string[] };
  assert.equal(unconfBody.code, 'BACKEND_NOT_CONFIGURED');
  assert.deepEqual(unconfBody.missingEnvVars, ['DATABASE_URL']);

  const unauthorized = toSafeApiErrorResponse(new UnauthorizedError());
  assert.equal(unauthorized.status, 401);
  const unauthBody = (await unauthorized.json()) as { code: string };
  assert.equal(unauthBody.code, 'UNAUTHORIZED');
});
