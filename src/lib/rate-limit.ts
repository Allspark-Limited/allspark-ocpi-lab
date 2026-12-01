import { config } from './config.ts';
import { db } from './db.ts';

export type RateLimitResult = {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: string;
};

// Client identity for bucketing. Forwarded headers are only trusted when the deployment explicitly
// sits behind a trusted proxy (LAB_TRUST_PROXY_HEADERS=true); otherwise everyone shares the
// 'unknown' bucket keyed per-route by callers, so spoofed headers cannot bypass the limit.
export function rateLimitKey(request: Request): string {
  const trusted = config().LAB_TRUST_PROXY_HEADERS;
  if (trusted) {
    const forwarded = request.headers.get('x-forwarded-for');
    const first = forwarded?.split(',')[0]?.trim();
    if (first) return `fwd:${first}`;
    const realIp = request.headers.get('x-real-ip')?.trim();
    if (realIp) return `fwd:${realIp}`;
  }
  return 'unknown';
}

export function rateLimitExceededResponse(limit: RateLimitResult) {
  const retryAfter = Math.max(1, Math.ceil((new Date(limit.resetAt).getTime() - Date.now()) / 1000));
  return new Response(JSON.stringify({ error: 'rate_limit_exceeded', retryAfterSeconds: retryAfter }), {
    status: 429,
    headers: { 'content-type': 'application/json', 'retry-after': String(retryAfter) },
  });
}

// Durable, Postgres-backed fixed-window limiter. Counts survive restarts and are shared across all
// app instances, unlike an in-memory Map.
export async function rateLimit(key: string, options?: { limit?: number; windowSeconds?: number }): Promise<RateLimitResult> {
  const limit = options?.limit ?? config().LAB_MAX_REQUESTS_PER_MINUTE;
  const windowSeconds = options?.windowSeconds ?? 60;
  const sql = db();
  const rows = await sql<({ allowed: boolean; remaining: number; reset_at: Date })[]>`
    select allowed, remaining, reset_at from lab_private.rate_limit_consume(${key}, ${limit}, ${windowSeconds})`;
  const row = rows[0];
  return {
    allowed: row.allowed,
    limit,
    remaining: row.remaining,
    resetAt: new Date(row.reset_at).toISOString(),
  };
}
