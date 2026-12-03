import { NextResponse } from 'next/server';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createHmac, timingSafeEqual } from 'crypto';
import { fetchMetaLead } from '@/lib/leads/meta-lead-fetch';
import { ingestMetaLead } from '@/lib/leads/meta-ingest';
import { sendOpsAlert } from '@/lib/notifications/alert';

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
  if (!leadgen_id) return 'skipped:no_id';

  let form_id = value.form_id ?? null;
  let field_data = value.field_data ?? [];
  let note: string | null = null;

  // Real Meta webhooks carry ids only; the answers come from the Graph API.
  // Test payloads from the Meta dashboard may include field_data.
  if (field_data.length === 0) {
    const fetched = await fetchMetaLead(leadgen_id, process.env.META_PAGE_ACCESS_TOKEN);
    if (fetched.ok) {
      field_data = fetched.lead.field_data;
      form_id = form_id || fetched.lead.form_id;
    } else {
      // Never drop the lead (2026-12-02/03: 37 lost while every Graph call
      // failed and Meta's retries ran out). Save a placeholder so the owner's
      // bell rings; the daily /api/meta/backfill fills in name and phone.
      console.error('[meta-webhook] Graph lead fetch failed', fetched.reason, fetched.detail);
      note = `تفاصيل الليد (الاسم والرقم) في Meta Leads Center — Lead ID ${leadgen_id}`;
      await alertGraphFailure(fetched.reason, fetched.detail);
    }
  }

  const result = await ingestMetaLead(getSupabase(), {
    leadgenId: leadgen_id,
    formId: form_id,
    fieldData: field_data,
    createdTime: value.created_time ? new Date(value.created_time * 1000).toISOString() : null,
    note,
  });
  return `${result}:${leadgen_id}`;
}

// One Telegram alert per warm instance per hour, so a broken token is noticed
// without flooding the chat on every lead.
let lastAlertAt = 0;
async function alertGraphFailure(reason: string, detail?: string) {
  if (Date.now() - lastAlertAt < 60 * 60 * 1000) return;
  lastAlertAt = Date.now();
  try {
    await sendOpsAlert(
      `⚠️ Meta form leads: can't read lead details from Meta (${reason}${detail ? `: ${detail.slice(0, 200)}` : ''}). ` +
        'Leads are saved as "Meta Lead" without a phone. Check META_PAGE_ACCESS_TOKEN (needs leads_retrieval).',
    );
  } catch (e) {
    console.error('[meta-webhook] ops alert failed', e);
  }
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
