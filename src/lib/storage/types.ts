export interface PutObjectInput {
  key: string;
  body: Uint8Array | Buffer;
  contentType: string;
  contentLength?: number;
  metadata?: Record<string, string>;
}

export interface PutObjectResult {
  bucket: string;
  key: string;
  etag?: string;
}

export interface PresignedUploadInput {
  key: string;
  contentType: string;
  expiresInSeconds?: number;
}

export interface PresignedDownloadInput {
  key: string;
  fileName?: string;
  contentType?: string;
  disposition?: 'inline' | 'attachment';
  expiresInSeconds?: number;
}

export interface PresignedUrlResult {
  url: string;
  expiresInSeconds: number;
  bucket: string;
  key: string;
}

export interface HeadObjectResult {
  exists: boolean;
  contentLength?: number;
  contentType?: string;
  etag?: string;
}

export interface EnsureBucketResult {
  bucket: string;
  created: boolean;
}

export interface ObjectStorageService {
  getBucketName(): string;
  ensureBucket(): Promise<EnsureBucketResult>;
  putObject(input: PutObjectInput): Promise<PutObjectResult>;
  getObjectBuffer(key: string, options?: { maxBytes?: number }): Promise<Uint8Array>;
  getPresignedUploadUrl(input: PresignedUploadInput): Promise<PresignedUrlResult>;
  getPresignedDownloadUrl(input: PresignedDownloadInput): Promise<PresignedUrlResult>;
  deleteObject(key: string): Promise<void>;
  headObject(key: string): Promise<HeadObjectResult>;
}
