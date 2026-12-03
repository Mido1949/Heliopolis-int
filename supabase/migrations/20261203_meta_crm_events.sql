-- Which CRM stage events have been sent to Meta for each form lead
-- (/api/meta/crm-sync), so each stage is sent once.
create table if not exists public.meta_crm_events (
  lead_id  uuid not null references public.leads(id) on delete cascade,
  stage    text not null,
  sent_at  timestamptz not null default now(),
  primary key (lead_id, stage)
);
alter table public.meta_crm_events enable row level security;
revoke all on public.meta_crm_events from anon, authenticated;
