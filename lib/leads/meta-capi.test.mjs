// Run: node --test lib/leads/meta-capi.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildStageEvent, serializeBody, sendInHalves } from './meta-capi.ts';

const now = Date.parse('2026-12-03T12:00:00Z');
const lead = (over = {}) => ({
  meta_lead_id: '1234567890',
  pipeline_stage: 'QUOTED',
  stage_timestamps: { QUOTED: '2026-12-02T10:00:00Z' },
  updated_at: '2026-12-03T09:00:00Z',
  ...over,
});

test('uses the stage time and the numeric Meta lead id', () => {
  const e = buildStageEvent(lead(), now);
  assert.equal(e.event_name, 'QUOTED');
  assert.equal(e.event_time, Date.parse('2026-12-02T10:00:00Z') / 1000);
  assert.deepEqual(e.user_data, { lead_id: '1234567890' });
  assert.equal(e.action_source, 'system_generated');
  assert.equal(e.custom_data.event_source, 'crm');
});

test('adds the hashed phone to user_data when there is one', () => {
  const h = 'a'.repeat(64);
  assert.deepEqual(buildStageEvent(lead({ phone_sha256: h }), now).user_data, { lead_id: '1234567890', ph: [h] });
  assert.deepEqual(buildStageEvent(lead({ phone_sha256: '201012345678' }), now).user_data, { lead_id: '1234567890' });
  assert.deepEqual(buildStageEvent(lead({ phone_sha256: null }), now).user_data, { lead_id: '1234567890' });
});

test('falls back to updated_at when the stage has no timestamp', () => {
  const e = buildStageEvent(lead({ stage_timestamps: {} }), now);
  assert.equal(e.event_time, Date.parse('2026-12-03T09:00:00Z') / 1000);
});

test('skips events older than 7 days, unknown stages and bad ids', () => {
  assert.equal(buildStageEvent(lead({ stage_timestamps: { QUOTED: '2026-11-20T00:00:00Z' } }), now), null);
  assert.equal(buildStageEvent(lead({ pipeline_stage: 'POSTPONED' }), now), null);
  assert.equal(buildStageEvent(lead({ pipeline_stage: null }), now), null);
  assert.equal(buildStageEvent(lead({ meta_lead_id: 'abc' }), now), null);
});

test('clamps a future stage time to now', () => {
  const e = buildStageEvent(lead({ stage_timestamps: { QUOTED: '2026-12-04T00:00:00Z' } }), now);
  assert.equal(e.event_time, now / 1000);
});

test('keeps 17-digit Meta lead ids exact and writes them as bare JSON integers', () => {
  const e = buildStageEvent(lead({ meta_lead_id: '12345678901234567' }), now);
  assert.equal(e.user_data.lead_id, '12345678901234567');
  assert.match(serializeBody({ data: [e] }), /"lead_id":12345678901234567[,}]/);
});

test('rejects ids past int64 and ids with a leading zero', () => {
  assert.equal(buildStageEvent(lead({ meta_lead_id: '9223372036854775808' }), now), null);
  assert.equal(buildStageEvent(lead({ meta_lead_id: '0123' }), now), null);
});

test('sendInHalves sends every good event and isolates ids Meta calls invalid', async () => {
  const bad = new Set(['3', '7']);
  const calls = [];
  const post = async (items) => {
    calls.push(items.length);
    return items.some((i) => bad.has(i)) ? { ok: false, invalidLead: true } : { ok: true };
  };
  const items = ['1', '2', '3', '4', '5', '6', '7', '8'];
  const r = await sendInHalves(items, post);
  assert.deepEqual(r.sent.sort(), ['1', '2', '4', '5', '6', '8']);
  assert.deepEqual(r.invalid.sort(), ['3', '7']);
  assert.equal(r.error, undefined);
});

test('sendInHalves stops on any other Meta error', async () => {
  const r = await sendInHalves(['1', '2'], async () => ({ ok: false, error: 'boom' }));
  assert.deepEqual(r.sent, []);
  assert.equal(r.error, 'boom');
});
