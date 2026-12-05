// Meta Instant Form answers → CRM lead fields. Pure, no imports, so
// `node --test lib/leads/meta-form-answers.test.mjs` can run it directly.
// Fills the same fields the WhatsApp bot fills (lib/wa-bot/run.ts), with the same caps.

export type MetaField = { name: string; values?: string[] };

export type FormAnswers = {
  region: string | null;
  project_description: string | null;
  project_capacity: string | null;
  client_type: 'مقاول' | null;
  notes: string | null;
};

// Options on the Higher intent form 1596471609182181 (2026-11-30).
const PROJECT_TYPES = ['فيلا / بيت كامل', 'عمارة سكنية', 'فندق أو مبنى تجاري', 'مقاول / مكتب تشطيبات'];
const CAPACITIES = ['١ إلى ٥', '٦ إلى ١٥', '١٦ إلى ٤٠', 'أكتر من ٤٠'];

const CONTACT_KEYS = new Set([
  'full_name', 'name', 'first_name', 'last_name', 'phone_number', 'phone', 'email',
  // Custom Arabic contact questions on the Higher intent form (2026-12-05).
  'الاسم_بالكامل', 'الاسم', 'رقم_الهاتف', 'رقم_الموبايل',
]);
const CITY_KEYS = new Set(['city', 'المدينة']);
const TYPE_KEY = /نوع|project|type/i;
const CAPACITY_KEY = /عدد|unit|room|capacity/i;

export function extractFormAnswers(fieldData: MetaField[]): FormAnswers {
  let region: string | null = null;
  let project: string | null = null;
  let capacity: string | null = null;
  const notes: string[] = [];

  for (const field of fieldData) {
    const key = field.name ?? '';
    // Meta sends option answers with underscores for spaces ("فيلا_/_بيت_كامل").
    const value = (field.values?.[0] ?? '').replace(/_/g, ' ').trim();
    if (!value || CONTACT_KEYS.has(key)) continue;

    notes.push(`${key.replace(/_/g, ' ')}: ${value}`);

    if (CITY_KEYS.has(key)) region ??= value;
    else if (PROJECT_TYPES.includes(value) || (!CAPACITIES.includes(value) && TYPE_KEY.test(key))) project ??= value;
    else if (CAPACITIES.includes(value) || CAPACITY_KEY.test(key)) capacity ??= value;
  }

  return {
    region: region ? region.slice(0, 80) : null,
    project_description: project ? project.slice(0, 200) : null,
    project_capacity: capacity ? capacity.slice(0, 80) : null,
    client_type: project?.startsWith('مقاول') ? 'مقاول' : null,
    notes: notes.length ? `نموذج ميتا:\n${notes.join('\n')}` : null,
  };
}
