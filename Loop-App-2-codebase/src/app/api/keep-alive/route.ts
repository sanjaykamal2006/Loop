import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { logger } from '@/lib/logger';
import { checkRateLimit, getClientIp } from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';

// A health endpoint must fail fast: if Supabase is unreachable, return 503
// within seconds instead of hanging until the monitor gives up.
const UPSTREAM_TIMEOUT_MS = 3000;
const TIMEOUT = Symbol('upstream-timeout');

async function withUpstreamTimeout<T>(query: PromiseLike<T>): Promise<T | typeof TIMEOUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve(query),
      new Promise<typeof TIMEOUT>((resolve) => {
        timer = setTimeout(() => resolve(TIMEOUT), UPSTREAM_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function GET(request: NextRequest) {
  const start = Date.now();

  // Health endpoint is public: cap abusive polling while leaving ample room for
  // the 15-minute uptime monitor (30 requests / 5 minutes per IP).
  const limit = await checkRateLimit(`keep-alive:${getClientIp(request)}`, 30, 5 * 60 * 1000);
  if (!limit.allowed) {
    return NextResponse.json(
      { status: 'rate_limited' },
      { status: 429, headers: { 'Retry-After': String(limit.resetInSeconds) } }
    );
  }

  try {
    // 1. Least-privilege check: public.health_check() RPC
    // Tests database connectivity without querying sensitive user/ride tables
    const rpcResult = await withUpstreamTimeout(supabase.rpc('health_check'));
    if (rpcResult === TIMEOUT) {
      return NextResponse.json(
        { status: 'unhealthy', message: 'Database health check timed out' },
        { status: 503 }
      );
    }
    const { data: rpcData, error: rpcError } = rpcResult;

    const isHealthy = Boolean(
      typeof rpcData === 'object' &&
      rpcData !== null &&
      !Array.isArray(rpcData) &&
      (rpcData as { status?: string }).status === 'healthy'
    );

    if (!rpcError && isHealthy) {
      const duration = Date.now() - start;
      return NextResponse.json({
        status: 'healthy',
        message: 'Database connection ping successful',
        durationMs: duration,
        timestamp: new Date().toISOString(),
      });
    }

    // 2. Fallback: Ping public loops table using standard client (least privilege, no service role key)
    const pingResult = await withUpstreamTimeout(
      supabase.from('loops').select('id').limit(1)
    );
    if (pingResult === TIMEOUT) {
      return NextResponse.json(
        { status: 'unhealthy', message: 'Database health check timed out' },
        { status: 503 }
      );
    }
    const { error: pingError } = pingResult;

    if (!pingError) {
      const duration = Date.now() - start;
      return NextResponse.json({
        status: 'healthy',
        message: 'Database ping successful',
        durationMs: duration,
        timestamp: new Date().toISOString(),
      });
    }

    // If both failed, return safe failure without leaking internal details
    return NextResponse.json(
      {
        status: 'unhealthy',
        message: 'Database health check failed',
      },
      { status: 503 }
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    logger.error('Keep-alive ping exception:', message);
    return NextResponse.json(
      {
        status: 'error',
        message: 'Keep-alive service error',
      },
      { status: 500 }
    );
  }
}
