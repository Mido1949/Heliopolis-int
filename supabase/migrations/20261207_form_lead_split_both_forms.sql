-- 2026-12-07: the higher-intent campaign moved to a new Meta form
-- 1490325669943788 (adds "do you have a plan/drawing?" and drops the 1-5 rooms
-- option). Keep the same 75% Reem / 25% Mona split for BOTH forms, counting
-- leads across the two so the ratio carries over. Everything else unchanged
-- from 20261130_form_lead_split_reem_mona.sql.

create or replace function public.pick_lead_owner_for_form(p_form_id text)
returns table(user_id uuid, team text)
language plpgsql
security definer
set search_path to 'public', 'auth'
as $function$
declare
  c_forms constant text[] := array['1596471609182181', '1490325669943788'];
  c_reem  constant uuid := 'd86c419b-bf95-47cc-806b-8882b78d42cd';
  c_mona  constant uuid := '853dc212-bcb1-47f7-a0eb-39ac65e62e97';
  v_reem  int;
  v_mona  int;
  v_first uuid;
  v_second uuid;
begin
  if p_form_id is null or not (p_form_id = any(c_forms)) then
    return query select * from public.pick_new_lead_owner();
    return;
  end if;

  select count(*) filter (where l.assigned_to_user = c_reem),
         count(*) filter (where l.assigned_to_user = c_mona)
    into v_reem, v_mona
    from leads l
   where l.form_id = any(c_forms);

  if 4 * v_reem < 3 * (v_reem + v_mona + 1) then
    v_first := c_reem; v_second := c_mona;
  else
    v_first := c_mona; v_second := c_reem;
  end if;

  return query
    select p.id, p.crm_team
      from profiles p
      join auth.users u on u.id = p.id
     where p.id in (v_first, v_second)
       and u.last_sign_in_at > now() - interval '14 days'
     order by (p.id = v_first) desc
     limit 1;
  if found then return; end if;

  return query select * from public.pick_new_lead_owner();
end
$function$;

revoke all on function public.pick_lead_owner_for_form(text) from public, anon, authenticated;
grant execute on function public.pick_lead_owner_for_form(text) to service_role;
