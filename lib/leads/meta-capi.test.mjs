// Run: node --test lib/leads/meta-capi.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildStageEvent } from './meta-capi.ts';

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
  assert.deepEqual(e.user_data, { lead_id: 1234567890 });
  assert.equal(e.action_source, 'system_generated');
  assert.equal(e.custom_data.event_source, 'crm');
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
