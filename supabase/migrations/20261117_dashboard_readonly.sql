-- Read-only window for Mido's local dashboard (D:\mido-dashboard, Stage 2 numbers).
-- Approved by Mido 2026-11-17. Views expose only what the KPIs need: no phone, email, address.
-- The role's password is set separately (never committed).

create schema if not exists dashboard;

create or replace view dashboard.leads as
  select id, name, pipeline_stage, assigned_to_user as owner_id, deal_value, created_at, stage_timestamps
  from public.leads
  where country = 'EG' and archived_at is null;

create or replace view dashboard.call_logs as
  select lead_id, created_by, created_at from public.call_logs where country = 'EG';

create or replace view dashboard.lead_activities as
  select lead_id, created_at from public.lead_activities where country = 'EG';

create or replace view dashboard.tasks as
  select lead_id, assigned_to, status, due_date from public.tasks where country = 'EG';

create or replace view dashboard.profiles as
  select id, name from public.profiles;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'dashboard_reader') then
    create role dashboard_reader login noinherit;
  end if;
end $$;

revoke all on schema public from dashboard_reader;
revoke all on all tables in schema public from dashboard_reader;
grant usage on schema dashboard to dashboard_reader;
grant select on dashboard.leads, dashboard.call_logs, dashboard.lead_activities, dashboard.tasks, dashboard.profiles to dashboard_reader;
alter role dashboard_reader set search_path = dashboard;
alter role dashboard_reader set default_transaction_read_only = on;
alter role dashboard_reader set statement_timeout = '10s';

-- Nobody else reads the dashboard schema through the API.
revoke all on schema dashboard from anon, authenticated;
