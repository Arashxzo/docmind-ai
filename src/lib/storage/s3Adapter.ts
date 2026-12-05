import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { S3StorageConfig } from '@/lib/config/env';
import type {
  HeadObjectResult,
  ObjectStorageService,
  PresignedDownloadInput,
  PresignedUploadInput,
  PresignedUrlResult,
  PutObjectInput,
  PutObjectResult,
} from './types';

export class ObjectStorageError extends Error {
  readonly code: 'INVALID_KEY' | 'NOT_FOUND' | 'STORAGE_FAILURE';

  constructor(
    code: 'INVALID_KEY' | 'NOT_FOUND' | 'STORAGE_FAILURE',
    message: string,
  ) {
    super(message);
    this.name = 'ObjectStorageError';
    this.code = code;
  }
}

export function sanitizePathSegment(segment: string, fallback = 'item'): string {
  const cleaned = segment
    .replaceAll('\\', '_')
    .replaceAll('/', '_')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 120);

  return cleaned.length > 0 ? cleaned : fallback;
}

export function sanitizePdfFileName(fileName: string): string {
  const base = sanitizePathSegment(fileName, 'document.pdf');
  return base.toLowerCase().endsWith('.pdf') ? base : `${base}.pdf`;
}

export function buildDocumentObjectKey(params: {
  userId: string;
  workspaceId: string;
  documentId: string;
  fileName: string;
}): string {
  const userSeg = sanitizePathSegment(params.userId, 'user');
  const wsSeg = sanitizePathSegment(params.workspaceId, 'workspace');
  const docSeg = sanitizePathSegment(params.documentId, 'doc');
  const fileSeg = sanitizePdfFileName(params.fileName);
  return `users/${userSeg}/workspaces/${wsSeg}/documents/${docSeg}/${fileSeg}`;
}

export function assertSafeObjectKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed || trimmed.startsWith('/') || trimmed.includes('\\') || trimmed.includes('\0')) {
    throw new ObjectStorageError('INVALID_KEY', 'Object storage key contains forbidden path characters.');
  }
  const segments = trimmed.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    throw new ObjectStorageError('INVALID_KEY', 'Object storage key contains invalid relative segments.');
  }
  return trimmed;
}

function buildContentDisposition(fileName?: string): string {
  const safeName = sanitizePdfFileName(fileName ?? 'document.pdf').replaceAll('"', '');
  return `inline; filename="${safeName}"`;
}

function isNotFoundError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const candidate = err as { name?: unknown; $metadata?: { httpStatusCode?: number } };
  return (
    candidate.name === 'NotFound' ||
    candidate.name === 'NoSuchKey' ||
    candidate.$metadata?.httpStatusCode === 404
  );
}

export type S3CommandSender = Pick<S3Client, 'send'>;
export type S3Presigner = (
  client: S3Client,
  command: PutObjectCommand | GetObjectCommand,
  options: { expiresIn: number },
) => Promise<string>;

export class S3CompatibleObjectStorage implements ObjectStorageService {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly presigner: S3Presigner;

  constructor(
    config: S3StorageConfig,
    options?: {
      client?: S3Client;
      presigner?: S3Presigner;
    },
  ) {
    this.bucket = config.bucket;
    this.client =
      options?.client ??
      new S3Client({
        region: config.region,
        ...(config.endpoint ? { endpoint: config.endpoint } : {}),
        forcePathStyle: config.forcePathStyle,
        credentials: {
          accessKeyId: config.accessKeyId,
          secretAccessKey: config.secretAccessKey,
        },
      });
    this.presigner =
      options?.presigner ??
      ((client, command, opts) => getSignedUrl(client, command, opts));
  }

  getBucketName(): string {
    return this.bucket;
  }

  async putObject(input: PutObjectInput): Promise<PutObjectResult> {
    const key = assertSafeObjectKey(input.key);
    try {
      const command = new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: input.body,
        ContentType: input.contentType,
        ContentLength: input.contentLength ?? input.body.byteLength,
        Metadata: input.metadata,
      });
      const result = await this.client.send(command);
      return {
        bucket: this.bucket,
        key,
        etag: result.ETag,
      };
    } catch {
      throw new ObjectStorageError(
        'STORAGE_FAILURE',
        'Failed to upload PDF binary to S3-compatible object storage.',
      );
    }
  }

  async getObjectBuffer(rawKey: string): Promise<Uint8Array> {
    const key = assertSafeObjectKey(rawKey);
    try {
      const command = new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
      });
      const result = await this.client.send(command);
      if (!result.Body) {
        throw new ObjectStorageError('NOT_FOUND', 'Requested PDF object body was empty.');
      }
      const bytes = await result.Body.transformToByteArray();
      return bytes;
    } catch (err) {
      if (err instanceof ObjectStorageError) throw err;
      if (isNotFoundError(err)) {
        throw new ObjectStorageError('NOT_FOUND', 'PDF object was not found in object storage.');
      }
      throw new ObjectStorageError(
        'STORAGE_FAILURE',
        'Failed to retrieve PDF binary from object storage.',
      );
    }
  }

  async getPresignedUploadUrl(input: PresignedUploadInput): Promise<PresignedUrlResult> {
    const key = assertSafeObjectKey(input.key);
    const expiresInSeconds = Math.min(Math.max(input.expiresInSeconds ?? 300, 60), 900);
    try {
      const command = new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: input.contentType,
      });
      const url = await this.presigner(this.client, command, {
        expiresIn: expiresInSeconds,
      });
      return {
        url,
        expiresInSeconds,
        bucket: this.bucket,
        key,
      };
    } catch {
      throw new ObjectStorageError(
        'STORAGE_FAILURE',
        'Failed to generate presigned upload URL.',
      );
    }
  }

  async getPresignedDownloadUrl(input: PresignedDownloadInput): Promise<PresignedUrlResult> {
    const key = assertSafeObjectKey(input.key);
    const expiresInSeconds = Math.min(Math.max(input.expiresInSeconds ?? 180, 60), 900);
    try {
      const command = new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentType: 'application/pdf',
        ResponseContentDisposition: buildContentDisposition(input.fileName),
      });
      const url = await this.presigner(this.client, command, {
        expiresIn: expiresInSeconds,
      });
      return {
        url,
        expiresInSeconds,
        bucket: this.bucket,
        key,
      };
    } catch {
      throw new ObjectStorageError(
        'STORAGE_FAILURE',
        'Failed to generate presigned download URL.',
      );
    }
  }

  async deleteObject(rawKey: string): Promise<void> {
    const key = assertSafeObjectKey(rawKey);
    try {
      const command = new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: key,
      });
      await this.client.send(command);
    } catch (err) {
      if (isNotFoundError(err)) return;
      throw new ObjectStorageError(
        'STORAGE_FAILURE',
        'Failed to delete PDF binary from object storage.',
      );
    }
  }

  async headObject(rawKey: string): Promise<HeadObjectResult> {
    const key = assertSafeObjectKey(rawKey);
    try {
      const command = new HeadObjectCommand({
        Bucket: this.bucket,
        Key: key,
      });
      const result = await this.client.send(command);
      return {
        exists: true,
        contentLength: result.ContentLength,
        contentType: result.ContentType,
        etag: result.ETag,
      };
    } catch (err) {
      if (isNotFoundError(err)) {
        return { exists: false };
      }
      throw new ObjectStorageError(
        'STORAGE_FAILURE',
        'Failed to verify PDF object metadata in object storage.',
      );
    }
  }
}
