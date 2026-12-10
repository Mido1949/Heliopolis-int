// CRM → Meta: sends each form lead's current pipeline stage to the HelioMax
// dataset (Conversions API, CRM events keyed by the Meta lead id), once per
// stage. Lets Meta learn which form leads get quoted and won.
//
// Needs META_CAPI_TOKEN: a system-user token with access to the dataset
// (Events Manager → dataset → Settings → Conversions API → Generate token).
// Runs daily (vercel.json) and on demand:
//   curl -H "Authorization: Bearer $CRON_SECRET" https://loomark.vercel.app/api/meta/crm-sync
import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { serviceClient } from '@/lib/supabase/service';
import { verifyCronAuth, withCronAlert } from '@/lib/cron/guard';
import { normalizePhone } from '@/lib/phone';
import {
  buildStageEvent, serializeBody, sendInHalves, MAX_EVENT_AGE_MS,
  INVALID_LEAD_SUBCODE, INVALID_LEAD_STAGE, type CapiEvent, type CrmLead, type PostResult,
} from '@/lib/leads/meta-capi';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const GRAPH = 'https://graph.facebook.com/v21.0';
const DEFAULT_DATASET = '2302611100579846'; // "heliomax" dataset, GCHV business

async function handle(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const token = process.env.META_CAPI_TOKEN;
  if (!token) {
    // Not an outage: the integration just isn't switched on yet.
    return NextResponse.json({ ok: true, skipped: 'META_CAPI_TOKEN is not set' });
  }
  const dataset = process.env.META_DATASET_ID || DEFAULT_DATASET;

  const sb = serviceClient();
  const since = new Date(Date.now() - MAX_EVENT_AGE_MS).toISOString();

  const { data: leads, error } = await sb
    .from('leads')
    .select('id, meta_lead_id, pipeline_stage, stage_timestamps, updated_at, phone')
    .not('meta_lead_id', 'is', null)
    .not('pipeline_stage', 'is', null)
    .is('archived_at', null)
    .gte('updated_at', since)
    .limit(5000);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const ids = (leads || []).map((l) => l.id as string);
  const { data: sentRows } = ids.length
    ? await sb.from('meta_crm_events').select('lead_id, stage').in('lead_id', ids)
    : { data: [] as { lead_id: string; stage: string }[] };
  const sent = new Set((sentRows || []).map((r) => `${r.lead_id}:${r.stage}`));
  const refused = new Set((sentRows || []).filter((r) => r.stage === INVALID_LEAD_STAGE).map((r) => r.lead_id));

  const batch: { leadId: string; stage: string; event: CapiEvent }[] = [];
  for (const l of leads || []) {
    const e164 = normalizePhone((l.phone as string | null) || '');
    const phone_sha256 = e164 ? createHash('sha256').update(e164).digest('hex') : null;
    const event = buildStageEvent({ ...(l as unknown as CrmLead), phone_sha256 });
    if (!event || refused.has(l.id) || sent.has(`${l.id}:${event.event_name}`)) continue;
    batch.push({ leadId: l.id as string, stage: event.event_name, event });
  }

  type Item = (typeof batch)[number];
  const post = async (items: Item[]): Promise<PostResult> => {
    const res = await fetch(`${GRAPH}/${dataset}/events?access_token=${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: serializeBody({ data: items.map((c) => c.event) }),
    });
    if (res.ok) return { ok: true };
    // Never log the URL: it carries the token.
    const text = await res.text().catch(() => '');
    let subcode: number | undefined;
    try { subcode = JSON.parse(text)?.error?.error_subcode; } catch { /* not JSON */ }
    if (subcode === INVALID_LEAD_SUBCODE) return { ok: false, invalidLead: true };
    return { ok: false, error: `Meta refused CRM events: ${res.status} ${text.slice(0, 300)}` };
  };

  let sentCount = 0;
  const invalid: Item[] = [];
  for (let i = 0; i < batch.length; i += 500) {
    const r = await sendInHalves(batch.slice(i, i + 500), post);
    const rows = [
      ...r.sent.map((c) => ({ lead_id: c.leadId, stage: c.stage })),
      ...r.invalid.map((c) => ({ lead_id: c.leadId, stage: INVALID_LEAD_STAGE })),
    ];
    if (rows.length) await sb.from('meta_crm_events').upsert(rows, { onConflict: 'lead_id,stage' });
    sentCount += r.sent.length;
    invalid.push(...r.invalid);
    if (r.error) return NextResponse.json({ error: r.error, sent: sentCount }, { status: 500 });
  }

  return NextResponse.json({ ok: true, dataset, checked: leads?.length ?? 0, sent: sentCount, invalidLeadIds: invalid.length });
}

export async function GET(request: NextRequest) {
  return withCronAlert('meta-crm-sync', () => handle(request));
}
