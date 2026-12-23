-- Daymark sync schema. Run once in the Supabase SQL Editor.
-- Every synced entity (list, project, task, time block, routine, preference) is one row.
-- The client merges rows by (kind, id); the newest client_updated_at wins.

create table if not exists public.daymark_items (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind text not null check (kind in ('category', 'project', 'task', 'timeBlock', 'routine', 'preference')),
  id text not null,
  data jsonb not null,
  deleted boolean not null default false,
  client_updated_at timestamptz not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, kind, id)
);

create index if not exists daymark_items_user_updated on public.daymark_items (user_id, updated_at);

-- Server clock for pull cursors: every write bumps updated_at.
create or replace function public.daymark_touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists daymark_items_touch on public.daymark_items;
create trigger daymark_items_touch before insert or update on public.daymark_items
for each row execute function public.daymark_touch_updated_at();

-- Each person can only read and write their own rows.
alter table public.daymark_items enable row level security;

drop policy if exists "daymark own rows select" on public.daymark_items;
create policy "daymark own rows select" on public.daymark_items for select to authenticated using (user_id = auth.uid());
drop policy if exists "daymark own rows insert" on public.daymark_items;
create policy "daymark own rows insert" on public.daymark_items for insert to authenticated with check (user_id = auth.uid());
drop policy if exists "daymark own rows update" on public.daymark_items;
create policy "daymark own rows update" on public.daymark_items for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());


-- ============================================================================
-- AI assistant access (migration 20261218000000_assistant.sql; see docs/ASSISTANT_PLAN.md)
-- ============================================================================
-- Personal access tokens for the `assistant` Edge Function. Only a SHA-256 hash is stored.
create table if not exists public.daymark_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  token_hash text not null unique,
  scopes text[] not null default '{tasks:add,tasks:read}',
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

create index if not exists daymark_tokens_user on public.daymark_tokens (user_id);

alter table public.daymark_tokens enable row level security;

drop policy if exists "daymark tokens select" on public.daymark_tokens;
create policy "daymark tokens select" on public.daymark_tokens for select to authenticated using (user_id = auth.uid());
drop policy if exists "daymark tokens insert" on public.daymark_tokens;
create policy "daymark tokens insert" on public.daymark_tokens for insert to authenticated with check (user_id = auth.uid());
drop policy if exists "daymark tokens update" on public.daymark_tokens;
create policy "daymark tokens update" on public.daymark_tokens for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- An owner may only revoke a token (set revoked_at once). The service role (the Edge Function) may also stamp last_used_at.
create or replace function public.daymark_tokens_guard() returns trigger
language plpgsql as $$
begin
  if auth.role() = 'service_role' then
    return new;
  end if;
  if new.id is distinct from old.id
    or new.user_id is distinct from old.user_id
    or new.name is distinct from old.name
    or new.token_hash is distinct from old.token_hash
    or new.scopes is distinct from old.scopes
    or new.created_at is distinct from old.created_at
    or new.last_used_at is distinct from old.last_used_at then
    raise exception 'tokens can only be revoked';
  end if;
  if old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at then
    raise exception 'token already revoked';
  end if;
  return new;
end;
$$;

drop trigger if exists daymark_tokens_guard on public.daymark_tokens;
create trigger daymark_tokens_guard before update on public.daymark_tokens
for each row execute function public.daymark_tokens_guard();

-- request_id -> task id, so an assistant retry returns the same Task. Service role only: RLS on, no policies.
create table if not exists public.daymark_assistant_requests (
  user_id uuid not null references auth.users (id) on delete cascade,
  request_id text not null,
  task_id text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, request_id)
);

alter table public.daymark_assistant_requests enable row level security;

-- ============================================================================
-- AI assistant OAuth: keep OAuth clients off the tables (migration 20261223000000_assistant_oauth.sql)
-- MUST run before the OAuth server is enabled.
-- ============================================================================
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
