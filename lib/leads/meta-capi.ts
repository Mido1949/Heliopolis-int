// CRM → Meta: tell Meta how each form lead turned out, so the campaigns can
// optimise for leads that get quoted and won, not just form fills.
// Meta "Conversion Leads" / CRM integration via the Conversions API:
// https://developers.facebook.com/docs/marketing-api/conversions-api/conversion-leads-integration
//
// Pure helpers only (no imports), so `node --test` can run the tests directly.

export const CRM_STAGES = ['NEW', 'FOLLOW_UP', 'QUOTED', 'NEGOTIATION', 'WON', 'LOST'] as const;

// Meta rejects events older than 7 days.
export const MAX_EVENT_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export interface CrmLead {
  meta_lead_id: string;
  pipeline_stage: string | null;
  stage_timestamps: Record<string, string> | null;
  updated_at: string;
}

export interface CapiEvent {
  event_name: string;
  event_time: number;
  action_source: 'system_generated';
  user_data: { lead_id: number };
  custom_data: { event_source: 'crm'; lead_event_source: string };
}

/** The event for a lead's current stage, or null when it can't or shouldn't be sent. */
export function buildStageEvent(lead: CrmLead, now: number = Date.now()): CapiEvent | null {
  const stage = lead.pipeline_stage;
  if (!stage || !(CRM_STAGES as readonly string[]).includes(stage)) return null;
  // Meta wants lead_id as a JSON number; ids are ~16 digits, so refuse any
  // that a JS number can't hold exactly rather than send the wrong lead.
  if (!/^\d+$/.test(lead.meta_lead_id) || !Number.isSafeInteger(Number(lead.meta_lead_id))) return null;

  const at = Date.parse(lead.stage_timestamps?.[stage] || lead.updated_at);
  if (Number.isNaN(at)) return null;
  // Too old for Meta; a future time (clock skew) is clamped to now.
  if (now - at > MAX_EVENT_AGE_MS) return null;
  const eventTime = Math.floor(Math.min(at, now) / 1000);

  return {
    event_name: stage,
    event_time: eventTime,
    action_source: 'system_generated',
    user_data: { lead_id: Number(lead.meta_lead_id) },
    custom_data: { event_source: 'crm', lead_event_source: 'HelioMax CRM' },
  };
}
