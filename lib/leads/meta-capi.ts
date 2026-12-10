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
  /** SHA-256 hex of the phone in E.164 digits (no +), as Meta asks for `ph`. */
  phone_sha256?: string | null;
}

export interface CapiEvent {
  event_name: string;
  event_time: number;
  action_source: 'system_generated';
  user_data: { lead_id: string; ph?: string[] };
  custom_data: { event_source: 'crm'; lead_event_source: string };
}

/** The event for a lead's current stage, or null when it can't or shouldn't be sent. */
export function buildStageEvent(lead: CrmLead, now: number = Date.now()): CapiEvent | null {
  const stage = lead.pipeline_stage;
  if (!stage || !(CRM_STAGES as readonly string[]).includes(stage)) return null;
  // Meta lead ids are int64 (new ones are 17 digits, past Number.MAX_SAFE_INTEGER),
  // so keep them as digit strings; serializeBody() writes them as bare JSON integers.
  if (!isValidLeadId(lead.meta_lead_id)) return null;

  const at = Date.parse(lead.stage_timestamps?.[stage] || lead.updated_at);
  if (Number.isNaN(at)) return null;
  // Too old for Meta; a future time (clock skew) is clamped to now.
  if (now - at > MAX_EVENT_AGE_MS) return null;
  const eventTime = Math.floor(Math.min(at, now) / 1000);

  return {
    event_name: stage,
    event_time: eventTime,
    action_source: 'system_generated',
    // The hashed phone lets Meta match the lead even when the lead id alone
    // doesn't (Event Match Quality was 0 with the lead id only).
    user_data: isSha256Hex(lead.phone_sha256)
      ? { lead_id: lead.meta_lead_id, ph: [lead.phone_sha256] }
      : { lead_id: lead.meta_lead_id },
    custom_data: { event_source: 'crm', lead_event_source: 'HelioMax CRM' },
  };
}

export function isSha256Hex(v: string | null | undefined): v is string {
  return typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
}

/** Meta leadgen ids are plain digits (int64, up to 19 digits). */
export function isValidLeadId(id: string): boolean {
  return /^[1-9]\d{0,18}$/.test(id) && BigInt(id) <= BigInt('9223372036854775807');
}

/** JSON body with every lead_id as a bare integer, without a lossy trip through Number. */
export function serializeBody(body: object): string {
  return JSON.stringify(body).replace(/"lead_id":"(\d+)"/g, '"lead_id":$1');
}

export type PostResult = { ok: true } | { ok: false; invalidLead: true } | { ok: false; error: string };

/**
 * Meta rejects a whole batch when one lead id is invalid or deleted (error
 * subcode 2804036). Split a rejected batch in halves until each bad id is on
 * its own, so every good event still gets through. Any other error stops.
 */
export async function sendInHalves<T>(
  items: T[],
  post: (items: T[]) => Promise<PostResult>,
): Promise<{ sent: T[]; invalid: T[]; error?: string }> {
  const out: { sent: T[]; invalid: T[]; error?: string } = { sent: [], invalid: [] };
  async function go(part: T[]): Promise<void> {
    if (!part.length || out.error) return;
    const r = await post(part);
    if (r.ok) { out.sent.push(...part); return; }
    if ('error' in r) { out.error = r.error; return; }
    if (part.length === 1) { out.invalid.push(part[0]); return; }
    const mid = Math.ceil(part.length / 2);
    await go(part.slice(0, mid));
    await go(part.slice(mid));
  }
  await go(items);
  return out;
}

/** Meta's "Invalid lead ID" (the lead was deleted or isn't this dataset's). */
export const INVALID_LEAD_SUBCODE = 2804036;

/** Marker row in meta_crm_events: Meta refused this lead's id, never send it again. */
export const INVALID_LEAD_STAGE = 'INVALID_LEAD_ID';
