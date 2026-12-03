-- Mido, 2026-12-03: every new lead from every campaign (Meta forms, WhatsApp)
-- goes to Reem and Mona in turn — Reem, Mona, Reem, Mona — so the split is
-- equal and easy to explain. Replaces the 75/25 Higher-intent split
-- (20261130) and "fewest leads in 7 days" (20261115), whose interaction sent
-- all of Dec 2's WhatsApp leads to Mona.
--
-- The turn is kept in lead_rotation, so transferring a lead later does not
-- change whose turn it is. A CS member who has not signed in for 14 days is
-- skipped; if no CS member is available, the old tech fallback (fewest leads
-- in 7 days) runs.

create table if not exists public.lead_rotation (
  id         int primary key default 1 check (id = 1),
  last_user  uuid,
  updated_at timestamptz not null default now()
);
insert into public.lead_rotation (id) values (1) on conflict do nothing;
alter table public.lead_rotation enable row level security;
revoke all on public.lead_rotation from anon, authenticated;

create or replace function public.pick_new_lead_owner()
returns table(user_id uuid, team text)
language plpgsql
security definer
set search_path to 'public', 'auth'
as $function$
declare
  v_last uuid;
  v_next uuid;
begin
  -- Lock the single row so two leads arriving together alternate correctly.
  select r.last_user into v_last from lead_rotation r where r.id = 1 for update;

  with cs as (
    select p.id, row_number() over (order by p.name, p.id) as rn
      from profiles p
      join auth.users u on u.id = p.id
     where p.crm_team = 'cs'
       and p.role = 'Sales Engineer'
       and p.country = 'EG'
       and u.last_sign_in_at > now() - interval '14 days'
  ), last_pos as (
    select coalesce((select rn from cs where cs.id = v_last), 0) as rn
  )
  select cs.id into v_next
    from cs, last_pos
   order by (cs.rn <= last_pos.rn), cs.rn
   limit 1;

  if v_next is not null then
    update lead_rotation set last_user = v_next, updated_at = now() where id = 1;
    return query select v_next, 'cs'::text;
    return;
  end if;

  -- No CS member available: tech, fewest leads in the last 7 days.
  return query
    select p.id, p.crm_team
      from profiles p
      join auth.users u on u.id = p.id
      left join leads l on l.assigned_to_user = p.id and l.created_at > now() - interval '7 days'
     where p.role = 'Sales Engineer'
       and p.crm_team = 'tech'
       and p.country = 'EG'
       and u.last_sign_in_at > now() - interval '14 days'
     group by p.id, p.crm_team
     order by count(l.id), random()
     limit 1;
end
$function$;

-- Every form now uses the same rotation.
create or replace function public.pick_lead_owner_for_form(p_form_id text)
returns table(user_id uuid, team text)
language sql
security definer
set search_path to 'public'
as $$ select * from public.pick_new_lead_owner() $$;

revoke all on function public.pick_new_lead_owner() from public, anon, authenticated;
grant execute on function public.pick_new_lead_owner() to service_role;
revoke all on function public.pick_lead_owner_for_form(text) from public, anon, authenticated;
grant execute on function public.pick_lead_owner_for_form(text) to service_role;
