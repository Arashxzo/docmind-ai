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

test('S3CompatibleObjectStorage executes put, get, head, delete, and presigned URL commands', async () => {
  const sentCommands: Array<{ name: string; input: Record<string, unknown> }> = [];
  const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);

  const mockClient = {
    send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      sentCommands.push({ name: command.constructor.name, input: command.input });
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
    return `https://minio.local/docmind-pdfs/${String(command.input.Key)}?expires=${options.expiresIn}`;
  };

  const storage = new S3CompatibleObjectStorage(
    {
      endpoint: 'http://localhost:9000',
      region: 'us-east-1',
      bucket: 'docmind-pdfs',
      accessKeyId: 'test',
      secretAccessKey: 'test_secret',
      forcePathStyle: true,
    },
    {
      client: mockClient,
      presigner: mockPresigner,
    },
  );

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
  assert.ok(dl.url.includes('expires=120'));

  const ul = await storage.getPresignedUploadUrl({
    key,
    contentType: 'application/pdf',
    expiresInSeconds: 300,
  });
  assert.ok(ul.url.includes('expires=300'));

  await storage.deleteObject(key);

  assert.deepEqual(
    sentCommands.map((c) => c.name),
    [
      'PutObjectCommand',
      'HeadObjectCommand',
      'GetObjectCommand',
      'Presign:GetObjectCommand',
      'Presign:PutObjectCommand',
      'DeleteObjectCommand',
    ],
  );
});

test('S3CompatibleObjectStorage maps 404 head/get responses accurately', async () => {
  const mockClient = {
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

  const storage = new S3CompatibleObjectStorage(
    {
      region: 'us-east-1',
      bucket: 'docmind-pdfs',
      accessKeyId: 'test',
      secretAccessKey: 'test_secret',
      forcePathStyle: false,
    },
    { client: mockClient },
  );

  const head = await storage.headObject('users/u1/workspaces/w1/documents/d1/missing.pdf');
  assert.equal(head.exists, false);

  await assert.rejects(
    () => storage.getObjectBuffer('users/u1/workspaces/w1/documents/d1/missing.pdf'),
    (err: unknown) => err instanceof ObjectStorageError && err.code === 'NOT_FOUND',
  );
});
