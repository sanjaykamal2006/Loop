import { createClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { logger } from '@/lib/logger';
import { checkRateLimit, getClientIp } from '@/lib/rateLimit';
import type { Database } from '@/lib/database.types';

export const dynamic = 'force-dynamic';

function safeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

/**
 * Free-tier monitoring endpoint
 * Shows current usage vs Supabase/Vercel free tier limits
 * Protected by admin secret token.
 *
 * Fails closed: when the admin secret is not configured the route reports
 * "unavailable" without disclosing configuration details, wrong tokens are
 * rejected before any data is read, and upstream query failures never leak
 * raw database error messages.
 */
export async function GET(request: NextRequest) {
  // Dedicated secret only (REPORT_FRESH2 minor 11): the cleanup cron
  // secret must not unlock admin stats.
  const expectedToken = process.env.ADMIN_STATS_SECRET;

  // Brute-force throttle ahead of the bearer check, keyed by caller IP.
  const limit = await checkRateLimit(`admin-stats:${getClientIp(request)}`, 10, 10 * 60 * 1000);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: 'Too many requests' },
      { status: 429, headers: { 'Retry-After': String(limit.resetInSeconds), ...NO_STORE } }
    );
  }

  if (!expectedToken) {
    logger.error('admin/stats: ADMIN_STATS_SECRET is not configured');
    return NextResponse.json({ error: 'Service unavailable' }, { status: 503, headers: NO_STORE });
  }

  const authHeader = request.headers.get('authorization') || '';
  if (!safeCompare(authHeader, `Bearer ${expectedToken}`)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE });
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !supabaseServiceKey) {
    logger.error('admin/stats: Supabase service credentials are not configured');
    return NextResponse.json({ error: 'Service unavailable' }, { status: 503, headers: NO_STORE });
  }

  try {
    const supabase = createClient<Database>(supabaseUrl, supabaseServiceKey);

    // Fetch real counts in parallel. Label honesty: total_users counts
    // `profiles` rows (not auth accounts), and live_loops counts rides by
    // status only (open/started/active/in_progress) regardless of whether
    // departure has passed — expired-but-not-yet-cleaned rides stay
    // included until cleanup flips their status. Counting only
    // status='active' (the old code) missed most such rides, which sit
    // in 'open'.
    const LIVE_STATUSES = ['open', 'started', 'active', 'in_progress'] as const;
    const countOf = <T extends 'profiles' | 'loops' | 'messages' | 'loop_members'>(table: T) =>
      supabase.from(table).select('*', { count: 'exact', head: true });

    const [usersRes, loopsRes, liveLoopsRes, messagesRes, membersRes, ...byStatusRes] =
      await Promise.all([
        countOf('profiles'),
        countOf('loops'),
        countOf('loops').in('status', [...LIVE_STATUSES]),
        countOf('messages'),
        countOf('loop_members'),
        ...LIVE_STATUSES.map((status) => countOf('loops').eq('status', status)),
      ]);

    const allRes = [usersRes, loopsRes, liveLoopsRes, messagesRes, membersRes, ...byStatusRes];
    const failed = allRes.find((r) => r.error);
    if (failed?.error) {
      logger.error('admin/stats: count query failed:', failed.error.message);
      return NextResponse.json({ error: 'Upstream query failed' }, { status: 502, headers: NO_STORE });
    }

    const totalUsers = usersRes.count || 0;
    const totalLoops = loopsRes.count || 0;
    const liveLoops = liveLoopsRes.count || 0;
    const totalMessages = messagesRes.count || 0;
    const totalMembers = membersRes.count || 0;
    const loopsByStatus = Object.fromEntries(
      LIVE_STATUSES.map((status, i) => [status, byStatusRes[i]?.count || 0])
    );

    // Real counted rows only. This endpoint does not measure database size
    // (that needs pg_database_size via SQL), so it reports none — the old
    // rows x 1KB "estimated_size_mb" was invented and is gone.
    const totalRowsCounted = totalUsers + totalLoops + totalMessages + totalMembers;

    return NextResponse.json({
      timestamp: new Date().toISOString(),
      counts: {
        // Definitions, so the labels cannot overclaim: total_users =
        // profiles rows; live_loops = status in
        // open/started/active/in_progress, departure time ignored.
        note: 'total_users counts profiles rows, not auth accounts; live_loops counts open/started/active/in_progress status regardless of departure time (includes expired rides cleanup has not flipped yet).',
        total_users: totalUsers,
        total_loops: totalLoops,
        live_loops: liveLoops,
        // Deprecated alias: previously (wrongly) counted status='active'
        // only; now equals live_loops (same status-only definition above)
        // so existing consumers stay correct.
        active_loops: liveLoops,
        loops_by_status: loopsByStatus,
        total_messages: totalMessages,
        total_members: totalMembers,
      },
      database: {
        total_rows_counted: totalRowsCounted,
        size_mb: null,
        note: 'Row counts only; database size is not measured by this endpoint.',
      },
      free_tier_status: {
        database: 'unknown (size not measured here; check Supabase dashboard)',
        realtime: 'Postgres realtime channels in use; connection count not measured here',
        cleanup: 'pg_cron expire_old_loops/purge_old_data, with /api/cleanup as fallback trigger',
        image_compression: '384px max, 0.82 quality',
      },
    }, { headers: NO_STORE });
  } catch (error: unknown) {
    logger.error('admin/stats error:', error instanceof Error ? error.message : String(error));
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500, headers: NO_STORE });
  }
}
