// Run: node --test lib/leads/meta-form-answers.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractFormAnswers } from './meta-form-answers.ts';

const f = (name, value) => ({ name, values: [value] });

test('higher-intent form: city, project type and unit count land in their CRM fields', () => {
  const a = extractFormAnswers([
    f('full_name', 'أحمد'),
    f('phone_number', '+201000000000'),
    f('city', 'طنطا'),
    f('نوع_المشروع؟', 'عمارة سكنية'),
    f('عدد_الغرف_أو_الوحدات_الداخلية_تقريبًا؟', '١٦ إلى ٤٠'),
  ]);
  assert.equal(a.region, 'طنطا');
  assert.equal(a.project_description, 'عمارة سكنية');
  assert.equal(a.project_capacity, '١٦ إلى ٤٠');
  assert.equal(a.client_type, null);
  assert.match(a.notes, /نوع المشروع؟: عمارة سكنية/);
  assert.match(a.notes, /١٦ إلى ٤٠/);
  assert.doesNotMatch(a.notes, /\+201000000000/);
});

test('Arabic name/phone questions stay out of the notes; underscored answers read as text', () => {
  // Real field names and values from the Higher intent form (production, 2026-12-05).
  const a = extractFormAnswers([
    f('المدينة', 'Cairo'),
    f('نوع_المشروع؟', 'فيلا_/_بيت_كامل'),
    f('الاسم_بالكامل', 'أحمد'),
    f('عدد_الغرف_أو_الوحدات_الداخلية_تقريبًا؟', '١_إلى_٥'),
    f('رقم_الهاتف', '+201000000000'),
  ]);
  assert.equal(a.region, 'Cairo');
  assert.equal(a.project_description, 'فيلا / بيت كامل');
  assert.equal(a.project_capacity, '١ إلى ٥');
  assert.doesNotMatch(a.notes, /\+201000000000|أحمد/);
});

test('contractor answer marks the lead as مقاول', () => {
  const a = extractFormAnswers([f('نوع_المشروع؟', 'مقاول / مكتب تشطيبات')]);
  assert.equal(a.client_type, 'مقاول');
  assert.equal(a.project_description, 'مقاول / مكتب تشطيبات');
});

test('unknown question keys still map by the known answer values', () => {
  const a = extractFormAnswers([f('question_1', 'فيلا / بيت كامل'), f('question_2', 'أكتر من ٤٠')]);
  assert.equal(a.project_description, 'فيلا / بيت كامل');
  assert.equal(a.project_capacity, 'أكتر من ٤٠');
});

test('contact-only form gives no answers', () => {
  const a = extractFormAnswers([f('full_name', 'x'), f('phone_number', '1'), f('email', 'a@b.c')]);
  assert.deepEqual(a, { region: null, project_description: null, project_capacity: null, client_type: null, notes: null });
});

test('long answers are capped like the WhatsApp bot (80/200/80)', () => {
  const a = extractFormAnswers([f('city', 'x'.repeat(300)), f('project_type', 'y'.repeat(300)), f('units', 'z'.repeat(300))]);
  assert.equal(a.region.length, 80);
  assert.equal(a.project_description.length, 200);
  assert.equal(a.project_capacity.length, 80);
});

test('missing or empty values are ignored', () => {
  const a = extractFormAnswers([{ name: 'city' }, f('نوع_المشروع؟', '  ')]);
  assert.equal(a.region, null);
  assert.equal(a.project_description, null);
  assert.equal(a.notes, null);
});
