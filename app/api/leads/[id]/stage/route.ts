import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
import type { CookieOptions } from '@supabase/ssr';
import type { PipelineStage } from '@/types';
import { statusForStage } from '@/lib/leads/stageStatus';
import { stageMoveError } from '@/lib/leads/stageRules';

const VALID_STAGES: PipelineStage[] = [
  'NEW','WELCOME_SENT','NO_RESPONSE','INTERESTED','PRICING','QUOTED',
  'FOLLOW_UP','NEGOTIATION','WON','LOST','POSTPONED',
];

export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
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
    }
  );

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let body: { pipeline_stage?: PipelineStage; deal_value?: number | null; lost_reason?: string | null };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const { pipeline_stage, deal_value, lost_reason } = body;
  if (!pipeline_stage || !VALID_STAGES.includes(pipeline_stage)) {
    return NextResponse.json({ error: 'Invalid pipeline_stage' }, { status: 400 });
  }

  // LOST needs a reason; QUOTED and WON need a value (lib/leads/stageRules).
  const ruleError = stageMoveError(pipeline_stage, { deal_value, lost_reason });
  if (ruleError) {
    return NextResponse.json({ error: ruleError }, { status: 400 });
  }

  // Fetch current lead to merge stage_timestamps
  const { data: current, error: fetchErr } = await supabase
    .from('leads')
    .select('stage_timestamps, pipeline_stage')
    .eq('id', params.id)
    .single();

  if (fetchErr || !current) {
    return NextResponse.json({ error: 'Lead not found' }, { status: 404 });
  }

  const now = new Date().toISOString();
  const stage_timestamps = {
    ...((current.stage_timestamps as Record<string, string>) || {}),
    [pipeline_stage]: now,
  };

  const update: Record<string, unknown> = {
    pipeline_stage,
    stage_timestamps,
    updated_at: now,
  };
  if (pipeline_stage === 'WON' || pipeline_stage === 'QUOTED') {
    update.deal_value = deal_value;
  }
  if (pipeline_stage === 'LOST') {
    update.lost_reason = lost_reason;
  }
  if (pipeline_stage === 'WELCOME_SENT' || pipeline_stage === 'NEGOTIATION') {
    update.last_contact_date = now;
  }
  // Backward compat: mirror into old status column
  update.status = statusForStage(pipeline_stage);

  const { data, error } = await supabase
    .from('leads')
    .update(update)
    .eq('id', params.id)
    .select('id, pipeline_stage, deal_value, stage_timestamps, last_contact_date')
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 403 });
  }

  return NextResponse.json(data);
}
