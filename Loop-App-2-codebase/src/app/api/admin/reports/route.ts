import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { logger } from '@/lib/logger';
import { checkRateLimit, getClientIp } from '@/lib/rateLimit';
import { readJsonBody } from '@/lib/requestBody';
import { dispatchNotificationOutbox } from '@/lib/notificationOutbox';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function safeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Admin review queue for rider reports + shared-driver reports
 * (REPORT_FRESH2 M7/M8). This is the operation behind the in-app
 * "pending review" copy: best-effort, no SLA, run by the owner with
 * curl (runbook in docs/OPERATIONS.md).
 *
 * Auth: dedicated ADMIN_REPORTS_SECRET bearer only — no fallback to
 * CLEANUP_CRON_SECRET / ADMIN_STATS_SECRET / the service-role key.
 * Unset secret fails closed with 503. All reads/writes use the
 * service-role client; moderation goes through the service-role-only
 * RPCs from 20261132 so unhide/remove + report resolution is atomic.
 *
 * GET  /api/admin/reports?status=open|resolved|all&limit=50
 *   Oldest first. Includes hidden driver listings (even when their
 *   reports aged out) and display names/reg-nos for the people named,
 *   so the queue is actionable without raw SQL. limit caps at 100 per
 *   list; `truncated` flags when a list hit the cap.
 * POST /api/admin/reports
 *   { action: "resolve_user_report", reportId, resolution: "actioned"|"dismissed" }
 *   { action: "resolve_driver_report", reportId, resolution: "restored"|"removed"|"dismissed" }
 *   { action: "moderate_driver", driverId, driverAction: "restore"|"remove"|"keep_hidden" }
 *   { action: "ban_user", userId, reason?, days? }  -- sanction + Auth ban
 *   { action: "lift_ban", userId }                  -- lift sanction + Auth unban
 *   { action: "purge" }  -- run the retention purge now
 * GET also returns recent warnings + active sanctions (20261134), and
 * withdrawn reports never appear in the queue.
 */

// Untyped client: the generated Database type lags 20261132 (resolution
// columns, admin RPCs, shared_trusted_drivers). Row shapes are declared
// locally below and validated by the integration tests.
type AdminClient = SupabaseClient;

async function authorize(
  request: NextRequest
): Promise<{ client: AdminClient } | { response: NextResponse }> {
  const limit = await checkRateLimit(
    `admin-reports:${getClientIp(request)}`,
    10,
    10 * 60 * 1000
  );
  if (!limit.allowed) {
    return {
      response: NextResponse.json(
        { error: 'Too many requests' },
        { status: 429, headers: { 'Retry-After': String(limit.resetInSeconds), ...NO_STORE } }
      ),
    };
  }

  const expectedToken = process.env.ADMIN_REPORTS_SECRET;
  if (!expectedToken) {
    logger.error('admin/reports: ADMIN_REPORTS_SECRET is not configured');
    return {
      response: NextResponse.json(
        { error: 'Service unavailable' },
        { status: 503, headers: NO_STORE }
      ),
    };
  }

  const authHeader = request.headers.get('authorization') || '';
  if (!safeCompare(authHeader, `Bearer ${expectedToken}`)) {
    return {
      response: NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401, headers: NO_STORE }
      ),
    };
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseServiceKey) {
    logger.error('admin/reports: Supabase service credentials are not configured');
    return {
      response: NextResponse.json(
        { error: 'Service unavailable' },
        { status: 503, headers: NO_STORE }
      ),
    };
  }

  return {
    client: createClient(supabaseUrl, supabaseServiceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    }) as AdminClient,
  };
}

interface UserReportRow {
  id: string;
  reporter_id: string;
  reported_id: string;
  category: string;
  note: string | null;
  loop_id: string | null;
  created_at: string;
  resolved_at: string | null;
  resolution: string | null;
}

interface DriverReportRow {
  id: string;
  driver_id: string | null;
  reporter_id: string | null;
  reason: string | null;
  created_at: string;
  resolved_at: string | null;
  resolution: string | null;
}

interface HiddenDriverRow {
  id: string;
  driver_name: string;
  vehicle_type: string | null;
  phone_number: string;
  added_by: string | null;
  created_at: string;
}

export async function GET(request: NextRequest) {
  const auth = await authorize(request);
  if ('response' in auth) return auth.response;
  const supabase = auth.client;

  const statusParam = request.nextUrl.searchParams.get('status') ?? 'open';
  if (!['open', 'resolved', 'all'].includes(statusParam)) {
    return NextResponse.json(
      { error: 'status must be open, resolved or all' },
      { status: 400, headers: NO_STORE }
    );
  }
  const limitParam = Number(request.nextUrl.searchParams.get('limit') ?? '50');
  const limit =
    Number.isFinite(limitParam) && limitParam > 0
      ? Math.min(Math.floor(limitParam), 100)
      : 50;

  try {
    let userQuery = supabase
      .from('user_reports')
      .select('id, reporter_id, reported_id, category, note, loop_id, created_at, resolved_at, resolution, withdrawn_at, counted_at')
      .is('withdrawn_at', null)
      .order('created_at', { ascending: true })
      .limit(limit);
    let driverQuery = supabase
      .from('shared_driver_reports')
      .select('id, driver_id, reporter_id, reason, created_at, resolved_at, resolution')
      .order('created_at', { ascending: true })
      .limit(limit);
    if (statusParam === 'open') {
      userQuery = userQuery.is('resolved_at', null);
      driverQuery = driverQuery.is('resolved_at', null);
    } else if (statusParam === 'resolved') {
      userQuery = userQuery.not('resolved_at', 'is', null);
      driverQuery = driverQuery.not('resolved_at', 'is', null);
    }

    const [userRes, driverRes, hiddenRes, warningsRes, sanctionsRes] = await Promise.all([
      userQuery,
      driverQuery,
      supabase
        .from('shared_trusted_drivers')
        .select('id, driver_name, vehicle_type, phone_number, added_by, created_at')
        .eq('is_hidden', true)
        .order('created_at', { ascending: true })
        .limit(limit),
      supabase
        .from('trust_warnings')
        .select('id, subject_id, points_at_warning, source_kinds, created_at, acknowledged_at')
        .order('created_at', { ascending: false })
        .limit(limit),
      supabase
        .from('user_sanctions')
        .select('id, user_id, kind, reason, created_at, expires_at, lifted_at')
        .is('lifted_at', null)
        .order('created_at', { ascending: false })
        .limit(limit),
    ]);

    const failed = [userRes, driverRes, hiddenRes, warningsRes, sanctionsRes].find((r) => r.error);
    if (failed?.error) {
      logger.error('admin/reports: queue query failed:', failed.error.message);
      return NextResponse.json(
        { error: 'Upstream query failed' },
        { status: 502, headers: NO_STORE }
      );
    }

    const userReports = (userRes.data ?? []) as UserReportRow[];
    const driverReports = (driverRes.data ?? []) as DriverReportRow[];
    const hiddenDrivers = (hiddenRes.data ?? []) as HiddenDriverRow[];

    // Names/reg-nos for everyone named in the queue, so a report is
    // actionable without a second lookup. Service-role only surface.
    const personIds = [
      ...new Set(
        [
          ...userReports.flatMap((r) => [r.reporter_id, r.reported_id]),
          ...driverReports.map((r) => r.reporter_id),
          ...hiddenDrivers.map((d) => d.added_by),
          ...((warningsRes.data ?? []) as { subject_id: string }[]).map((w) => w.subject_id),
          ...((sanctionsRes.data ?? []) as { user_id: string }[]).map((x) => x.user_id),
        ].filter((id): id is string => Boolean(id))
      ),
    ];
    const people: Record<string, { display_name: string | null; reg_no: string | null }> = {};
    if (personIds.length > 0) {
      const { data: profiles, error: profilesError } = await supabase
        .from('profiles')
        .select('id, display_name, reg_no')
        .in('id', personIds);
      if (profilesError) {
        logger.error('admin/reports: profile lookup failed:', profilesError.message);
        return NextResponse.json(
          { error: 'Upstream query failed' },
          { status: 502, headers: NO_STORE }
        );
      }
      for (const p of profiles ?? []) {
        people[p.id] = { display_name: p.display_name, reg_no: p.reg_no };
      }
    }

    return NextResponse.json(
      {
        status: statusParam,
        limit,
        truncated:
          userReports.length >= limit ||
          driverReports.length >= limit ||
          hiddenDrivers.length >= limit,
        retention:
          'Resolved reports are purged 90 days after resolution; unresolved reports 180 days after filing. Purging never unhides a driver listing.',
        user_reports: userReports,
        driver_reports: driverReports,
        hidden_drivers: hiddenDrivers,
        recent_warnings: warningsRes.data ?? [],
        active_sanctions: sanctionsRes.data ?? [],
        people,
      },
      { headers: NO_STORE }
    );
  } catch (error: unknown) {
    logger.error(
      'admin/reports GET error:',
      error instanceof Error ? error.message : String(error)
    );
    return NextResponse.json(
      { error: 'Internal Server Error' },
      { status: 500, headers: NO_STORE }
    );
  }
}

export async function POST(request: NextRequest) {
  const auth = await authorize(request);
  if ('response' in auth) return auth.response;
  const supabase = auth.client;

  const parsed = await readJsonBody(request, 4096);
  if (!parsed.ok) {
    return NextResponse.json(
      { error: parsed.error === 'too_large' ? 'Request body too large' : 'Invalid JSON' },
      { status: parsed.error === 'too_large' ? 413 : 400, headers: NO_STORE }
    );
  }
  const body = (parsed.value ?? {}) as Record<string, unknown>;
  const action = body.action;

  const badRequest = (error: string) =>
    NextResponse.json({ error }, { status: 400, headers: NO_STORE });

  try {
    if (action === 'purge') {
      const { data, error } = await supabase.rpc('purge_old_reports');
      if (error) {
        logger.error('admin/reports: purge failed:', error.message);
        return NextResponse.json(
          { error: 'Upstream query failed' },
          { status: 502, headers: NO_STORE }
        );
      }
      return NextResponse.json({ success: true, purge: data }, { headers: NO_STORE });
    }

    if (action === 'resolve_user_report') {
      const { reportId, resolution } = body;
      if (typeof reportId !== 'string' || !UUID_RE.test(reportId)) {
        return badRequest('reportId must be a UUID');
      }
      if (resolution !== 'actioned' && resolution !== 'dismissed') {
        return badRequest('resolution must be actioned or dismissed');
      }
      const { data, error } = await supabase.rpc('admin_resolve_user_report', {
        p_report_id: reportId,
        p_resolution: resolution,
      });
      if (error) {
        logger.error('admin/reports: resolve_user_report failed:', error.message);
        return NextResponse.json(
          { error: 'Upstream query failed' },
          { status: 502, headers: NO_STORE }
        );
      }
      // false = unknown id or already resolved; not an error, but say so.
      return NextResponse.json(
        { success: true, resolved: data === true },
        { headers: NO_STORE }
      );
    }

    if (action === 'resolve_driver_report') {
      const { reportId, resolution } = body;
      if (typeof reportId !== 'string' || !UUID_RE.test(reportId)) {
        return badRequest('reportId must be a UUID');
      }
      if (!['restored', 'removed', 'dismissed'].includes(resolution as string)) {
        return badRequest('resolution must be restored, removed or dismissed');
      }
      const { data, error } = await supabase.rpc('admin_resolve_driver_report', {
        p_report_id: reportId,
        p_resolution: resolution,
      });
      if (error) {
        logger.error('admin/reports: resolve_driver_report failed:', error.message);
        return NextResponse.json(
          { error: 'Upstream query failed' },
          { status: 502, headers: NO_STORE }
        );
      }
      return NextResponse.json({ success: true, result: data }, { headers: NO_STORE });
    }

    if (action === 'moderate_driver') {
      const { driverId, driverAction } = body;
      if (typeof driverId !== 'string' || !UUID_RE.test(driverId)) {
        return badRequest('driverId must be a UUID');
      }
      if (!['restore', 'remove', 'keep_hidden'].includes(driverAction as string)) {
        return badRequest('driverAction must be restore, remove or keep_hidden');
      }
      const { data, error } = await supabase.rpc('admin_moderate_driver', {
        p_driver_id: driverId,
        p_action: driverAction,
      });
      if (error) {
        logger.error('admin/reports: moderate_driver failed:', error.message);
        return NextResponse.json(
          { error: 'Upstream query failed' },
          { status: 502, headers: NO_STORE }
        );
      }
      return NextResponse.json({ success: true, result: data }, { headers: NO_STORE });
    }

    if (action === 'ban_user' || action === 'lift_ban') {
      const { userId } = body;
      if (typeof userId !== 'string' || !UUID_RE.test(userId)) {
        return badRequest('userId must be a UUID');
      }
      if (action === 'ban_user') {
        const reason =
          typeof body.reason === 'string' ? body.reason.slice(0, 500) : null;
        const days =
          typeof body.days === 'number' && Number.isFinite(body.days) && body.days > 0
            ? Math.min(Math.floor(body.days), 3650)
            : null;
        const { data, error } = await supabase.rpc('admin_ban_user', {
          p_user_id: userId,
          p_reason: reason,
          p_days: days,
        });
        if (error) {
          logger.error('admin/reports: ban_user failed:', error.message);
          return NextResponse.json(
            { error: 'Upstream query failed' },
            { status: 502, headers: NO_STORE }
          );
        }
        // DB sanction freezes participation writes immediately; the
        // Auth ban stops sign-in/refresh. An already-issued access
        // token stays usable until expiry (~1h) for reads.
        const { error: authError } = await supabase.auth.admin.updateUserById(userId, {
          ban_duration: days ? `${days * 24}h` : '876000h',
        });
        void dispatchNotificationOutbox(supabase as never, 50);
        return NextResponse.json(
          {
            success: true,
            sanction_id: data,
            auth_banned: !authError,
            ...(authError
              ? { auth_error: 'DB sanction applied but Auth ban failed; whitelist sync will retry it.' }
              : {}),
          },
          { headers: NO_STORE }
        );
      }
      const { data, error } = await supabase.rpc('admin_lift_ban', {
        p_user_id: userId,
      });
      if (error) {
        logger.error('admin/reports: lift_ban failed:', error.message);
        return NextResponse.json(
          { error: 'Upstream query failed' },
          { status: 502, headers: NO_STORE }
        );
      }
      // Only unban in Auth when no other ACTIVE sanction remains (an
      // expired-but-unlifted row must not block the unban) and the
      // whitelist would allow them anyway — whitelist sync owns
      // external-account ban state and will re-ban a revoked external
      // on its next run regardless, and now also lifts leftover
      // sanction bans on institutional accounts.
      const { data: remaining } = await supabase
        .from('user_sanctions')
        .select('id')
        .eq('user_id', userId)
        .is('lifted_at', null)
        .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`)
        .limit(1);
      let authUnbanned = false;
      if (!remaining || remaining.length === 0) {
        const { error: authError } = await supabase.auth.admin.updateUserById(userId, {
          ban_duration: 'none',
        });
        authUnbanned = !authError;
      }
      void dispatchNotificationOutbox(supabase as never, 50);
      return NextResponse.json(
        { success: true, lifted: data === true, auth_unbanned: authUnbanned },
        { headers: NO_STORE }
      );
    }

    return badRequest(
      'action must be resolve_user_report, resolve_driver_report, moderate_driver, ban_user, lift_ban or purge'
    );
  } catch (error: unknown) {
    logger.error(
      'admin/reports POST error:',
      error instanceof Error ? error.message : String(error)
    );
    return NextResponse.json(
      { error: 'Internal Server Error' },
      { status: 500, headers: NO_STORE }
    );
  }
}
