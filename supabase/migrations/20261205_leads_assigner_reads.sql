-- Fix, part 2: «فشل التعيين: new row violates row-level security policy for table "leads"»
-- still appeared after 20261205_leads_handoff_rls.sql (2026-12-05).
--
-- PostgREST runs every UPDATE with RETURNING, and Postgres then requires the
-- NEW row to pass the SELECT policies too. A rep who hands a lead to a
-- colleague can no longer see it under leads_select (assigned to me / leader),
-- so the update is rejected.
--
-- The assign and «return to sender» flows set assigned_by = the person doing
-- it, so letting people read the leads they handed off fixes both. Side effect
-- (wanted): a rep keeps seeing the leads they passed on, to follow them up.
-- org/country/archived RESTRICTIVE policies still apply.
--
-- Run in the Supabase SQL editor. Idempotent.

drop policy if exists leads_select_assigned_by_me on public.leads;
create policy leads_select_assigned_by_me on public.leads
  for select to authenticated
  using (assigned_by = auth.uid());
