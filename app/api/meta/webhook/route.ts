import { NextResponse } from 'next/server';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createHmac, timingSafeEqual } from 'crypto';
import { extractFormAnswers } from '@/lib/leads/meta-form-answers';
import { fetchMetaLead } from '@/lib/leads/meta-lead-fetch';
import { createNotification } from '@/lib/notifications/in-app';

// Never evaluate this route at build time — it needs runtime env for Supabase.
export const dynamic = 'force-dynamic';

// Lazily create the service-role client on first use (inside a request), so
// `next build` collecting page data doesn't instantiate it without env vars.
let _supabase: SupabaseClient | null = null;
function getSupabase(): SupabaseClient {
  if (!_supabase) {
    _supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );
  }
  return _supabase;
}

// ── GET: Webhook Verification ────────────────────────────────────────────────

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const mode = searchParams.get('hub.mode');
  const token = searchParams.get('hub.verify_token');
  const challenge = searchParams.get('hub.challenge');

  const envToken = process.env.META_WEBHOOK_VERIFY_TOKEN ?? '';
  console.log('[meta-webhook] mode:', mode);
  console.log('[meta-webhook] match:', token === envToken);

  if (mode === 'subscribe' && token === envToken) {
    return new Response(challenge ?? '', { status: 200 });
  }

  return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
}

// ── POST: Lead Ingestion ─────────────────────────────────────────────────────

export async function POST(request: Request) {
  const rawBody = await request.text();
  const signature = request.headers.get('x-hub-signature-256');

  console.log('[meta-webhook POST] META_APP_SECRET set:', !!process.env.META_APP_SECRET);

  if (!verifySignature(rawBody, signature)) {
    console.log('[meta-webhook POST] signature verification FAILED — returning 401');
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
  }
  console.log('[meta-webhook POST] signature OK');

  let body: MetaWebhookPayload;
  try {
    body = JSON.parse(rawBody);
    console.log('[meta-webhook POST] parsed object:', body.object, '| entries:', body.entry?.length ?? 0);
  } catch (e) {
    console.error('[meta-webhook POST] JSON parse error:', e);
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  if (body.object !== 'page') {
    console.log('[meta-webhook POST] ignored — object is:', body.object);
    return NextResponse.json({ status: 'ignored' }, { status: 200 });
  }

  const results: string[] = [];

  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      console.log('[meta-webhook POST] change.field:', change.field);
      if (change.field !== 'leadgen') continue;
      console.log('[meta-webhook POST] processing leadgen value:', JSON.stringify(change.value));
      const result = await processLead(change.value);
      console.log('[meta-webhook POST] processLead result:', result);
      results.push(result);
    }
  }

  const hasError = results.some((r) => r.startsWith('error:'));
  console.log('[meta-webhook POST] final results:', results, '| status:', hasError ? 500 : 200);
  return NextResponse.json({ processed: results }, { status: hasError ? 500 : 200 });
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function verifySignature(body: string, signature: string | null): boolean {
  const secret = process.env.META_APP_SECRET;
  if (!secret || !signature) return false;

  const expected = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
  try {
    return timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  } catch {
    return false;
  }
}

async function processLead(value: MetaLeadValue): Promise<string> {
  const { leadgen_id } = value;
  let form_id = value.form_id;
  let field_data = value.field_data ?? [];

  if (!leadgen_id) return 'skipped:no_id';

  // Real Meta webhooks carry ids only; the answers come from the Graph API
  // (2026-12-01: 42 form leads never reached the CRM). Test payloads from the
  // Meta dashboard may include field_data, so only fetch when it's missing.
  let fetchNote: string | null = null;
  if (field_data.length === 0) {
    const fetched = await fetchMetaLead(leadgen_id, process.env.META_PAGE_ACCESS_TOKEN);
    if (fetched.ok) {
      field_data = fetched.lead.field_data;
      form_id = form_id || fetched.lead.form_id || undefined;
    } else if (fetched.reason === 'no_token') {
      // Save the lead anyway so its owner gets the bell and can find it in
      // Meta's Leads Center, rather than losing it.
      console.error('[meta-webhook] META_PAGE_ACCESS_TOKEN not set — saving lead without details');
      fetchNote = `تفاصيل الليد (الاسم والرقم) في Meta Leads Center — Lead ID ${leadgen_id}`;
    } else {
      // Transient Meta/network failure: 500 so Meta retries the webhook.
      console.error('[meta-webhook] Graph lead fetch failed', fetched.reason, fetched.detail);
      return `error:${leadgen_id}`;
    }
  }

  const get = (key: string) =>
    field_data.find((f) => f.name === key)?.values?.[0] ?? '';

  const name = get('full_name') || get('name') || 'Meta Lead';
  const phone = get('phone_number') || get('phone') || '';
  const email = get('email') || null;
  // Custom answers (city, project type, unit count) — same fields the WhatsApp bot fills.
  const answers = extractFormAnswers(field_data);
  if (fetchNote) answers.notes = answers.notes ? `${fetchNote}\n${answers.notes}` : fetchNote;

  console.log('[meta-webhook processLead] leadgen_id:', leadgen_id);
  console.log('[meta-webhook processLead] extracted — name:', name, '| phone:', phone, '| email:', email);
  console.log('[meta-webhook processLead] field_data:', JSON.stringify(field_data));
  console.log('[meta-webhook processLead] SUPABASE_URL set:', !!process.env.NEXT_PUBLIC_SUPABASE_URL);
  console.log('[meta-webhook processLead] SERVICE_KEY set:', !!process.env.SUPABASE_SERVICE_ROLE_KEY);

  // New form leads go to CS first (Reem, Mona), same rule as WhatsApp (2026-11-15).
  // The Higher-intent form splits 75% Reem / 25% Mona (2026-11-30); the DB
  // function falls back to pick_new_lead_owner() for every other form.
  // A failed pick leaves the lead unassigned rather than dropping it.
  const { data: pickData, error: pickErr } = await getSupabase().rpc('pick_lead_owner_for_form', {
    p_form_id: form_id ?? null,
  });
  if (pickErr) console.error('[meta-webhook] pick owner failed', pickErr);
  const picked = (Array.isArray(pickData) ? pickData[0] : pickData) as { user_id: string; team: string } | null;

  const { data: inserted, error } = await getSupabase()
    .from('leads')
    .upsert(
      {
        meta_lead_id: leadgen_id,
        form_id: form_id || null,
        name,
        phone,
        email,
        ...answers,
        source: 'Meta',
        status: 'New',
        assigned_to: null,
        assigned_to_user: picked?.user_id ?? null,
        assigned_to_team: picked?.team ?? null,
      },
      { onConflict: 'meta_lead_id', ignoreDuplicates: true }
    )
    .select('id')
    .maybeSingle();

  if (error) {
    console.error('Lead insert error:', error);
    return `error:${leadgen_id}`;
  }

  if (!inserted) {
    return `duplicate:${leadgen_id}`;
  }

  // Ring the owner's bell (Mido, 2026-11-30): form leads had no notification,
  // so Reem/Mona only saw them by opening ليداتي. Type 'assignment' is not in
  // MUTED_TYPES (lead_intake / meta_lead stay muted for the whole team).
  // Best-effort: the lead is already saved, so a failed bell must not 500 the
  // webhook and make Meta retry.
  if (picked?.user_id) {
    const detail = [answers.project_description, answers.project_capacity, answers.region]
      .filter(Boolean)
      .join(' · ');
    try {
      await createNotification(picked.user_id, detail ? `${name} — ${detail}` : name, inserted.id, {
        type: 'assignment',
        title: '🎯 ليد جديد من فورم ميتا',
      });
    } catch (e) {
      console.error('[meta-webhook] new-lead bell failed', e);
    }
  }

  return `inserted:${leadgen_id}`;
}

// ── Payload Types ────────────────────────────────────────────────────────────

interface MetaFieldData {
  name: string;
  values: string[];
}

interface MetaLeadValue {
  leadgen_id: string;
  form_id?: string;
  page_id?: string;
  created_time?: number;
  field_data?: MetaFieldData[];
}

interface MetaChange {
  field: string;
  value: MetaLeadValue;
}

interface MetaEntry {
  id: string;
  time: number;
  changes?: MetaChange[];
}

interface MetaWebhookPayload {
  object: string;
  entry?: MetaEntry[];
}
