import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { S3StorageConfig } from '@/lib/config/env';
import type {
  EnsureBucketResult,
  HeadObjectResult,
  ObjectStorageService,
  PresignedDownloadInput,
  PresignedUploadInput,
  PresignedUrlResult,
  PutObjectInput,
  PutObjectResult,
} from './types';

export type ObjectStorageErrorCode =
  | 'INVALID_KEY'
  | 'NOT_FOUND'
  | 'STORAGE_UNAVAILABLE'
  | 'STORAGE_FAILURE';

export class ObjectStorageError extends Error {
  readonly code: ObjectStorageErrorCode;

  constructor(code: ObjectStorageErrorCode, message: string) {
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

export function sanitizeDocumentFileName(fileName: string, mimeType?: string): string {
  const lowerMime = mimeType?.toLowerCase();
  if (lowerMime === 'image/png') {
    const base = sanitizePathSegment(fileName, 'image.png');
    return base.toLowerCase().endsWith('.png') ? base : `${base}.png`;
  }
  if (lowerMime === 'image/jpeg') {
    const base = sanitizePathSegment(fileName, 'image.jpg');
    return base.toLowerCase().endsWith('.jpg') || base.toLowerCase().endsWith('.jpeg')
      ? base
      : `${base}.jpg`;
  }
  return sanitizePdfFileName(fileName);
}

export function buildDocumentObjectKey(params: {
  userId: string;
  workspaceId: string;
  documentId: string;
  fileName: string;
  mimeType?: string;
}): string {
  const userSeg = sanitizePathSegment(params.userId, 'user');
  const wsSeg = sanitizePathSegment(params.workspaceId, 'workspace');
  const docSeg = sanitizePathSegment(params.documentId, 'doc');
  const fileSeg = sanitizeDocumentFileName(params.fileName, params.mimeType);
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

function buildContentDisposition(
  fileName?: string,
  disposition: 'inline' | 'attachment' = 'inline',
  mimeType?: string,
): string {
  const safeName = sanitizeDocumentFileName(fileName ?? 'document', mimeType).replaceAll('"', '');
  const mode = disposition === 'attachment' ? 'attachment' : 'inline';
  return `${mode}; filename="${safeName}"`;
}

function isNotFoundError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const candidate = err as { name?: unknown; $metadata?: { httpStatusCode?: number } };
  return (
    candidate.name === 'NotFound' ||
    candidate.name === 'NoSuchKey' ||
    candidate.name === 'NoSuchBucket' ||
    candidate.$metadata?.httpStatusCode === 404
  );
}

function isBucketAlreadyExistsError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const candidate = err as { name?: unknown; $metadata?: { httpStatusCode?: number } };
  return (
    candidate.name === 'BucketAlreadyOwnedByYou' ||
    candidate.name === 'BucketAlreadyExists' ||
    candidate.$metadata?.httpStatusCode === 409
  );
}

function isUnavailableError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const candidate = err as {
    name?: unknown;
    code?: unknown;
    message?: unknown;
    cause?: unknown;
    $metadata?: { httpStatusCode?: number };
  };
  const status = candidate.$metadata?.httpStatusCode;
  if (status === 502 || status === 503 || status === 504) return true;

  const networkCodes = new Set([
    'ECONNREFUSED',
    'ECONNRESET',
    'ETIMEDOUT',
    'ENOTFOUND',
    'EHOSTUNREACH',
    'EAI_AGAIN',
    'UND_ERR_CONNECT_TIMEOUT',
  ]);
  if (typeof candidate.code === 'string' && networkCodes.has(candidate.code)) return true;
  if (candidate.name === 'TimeoutError' || candidate.name === 'ServiceUnavailable') return true;
  if (typeof candidate.message === 'string') {
    const msg = candidate.message.toUpperCase();
    if (
      msg.includes('ECONNREFUSED') ||
      msg.includes('FETCH FAILED') ||
      msg.includes('ENOTFOUND') ||
      msg.includes('ETIMEDOUT')
    ) {
      return true;
    }
  }
  if (candidate.cause && candidate.cause !== err) {
    return isUnavailableError(candidate.cause);
  }
  return false;
}

function isAccessDeniedError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const candidate = err as { name?: unknown; $metadata?: { httpStatusCode?: number } };
  const status = candidate.$metadata?.httpStatusCode;
  return (
    status === 401 ||
    status === 403 ||
    candidate.name === 'AccessDenied' ||
    candidate.name === 'Forbidden' ||
    candidate.name === 'SignatureDoesNotMatch' ||
    candidate.name === 'InvalidAccessKeyId'
  );
}

function toStorageError(err: unknown, fallbackMessage: string): ObjectStorageError {
  if (err instanceof ObjectStorageError) return err;
  if (isUnavailableError(err)) {
    return new ObjectStorageError(
      'STORAGE_UNAVAILABLE',
      'Object storage service is currently unavailable. Verify your S3-compatible endpoint (such as RustFS) is running and reachable.',
    );
  }
  if (isAccessDeniedError(err)) {
    return new ObjectStorageError(
      'STORAGE_FAILURE',
      'Object storage rejected credentials or bucket permissions.',
    );
  }
  return new ObjectStorageError('STORAGE_FAILURE', fallbackMessage);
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
  private bucketReady = false;
  private ensureBucketInFlight: Promise<EnsureBucketResult> | null = null;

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

  async ensureBucket(): Promise<EnsureBucketResult> {
    if (this.bucketReady) {
      return { bucket: this.bucket, created: false };
    }
    if (this.ensureBucketInFlight) {
      return this.ensureBucketInFlight;
    }

    this.ensureBucketInFlight = (async (): Promise<EnsureBucketResult> => {
      try {
        await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
        this.bucketReady = true;
        return { bucket: this.bucket, created: false };
      } catch (headErr) {
        if (!isNotFoundError(headErr)) {
          throw toStorageError(
            headErr,
            'Failed to verify S3-compatible object storage bucket availability.',
          );
        }

        try {
          // Omitting ACL creates a private bucket by default across RustFS, AWS S3, and R2.
          await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
          this.bucketReady = true;
          return { bucket: this.bucket, created: true };
        } catch (createErr) {
          if (isBucketAlreadyExistsError(createErr)) {
            this.bucketReady = true;
            return { bucket: this.bucket, created: false };
          }
          throw toStorageError(
            createErr,
            'Failed to initialize private S3-compatible object storage bucket.',
          );
        }
      }
    })().finally(() => {
      this.ensureBucketInFlight = null;
    });

    return this.ensureBucketInFlight;
  }

  async putObject(input: PutObjectInput): Promise<PutObjectResult> {
    const key = assertSafeObjectKey(input.key);
    await this.ensureBucket();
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
    } catch (err) {
      throw toStorageError(err, 'Failed to upload PDF binary to S3-compatible object storage.');
    }
  }

  async getObjectBuffer(rawKey: string, options?: { maxBytes?: number }): Promise<Uint8Array> {
    const key = assertSafeObjectKey(rawKey);
    const maxBytes = options?.maxBytes ?? 100 * 1024 * 1024;
    try {
      const command = new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
      });
      const result = await this.client.send(command);
      if (
        typeof result.ContentLength === 'number' &&
        Number.isFinite(result.ContentLength) &&
        result.ContentLength > maxBytes
      ) {
        throw new ObjectStorageError(
          'STORAGE_FAILURE',
          `Stored document object exceeds maximum allowed read size (${Math.round(maxBytes / (1024 * 1024))} MB).`,
        );
      }
      if (!result.Body) {
        throw new ObjectStorageError('NOT_FOUND', 'Requested PDF object body was empty.');
      }
      const bytes = await result.Body.transformToByteArray();
      if (bytes.byteLength > maxBytes) {
        throw new ObjectStorageError(
          'STORAGE_FAILURE',
          `Stored document object exceeds maximum allowed read size (${Math.round(maxBytes / (1024 * 1024))} MB).`,
        );
      }
      return bytes;
    } catch (err) {
      if (err instanceof ObjectStorageError) throw err;
      if (isNotFoundError(err)) {
        throw new ObjectStorageError('NOT_FOUND', 'PDF object was not found in object storage.');
      }
      throw toStorageError(err, 'Failed to retrieve PDF binary from object storage.');
    }
  }

  async getPresignedUploadUrl(input: PresignedUploadInput): Promise<PresignedUrlResult> {
    const key = assertSafeObjectKey(input.key);
    const expiresInSeconds = Math.min(Math.max(input.expiresInSeconds ?? 300, 60), 900);
    await this.ensureBucket();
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
    } catch (err) {
      throw toStorageError(err, 'Failed to generate presigned upload URL.');
    }
  }

  async getPresignedDownloadUrl(input: PresignedDownloadInput): Promise<PresignedUrlResult> {
    const key = assertSafeObjectKey(input.key);
    const expiresInSeconds = Math.min(Math.max(input.expiresInSeconds ?? 180, 60), 900);
    const contentType = input.contentType ?? 'application/pdf';
    const disposition = input.disposition ?? 'inline';
    try {
      const command = new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentType: contentType,
        ResponseContentDisposition: buildContentDisposition(input.fileName, disposition, contentType),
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
    } catch (err) {
      throw toStorageError(err, 'Failed to generate presigned download URL.');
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
      throw toStorageError(err, 'Failed to delete PDF binary from object storage.');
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
      throw toStorageError(err, 'Failed to verify PDF object metadata in object storage.');
    }
  }
}
