-- One-time, manager-only recovery token storage.
-- The raw token is never stored; only its SHA-256 digest is kept.

create table if not exists public.pooria_manager_recovery_tokens (
  id uuid primary key default gen_random_uuid(),
  token_hash bytea not null unique,
  manager_id uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.pooria_manager_recovery_tokens enable row level security;
revoke all on table public.pooria_manager_recovery_tokens from public, anon, authenticated;
grant all on table public.pooria_manager_recovery_tokens to service_role;

create or replace function public.consume_pooria_manager_recovery_token(p_token text)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, extensions
as $$
declare
  consumed_count integer;
begin
  if p_token is null or length(p_token) <> 64 or p_token !~ '^[a-f0-9]{64}$' then
    return false;
  end if;

  update public.pooria_manager_recovery_tokens
     set used_at = now()
   where token_hash = extensions.digest(convert_to(p_token, 'UTF8'), 'sha256')
     and manager_id = 'de0ca549-a5ae-4051-9587-764e91d8f1c8'::uuid
     and used_at is null
     and expires_at > now();

  get diagnostics consumed_count = row_count;
  return consumed_count = 1;
end;
$$;

revoke all on function public.consume_pooria_manager_recovery_token(text) from public, anon, authenticated;
grant execute on function public.consume_pooria_manager_recovery_token(text) to service_role;


-- Generate a short-lived recovery token for the one fixed manager account.
-- The raw token is returned once to the SQL operator and is never stored.
create or replace function public.issue_pooria_manager_recovery_token()
returns text
language plpgsql
security definer
set search_path = pg_catalog, public, extensions
as $$
declare
  raw_token text;
begin
  raw_token := encode(extensions.gen_random_bytes(32), 'hex');

  delete from public.pooria_manager_recovery_tokens
   where manager_id = 'de0ca549-a5ae-4051-9587-764e91d8f1c8'::uuid
     and used_at is null;

  insert into public.pooria_manager_recovery_tokens
    (token_hash, manager_id, expires_at)
  values
    (extensions.digest(convert_to(raw_token, 'UTF8'), 'sha256'),
     'de0ca549-a5ae-4051-9587-764e91d8f1c8'::uuid,
     now() + interval '15 minutes');

  return raw_token;
end;
$$;

revoke all on function public.issue_pooria_manager_recovery_token() from public, anon, authenticated;
grant execute on function public.issue_pooria_manager_recovery_token() to postgres, service_role;
