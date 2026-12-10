-- 2026-12-10 (Mido): a lead leaves NEW by itself once the team has tried it.
--
-- The team called or messaged the form leads, but 77 of them still sat in NEW
-- (20 with calls or WhatsApp logged, the rest worked outside the CRM). NEW
-- should hold only leads nobody has tried, and Meta gets the stage every day
-- (crm-sync), so a worked lead left in NEW also teaches the ads the wrong thing.
--
-- Rules (only ever forward, never out of QUOTED and later):
--   answered call                              NEW / NO_RESPONSE → FOLLOW_UP
--   unanswered call (no answer, busy, ...)     NEW              → NO_RESPONSE
--   human WhatsApp reply, client wrote before  NEW              → FOLLOW_UP
--   human WhatsApp reply, client never wrote   NEW              → NO_RESPONSE
--   client writes on WhatsApp                  NO_RESPONSE      → FOLLOW_UP
-- A client writing first (a CTWA ad chat) leaves the lead NEW: nobody on the
-- team has tried it yet.
--
-- The stage triggers on leads (status mirror, quote-call tasks, stale tasks)
-- do nothing for these moves except mirror status. Safe to re-run.

create or replace function public.advance_lead_stage(
  p_lead uuid, p_target text, p_from text[], p_at timestamptz
) returns void language sql security definer set search_path = public as $$
  update leads
     set pipeline_stage = p_target,
         stage_timestamps = coalesce(stage_timestamps, '{}'::jsonb)
                            || jsonb_build_object(p_target, least(p_at, now()))
   where id = p_lead
     and archived_at is null
     and coalesce(pipeline_stage, 'NEW') = any (p_from);
$$;

-- A real WhatsApp message: not a reaction, an edit or a deleted message.
create or replace function public.wa_is_real_message(p_type text) returns boolean
language sql immutable as $$
  select coalesce(p_type, 'text') not in ('reaction', 'revoke', 'edit', 'unsupported');
$$;

create or replace function public.call_logs_advance_stage() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_at timestamptz := coalesce(new.called_at, new.created_at, now());
begin
  if new.lead_id is null then return new; end if;
  if new.outcome = 'Answered' then
    perform advance_lead_stage(new.lead_id, 'FOLLOW_UP', array['NEW', 'NO_RESPONSE'], v_at);
  else
    perform advance_lead_stage(new.lead_id, 'NO_RESPONSE', array['NEW'], v_at);
  end if;
  return new;
end $$;

drop trigger if exists call_logs_advance_stage on public.call_logs;
create trigger call_logs_advance_stage
  after insert on public.call_logs
  for each row execute function public.call_logs_advance_stage();

create or replace function public.wa_messages_advance_stage() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_at timestamptz := coalesce(new.sent_at, new.created_at, now());
begin
  if new.lead_id is null or not wa_is_real_message(new.msg_type) then return new; end if;

  if new.direction = 'out' and coalesce(new.is_bot, false) = false then
    if exists (select 1 from wa_messages m
                where m.lead_id = new.lead_id and m.direction = 'in'
                  and wa_is_real_message(m.msg_type)) then
      perform advance_lead_stage(new.lead_id, 'FOLLOW_UP', array['NEW'], v_at);
    else
      perform advance_lead_stage(new.lead_id, 'NO_RESPONSE', array['NEW'], v_at);
    end if;
  elsif new.direction = 'in' then
    perform advance_lead_stage(new.lead_id, 'FOLLOW_UP', array['NO_RESPONSE'], v_at);
  end if;
  return new;
end $$;

drop trigger if exists wa_messages_advance_stage on public.wa_messages;
create trigger wa_messages_advance_stage
  after insert or update of lead_id on public.wa_messages
  for each row execute function public.wa_messages_advance_stage();

-- ── Backfill: NEW and NO_RESPONSE leads that already have work logged ───────
with work as (
  select l.id,
         -- reached: an answered call, or a two-way WhatsApp chat
         greatest(
           (select max(coalesce(c.called_at, c.created_at)) from call_logs c
             where c.lead_id = l.id and c.outcome = 'Answered'),
           case when exists (select 1 from wa_messages m where m.lead_id = l.id and m.direction = 'in'
                               and wa_is_real_message(m.msg_type))
                 and exists (select 1 from wa_messages m where m.lead_id = l.id and m.direction = 'out'
                               and coalesce(m.is_bot, false) = false and wa_is_real_message(m.msg_type))
                then (select max(coalesce(m.sent_at, m.created_at)) from wa_messages m
                       where m.lead_id = l.id and wa_is_real_message(m.msg_type)) end
         ) as reached_at,
         -- tried: any call or human WhatsApp reply
         greatest(
           (select max(coalesce(c.called_at, c.created_at)) from call_logs c where c.lead_id = l.id),
           (select max(coalesce(m.sent_at, m.created_at)) from wa_messages m
             where m.lead_id = l.id and m.direction = 'out'
               and coalesce(m.is_bot, false) = false and wa_is_real_message(m.msg_type))
         ) as tried_at,
         coalesce(l.pipeline_stage, 'NEW') as stage
    from leads l
   where l.archived_at is null
     and coalesce(l.pipeline_stage, 'NEW') in ('NEW', 'NO_RESPONSE')
)
update leads l
   set pipeline_stage = case when w.reached_at is not null then 'FOLLOW_UP' else 'NO_RESPONSE' end,
       stage_timestamps = coalesce(l.stage_timestamps, '{}'::jsonb) || jsonb_build_object(
         case when w.reached_at is not null then 'FOLLOW_UP' else 'NO_RESPONSE' end,
         least(coalesce(w.reached_at, w.tried_at), now()))
  from work w
 where l.id = w.id
   and (w.reached_at is not null or (w.tried_at is not null and w.stage = 'NEW'));

-- Check after running: NEW leads that have work logged (expect 0)
-- select count(*) from leads l where coalesce(pipeline_stage,'NEW') = 'NEW' and archived_at is null
--   and (exists (select 1 from call_logs c where c.lead_id = l.id)
--        or exists (select 1 from wa_messages m where m.lead_id = l.id and m.direction = 'out'
--                   and coalesce(m.is_bot,false) = false and wa_is_real_message(m.msg_type)));
