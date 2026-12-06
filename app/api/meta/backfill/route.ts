// Pulls form leads straight from Meta (/{form_id}/leads) and saves any the
// webhook missed, or fills placeholders it saved without details.
// 2026-12-03: Meta counted 37 form leads on Dec 2–3 and none reached the CRM.
//
// Runs daily (vercel.json) and on demand:
//   curl -H "Authorization: Bearer $CRON_SECRET" \
//     "https://loomark.vercel.app/api/meta/backfill?since=2026-12-01"
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { verifyCronAuth, withCronAlert } from '@/lib/cron/guard';
import { ingestMetaLead, type IngestResult } from '@/lib/leads/meta-ingest';
import type { MetaFieldData } from '@/lib/leads/meta-lead-fetch';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const GRAPH = 'https://graph.facebook.com/v21.0';
// Higher intent form (2026-11-30). Other forms are found from leads already saved.
const KNOWN_FORMS = ['1596471609182181'];

interface GraphLead {
  id: string;
  created_time?: string;
  form_id?: string;
  field_data?: MetaFieldData[];
}

async function handle(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const token = process.env.META_PAGE_ACCESS_TOKEN;
  if (!token) {
    return NextResponse.json({ error: 'META_PAGE_ACCESS_TOKEN is not set' }, { status: 500 });
  }

  const params = request.nextUrl.searchParams;
  const sinceParam = params.get('since');
  // 7 days by default, so the Vercel "Run" button (no query) also catches leads
  // stuck for several days while the page token was broken. Saves are deduped.
  const since = sinceParam ? new Date(sinceParam) : new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  if (Number.isNaN(since.getTime())) {
    return NextResponse.json({ error: 'bad since' }, { status: 400 });
  }
  const sinceUnix = Math.floor(since.getTime() / 1000);

  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

  const { data: formRows } = await sb.from('leads').select('form_id').not('form_id', 'is', null).limit(1000);
  const forms = Array.from(new Set([...KNOWN_FORMS, ...(formRows || []).map((r) => r.form_id as string)]));

  const counts: Record<IngestResult, number> = { inserted: 0, duplicate: 0, merged: 0, filled: 0, repaired: 0, error: 0 };
  // Leads Meta returned per day (UTC): shows which days the form actually has.
  const seenByDay: Record<string, number> = {};
  const graphErrors: string[] = [];

  for (const formId of forms) {
    const filtering = JSON.stringify([{ field: 'time_created', operator: 'GREATER_THAN', value: sinceUnix }]);
    let url: string | null =
      `${GRAPH}/${encodeURIComponent(formId)}/leads?fields=id,created_time,form_id,field_data&limit=100` +
      `&filtering=${encodeURIComponent(filtering)}&access_token=${encodeURIComponent(token)}`;

    while (url) {
      const res: Response = await fetch(url);
      if (!res.ok) {
        // Never log the URL: it carries the token.
        graphErrors.push(`${formId}: ${res.status} ${(await res.text().catch(() => '')).slice(0, 300)}`);
        break;
      }
      const page = (await res.json()) as { data?: GraphLead[]; paging?: { next?: string } };
      for (const lead of page.data ?? []) {
        const day = (lead.created_time ? new Date(lead.created_time).toISOString() : '?').slice(0, 10);
        seenByDay[day] = (seenByDay[day] || 0) + 1;
        const result = await ingestMetaLead(sb, {
          leadgenId: lead.id,
          formId: lead.form_id || formId,
          fieldData: lead.field_data ?? [],
          createdTime: lead.created_time ? new Date(lead.created_time).toISOString() : null,
        });
        counts[result]++;
      }
      url = page.paging?.next ?? null;
    }
  }

  const status = graphErrors.length && !counts.inserted && !counts.duplicate ? 500 : 200;
  return NextResponse.json(
    {
      since: since.toISOString(),
      forms,
      counts,
      seenByDay,
      graphErrors,
      ...(status === 500 ? { error: `Meta Graph refused: ${graphErrors[0]}` } : {}),
    },
    { status },
  );
}

export async function GET(request: NextRequest) {
  return withCronAlert('meta-backfill', () => handle(request));
}
