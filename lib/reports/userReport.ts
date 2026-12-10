// One team member's report as a formatted Excel workbook (RTL, Arial),
// day by day, with today's summary and analysis under the table.
import ExcelJS from 'exceljs';
import { LEAD_SOURCES, PIPELINE_STAGES } from '@/lib/constants';
import {
  analyzeDay, cairoDay, cairoTime, DAY_AR, daysBetween, fmt, inRange, pct,
  type DayStats, type UserReportInput,
} from './userReportCore';

export type { UserReportInput } from './userReportCore';

const STAGE_AR: Record<string, string> = Object.fromEntries(PIPELINE_STAGES.map((s) => [s.value, s.labelAr]));
const SOURCE_AR: Record<string, string> = Object.fromEntries(LEAD_SOURCES.map((s) => [s.value, s.labelAr]));
const OUTCOME_AR: Record<string, string> = {
  Answered: 'رد', 'No Answer': 'مردش', Busy: 'مشغول', 'Callback Requested': 'طلب نكلمه تاني',
  'Wrong Number': 'رقم غلط', Voicemail: 'بريد صوتي',
};
/** A Cairo calendar day as a Date at UTC midnight, so Excel shows that day. */
const asExcelDate = (day: string) => new Date(`${day}T00:00:00Z`);

// ── look ──────────────────────────────────────────────────────────────────
const NAVY = 'FF0D2137', RED = 'FFD72B2B', ZEBRA = 'FFF5F7FA', LINE = 'FFD9DEE5', TOTAL = 'FFE8EEF6';
const FONT = 'Arial';
const thin = { style: 'thin' as const, color: { argb: LINE } };
const BOX = { top: thin, left: thin, bottom: thin, right: thin };

function headerRow(ws: ExcelJS.Worksheet, row: number, titles: string[]) {
  const r = ws.getRow(row);
  titles.forEach((t, i) => {
    const c = r.getCell(i + 1);
    c.value = t;
    c.font = { name: FONT, bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } };
    c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    c.border = BOX;
  });
  r.height = 34;
}
function bodyRows(ws: ExcelJS.Worksheet, first: number, last: number, cols: number) {
  for (let i = first; i <= last; i++) {
    const r = ws.getRow(i);
    for (let j = 1; j <= cols; j++) {
      const c = r.getCell(j);
      c.font = { name: FONT, size: 10, ...(c.font?.bold ? { bold: true } : {}) };
      c.border = BOX;
      c.alignment = { vertical: 'top', horizontal: 'right', wrapText: true, ...(c.alignment || {}) };
      if ((i - first) % 2 === 1) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA } };
    }
  }
}
function title(ws: ExcelJS.Worksheet, text: string, sub: string, cols: number) {
  ws.mergeCells(1, 1, 1, cols);
  ws.getCell(1, 1).value = text;
  ws.getCell(1, 1).font = { name: FONT, bold: true, size: 16, color: { argb: NAVY } };
  ws.getCell(1, 1).alignment = { horizontal: 'right', vertical: 'middle' };
  ws.getRow(1).height = 28;
  ws.mergeCells(2, 1, 2, cols);
  ws.getCell(2, 1).value = sub;
  ws.getCell(2, 1).font = { name: FONT, size: 10, color: { argb: 'FF6B7280' } };
  ws.getCell(2, 1).alignment = { horizontal: 'right' };
}

export async function buildUserReport(input: UserReportInput): Promise<ExcelJS.Workbook> {
  const { person, from, to } = input;
  const days = daysBetween(from, to);
  const leadById = new Map(input.leads.map((l) => [l.id, l]));
  const nameOf = (id: string | null) => (id && (leadById.get(id) || input.leadNames?.[id])) || null;

  // ── per-day counts ──
  type Day = DayStats;
  const D = new Map<string, Day>(days.map((d) => [d, { newLeads: 0, calls: 0, answered: 0, noAnswer: 0, busy: 0,
    wa: 0, reached: new Set(), quoted: 0, quotedValue: 0, noResp: 0, lost: 0, won: 0, wonValue: 0 }]));

  for (const l of input.leads) { const d = D.get(cairoDay(l.created_at)); if (d) d.newLeads++; }
  for (const c of input.calls) {
    const d = D.get(cairoDay(c.created_at)); if (!d) continue;
    d.calls++;
    if (c.outcome === 'Answered') d.answered++;
    else if (c.outcome === 'No Answer') d.noAnswer++;
    else if (c.outcome === 'Busy') d.busy++;
    if (c.lead_id) d.reached.add(c.lead_id);
  }
  for (const w of input.waSent) {
    const d = D.get(cairoDay(w.created_at)); if (!d) continue;
    d.wa++; if (w.lead_id) d.reached.add(w.lead_id);
  }
  // Stage moves come from each lead's stage_timestamps (the day it entered the
  // stage). The stage-change activity log is not reliable enough to count.
  const movedOn = new Map<string, Set<string>>(); // lead id → days it moved
  for (const l of input.leads) {
    const ts = l.stage_timestamps || {};
    const hit = (stage: string, fn: (d: Day) => void) => {
      if (!ts[stage]) return;
      const day = cairoDay(ts[stage]); const d = D.get(day); if (!d) return;
      fn(d); (movedOn.get(l.id) ?? movedOn.set(l.id, new Set()).get(l.id)!).add(day);
    };
    hit('QUOTED', (d) => { d.quoted++; d.quotedValue += Number(l.deal_value || 0); });
    hit('NO_RESPONSE', (d) => { d.noResp++; });
    hit('LOST', (d) => { d.lost++; });
    hit('WON', (d) => { d.won++; d.wonValue += Number(l.deal_value || 0); });
  }

  const wb = new ExcelJS.Workbook();
  wb.creator = 'HelioMax CRM';
  const period = `من ${from.split('-').reverse().join('/')} إلى ${to.split('-').reverse().join('/')} · ${days.length} يوم`;

  // ── Sheet 1: day by day ──
  const ws = wb.addWorksheet('يوم بيوم', { views: [{ rightToLeft: true, state: 'frozen', ySplit: 4, xSplit: 2 }] });
  const cols = ['اليوم', 'التاريخ', 'ليدز جديدة', 'مكالمات', 'رد', 'مردش', 'مشغول', 'رسايل واتساب',
    'عملاء اتكلموا', 'نقل لـ«لم يرد»', 'عروض أسعار', 'قيمة العروض (ج.م)', 'خسارة', 'مكسب', 'قيمة المكسب (ج.م)'];
  title(ws, `تقرير ${person.name} — يوم بيوم`, `${person.role} · ${period}`, cols.length);
  headerRow(ws, 4, cols);
  const first = 5;
  days.forEach((day, i) => {
    const d = D.get(day)!;
    const dow = new Date(`${day}T12:00:00Z`).getUTCDay();
    const r = ws.getRow(first + i);
    r.values = [DAY_AR[dow], asExcelDate(day), d.newLeads, d.calls, d.answered, d.noAnswer, d.busy, d.wa,
      d.reached.size, d.noResp, d.quoted, d.quotedValue, d.lost, d.won, d.wonValue];
    if (dow === 5) r.eachCell((c) => { c.font = { name: FONT, color: { argb: 'FF9CA3AF' } }; });
  });
  const last = first + days.length - 1;
  bodyRows(ws, first, last, cols.length);
  const tot = ws.getRow(last + 1);
  tot.getCell(1).value = 'الإجمالي';
  for (let j = 3; j <= cols.length; j++) {
    const L = ws.getColumn(j).letter;
    tot.getCell(j).value = { formula: `SUM(${L}${first}:${L}${last})` };
  }
  tot.eachCell({ includeEmpty: true }, (c, j) => {
    if (j > cols.length) return;
    c.font = { name: FONT, bold: true }; c.border = BOX;
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TOTAL } };
    c.alignment = { horizontal: j <= 2 ? 'right' : 'center' };
  });
  ws.mergeCells(last + 1, 1, last + 1, 2);
  for (let i = first; i <= last; i++) {
    ws.getCell(i, 2).numFmt = 'dd/mm/yyyy';
    for (let j = 3; j <= cols.length; j++) ws.getCell(i, j).alignment = { horizontal: 'center', vertical: 'top' };
  }
  for (const j of [12, 15]) for (let i = first; i <= last + 1; i++) ws.getCell(i, j).numFmt = '#,##0;-#,##0;"-"';
  for (let j = 3; j <= cols.length; j++) if (j !== 12 && j !== 15) for (let i = first; i <= last + 1; i++) ws.getCell(i, j).numFmt = '0;-0;"-"';
  const answerRate = last + 3;
  ws.getCell(answerRate, 1).value = 'نسبة الرد على المكالمات';
  ws.getCell(answerRate, 4).value = { formula: `IF(D${last + 1}=0,0,E${last + 1}/D${last + 1})` };
  ws.getCell(answerRate, 4).numFmt = '0%';
  ws.getCell(answerRate, 1).font = ws.getCell(answerRate, 4).font = { name: FONT, bold: true, color: { argb: RED } };
  ws.getCell(answerRate + 1, 1).value = 'الجمعة بالرمادي · «عملاء اتكلموا» = عملاء مختلفين اتكلّموا تليفون أو واتساب في اليوم ده · الأرقام بتوقيت القاهرة';
  ws.getCell(answerRate + 1, 1).font = { name: FONT, size: 9, italic: true, color: { argb: 'FF6B7280' } };
  [10, 12, 10, 9, 7, 7, 7, 11, 11, 11, 10, 14, 8, 8, 14].forEach((w, i) => { ws.getColumn(i + 1).width = w; });

  // ── the report day: summary + analysis under the table ──
  const nowDay = input.today || cairoDay(new Date().toISOString());
  const rDay = nowDay > to ? to : nowDay < from ? from : nowDay;
  const rIdx = days.indexOf(rDay);
  if (rIdx >= 0) {
    ws.getRow(first + rIdx).eachCell({ includeEmpty: true }, (c, j) => {
      if (j > cols.length) return;
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF4CC' } };
      c.font = { name: FONT, size: 10, bold: true };
    });
  }
  const t = D.get(rDay)!;
  const rDow = new Date(`${rDay}T12:00:00Z`).getUTCDay();
  const asOf = rDay === nowDay ? cairoTime(new Date().toISOString()) : undefined;
  const rLabel = `${DAY_AR[rDow]} ${rDay.split('-').reverse().join('/')}` + (asOf ? ` (لحد الساعة ${asOf})` : '');
  const band = (row: number, text: string) => {
    ws.mergeCells(row, 1, row, cols.length);
    const c = ws.getCell(row, 1);
    c.value = text;
    c.font = { name: FONT, bold: true, size: 13, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } };
    c.alignment = { horizontal: 'right', vertical: 'middle', indent: 1 };
    ws.getRow(row).height = 24;
  };

  let row = answerRate + 3;
  band(row, `ملخص اليوم — ${rLabel}`);
  row++;
  const summary: [string, string | number][] = [
    ['ليدز جديدة اتسندت', t.newLeads],
    ['مكالمات', `${t.calls}  (رد ${t.answered} · مردش ${t.noAnswer} · مشغول ${t.busy})`],
    ['نسبة الرد', t.calls ? `${pct(t.answered, t.calls)}%` : '-'],
    ['رسايل واتساب من الـCRM', t.wa],
    ['عملاء اتكلّموا', t.reached.size],
    ['اتنقلوا لـ«لم يرد بعد»', t.noResp],
    ['عروض أسعار', t.quoted ? `${t.quoted}  (${t.quotedValue ? fmt(t.quotedValue) + ' ج.م' : 'من غير قيمة متسجلة'})` : 0],
    ['مكسب', t.won ? `${t.won}  (${fmt(t.wonValue)} ج.م)` : 0],
    ['خسارة', t.lost],
  ];
  summary.forEach(([k, v], i) => {
    ws.mergeCells(row, 1, row, 3);
    ws.mergeCells(row, 4, row, 8);
    const kc = ws.getCell(row, 1), vc = ws.getCell(row, 4);
    kc.value = k; vc.value = v;
    kc.font = { name: FONT, size: 10, color: { argb: 'FF374151' } };
    vc.font = { name: FONT, size: 11, bold: true, color: { argb: NAVY } };
    kc.alignment = { horizontal: 'right', indent: 1 };
    vc.alignment = { horizontal: 'right' };
    for (let j = 1; j <= 8; j++) {
      const c = ws.getCell(row, j);
      c.border = BOX;
      if (i % 2 === 1) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA } };
    }
    row++;
  });

  row++;
  band(row, `تحليل اليوم — ${rLabel}`);
  row++;
  const COLOR = { good: 'FF15803D', warn: 'FFB45309', info: 'FF374151' } as const;
  const MARK = { good: '✔', warn: '⚠', info: '•' } as const;
  for (const f of analyzeDay(rDay, D, input.leads, asOf, rDay === nowDay)) {
    ws.mergeCells(row, 1, row, cols.length);
    const c = ws.getCell(row, 1);
    c.value = `${MARK[f.level]}  ${f.text}`;
    c.font = { name: FONT, size: 11, bold: f.level !== 'info', color: { argb: COLOR[f.level] } };
    c.alignment = { horizontal: 'right', vertical: 'middle', indent: 1, wrapText: true };
    c.border = { bottom: thin };
    ws.getRow(row).height = 20;
    row++;
  }
  ws.getCell(row + 1, 1).value = `اليوم المظلل بالأصفر في الجدول هو يوم سحب التقرير. «ملخص اليوم» و«تحليل اليوم» عنه بس.`;
  ws.getCell(row + 1, 1).font = { name: FONT, size: 9, italic: true, color: { argb: 'FF6B7280' } };

  // ── Sheet 2: calls ──
  const wc = wb.addWorksheet('المكالمات', { views: [{ rightToLeft: true, state: 'frozen', ySplit: 4 }] });
  const ccols = ['التاريخ', 'الساعة', 'العميل', 'التليفون', 'النتيجة', 'المدة (دقيقة)', 'الملاحظات'];
  title(wc, `مكالمات ${person.name}`, `${input.calls.length} مكالمة · ${period}`, ccols.length);
  headerRow(wc, 4, ccols);
  const calls = [...input.calls].sort((a, b) => a.created_at.localeCompare(b.created_at));
  calls.forEach((c, i) => {
    const who = nameOf(c.lead_id);
    wc.getRow(5 + i).values = [asExcelDate(cairoDay(c.created_at)), cairoTime(c.created_at), who?.name || '—',
      who?.phone || '', OUTCOME_AR[c.outcome || ''] || c.outcome || '', c.duration_minutes ?? null, c.notes || ''];
  });
  bodyRows(wc, 5, 4 + calls.length, ccols.length);
  for (let i = 5; i <= 4 + calls.length; i++) {
    wc.getCell(i, 1).numFmt = 'dd/mm/yyyy';
    wc.getCell(i, 4).numFmt = '@';
    const oc = wc.getCell(i, 5);
    oc.font = { name: FONT, size: 10, bold: true, color: { argb: oc.value === 'رد' ? 'FF15803D' : oc.value === 'مردش' ? 'FFB91C1C' : 'FFB45309' } };
    for (const j of [2, 5, 6]) wc.getCell(i, j).alignment = { horizontal: 'center', vertical: 'top' };
  }
  [12, 8, 22, 15, 12, 10, 60].forEach((w, i) => { wc.getColumn(i + 1).width = w; });
  if (calls.length) wc.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4 + calls.length, column: ccols.length } };

  // ── Sheet 3: clients worked in the period ──
  const worked = new Set<string>([
    ...input.calls.map((c) => c.lead_id), ...input.waSent.map((w) => w.lead_id), ...Array.from(movedOn.keys()),
  ].filter(Boolean) as string[]);
  const leads = input.leads
    .filter((l) => worked.has(l.id) || inRange(cairoDay(l.created_at), from, to))
    .sort((a, b) => (a.pipeline_stage || '').localeCompare(b.pipeline_stage || '') || b.created_at.localeCompare(a.created_at));
  const wl = wb.addWorksheet('العملاء', { views: [{ rightToLeft: true, state: 'frozen', ySplit: 4 }] });
  const lcols = ['العميل', 'التليفون', 'المصدر', 'المرحلة', 'قيمة العرض/الصفقة (ج.م)', 'آخر تواصل', 'المتابعة الجاية', 'دخل يوم'];
  title(wl, `عملاء ${person.name} في الفترة`, `${leads.length} عميل: جم في الفترة أو اتشغل عليهم فيها · ${period}`, lcols.length);
  headerRow(wl, 4, lcols);
  leads.forEach((l, i) => {
    wl.getRow(5 + i).values = [l.name || '—', l.phone || '', SOURCE_AR[l.source || ''] || l.source || '',
      STAGE_AR[l.pipeline_stage || 'NEW'] || l.pipeline_stage, l.deal_value ?? null,
      l.last_contact_date ? asExcelDate(cairoDay(l.last_contact_date)) : null,
      l.next_follow_up ? asExcelDate(cairoDay(l.next_follow_up)) : null, asExcelDate(cairoDay(l.created_at))];
  });
  bodyRows(wl, 5, 4 + leads.length, lcols.length);
  for (let i = 5; i <= 4 + leads.length; i++) {
    wl.getCell(i, 2).numFmt = '@';
    wl.getCell(i, 5).numFmt = '#,##0';
    for (const j of [6, 7, 8]) { wl.getCell(i, j).numFmt = 'dd/mm/yyyy'; wl.getCell(i, j).alignment = { horizontal: 'center', vertical: 'top' }; }
  }
  [24, 15, 12, 13, 16, 12, 13, 12].forEach((w, i) => { wl.getColumn(i + 1).width = w; });
  if (leads.length) wl.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4 + leads.length, column: lcols.length } };

  for (const sheet of wb.worksheets) {
    sheet.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 };
  }
  return wb;
}
