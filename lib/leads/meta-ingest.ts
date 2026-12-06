// One path for every Meta form lead, used by the webhook and the backfill job,
// so neither can lose a lead (2026-12-03: 37 form leads on Dec 2–3 never
// reached the CRM).
//
// - New phone      → insert, pick the owner (Reem and Mona in turn, every
//                    campaign — pick_new_lead_owner) and ring their bell.
// - Phone already
//   on a lead      → leads_active_phone_uniq would reject the insert, so add
//                    the form answers as a note on that lead and ring its
//                    owner's bell instead of failing (and Meta retrying forever).
// - No details yet → (Graph failed) save a placeholder with the Lead ID; the
//                    backfill job fills it in later.
import type { SupabaseClient } from '@supabase/supabase-js';
import { extractFormAnswers } from '@/lib/leads/meta-form-answers';
import { createNotification } from '@/lib/notifications/in-app';
import type { MetaFieldData } from '@/lib/leads/meta-lead-fetch';
import { INVALID_LEAD_STAGE } from '@/lib/leads/meta-capi';

export const PLACEHOLDER_NAME = 'Meta Lead';

export type IngestResult = 'inserted' | 'duplicate' | 'merged' | 'filled' | 'repaired' | 'error';

export interface MetaLeadInput {
  leadgenId: string;
  formId: string | null;
  fieldData: MetaFieldData[];
  createdTime?: string | null; // ISO; Meta's time, kept for backfilled leads
  note?: string | null; // e.g. why details are missing
}

function contact(fieldData: MetaFieldData[]) {
  const get = (key: string) => fieldData.find((f) => f.name === key)?.values?.[0]?.trim() ?? '';
  const first = get('first_name');
  const last = get('last_name');
  // The Higher intent form (1596471609182181) uses custom Arabic questions for
  // name and phone, not Meta's prefill keys (seen in production 2026-12-05).
  return {
    name:
      get('full_name') || get('name') || get('الاسم_بالكامل') || get('الاسم') ||
      [first, last].filter(Boolean).join(' ') || PLACEHOLDER_NAME,
    phone: get('phone_number') || get('phone') || get('رقم_الهاتف') || get('رقم_الموبايل') || '',
    email: get('email') || null,
  };
}

function bellDetail(name: string, answers: ReturnType<typeof extractFormAnswers>) {
  const detail = [answers.project_description, answers.project_capacity, answers.region].filter(Boolean).join(' · ');
  return detail ? `${name} — ${detail}` : name;
}

async function ring(userId: string | null | undefined, body: string, leadId: string, title: string) {
  if (!userId) return;
  try {
    await createNotification(userId, body, leadId, { type: 'assignment', title });
  } catch (e) {
    console.error('[meta-ingest] bell failed', e);
  }
}

/**
 * The phone already belongs to an active lead: put this form submission on
 * that lead as a note (once per Lead ID) and tell its owner.
 */
async function mergeIntoExisting(
  sb: SupabaseClient,
  input: MetaLeadInput,
  phone: string,
  answers: ReturnType<typeof extractFormAnswers>,
  name: string,
): Promise<IngestResult> {
  const { data: canon } = await sb.rpc('canon_phone', { p: phone });
  const { data: existing } = await sb
    .from('leads')
    .select('id, notes, assigned_to_user')
    .eq('phone_normalized', (canon as string) || phone)
    .is('archived_at', null)
    .limit(1)
    .maybeSingle();
  if (!existing) {
    console.error('[meta-ingest] 23505 but no active lead found for phone', input.leadgenId);
    return 'error';
  }

  const tag = `Lead ID ${input.leadgenId}`;
  if ((existing.notes || '').includes(tag)) return 'duplicate';

  const day = new Date(input.createdTime || Date.now()).toISOString().slice(0, 10);
  const lines = [`📝 ${day} — العميل ملأ فورم ميتا تاني (${tag})`];
  if (name !== PLACEHOLDER_NAME) lines.push(`الاسم في الفورم: ${name}`);
  if (answers.notes) lines.push(answers.notes);
  const notes = [existing.notes, lines.join('\n')].filter(Boolean).join('\n\n');

  const { error } = await sb.from('leads').update({ notes }).eq('id', existing.id);
  if (error) {
    console.error('[meta-ingest] merge update failed', error);
    return 'error';
  }
  await ring(existing.assigned_to_user, bellDetail(name, answers), existing.id, '🔁 عميل عندك ملأ فورم ميتا تاني');
  return 'merged';
}

// leads.org_id is NOT NULL with no default (2026-12-05: every form lead since
// 5d7f59c failed on it). Same source as lib/leads/intake.ts: an admin's org.
let cachedOrgId: string | null = null;
async function orgId(sb: SupabaseClient, ownerId?: string | null): Promise<string | null> {
  // The new owner's org first, so the lead, its activities and bells share one org.
  if (ownerId) {
    const { data: owner } = await sb.from('profiles').select('org_id').eq('id', ownerId).maybeSingle();
    if (owner?.org_id) return owner.org_id as string;
  }
  if (cachedOrgId) return cachedOrgId;
  const { data } = await sb
    .from('profiles')
    .select('org_id')
    .eq('role', 'admin')
    .not('org_id', 'is', null)
    .limit(1)
    .maybeSingle();
  cachedOrgId = (data?.org_id as string | undefined) ?? null;
  return cachedOrgId;
}

export async function ingestMetaLead(sb: SupabaseClient, input: MetaLeadInput): Promise<IngestResult> {
  const { name, phone, email } = contact(input.fieldData);
  if (!phone && input.fieldData.length) {
    // Field names only (no values): shows which key the form uses for the phone.
    console.warn('[meta-ingest] no phone field', input.leadgenId, input.fieldData.map((f) => f.name));
  }
  const answers = extractFormAnswers(input.fieldData);
  if (input.note) answers.notes = answers.notes ? `${input.note}\n${answers.notes}` : input.note;

  // Already have this Lead ID? Fill it in if it is still a placeholder.
  const { data: known } = await sb
    .from('leads')
    .select('id, name, phone, assigned_to_user')
    .eq('meta_lead_id', input.leadgenId)
    .maybeSingle();
  if (known) {
    const isPlaceholder = known.name === PLACEHOLDER_NAME && !known.phone;
    if (!isPlaceholder || !phone) return 'duplicate';
    const { error } = await sb
      .from('leads')
      .update({ name, phone, phone_normalized: phone, email, ...answers, form_id: input.formId })
      .eq('id', known.id);
    if (!error) return 'filled';
    if (error.code === '23505') {
      // The customer already exists: move the answers there, retire the placeholder.
      const merged = await mergeIntoExisting(sb, input, phone, answers, name);
      if (merged === 'merged' || merged === 'duplicate') {
        await sb
          .from('leads')
          .update({ archived_at: new Date().toISOString(), lost_reason: 'مدموج في ليد موجود بنفس الرقم' })
          .eq('id', known.id);
      }
      return merged;
    }
    console.error('[meta-ingest] fill failed', error);
    return 'error';
  }

  // A lead saved with a wrong Lead ID (the 40 added by hand from Leads Center on
  // 2026-12-01; Meta refused their ids, see crm-sync) gets Meta's real id from
  // the matching phone. Quietly: no bell, no note, the lead is already worked.
  if (phone && (await repairLeadId(sb, input.leadgenId, phone))) return 'repaired';

  // Reem and Mona in turn, same rotation as WhatsApp (2026-12-03,
  // pick_lead_owner_for_form → pick_new_lead_owner). A failed pick leaves it unassigned.
  const { data: pickData, error: pickErr } = await sb.rpc('pick_lead_owner_for_form', {
    p_form_id: input.formId ?? null,
  });
  if (pickErr) console.error('[meta-ingest] pick owner failed', pickErr);
  const picked = (Array.isArray(pickData) ? pickData[0] : pickData) as { user_id: string; team: string } | null;

  const org = await orgId(sb, picked?.user_id);
  if (!org) {
    console.error('[meta-ingest] no admin profile with org_id', input.leadgenId);
    return 'error';
  }

  const { data: inserted, error } = await sb
    .from('leads')
    .upsert(
      {
        org_id: org,
        meta_lead_id: input.leadgenId,
        form_id: input.formId || null,
        name,
        phone,
        email,
        ...answers,
        source: 'Meta',
        status: 'New',
        // No column default: without this, form leads had no stage and fell
        // out of the CRM's stage views (8 found 2026-12-03).
        pipeline_stage: 'NEW',
        stage_timestamps: { NEW: input.createdTime || new Date().toISOString() },
        assigned_to: null,
        assigned_to_user: picked?.user_id ?? null,
        assigned_to_team: picked?.team ?? null,
        ...(input.createdTime ? { created_at: input.createdTime } : {}),
      },
      { onConflict: 'meta_lead_id', ignoreDuplicates: true },
    )
    .select('id')
    .maybeSingle();

  if (error) {
    if (error.code === '23505' && phone) return mergeIntoExisting(sb, input, phone, answers, name);
    console.error('[meta-ingest] insert failed', error);
    return 'error';
  }
  if (!inserted) return 'duplicate';

  await ring(picked?.user_id, bellDetail(name, answers), inserted.id, '🎯 ليد جديد من فورم ميتا');
  return 'inserted';
}

/** Give a lead that Meta refused (INVALID_LEAD_ID) its real Lead ID, matched by phone. */
async function repairLeadId(sb: SupabaseClient, leadgenId: string, phone: string): Promise<boolean> {
  const { data: canon } = await sb.rpc('canon_phone', { p: phone });
  const { data: lead } = await sb
    .from('leads')
    .select('id, meta_lead_id')
    .eq('phone_normalized', (canon as string) || phone)
    .is('archived_at', null)
    .not('meta_lead_id', 'is', null)
    .limit(1)
    .maybeSingle();
  if (!lead || lead.meta_lead_id === leadgenId) return false;
  const { data: refused } = await sb
    .from('meta_crm_events')
    .select('lead_id')
    .eq('lead_id', lead.id)
    .eq('stage', INVALID_LEAD_STAGE)
    .maybeSingle();
  if (!refused) return false;

  const { error } = await sb.from('leads').update({ meta_lead_id: leadgenId }).eq('id', lead.id);
  if (error) {
    console.error('[meta-ingest] lead id repair failed', error);
    return false;
  }
  // Clear the marker so the next crm-sync sends this lead's stage.
  await sb.from('meta_crm_events').delete().eq('lead_id', lead.id).eq('stage', INVALID_LEAD_STAGE);
  return true;
}
