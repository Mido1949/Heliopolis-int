// CRM → Meta: sends each form lead's current pipeline stage to the HelioMax
// dataset (Conversions API, CRM events keyed by the Meta lead id), once per
// stage. Lets Meta learn which form leads get quoted and won.
//
// Needs META_CAPI_TOKEN: a system-user token with access to the dataset
// (Events Manager → dataset → Settings → Conversions API → Generate token).
// Runs daily (vercel.json) and on demand:
//   curl -H "Authorization: Bearer $CRON_SECRET" https://loomark.vercel.app/api/meta/crm-sync
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { verifyCronAuth, withCronAlert } from '@/lib/cron/guard';
import { buildStageEvent, serializeBody, MAX_EVENT_AGE_MS, type CapiEvent, type CrmLead } from '@/lib/leads/meta-capi';

export const dynamic = 'force-dynamic';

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

  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  const since = new Date(Date.now() - MAX_EVENT_AGE_MS).toISOString();

  const { data: leads, error } = await sb
    .from('leads')
    .select('id, meta_lead_id, pipeline_stage, stage_timestamps, updated_at')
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

  const batch: { leadId: string; stage: string; event: CapiEvent }[] = [];
  for (const l of leads || []) {
    const event = buildStageEvent(l as unknown as CrmLead);
    if (!event || sent.has(`${l.id}:${event.event_name}`)) continue;
    batch.push({ leadId: l.id as string, stage: event.event_name, event });
  }

  let sentCount = 0;
  for (let i = 0; i < batch.length; i += 500) {
    const chunk = batch.slice(i, i + 500);
    const res = await fetch(`${GRAPH}/${dataset}/events?access_token=${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: serializeBody({ data: chunk.map((c) => c.event) }),
    });
    if (!res.ok) {
      // Never log the URL: it carries the token.
      const detail = (await res.text().catch(() => '')).slice(0, 300);
      return NextResponse.json({ error: `Meta refused CRM events: ${res.status} ${detail}`, sent: sentCount }, { status: 500 });
    }
    await sb
      .from('meta_crm_events')
      .upsert(chunk.map((c) => ({ lead_id: c.leadId, stage: c.stage })), { onConflict: 'lead_id,stage' });
    sentCount += chunk.length;
  }

  return NextResponse.json({ ok: true, dataset, checked: leads?.length ?? 0, sent: sentCount });
}

export async function GET(request: NextRequest) {
  return withCronAlert('meta-crm-sync', () => handle(request));
}
