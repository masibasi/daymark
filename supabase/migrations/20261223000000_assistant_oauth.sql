-- AI assistant OAuth (docs/ASSISTANT_PLAN.md, phase 2). Run once in the Supabase SQL Editor (idempotent).
--
-- THIS MUST RUN BEFORE THE OAUTH SERVER IS ENABLED in the Supabase dashboard.
-- Supabase OAuth access tokens are ordinary user JWTs (role `authenticated`) with an extra `client_id` claim, and custom
-- scopes are unsupported, so by default a connected app could read, edit and delete the user's rows through PostgREST.
--
-- Tokens issued to OAuth clients can never reach the tables directly; they go through the `assistant` function, which only
-- adds and reads. These policies are restrictive: they are ANDed with the owner policies and only ever take access away.

drop policy if exists "daymark items no oauth clients" on public.daymark_items;
create policy "daymark items no oauth clients" on public.daymark_items as restrictive for all to authenticated
  using (((select auth.jwt()) ->> 'client_id') is null)
  with check (((select auth.jwt()) ->> 'client_id') is null);

drop policy if exists "daymark tokens no oauth clients" on public.daymark_tokens;
create policy "daymark tokens no oauth clients" on public.daymark_tokens as restrictive for all to authenticated
  using (((select auth.jwt()) ->> 'client_id') is null)
  with check (((select auth.jwt()) ->> 'client_id') is null);

drop policy if exists "daymark requests no oauth clients" on public.daymark_assistant_requests;
create policy "daymark requests no oauth clients" on public.daymark_assistant_requests as restrictive for all to authenticated
  using (((select auth.jwt()) ->> 'client_id') is null)
  with check (((select auth.jwt()) ->> 'client_id') is null);
