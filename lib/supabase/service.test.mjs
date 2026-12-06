// Run: node --test lib/supabase/service.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('serviceClient forces no-store on every fetch', () => {
  const src = fs.readFileSync(new URL('./service.ts', import.meta.url), 'utf8');
  assert.match(src, /cache: 'no-store'/);
});

test('Meta cron and webhook routes use serviceClient, not a bare createClient', () => {
  for (const r of ['backfill', 'crm-sync', 'webhook']) {
    const src = fs.readFileSync(new URL(`../../app/api/meta/${r}/route.ts`, import.meta.url), 'utf8');
    assert.match(src, /serviceClient\(\)/, r);
    assert.doesNotMatch(src, /createClient\(/, r);
  }
});
