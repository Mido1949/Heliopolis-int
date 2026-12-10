// One team member's report, day by day: the numbers and the day's analysis.
// Pure, no imports, so node --test can load it. The Excel layout is in userReport.ts.

export interface ReportLead {
  id: string; name: string | null; phone: string | null; source: string | null;
  pipeline_stage: string | null; deal_value: number | null;
  last_contact_date: string | null; next_follow_up: string | null; created_at: string;
  stage_timestamps: Record<string, string> | null;
  lost_reason?: string | null;
}
export interface ReportCall { lead_id: string | null; created_at: string; outcome: string | null; duration_minutes: number | null; notes: string | null }
export interface ReportWa { lead_id: string | null; created_at: string }

export interface UserReportInput {
  person: { name: string; role: string };
  from: string; to: string;               // YYYY-MM-DD, Cairo days, inclusive
  leads: ReportLead[];                    // every lead the person owns
  calls: ReportCall[];                    // calls the person logged in range
  waSent: ReportWa[];                     // WhatsApp messages the person sent in range
  leadNames?: Record<string, { name: string | null; phone: string | null }>; // for calls on leads they don't own
  /** The day the report is pulled (Cairo, YYYY-MM-DD). Defaults to today, capped to `to`. */
  today?: string;
}

export const DAY_AR = ['الأحد', 'الاتنين', 'التلات', 'الأربع', 'الخميس', 'الجمعة', 'السبت'];

export const cairoDay = (iso: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date(iso));
export const cairoTime = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));

export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}
export const inRange = (day: string, from: string, to: string) => day >= from && day <= to;

// ── today's analysis ────────────────────────────────────────────────────────
export interface DayStats { newLeads: number; calls: number; answered: number; noAnswer: number; busy: number;
  wa: number; reached: Set<string>; quoted: number; quotedValue: number; noResp: number;
  lost: number; won: number; wonValue: number }
export interface Finding { level: 'good' | 'warn' | 'info'; text: string }

const ACTIVE = new Set(['NEW', 'NO_RESPONSE', 'QUOTED', 'FOLLOW_UP', 'NEGOTIATION']);
export const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);
export const fmt = (n: number) => n.toLocaleString('en-US');

/** Plain-Arabic findings for one day, measured against the rest of the period. */
export function analyzeDay(day: string, stats: Map<string, DayStats>, leads: ReportLead[], asOf?: string, isToday = true): Finding[] {
  const W = isToday ? 'النهارده' : 'في اليوم ده';
  const out: Finding[] = [];
  const t = stats.get(day);
  if (!t) return out;
  const dow = new Date(`${day}T12:00:00Z`).getUTCDay();
  const others = Array.from(stats.entries()).filter(([d, s]) => d !== day && s.calls > 0).map(([, s]) => s);
  const avgCalls = others.length ? others.reduce((a, s) => a + s.calls, 0) / others.length : 0;
  const periodCalls = Array.from(stats.values()).reduce((a, s) => a + s.calls, 0);
  const periodAnswered = Array.from(stats.values()).reduce((a, s) => a + s.answered, 0);

  // 1. how much work
  if (t.calls === 0 && t.wa === 0 && !asOf) {
    out.push(dow === 5
      ? { level: 'info', text: `${isToday ? 'النهارده' : 'اليوم ده'} جمعة: مفيش مكالمات ولا رسايل.` }
      : { level: 'warn', text: `مفيش ولا مكالمة ولا رسالة واتساب متسجلة ${W}.` });
  } else if (avgCalls > 0 && asOf) {
    // The day isn't over yet, so no verdict against a full day.
    out.push({ level: 'info', text: `${t.calls} مكالمة و${t.wa} رسالة واتساب لحد الساعة ${asOf}. متوسط اليوم الكامل ${Math.round(avgCalls)} مكالمة.` });
  } else if (avgCalls > 0) {
    const diff = Math.round(((t.calls - avgCalls) / avgCalls) * 100);
    const avg = Math.round(avgCalls);
    if (diff >= 15) out.push({ level: 'good', text: `${t.calls} مكالمة ${W}، أعلى من متوسط أيام الشغل (${avg}) بـ ${diff}%.` });
    else if (diff <= -15) out.push({ level: 'warn', text: `${t.calls} مكالمة بس ${W}، أقل من متوسط أيام الشغل (${avg}) بـ ${-diff}%.` });
    else out.push({ level: 'info', text: `${t.calls} مكالمة ${W}، قريب من متوسط أيام الشغل (${avg}).` });
  }

  // 2. answer rate
  if (t.calls >= 5) {
    const today = pct(t.answered, t.calls), period = pct(periodAnswered, periodCalls);
    const level = today >= period + 10 ? 'good' : today <= period - 10 ? 'warn' : 'info';
    out.push({ level, text: `نسبة الرد ${today}% (${t.answered} من ${t.calls})، ومتوسط الفترة ${period}%.` + (level === 'warn' ? ' جرّب مواعيد تانية أو ابدأ برسالة واتساب.' : '') });
  }

  // 3. today's new leads
  const fresh = leads.filter((l) => cairoDay(l.created_at) === day);
  if (fresh.length) {
    const done = fresh.filter((l) => t.reached.has(l.id)).length;
    const left = fresh.length - done;
    out.push(left === 0
      ? { level: 'good', text: `كل الليدز الجديدة اتكلّموا ${W} (${fresh.length}).` }
      : { level: left > fresh.length / 2 ? 'warn' : 'info', text: `${fresh.length} ليد جديد ${W}: ${done} اتكلّموا، و${left} لسه محدش كلّمهم.` });
  }

  // 4. results
  if (t.quoted) out.push({ level: 'good', text: `${t.quoted} عرض سعر ${W}` + (t.quotedValue ? ` بقيمة ${fmt(t.quotedValue)} ج.م.` : '.') });
  if (t.won) out.push({ level: 'good', text: `${t.won} صفقة اتقفلت ${W}` + (t.wonValue ? ` بقيمة ${fmt(t.wonValue)} ج.م.` : '.') });
  const lostNoReason = leads.filter((l) => l.stage_timestamps?.LOST && cairoDay(l.stage_timestamps.LOST) === day
    && l.pipeline_stage === 'LOST' && !l.lost_reason).length;
  if (t.lost) out.push({ level: lostNoReason ? 'warn' : 'info',
    text: `${t.lost} عميل اتعلّم خسارة ${W}` + (lostNoReason ? `، منهم ${lostNoReason} من غير سبب.` : '.') });

  // 5. what is waiting (as of the report day)
  // A lead reached on any day of the period counts as touched, even if its
  // last_contact_date was never set.
  const reachedEver = new Set<string>();
  for (const s of Array.from(stats.values())) for (const id of Array.from(s.reached)) reachedEver.add(id);
  const untouched = leads.filter((l) => l.pipeline_stage === 'NEW' && !l.last_contact_date
    && !reachedEver.has(l.id) && cairoDay(l.created_at) <= day).length;
  if (untouched) out.push({ level: untouched >= 10 ? 'warn' : 'info', text: `${untouched} عميل في مرحلة «جديد» لسه مالهمش أي تواصل متسجّل.` });
  const overdue = leads.filter((l) => l.next_follow_up && ACTIVE.has(l.pipeline_stage || 'NEW')
    && cairoDay(l.next_follow_up) < day).length;
  if (overdue) out.push({ level: 'warn', text: `${overdue} متابعة ميعادها عدّى ومتعملتش.` });

  if (!out.length) out.push({ level: 'info', text: 'مفيش ملاحظات على اليوم ده.' });
  return out;
}
