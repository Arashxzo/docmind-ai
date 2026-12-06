const buckets = new Map<string, number[]>();

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * Lightweight self-hosted per-user sliding-window rate limiter.
 * Protects online BYO LLM endpoints from accidental request loops or abuse.
 */
export function checkUserRateLimit(params: {
  key: string;
  limit: number;
  windowMs: number;
  nowMs?: number;
}): RateLimitResult {
  const now = params.nowMs ?? Date.now();
  const windowStart = now - params.windowMs;
  const timestamps = (buckets.get(params.key) ?? []).filter((ts) => ts > windowStart);

  if (timestamps.length >= params.limit) {
    const oldest = timestamps[0] ?? now;
    const retryAfterMs = Math.max(1_000, oldest + params.windowMs - now);
    buckets.set(params.key, timestamps);
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
    };
  }

  timestamps.push(now);
  buckets.set(params.key, timestamps);

  // Periodically prune stale buckets to prevent unbounded memory growth
  if (buckets.size > 5_000) {
    for (const [bucketKey, list] of buckets.entries()) {
      if (list.every((ts) => ts <= windowStart)) {
        buckets.delete(bucketKey);
      }
    }
  }

  return {
    allowed: true,
    remaining: Math.max(0, params.limit - timestamps.length),
    retryAfterSeconds: 0,
  };
}

export function resetRateLimitsForTest(): void {
  buckets.clear();
}
