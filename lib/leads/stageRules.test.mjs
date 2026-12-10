// Run: node --test lib/leads/stageRules.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detailForStage, stageMoveError } from './stageRules.ts';

test('LOST needs a reason, QUOTED and WON need a value, others nothing', () => {
  assert.equal(detailForStage('LOST'), 'lost_reason');
  assert.equal(detailForStage('QUOTED'), 'deal_value');
  assert.equal(detailForStage('WON'), 'deal_value');
  for (const s of ['NEW', 'NO_RESPONSE', 'FOLLOW_UP', 'NEGOTIATION']) assert.equal(detailForStage(s), null);
});

test('LOST without a reason is refused', () => {
  assert.ok(stageMoveError('LOST', {}));
  assert.ok(stageMoveError('LOST', { lost_reason: '  ' }));
  assert.equal(stageMoveError('LOST', { lost_reason: 'price' }), null);
});

test('QUOTED and WON need a positive value', () => {
  for (const s of ['QUOTED', 'WON']) {
    assert.ok(stageMoveError(s, {}));
    assert.ok(stageMoveError(s, { deal_value: 0 }));
    assert.ok(stageMoveError(s, { deal_value: -5 }));
    assert.ok(stageMoveError(s, { deal_value: Number.NaN }));
    assert.equal(stageMoveError(s, { deal_value: 162385 }), null);
  }
});

test('stages with no rule always pass', () => {
  assert.equal(stageMoveError('FOLLOW_UP', {}), null);
  assert.equal(stageMoveError('NO_RESPONSE', {}), null);
});
