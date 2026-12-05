// Rings the new owner's bell (in-app + phone push) after a lead is handed over
// in the CRM drawer. The drawer used to insert the notification from the
// browser: no push, and RLS could drop it (2026-12-05: Reem assigned a lead to
// omnya, omnya got nothing). Server side, via createNotification, like every
// other notification in the app.
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import type { CookieOptions } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { createNotification } from '@/lib/notifications/in-app';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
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

  let body: { lead_id?: string; returned?: boolean };
  try { body = await request.json(); } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }); }
  if (!body.lead_id) return NextResponse.json({ error: 'lead_id is required' }, { status: 400 });

  // Read as the caller: only someone who just handed this lead over (assigned_by
  // = me) can ring its new owner, so the route can't be used to spam anyone.
  const { data: lead } = await supabase
    .from('leads')
    .select('id, name, assigned_to_user, assigned_by')
    .eq('id', body.lead_id)
    .maybeSingle();
  if (!lead?.assigned_to_user || lead.assigned_by !== user.id) {
    return NextResponse.json({ error: 'Lead not handed over by you' }, { status: 403 });
  }
  if (lead.assigned_to_user === user.id) return NextResponse.json({ ok: true, skipped: 'self' });

  const { data: me } = await supabase.from('profiles').select('name').eq('id', user.id).maybeSingle();
  const from = (me?.name as string | undefined) || 'زميلك';

  try {
    await createNotification(
      lead.assigned_to_user,
      body.returned ? `${from} رجّعلك الليد: ${lead.name}` : `${from} حوّلك الليد: ${lead.name}`,
      lead.id,
      { type: 'assignment', title: body.returned ? '↩️ رجعلك ليد' : '📌 تعيين جديد', from: user.id },
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error('[notifications/assigned] failed', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
