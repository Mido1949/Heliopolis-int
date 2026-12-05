-- Fix: «فشل التعيين: new row violates row-level security policy for table "leads"»
-- (2026-12-05, a CS rep handing a Meta lead to omnya on the Tech team).
--
-- leads_update has a USING clause (admins/leaders, or the lead is mine) and no
-- WITH CHECK, so Postgres applies USING to the NEW row as well. When a rep
-- hands their own lead to someone else, the new row's assigned_to_user is no
-- longer them, so the update is rejected. Only admins and team leaders could
-- ever reassign.
--
-- ALTER POLICY keeps the live USING clause exactly as it is (who may edit which
-- lead) and only adds a WITH CHECK for the result. The RESTRICTIVE org and
-- country policies still apply to the new row, so a lead can't leave its org
-- or country.
--
-- Also lets a signed-in user ring a colleague's bell (the assign flow inserts
-- a notification for the new owner); org_isolation_notifications (restrictive)
-- still keeps it inside the org.
--
-- Run in the Supabase SQL editor. Idempotent.

begin;

alter policy leads_update on public.leads
  with check (auth.uid() is not null);

drop policy if exists notifications_insert_colleague on public.notifications;
create policy notifications_insert_colleague on public.notifications
  for insert to authenticated
  with check (auth.uid() is not null);

commit;
