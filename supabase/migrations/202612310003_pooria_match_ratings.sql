-- POORIA FC: cloud match records, per-player match statistics, and 1-5 player ratings.
-- Ratings are separate from the independent Player of the Match vote.

create table if not exists public.pooria_matches (
  id uuid primary key default gen_random_uuid(),
  match_date date not null,
  season text not null default 'فصل جاری',
  result text not null default '',
  winner text not null default 'draw' check (winner in ('black','white','draw')),
  referee text,
  report text,
  ratings_closed boolean not null default false,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now()
);

create table if not exists public.pooria_match_player_stats (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references public.pooria_matches(id) on delete cascade,
  player_id uuid not null references public.players(id) on delete cascade,
  goals integer not null default 0 check (goals >= 0),
  assists integer not null default 0 check (assists >= 0),
  yellow_cards integer not null default 0 check (yellow_cards >= 0),
  red_cards integer not null default 0 check (red_cards >= 0),
  updated_at timestamptz not null default now(),
  unique (match_id, player_id)
);

create table if not exists public.pooria_match_ratings (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references public.pooria_matches(id) on delete cascade,
  voter_profile_id uuid not null references public.profiles(id) on delete cascade,
  target_player_id uuid not null references public.players(id) on delete cascade,
  rating smallint not null check (rating between 1 and 5),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pooria_one_rating_per_target_per_voter unique (match_id, voter_profile_id, target_player_id)
);

alter table public.pooria_matches enable row level security;
alter table public.pooria_match_player_stats enable row level security;
alter table public.pooria_match_ratings enable row level security;

revoke all on public.pooria_matches, public.pooria_match_player_stats, public.pooria_match_ratings from public, anon, authenticated;
grant all on public.pooria_matches, public.pooria_match_player_stats, public.pooria_match_ratings to service_role;
