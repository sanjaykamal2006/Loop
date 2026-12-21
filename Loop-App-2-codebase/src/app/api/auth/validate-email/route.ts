import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import type { Database } from '@/lib/database.types';
import {
  isAllowedInstitutionalEmail,
  INSTITUTIONAL_ERROR_MESSAGE,
  PLUS_ADDRESSING_ERROR_MESSAGE,
  hasPlusAddressing,
} from '@/lib/authConfig';
import { checkRateLimit, getClientIp } from '@/lib/rateLimit';
import { logger } from '@/lib/logger';
import { readJsonBody } from '@/lib/requestBody';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    // 1. IP Rate Limiting: 10 requests per 10 minutes per IP (Postgres shared rate limit + memory fallback)
    const clientIp = getClientIp(request);
    const rateLimit = await checkRateLimit(`validate-email:${clientIp}`, 10, 10 * 60 * 1000);

    if (!rateLimit.allowed) {
      return NextResponse.json(
        {
          allowed: false,
          reason: 'Too many requests. Please try again in a few minutes.',
          retryAfter: rateLimit.resetInSeconds,
        },
        {
          status: 429,
          headers: {
            'Retry-After': String(rateLimit.resetInSeconds),
            'X-RateLimit-Limit': '10',
            'X-RateLimit-Remaining': '0',
            'X-RateLimit-Reset': String(Math.ceil(rateLimit.resetAt / 1000)),
          },
        }
      );
    }

    const parsedBody = await readJsonBody(request, 2048);
    if (!parsedBody.ok) {
      return NextResponse.json(
        {
          allowed: false,
          reason:
            parsedBody.error === 'too_large'
              ? 'Request body too large.'
              : 'Please enter a valid email address.',
        },
        { status: parsedBody.error === 'too_large' ? 413 : 400 }
      );
    }
    const body: unknown = parsedBody.value;
    const rawEmail =
      body && typeof body === 'object' ? (body as { email?: unknown }).email : undefined;
    if (typeof rawEmail !== 'string') {
      return NextResponse.json(
        { allowed: false, reason: 'Please enter a valid email address.' },
        { status: 400 }
      );
    }
    const email = rawEmail.toLowerCase().trim();
    const isLogin = Boolean((body as { isLogin?: unknown }).isLogin);

    if (!email || !email.includes('@')) {
      return NextResponse.json(
        { allowed: false, reason: 'Please enter a valid email address.' },
        { status: 400 }
      );
    }

    // Plus-addressing check: Reject any email containing '+' in the local part
    if (hasPlusAddressing(email)) {
      return NextResponse.json(
        { allowed: false, reason: PLUS_ADDRESSING_ERROR_MESSAGE },
        { status: 400 }
      );
    }

    // 1. Existing users logging in: allow through to Supabase auth for credential verification.
    // This guarantees that any existing accounts created previously are unaffected.
    if (isLogin) {
      return NextResponse.json({ allowed: true });
    }

    // 2. Strict check for NEW signups:
    // A. Check static institutional domains & local whitelist (0ms)
    if (isAllowedInstitutionalEmail(email)) {
      return NextResponse.json({ allowed: true, type: 'authorized' });
    }

    // B. Check dynamic database table public.allowed_external_emails
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (supabaseUrl && serviceRoleKey) {
      try {
        const adminClient = createClient<Database>(supabaseUrl, serviceRoleKey, {
          auth: { autoRefreshToken: false, persistSession: false },
        });
        const { data: dbEntry } = await adminClient
          .from('allowed_external_emails')
          .select('email')
          .eq('email', email)
          .maybeSingle();

        if (dbEntry?.email) {
          return NextResponse.json({ allowed: true, type: 'whitelisted_db' });
        }
      } catch (dbErr) {
        logger.error('Error querying allowed_external_emails table:', dbErr);
      }
    }

    // 3. Reject all other signups (gmail, yahoo, spoof domains, etc.)
    return NextResponse.json(
      {
        allowed: false,
        reason: INSTITUTIONAL_ERROR_MESSAGE,
      },
      { status: 403 }
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown';
    logger.error('validate-email route exception:', message);
    return NextResponse.json(
      { allowed: false, error: 'Unable to validate email at this time. Please try again.' },
      { status: 500 }
    );
  }
}

