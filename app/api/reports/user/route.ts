import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { createClient } from '@supabase/supabase-js';
import { cookies } from 'next/headers';
import type { CookieOptions } from '@supabase/ssr';
import { buildUserReport } from '@/lib/reports/userReport';
import type { UserReportInput } from '@/lib/reports/userReportCore';

export const dynamic = 'force-dynamic';

const LEADER_ROLES = ['admin', 'Manager', 'CS Team Leader', 'Tech Team Leader'];

/**
 * GET /api/reports/user?userId=&from=&to=
 *
 * One team member's report over a date range, as a formatted Excel file:
 * day by day, today's summary and analysis, their calls, and the clients they
 * worked. Days are Cairo days. A leader may request any member of their own
 * org; a rep may request only their own.
 */
export async function GET(request: NextRequest) {
  const cookieStore = cookies();
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        get(name: string) { return cookieStore.get(name)?.value; },
        set(name: string, value: string, options: CookieOptions) {
          try { cookieStore.set({ name, value, ...options }); } catch { /* noop */ }
        },
        remove(name: string, options: CookieOptions) {
          try { cookieStore.set({ name, value: '', ...options }); } catch { /* noop */ }
        },
      },
    },
  );

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { data: caller } = await supabase
    .from('profiles')
    .select('role, org_id')
    .eq('id', user.id)
    .single();

  const { searchParams } = new URL(request.url);
  const userId = searchParams.get('userId');
  const from = searchParams.get('from');
  const to = searchParams.get('to');

  if (!userId || !from || !to || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
    return NextResponse.json({ error: 'userId, from and to are required' }, { status: 400 });
  }

  // A leader exports anyone in their own org; anyone else may export only
  // themselves, which is the download button on /my-report. Same file either
  // way, and the org check below still applies to both.
  const isSelf = userId === user.id;
  if (!caller || (!isSelf && !LEADER_ROLES.includes(caller.role))) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  // Cairo days (Egypt is UTC+2 all year).
  const fromISO = new Date(`${from}T00:00:00+02:00`).toISOString();
  const toISO = new Date(`${to}T23:59:59.999+02:00`).toISOString();

  // Service role so a leader can read a team member's rows regardless of the
  // row-level policies written for that member. Org isolation is re-applied
  // by hand below, because the service key bypasses RLS entirely.
  const admin = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
  );

  const { data: target } = await admin
    .from('profiles')
    .select('id, name, role, org_id')
    .eq('id', userId)
    .single();

  if (!target || target.org_id !== caller.org_id) {
    return NextResponse.json({ error: 'not found' }, { status: 404 });
  }

  const [leadsRes, callsRes, waRes] = await Promise.all([
    admin
      .from('leads')
      .select('id, name, phone, source, pipeline_stage, deal_value, last_contact_date, next_follow_up, created_at, stage_timestamps, lost_reason')
      .eq('org_id', caller.org_id)
      .eq('assigned_to_user', userId)
      .is('archived_at', null)
      .limit(5000),
    admin
      .from('call_logs')
      .select('lead_id, created_at, outcome, duration_minutes, notes')
      .eq('created_by', userId)
      .gte('created_at', fromISO)
      .lte('created_at', toISO)
      .limit(5000),
    admin
      .from('wa_messages')
      .select('lead_id, created_at')
      .eq('sent_by', userId)
      .eq('direction', 'out')
      .gte('created_at', fromISO)
      .lte('created_at', toISO)
      .limit(5000),
  ]);
  const failed = leadsRes.error || callsRes.error || waRes.error;
  if (failed) return NextResponse.json({ error: failed.message }, { status: 500 });

  const leads = (leadsRes.data || []) as UserReportInput['leads'];
  const calls = (callsRes.data || []) as UserReportInput['calls'];

  // Calls on leads someone else now owns still need a name in the calls sheet.
  const owned = new Set(leads.map((l) => l.id));
  const others = Array.from(new Set(calls.map((c) => c.lead_id).filter((id): id is string => !!id && !owned.has(id))));
  const leadNames: UserReportInput['leadNames'] = {};
  if (others.length) {
    const { data } = await admin.from('leads').select('id, name, phone').eq('org_id', caller.org_id).in('id', others);
    for (const r of data || []) leadNames[r.id] = { name: r.name, phone: r.phone };
  }

  const wb = await buildUserReport({
    person: { name: target.name || 'موظف', role: target.role || '' },
    from, to, leads, calls,
    waSent: (waRes.data || []) as UserReportInput['waSent'],
    leadNames,
  });
  const buffer = await wb.xlsx.writeBuffer();

  // Keep the filename to plain ASCII so it survives every OS and shell; the
  // readable Arabic name is the title inside the file.
  const safeName = (target.name || 'user').replace(/[^A-Za-z0-9_-]+/g, '-') || 'user';

  return new NextResponse(buffer as ArrayBuffer, {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`${safeName}-${from}_${to}.xlsx`)}`,
      'Cache-Control': 'no-store',
    },
  });
}
