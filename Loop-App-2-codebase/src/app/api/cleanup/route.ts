import { createClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { checkRateLimit, getClientIp } from '@/lib/rateLimit';
import crypto from 'crypto';
import type { Database } from '@/lib/database.types';

export const dynamic = 'force-dynamic';

function safeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// Free tier optimization: Delete rides older than 7 days to reduce database storage.
//
// NOTE: production maintenance already runs through pg_cron
// (expire_old_loops / cleanup_unconfirmed_users / purge_old_data). This
// endpoint is the fallback/manual trigger (GitHub Action) and fails closed
// when no maintenance bearer is configured. It runs the same expiry/purge
// RPCs as pg_cron, so the fallback actually expires rides.
//
// Bearer policy: the dedicated CLEANUP_CRON_SECRET is the only credential.
// The service-role key is never accepted as a bearer here (it was, while no
// dedicated secret was configured — that fallback is removed, so the
// powerful key must not live in the cron's secrets). When the dedicated
// secret is unset the route fails closed with 503. Internal errors are
// logged, never returned.
export async function POST(request: NextRequest) {
  try {
    // Brute-force throttle ahead of the bearer check, keyed by caller IP
    // (scheduled GitHub Action calls arrive daily — a 10/10min IP budget is ample).
    const limit = await checkRateLimit(`cleanup:${getClientIp(request)}`, 10, 10 * 60 * 1000);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: 'Too many requests' },
        { status: 429, headers: { 'Retry-After': String(limit.resetInSeconds) } }
      );
    }

    const authHeader = request.headers.get('authorization') || '';
    const cronSecret = process.env.CLEANUP_CRON_SECRET;

    if (!cronSecret) {
      logger.error('cleanup: CLEANUP_CRON_SECRET is not configured; refusing to run (service-role key is not accepted as a bearer)');
      return NextResponse.json({ error: 'Service unavailable' }, { status: 503 });
    }

    const authorized = safeCompare(authHeader, `Bearer ${cronSecret}`);
    if (!authorized) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !supabaseServiceKey) {
      logger.error('cleanup: Supabase service credentials are not configured');
      return NextResponse.json({ error: 'Service unavailable' }, { status: 503 });
    }

    const supabase = createClient<Database>(supabaseUrl, supabaseServiceKey);

    const intentsPromise = typeof supabase.from === 'function'
      ? supabase.from('ride_intents').delete().lt('expires_at', new Date().toISOString())
      : Promise.resolve({ error: null });

    // Expiry first, then purge (purge_old_data also expires internally;
    // both are idempotent, matching the pg_cron pair). Without these calls
    // the GitHub Action fallback never expired a ride.
    const { error: expireError } = await supabase.rpc('expire_old_loops');
    const { error: purgeError } = expireError
      ? { error: null }
      : await supabase.rpc('purge_old_data');

    const [{ error: ridesError }, { error: unconfirmedError }, intentsResult] = await Promise.all([
      supabase.rpc('cleanup_old_rides'),
      supabase.rpc('cleanup_unconfirmed_users'),
      intentsPromise,
    ]);
    const intentsError = intentsResult?.error ?? null;

    if (expireError || purgeError || ridesError || unconfirmedError || intentsError) {
      const errMsg = [expireError?.message, purgeError?.message, ridesError?.message, unconfirmedError?.message, intentsError?.message].filter(Boolean).join(' ');
      logger.error('Cleanup error:', errMsg);
      return NextResponse.json({
        success: false,
        error: 'Cleanup failed',
      }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      message: 'Expired rides ended, old data purged, unconfirmed users and expired ride wants cleaned up successfully',
      timestamp: new Date().toISOString(),
    });
  } catch (error: unknown) {
    logger.error('Cleanup route error:', error);
    return NextResponse.json({
      success: false,
      error: 'Internal Server Error',
    }, { status: 500 });
  }
}

export async function GET() {
  return NextResponse.json({ error: 'Method Not Allowed' }, { status: 405 });
}
