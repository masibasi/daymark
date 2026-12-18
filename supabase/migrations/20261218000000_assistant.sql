-- AI assistant access (docs/ASSISTANT_PLAN.md). Run once in the Supabase SQL Editor (idempotent).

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
