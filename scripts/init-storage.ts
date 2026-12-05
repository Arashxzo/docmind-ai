import { config as loadEnv } from 'dotenv';
import { getS3Config } from '@/lib/config/env';
import { getObjectStorage } from '@/lib/storage';

// Load local overrides first, then fallback to .env if present.
loadEnv({ path: '.env.local' });
loadEnv();

async function main() {
  const s3Config = getS3Config();
  const storage = getObjectStorage();
  const result = await storage.ensureBucket();

  const endpointLabel = s3Config.endpoint ?? 'AWS S3 (default endpoint)';
  const statusLabel = result.created
    ? 'created private bucket'
    : 'verified existing private bucket';

  console.log(
    `[storage:init] Successfully ${statusLabel} "${result.bucket}" at ${endpointLabel} (pathStyle=${s3Config.forcePathStyle}).`,
  );
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : 'Unknown object storage initialization error.';
  console.error(`[storage:init] Failed: ${message}`);
  process.exit(1);
});
