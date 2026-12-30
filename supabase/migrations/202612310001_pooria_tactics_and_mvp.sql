-- POORIA FC: tactical positions and private MVP voting
-- Apply this migration in Supabase SQL Editor after reviewing the schema.

alter table public.team_members
  add column if not exists position text;

alter table public.sessions
  add column if not exists mvp_closed boolean not null default false;

create table if not exists public.match_votes (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions(id) on delete cascade,
  voter_profile_id uuid not null references public.profiles(id) on delete cascade,
  candidate_player_id uuid not null references public.players(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint match_votes_one_vote_per_player_per_session
    unique (session_id, voter_profile_id),
);

alter table public.match_votes enable row level security;

drop policy if exists match_votes_insert_present_player on public.match_votes;
create policy match_votes_insert_present_player
on public.match_votes
for insert
to authenticated
with check (
  voter_profile_id = auth.uid()
  and exists (
    select 1
    from public.players voter
    join public.attendance a on a.player_id = voter.id
    join public.sessions s on s.id = a.session_id
    where voter.profile_id = auth.uid()
      and a.session_id = match_votes.session_id
      and a.status = 'present'
      and s.mvp_closed = false
  )
  and exists (
    select 1
    from public.players candidate
    join public.attendance candidate_attendance
      on candidate_attendance.player_id = candidate.id
    where candidate.id = match_votes.candidate_player_id
      and candidate.profile_id is distinct from auth.uid()
      and candidate_attendance.session_id = match_votes.session_id
      and candidate_attendance.status = 'present'
  )
);

drop policy if exists match_votes_admin_read on public.match_votes;
create policy match_votes_admin_read
on public.match_votes
for select
to authenticated
using (public.is_admin());

create or replace function public.get_mvp_results(p_session_id uuid)
returns table(player_id uuid, full_name text, vote_count bigint)
language sql
security definer
set search_path = public
as $$
  select p.id, p.full_name, count(v.id)::bigint
  from public.sessions s
  join public.match_votes v on v.session_id = s.id
  join public.players p on p.id = v.candidate_player_id
  where s.id = p_session_id
    and s.mvp_closed = true
    and auth.uid() is not null
  group by p.id, p.full_name
  order by count(v.id) desc, p.full_name;
$$;

revoke all on function public.get_mvp_results(uuid) from public;
grant execute on function public.get_mvp_results(uuid) to authenticated;

grant insert, select on public.match_votes to authenticated;
