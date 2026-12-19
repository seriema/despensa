-- Despensa: shared household data (both phones) + server-side Krill session and daily prices.
-- Same model as Casa Rio: devices sign in anonymously, then create or join a household with a code.

create table public.households (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now()
);

create table public.members (
  user_id uuid primary key references auth.users on delete cascade,
  household_id uuid not null references public.households on delete cascade,
  name text,
  created_at timestamptz not null default now()
);

create table public.invites (
  code text primary key,
  household_id uuid not null references public.households on delete cascade,
  created_by uuid references auth.users on delete set null,
  expires_at timestamptz not null default now() + interval '14 days',
  used_by uuid references auth.users on delete set null,
  used_at timestamptz
);

-- The app's whole state (list, targets, settings, counts) as one jsonb document, same shape as the
-- local store / backup file. Small enough for two people; last write wins, updated_at for conflicts.
create table public.state (
  household_id uuid primary key references public.households on delete cascade,
  doc jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users on delete set null
);

-- Krill customer token, connected once by the household. SERVER ONLY: no policies, so no client can read it.
create table public.krill_sessions (
  household_id uuid primary key references public.households on delete cascade,
  token text not null,
  needs_reconnect boolean not null default false,
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Store prices, one row per product per day (shared: they are Krill's prices, not household data).
create table public.price_snapshots (
  product_id integer not null,
  day date not null,
  price numeric(10,2) not null,
  offer_price numeric(10,2),
  available boolean not null,
  name text,
  section_id integer,
  brand_id integer,
  image text,
  primary key (product_id, day)
);
create index price_snapshots_day on public.price_snapshots (day);

create table public.push_subs (
  endpoint text primary key,
  user_id uuid not null references auth.users on delete cascade,
  sub jsonb not null,
  created_at timestamptz not null default now()
);

-- Row-level security: members see and change only their own household.
alter table public.households enable row level security;
alter table public.members enable row level security;
alter table public.invites enable row level security;
alter table public.state enable row level security;
alter table public.krill_sessions enable row level security;
alter table public.price_snapshots enable row level security;
alter table public.push_subs enable row level security;

create function public.my_household() returns uuid language sql stable security definer set search_path = public as
  $$ select household_id from public.members where user_id = auth.uid() $$;

create policy "own household" on public.households for select using (id = public.my_household());
create policy "own members" on public.members for select using (household_id = public.my_household());
create policy "own state read" on public.state for select using (household_id = public.my_household());
create policy "own state write" on public.state for insert with check (household_id = public.my_household());
create policy "own state update" on public.state for update using (household_id = public.my_household());
create policy "prices readable" on public.price_snapshots for select using (auth.uid() is not null);
create policy "own push subs" on public.push_subs for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Live updates to the other phone.
alter publication supabase_realtime add table public.state;
