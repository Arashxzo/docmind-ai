import { lt, sql } from 'drizzle-orm';
import { getRateLimitConfig } from '@/lib/config/env';
import { getDb } from '@/lib/db';
import { rateLimits } from '@/lib/db/schema';
import { logSecurityEvent } from './logger';

export interface RateLimitCheckResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
  resetAtMs: number;
  backend: 'postgres' | 'memory' | 'disabled';
}

export class RateLimitError extends Error {
  readonly code = 'RATE_LIMITED';
  readonly limit: number;
  readonly remaining = 0;
  readonly retryAfterSeconds: number;
  readonly resetAtMs: number;

  constructor(params: {
    message?: string;
    limit: number;
    retryAfterSeconds: number;
    resetAtMs: number;
  }) {
    super(
      params.message ??
        `Too many requests. Please retry after ${params.retryAfterSeconds} second(s).`,
    );
    this.name = 'RateLimitError';
    this.limit = params.limit;
    this.retryAfterSeconds = params.retryAfterSeconds;
    this.resetAtMs = params.resetAtMs;
  }
}

export interface RateLimitStoreExecutor {
  incrementBucket(params: {
    bucketKey: string;
    windowMs: number;
    nowMs: number;
  }): Promise<{ hitCount: number; expiresAtMs: number }>;
  pruneExpired?(nowMs: number): Promise<void>;
}

const memoryBuckets = new Map<string, number[]>();
let opsSincePrune = 0;
let loggedFallbackWarning = false;

export function checkInMemorySlidingWindow(params: {
  bucketKey: string;
  limit: number;
  windowMs: number;
  nowMs?: number;
}): RateLimitCheckResult {
  const now = params.nowMs ?? Date.now();
  const windowStart = now - params.windowMs;
  const timestamps = (memoryBuckets.get(params.bucketKey) ?? []).filter((ts) => ts > windowStart);

  if (timestamps.length >= params.limit) {
    const oldest = timestamps[0] ?? now;
    const resetAtMs = oldest + params.windowMs;
    const retryAfterMs = Math.max(1_000, resetAtMs - now);
    memoryBuckets.set(params.bucketKey, timestamps);
    return {
      allowed: false,
      limit: params.limit,
      remaining: 0,
      retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      resetAtMs,
      backend: 'memory',
    };
  }

  timestamps.push(now);
  memoryBuckets.set(params.bucketKey, timestamps);

  if (memoryBuckets.size > 5_000) {
    for (const [key, list] of memoryBuckets.entries()) {
      if (list.every((ts) => ts <= windowStart)) {
        memoryBuckets.delete(key);
      }
    }
  }

  const oldest = timestamps[0] ?? now;
  return {
    allowed: true,
    limit: params.limit,
    remaining: Math.max(0, params.limit - timestamps.length),
    retryAfterSeconds: 0,
    resetAtMs: oldest + params.windowMs,
    backend: 'memory',
  };
}

export const postgresRateLimitExecutor: RateLimitStoreExecutor = {
  async incrementBucket({ bucketKey, windowMs, nowMs }) {
    const db = getDb();
    const nowDate = new Date(nowMs);
    const nextExpiresDate = new Date(nowMs + windowMs);

    const rows = await db
      .insert(rateLimits)
      .values({
        bucketKey,
        windowStart: nowDate,
        hitCount: 1,
        expiresAt: nextExpiresDate,
        updatedAt: nowDate,
      })
      .onConflictDoUpdate({
        target: rateLimits.bucketKey,
        set: {
          hitCount: sql`CASE WHEN ${rateLimits.expiresAt} <= ${nowDate} THEN 1 ELSE ${rateLimits.hitCount} + 1 END`,
          windowStart: sql`CASE WHEN ${rateLimits.expiresAt} <= ${nowDate} THEN ${nowDate} ELSE ${rateLimits.windowStart} END`,
          expiresAt: sql`CASE WHEN ${rateLimits.expiresAt} <= ${nowDate} THEN ${nextExpiresDate} ELSE ${rateLimits.expiresAt} END`,
          updatedAt: nowDate,
        },
      })
      .returning({
        hitCount: rateLimits.hitCount,
        expiresAt: rateLimits.expiresAt,
      });

    const row = rows[0];
    return {
      hitCount: Number(row?.hitCount ?? 1),
      expiresAtMs: row?.expiresAt ? row.expiresAt.getTime() : nowMs + windowMs,
    };
  },

  async pruneExpired(nowMs: number) {
    const db = getDb();
    await db.delete(rateLimits).where(lt(rateLimits.expiresAt, new Date(nowMs)));
  },
};

export function extractClientIp(request: Request): string {
  const xff = request.headers.get('x-forwarded-for');
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) {
      return first.replace(/[^a-fA-F0-9.:]/g, '').slice(0, 64) || 'unknown';
    }
  }
  const realIp = request.headers.get('x-real-ip')?.trim();
  if (realIp) {
    return realIp.replace(/[^a-fA-F0-9.:]/g, '').slice(0, 64) || 'unknown';
  }
  return 'unknown';
}

export async function checkDistributedRateLimit(params: {
  bucketKey: string;
  limit: number;
  windowMs: number;
  nowMs?: number;
  executor?: RateLimitStoreExecutor;
  forceDatabase?: boolean;
}): Promise<RateLimitCheckResult> {
  const nowMs = params.nowMs ?? Date.now();
  const shouldUsePostgres =
    Boolean(params.executor) ||
    Boolean(params.forceDatabase) ||
    Boolean(process.env.DATABASE_URL?.trim());

  if (!shouldUsePostgres) {
    return checkInMemorySlidingWindow({
      bucketKey: params.bucketKey,
      limit: params.limit,
      windowMs: params.windowMs,
      nowMs,
    });
  }

  const executor = params.executor ?? postgresRateLimitExecutor;

  try {
    const { hitCount, expiresAtMs } = await executor.incrementBucket({
      bucketKey: params.bucketKey,
      windowMs: params.windowMs,
      nowMs,
    });

    opsSincePrune += 1;
    if (opsSincePrune >= 250 && executor.pruneExpired) {
      opsSincePrune = 0;
      void executor.pruneExpired(nowMs).catch(() => undefined);
    }

    if (hitCount > params.limit) {
      const retryAfterMs = Math.max(1_000, expiresAtMs - nowMs);
      return {
        allowed: false,
        limit: params.limit,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
        resetAtMs: expiresAtMs,
        backend: 'postgres',
      };
    }

    return {
      allowed: true,
      limit: params.limit,
      remaining: Math.max(0, params.limit - hitCount),
      retryAfterSeconds: 0,
      resetAtMs: expiresAtMs,
      backend: 'postgres',
    };
  } catch (err) {
    if (!loggedFallbackWarning) {
      loggedFallbackWarning = true;
      logSecurityEvent('warn', 'rate_limit_postgres_fallback', {
        reason: err instanceof Error ? err.message : 'Database rate limit unavailable',
      });
    }
    return checkInMemorySlidingWindow({
      bucketKey: params.bucketKey,
      limit: params.limit,
      windowMs: params.windowMs,
      nowMs,
    });
  }
}

export async function enforceRateLimit(params: {
  request: Request;
  scope:
    | 'auth'
    | 'chat'
    | 'upload'
    | 'ingestion'
    | 'embedding'
    | 'ocr'
    | 'provider_test'
    | 'search';
  userId?: string;
  limitOverride?: number;
  windowMsOverride?: number;
  executor?: RateLimitStoreExecutor;
}): Promise<RateLimitCheckResult> {
  const cfg = getRateLimitConfig();
  const limitByScope: Record<typeof params.scope, number> = {
    auth: cfg.authLimit,
    chat: cfg.chatLimit,
    upload: cfg.uploadLimit,
    ingestion: cfg.ingestionLimit,
    embedding: cfg.embeddingLimit,
    ocr: cfg.ocrLimit,
    provider_test: cfg.providerTestLimit,
    search: cfg.searchLimit,
  };

  const limit = params.limitOverride ?? limitByScope[params.scope];
  const windowMs = params.windowMsOverride ?? cfg.windowMs;

  if (!cfg.enabled) {
    return {
      allowed: true,
      limit,
      remaining: limit,
      retryAfterSeconds: 0,
      resetAtMs: Date.now() + windowMs,
      backend: 'disabled',
    };
  }

  const subject = params.userId ? `user:${params.userId}` : `ip:${extractClientIp(params.request)}`;
  const bucketKey = `${params.scope}:${subject}`;

  const result = await checkDistributedRateLimit({
    bucketKey,
    limit,
    windowMs,
    executor: params.executor,
  });

  if (!result.allowed) {
    logSecurityEvent('warn', 'rate_limit_exceeded', {
      scope: params.scope,
      subject,
      limit: result.limit,
      retryAfterSeconds: result.retryAfterSeconds,
      backend: result.backend,
    });
    throw new RateLimitError({
      limit: result.limit,
      retryAfterSeconds: result.retryAfterSeconds,
      resetAtMs: result.resetAtMs,
    });
  }

  return result;
}

export function buildRateLimitHeaders(result: {
  limit: number;
  remaining: number;
  retryAfterSeconds?: number;
  resetAtMs: number;
}): Record<string, string> {
  const headers: Record<string, string> = {
    'X-RateLimit-Limit': String(result.limit),
    'X-RateLimit-Remaining': String(result.remaining),
    'X-RateLimit-Reset': String(Math.ceil(result.resetAtMs / 1000)),
  };
  if (result.retryAfterSeconds && result.retryAfterSeconds > 0) {
    headers['Retry-After'] = String(result.retryAfterSeconds);
  }
  return headers;
}

export function resetDistributedRateLimitsForTest(): void {
  memoryBuckets.clear();
  opsSincePrune = 0;
  loggedFallbackWarning = false;
}
