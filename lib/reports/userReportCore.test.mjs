// Run: node --test lib/reports/userReportCore.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeDay } from './userReportCore.ts';

const day = (o = {}) => ({ newLeads: 0, calls: 0, answered: 0, noAnswer: 0, busy: 0, wa: 0, reached: new Set(),
  quoted: 0, quotedValue: 0, noResp: 0, lost: 0, won: 0, wonValue: 0, ...o });
const lead = (o = {}) => ({ id: 'x', name: null, phone: null, source: null, pipeline_stage: 'FOLLOW_UP', deal_value: null,
  last_contact_date: '2026-12-01T10:00:00Z', next_follow_up: null, created_at: '2026-11-01T10:00:00Z',
  stage_timestamps: null, lost_reason: null, ...o });
const stats = (today) => new Map([
  ['2026-12-07', day({ calls: 30, answered: 12 })],
  ['2026-12-08', day({ calls: 30, answered: 12 })],
  ['2026-12-09', today],
]);
const texts = (f) => f.map((x) => x.text).join('\n');

test('a full day well below average is a warning, with the average named', () => {
  const f = analyzeDay('2026-12-09', stats(day({ calls: 10, answered: 4 })), [], undefined, false);
  assert.equal(f[0].level, 'warn');
  assert.match(f[0].text, /\(30\)/);
  assert.match(f[0].text, /في اليوم ده/);
});

test('a day still in progress gets no verdict on volume', () => {
  const f = analyzeDay('2026-12-09', stats(day({ calls: 2, answered: 1 })), [], '11:30', true);
  assert.equal(f[0].level, 'info');
  assert.match(f[0].text, /لحد الساعة 11:30/);
});

test('Friday with no work is information, not a warning', () => {
  const f = analyzeDay('2026-12-04', new Map([['2026-12-04', day()]]), [], undefined, true);
  assert.equal(f[0].level, 'info');
  assert.match(f[0].text, /جمعة/);
});

test('new leads not contacted the same day are counted', () => {
  const fresh = [lead({ id: 'a', created_at: '2026-12-09T08:00:00Z' }), lead({ id: 'b', created_at: '2026-12-09T09:00:00Z' })];
  const f = analyzeDay('2026-12-09', stats(day({ calls: 30, answered: 12, reached: new Set(['a']) })), fresh);
  assert.match(texts(f), /2 ليد جديد النهارده: 1 اتكلّموا، و1 لسه/);
});

test('NEW leads reached in the period are not "untouched"; overdue follow-ups and lost without reason are flagged', () => {
  const leads = [
    lead({ id: 'n1', pipeline_stage: 'NEW', last_contact_date: null }),
    lead({ id: 'n2', pipeline_stage: 'NEW', last_contact_date: null }),
    lead({ id: 'f', next_follow_up: '2026-12-05T09:00:00Z' }),
    lead({ id: 'l', pipeline_stage: 'LOST', stage_timestamps: { LOST: '2026-12-09T12:00:00Z' } }),
  ];
  const f = analyzeDay('2026-12-09', stats(day({ calls: 30, answered: 12, lost: 1, reached: new Set(['n2']) })), leads);
  const t = texts(f);
  assert.match(t, /1 عميل في مرحلة «جديد»/);
  assert.match(t, /1 متابعة ميعادها عدّى/);
  assert.match(t, /منهم 1 من غير سبب/);
});
