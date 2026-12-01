// Run: node --test lib/leads/meta-lead-fetch.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchMetaLead } from './meta-lead-fetch.ts';

const jsonRes = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('no token: does not call Meta', async () => {
  let called = false;
  const r = await fetchMetaLead('123', undefined, async () => { called = true; return jsonRes(200, {}); });
  assert.deepEqual(r, { ok: false, reason: 'no_token' });
  assert.equal(called, false);
});

test('reads field_data, form_id and ad_id from the Graph API', async () => {
  let seenUrl = '';
  const r = await fetchMetaLead('987', 'TOKEN', async (url) => {
    seenUrl = String(url);
    return jsonRes(200, {
      id: '987',
      form_id: '1596471609182181',
      ad_id: '555',
      field_data: [{ name: 'phone_number', values: ['+201000000000'] }],
    });
  });
  assert.equal(r.ok, true);
  assert.equal(r.lead.form_id, '1596471609182181');
  assert.equal(r.lead.ad_id, '555');
  assert.equal(r.lead.field_data[0].values[0], '+201000000000');
  assert.match(seenUrl, /graph\.facebook\.com\/v21\.0\/987\?fields=field_data,form_id,ad_id&access_token=TOKEN/);
});

test('Meta error: http_error, detail has status but not the token', async () => {
  const r = await fetchMetaLead('1', 'SECRET', async () => jsonRes(400, { error: { message: 'bad' } }));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'http_error');
  assert.match(r.detail, /^400/);
  assert.doesNotMatch(r.detail, /SECRET/);
});

test('network failure: network_error', async () => {
  const r = await fetchMetaLead('1', 'T', async () => { throw new Error('ECONNRESET'); });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'network_error');
});

test('missing field_data comes back as an empty list', async () => {
  const r = await fetchMetaLead('1', 'T', async () => jsonRes(200, { id: '1' }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.lead.field_data, []);
  assert.equal(r.lead.form_id, null);
});
