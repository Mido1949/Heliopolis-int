-- Higher-intent leads campaign (Meta form 1596471609182181, 2026-11-30):
-- Mido: 75% of its leads go to Reem, 25% to Mona. Every other form keeps
-- pick_new_lead_owner() (CS first, fewest leads in 7 days).
--
-- Reem gets the next lead while her share stays under 75%, giving the
-- repeating order Reem, Reem, Reem, Mona. Someone who has not signed in for
-- 14 days is skipped (same rule as pick_new_lead_owner); if both are out,
-- the normal pick runs.

create or replace function public.pick_lead_owner_for_form(p_form_id text)
returns table(user_id uuid, team text)
language plpgsql
security definer
set search_path to 'public', 'auth'
as $function$
declare
  c_form  constant text := '1596471609182181';
  c_reem  constant uuid := 'd86c419b-bf95-47cc-806b-8882b78d42cd';
  c_mona  constant uuid := '853dc212-bcb1-47f7-a0eb-39ac65e62e97';
  v_reem  int;
  v_mona  int;
  v_first uuid;
  v_second uuid;
begin
  if p_form_id is distinct from c_form then
    return query select * from public.pick_new_lead_owner();
    return;
  end if;

  select count(*) filter (where l.assigned_to_user = c_reem),
         count(*) filter (where l.assigned_to_user = c_mona)
    into v_reem, v_mona
    from leads l
   where l.form_id = c_form;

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
