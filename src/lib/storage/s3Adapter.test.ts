import assert from 'node:assert/strict';
import test from 'node:test';
import type { S3Client } from '@aws-sdk/client-s3';
import {
  assertSafeObjectKey,
  buildDocumentObjectKey,
  ObjectStorageError,
  S3CompatibleObjectStorage,
  type S3Presigner,
  sanitizePdfFileName,
} from './s3Adapter';

const RUSTFS_TEST_CONFIG = {
  endpoint: 'http://localhost:9000',
  region: 'us-east-1',
  bucket: 'docmind-pdfs',
  accessKeyId: 'docmind_rustfs',
  secretAccessKey: 'super_secret_do_not_leak',
  forcePathStyle: true,
} as const;

test('buildDocumentObjectKey scopes keys by user, workspace, document, and sanitized filename', () => {
  const key = buildDocumentObjectKey({
    userId: 'usr_123',
    workspaceId: 'ws_abc',
    documentId: 'doc_456',
    fileName: '../../secret report?.pdf',
  });

  assert.equal(key.startsWith('users/usr_123/workspaces/ws_abc/documents/doc_456/'), true);
  assert.equal(key.includes('..'), false);
  assert.equal(key.endsWith('.pdf'), true);
  assert.equal(sanitizePdfFileName('contract'), 'contract.pdf');
});

test('assertSafeObjectKey rejects path traversal and absolute/control paths', () => {
  assert.throws(() => assertSafeObjectKey('../etc/passwd'), ObjectStorageError);
  assert.throws(() => assertSafeObjectKey('/root/secret.pdf'), ObjectStorageError);
  assert.throws(() => assertSafeObjectKey('users/a/../b.pdf'), ObjectStorageError);
  assert.throws(() => assertSafeObjectKey('users/a\\b.pdf'), ObjectStorageError);
  assert.equal(
    assertSafeObjectKey('users/u1/workspaces/w1/documents/d1/file.pdf'),
    'users/u1/workspaces/w1/documents/d1/file.pdf',
  );
});

test('ensureBucket creates private bucket when missing and is idempotent on subsequent calls', async () => {
  const commands: string[] = [];
  let headCount = 0;

  const mockClient = {
    send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      commands.push(command.constructor.name);
      if (command.constructor.name === 'HeadBucketCommand') {
        headCount += 1;
        if (headCount === 1) {
          const notFound = new Error('Bucket missing') as Error & {
            name: string;
            $metadata: { httpStatusCode: number };
          };
          notFound.name = 'NotFound';
          notFound.$metadata = { httpStatusCode: 404 };
          throw notFound;
        }
        return {};
      }
      if (command.constructor.name === 'CreateBucketCommand') {
        assert.equal(command.input.Bucket, 'docmind-pdfs');
        assert.equal(command.input.ACL, undefined);
        return {};
      }
      return {};
    },
  } as unknown as S3Client;

  const storage = new S3CompatibleObjectStorage(RUSTFS_TEST_CONFIG, { client: mockClient });

  const first = await storage.ensureBucket();
  assert.deepEqual(first, { bucket: 'docmind-pdfs', created: true });

  const second = await storage.ensureBucket();
  assert.deepEqual(second, { bucket: 'docmind-pdfs', created: false });
  assert.deepEqual(commands, ['HeadBucketCommand', 'CreateBucketCommand']);
});

test('ensureBucket handles concurrent CreateBucket 409 BucketAlreadyOwnedByYou gracefully', async () => {
  const mockClient = {
    send: async (command: { constructor: { name: string } }) => {
      if (command.constructor.name === 'HeadBucketCommand') {
        const err = new Error('Not found') as Error & {
          name: string;
          $metadata: { httpStatusCode: number };
        };
        err.name = 'NotFound';
        err.$metadata = { httpStatusCode: 404 };
        throw err;
      }
      if (command.constructor.name === 'CreateBucketCommand') {
        const err = new Error('Already owned') as Error & {
          name: string;
          $metadata: { httpStatusCode: number };
        };
        err.name = 'BucketAlreadyOwnedByYou';
        err.$metadata = { httpStatusCode: 409 };
        throw err;
      }
      return {};
    },
  } as unknown as S3Client;

  const storage = new S3CompatibleObjectStorage(RUSTFS_TEST_CONFIG, { client: mockClient });
  const result = await storage.ensureBucket();
  assert.deepEqual(result, { bucket: 'docmind-pdfs', created: false });
});

test('S3CompatibleObjectStorage executes bucket check, put, head, get, delete, and private presigned URLs', async () => {
  const sentCommands: Array<{ name: string; input: Record<string, unknown> }> = [];
  const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);

  const mockClient = {
    send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      sentCommands.push({ name: command.constructor.name, input: command.input });
      if (command.constructor.name === 'HeadBucketCommand') {
        return {};
      }
      if (command.constructor.name === 'PutObjectCommand') {
        return { ETag: '"etag-123"' };
      }
      if (command.constructor.name === 'GetObjectCommand') {
        return {
          Body: {
            transformToByteArray: async () => pdfBytes,
          },
        };
      }
      if (command.constructor.name === 'HeadObjectCommand') {
        return {
          ContentLength: pdfBytes.byteLength,
          ContentType: 'application/pdf',
          ETag: '"etag-123"',
        };
      }
      return {};
    },
  } as unknown as S3Client;

  const mockPresigner: S3Presigner = async (_client, command, options) => {
    sentCommands.push({
      name: `Presign:${command.constructor.name}`,
      input: command.input as unknown as Record<string, unknown>,
    });
    return `http://localhost:9000/docmind-pdfs/${String(command.input.Key)}?X-Amz-Expires=${options.expiresIn}`;
  };

  const storage = new S3CompatibleObjectStorage(RUSTFS_TEST_CONFIG, {
    client: mockClient,
    presigner: mockPresigner,
  });

  const key = buildDocumentObjectKey({
    userId: 'user_1',
    workspaceId: 'ws_1',
    documentId: 'doc_1',
    fileName: 'Financial Report.pdf',
  });

  const putRes = await storage.putObject({
    key,
    body: pdfBytes,
    contentType: 'application/pdf',
    metadata: { ownerUserId: 'user_1', documentId: 'doc_1' },
  });
  assert.equal(putRes.bucket, 'docmind-pdfs');
  assert.equal(putRes.etag, '"etag-123"');

  const headRes = await storage.headObject(key);
  assert.equal(headRes.exists, true);
  assert.equal(headRes.contentLength, pdfBytes.byteLength);

  const gotBytes = await storage.getObjectBuffer(key);
  assert.deepEqual(gotBytes, pdfBytes);

  const dl = await storage.getPresignedDownloadUrl({
    key,
    fileName: 'Financial Report.pdf',
    expiresInSeconds: 120,
  });
  assert.ok(dl.url.includes('X-Amz-Expires=120'));
  assert.equal(dl.bucket, 'docmind-pdfs');

  // Verify expiry clamping (min 60s, max 900s)
  const clamped = await storage.getPresignedDownloadUrl({
    key,
    fileName: 'Financial Report.pdf',
    expiresInSeconds: 9999,
  });
  assert.equal(clamped.expiresInSeconds, 900);

  const ul = await storage.getPresignedUploadUrl({
    key,
    contentType: 'application/pdf',
    expiresInSeconds: 300,
  });
  assert.ok(ul.url.includes('X-Amz-Expires=300'));

  await storage.deleteObject(key);

  assert.deepEqual(
    sentCommands.map((c) => c.name),
    [
      'HeadBucketCommand',
      'PutObjectCommand',
      'HeadObjectCommand',
      'GetObjectCommand',
      'Presign:GetObjectCommand',
      'Presign:GetObjectCommand',
      'Presign:PutObjectCommand',
      'DeleteObjectCommand',
    ],
  );
});

test('S3CompatibleObjectStorage generates valid SigV4 path-style presigned GET URLs for RustFS without leaking secrets', async () => {
  const storage = new S3CompatibleObjectStorage(RUSTFS_TEST_CONFIG);
  const key = buildDocumentObjectKey({
    userId: 'user_abc',
    workspaceId: 'ws_default',
    documentId: 'doc_xyz',
    fileName: 'Quarterly Overview.pdf',
  });

  const presigned = await storage.getPresignedDownloadUrl({
    key,
    fileName: 'Quarterly Overview.pdf',
    expiresInSeconds: 180,
  });

  const parsed = new URL(presigned.url);
  assert.equal(parsed.origin, 'http://localhost:9000');
  assert.ok(parsed.pathname.startsWith('/docmind-pdfs/users/user_abc/'));
  assert.equal(parsed.searchParams.get('X-Amz-Algorithm'), 'AWS4-HMAC-SHA256');
  assert.equal(parsed.searchParams.get('X-Amz-Expires'), '180');
  assert.equal(parsed.searchParams.get('response-content-type'), 'application/pdf');
  assert.ok(parsed.searchParams.get('X-Amz-Signature'));
  assert.equal(presigned.url.includes(RUSTFS_TEST_CONFIG.secretAccessKey), false);
});

test('S3CompatibleObjectStorage maps 404 and connection/unavailability errors safely without secret leakage', async () => {
  const notFoundClient = {
    send: async () => {
      const err = new Error('Not found') as Error & {
        name: string;
        $metadata: { httpStatusCode: number };
      };
      err.name = 'NoSuchKey';
      err.$metadata = { httpStatusCode: 404 };
      throw err;
    },
  } as unknown as S3Client;

  const storage404 = new S3CompatibleObjectStorage(
    { ...RUSTFS_TEST_CONFIG, endpoint: undefined, forcePathStyle: false },
    { client: notFoundClient },
  );

  const head = await storage404.headObject('users/u1/workspaces/w1/documents/d1/missing.pdf');
  assert.equal(head.exists, false);

  await assert.rejects(
    () => storage404.getObjectBuffer('users/u1/workspaces/w1/documents/d1/missing.pdf'),
    (err: unknown) => err instanceof ObjectStorageError && err.code === 'NOT_FOUND',
  );

  // Simulate RustFS unreachable (ECONNREFUSED)
  const offlineClient = {
    send: async () => {
      const err = new Error(
        `connect ECONNREFUSED 127.0.0.1:9000 (secret=${RUSTFS_TEST_CONFIG.secretAccessKey})`,
      ) as Error & { code: string };
      err.code = 'ECONNREFUSED';
      throw err;
    },
  } as unknown as S3Client;

  const offlineStorage = new S3CompatibleObjectStorage(RUSTFS_TEST_CONFIG, {
    client: offlineClient,
  });

  await assert.rejects(
    () => offlineStorage.ensureBucket(),
    (err: unknown) =>
      err instanceof ObjectStorageError &&
      err.code === 'STORAGE_UNAVAILABLE' &&
      !err.message.includes(RUSTFS_TEST_CONFIG.secretAccessKey),
  );

  await assert.rejects(
    () =>
      offlineStorage.putObject({
        key: 'users/u1/workspaces/w1/documents/d1/doc.pdf',
        body: new Uint8Array([1, 2, 3]),
        contentType: 'application/pdf',
      }),
    (err: unknown) =>
      err instanceof ObjectStorageError && err.code === 'STORAGE_UNAVAILABLE',
  );
});

test(
  'LIVE RUSTFS INTEGRATION: creates private bucket, uploads PDF, generates presigned URL, downloads, and deletes',
  { skip: process.env.RUSTFS_INTEGRATION_TEST !== '1' },
  async () => {
    const endpoint = process.env.S3_ENDPOINT ?? 'http://localhost:9000';
    const bucket = process.env.S3_BUCKET ?? 'docmind-pdfs';
    const accessKeyId = process.env.S3_ACCESS_KEY_ID ?? 'docmind_rustfs';
    const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY ?? 'docmind_rustfs_dev_secret';

    const storage = new S3CompatibleObjectStorage({
      endpoint,
      region: process.env.S3_REGION ?? 'us-east-1',
      bucket,
      accessKeyId,
      secretAccessKey,
      forcePathStyle: true,
    });

    await storage.ensureBucket();

    const key = buildDocumentObjectKey({
      userId: 'integration_user',
      workspaceId: 'ws_integration',
      documentId: `doc_${Date.now()}`,
      fileName: 'integration-check.pdf',
    });
    const payload = new TextEncoder().encode('%PDF-1.4\n%DocMind RustFS integration test\n%%EOF');

    await storage.putObject({
      key,
      body: payload,
      contentType: 'application/pdf',
    });

    // Private bucket verification: unauthenticated GET without SigV4 must fail (403)
    const anonymousRes = await fetch(`${endpoint.replace(/\/+$/, '')}/${bucket}/${key}`);
    assert.equal(anonymousRes.ok, false);
    assert.ok(anonymousRes.status === 403 || anonymousRes.status === 401);

    // Presigned GET URL must succeed and serve application/pdf
    const presigned = await storage.getPresignedDownloadUrl({
      key,
      fileName: 'integration-check.pdf',
      expiresInSeconds: 120,
    });
    const signedRes = await fetch(presigned.url);
    assert.equal(signedRes.ok, true);
    const downloaded = new Uint8Array(await signedRes.arrayBuffer());
    assert.deepEqual(downloaded, payload);

    await storage.deleteObject(key);
    const afterDelete = await storage.headObject(key);
    assert.equal(afterDelete.exists, false);
  },
);
