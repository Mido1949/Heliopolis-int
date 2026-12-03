-- The lead form couldn't tell a rep why "حفظ" failed: leads_active_phone_uniq
-- rejects a second active lead with the same phone, but RLS hides other reps'
-- leads, so the form's duplicate check found nothing and the rep only saw
-- "حدث خطأ أثناء الحفظ" (app_errors, 2026-12-02/03).
--
-- This returns just enough to explain it — the existing lead's id and its
-- owner's name — never the customer's details, so CS separation still holds.

create or replace function public.find_active_lead_by_phone(
  p_phone_normalized text,
  p_country text default null,
  p_exclude uuid default null
)
returns table (lead_id uuid, owner_name text)
language sql
stable
security definer
set search_path = public
as $$
  select l.id, coalesce(o.name, 'غير معيّن')
    from public.leads l
    left join public.profiles o on o.id = l.assigned_to_user
   where auth.uid() is not null
     and nullif(p_phone_normalized, '') is not null
     and l.phone_normalized = p_phone_normalized
     and l.archived_at is null
     and l.country = coalesce(
           p_country,
           (select p.country from public.profiles p where p.id = auth.uid()),
           'EG')
     and l.org_id = (select p.org_id from public.profiles p where p.id = auth.uid())
     and (p_exclude is null or l.id <> p_exclude)
   limit 1
$$;

revoke all on function public.find_active_lead_by_phone(text, text, uuid) from public, anon;
grant execute on function public.find_active_lead_by_phone(text, text, uuid) to authenticated;
