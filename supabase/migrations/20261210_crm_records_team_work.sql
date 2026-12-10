-- 2026-12-10 (Mido): the CRM records the team's work by itself.
--
-- 1) leads.last_contact_date follows every logged call and every human
--    WhatsApp reply, whether it was sent from the CRM or from the phone app
--    (origin 'app', sent_by null). Before this, only replies sent from the CRM
--    and two stage moves set it, so 173 of 328 worked leads (26-11 → 09-12)
--    looked untouched in every report.
-- 2) leads.status always mirrors pipeline_stage. The board, the lead sheet and
--    My Day changed the stage without status, so 194 FOLLOW_UP leads still
--    said 'New'. Same map as lib/leads/stageStatus.ts.
--
-- Safe to re-run. Touches only last_contact_date and status, so the
-- "update of pipeline_stage" triggers (quote-call tasks, stale tasks) never fire.

-- ── 1. last contact ────────────────────────────────────────────────────────
create or replace function public.touch_lead_last_contact(p_lead uuid, p_at timestamptz)
returns void language sql security definer set search_path = public as $$
  update leads
     set last_contact_date = p_at
   where id = p_lead
     and (last_contact_date is null or last_contact_date < p_at);
$$;

create or replace function public.call_logs_touch_lead() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.lead_id is not null then
    perform touch_lead_last_contact(new.lead_id, least(coalesce(new.called_at, new.created_at, now()), now()));
  end if;
  return new;
end $$;

drop trigger if exists call_logs_touch_lead on public.call_logs;
create trigger call_logs_touch_lead
  after insert on public.call_logs
  for each row execute function public.call_logs_touch_lead();

-- A human reply: outbound, not the bot, and a real message (not a reaction,
-- an edit or a deleted message).
create or replace function public.wa_messages_touch_lead() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.lead_id is not null
     and new.direction = 'out'
     and coalesce(new.is_bot, false) = false
     and coalesce(new.msg_type, 'text') not in ('reaction', 'revoke', 'edit') then
    perform touch_lead_last_contact(new.lead_id, least(coalesce(new.sent_at, new.created_at, now()), now()));
  end if;
  return new;
end $$;

drop trigger if exists wa_messages_touch_lead on public.wa_messages;
create trigger wa_messages_touch_lead
  after insert or update of lead_id on public.wa_messages
  for each row execute function public.wa_messages_touch_lead();

-- Backfill from what is already logged.
with last_touch as (
  select lead_id, max(at) as at from (
    select lead_id, least(coalesce(called_at, created_at), now()) as at
      from call_logs where lead_id is not null
    union all
    select lead_id, least(coalesce(sent_at, created_at), now())
      from wa_messages
     where lead_id is not null and direction = 'out'
       and coalesce(is_bot, false) = false
       and coalesce(msg_type, 'text') not in ('reaction', 'revoke', 'edit')
  ) t group by lead_id
)
update leads l
   set last_contact_date = lt.at
  from last_touch lt
 where l.id = lt.lead_id
   and (l.last_contact_date is null or l.last_contact_date < lt.at);

-- ── 2. status mirrors the stage ────────────────────────────────────────────
create or replace function public.status_for_stage(p_stage text) returns text
language sql immutable as $$
  select case p_stage
    when 'NEW'          then 'New'
    when 'WELCOME_SENT' then 'Contacted'
    when 'NO_RESPONSE'  then 'No Response'
    when 'INTERESTED'   then 'Interested'
    when 'PRICING'      then 'Pricing'
    when 'QUOTED'       then 'Quote Sent'
    when 'FOLLOW_UP'    then 'Follow Up'
    when 'NEGOTIATION'  then 'Negotiation'
    when 'WON'          then 'Won'
    when 'LOST'         then 'Lost'
    when 'POSTPONED'    then 'Postponed'
    else 'New' end;
$$;

create or replace function public.leads_mirror_status() returns trigger
language plpgsql as $$
begin
  new.status := status_for_stage(coalesce(new.pipeline_stage, 'NEW'));
  return new;
end $$;

drop trigger if exists leads_mirror_status on public.leads;
create trigger leads_mirror_status
  before insert or update of pipeline_stage on public.leads
  for each row execute function public.leads_mirror_status();

update leads
   set status = status_for_stage(coalesce(pipeline_stage, 'NEW'))
 where status is distinct from status_for_stage(coalesce(pipeline_stage, 'NEW'));

-- Check after running (expect 0 and 0):
-- select count(*) from leads where status is distinct from status_for_stage(coalesce(pipeline_stage,'NEW'));
-- select count(*) from leads l where last_contact_date is null
--   and exists (select 1 from call_logs c where c.lead_id = l.id);
