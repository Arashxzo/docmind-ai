import { getS3Config } from '@/lib/config/env';
import { S3CompatibleObjectStorage } from './s3Adapter';
import type { ObjectStorageService } from './types';

export * from './types';
export {
  assertSafeObjectKey,
  buildDocumentObjectKey,
  ObjectStorageError,
  S3CompatibleObjectStorage,
  sanitizePathSegment,
  sanitizePdfFileName,
} from './s3Adapter';

const globalForStorage = globalThis as unknown as {
  __docmindObjectStorage?: ObjectStorageService;
  __docmindStorageCacheKey?: string;
};

export function getObjectStorage(): ObjectStorageService {
  const config = getS3Config();
  const cacheKey = `${config.endpoint ?? 'aws'}::${config.region}::${config.bucket}::${config.forcePathStyle}`;

  if (
    globalForStorage.__docmindObjectStorage &&
    globalForStorage.__docmindStorageCacheKey === cacheKey
  ) {
    return globalForStorage.__docmindObjectStorage;
  }

  const adapter = new S3CompatibleObjectStorage(config);
  globalForStorage.__docmindObjectStorage = adapter;
  globalForStorage.__docmindStorageCacheKey = cacheKey;
  return adapter;
}
