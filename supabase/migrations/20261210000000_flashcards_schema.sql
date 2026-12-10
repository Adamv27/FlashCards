-- Flash Cards schema: decks, cards (with spaced-repetition state), and a review log.
-- Every row belongs to a user; row-level security restricts access to the owner.

create table public.decks (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 200),
  description text not null default '',
  created_at  timestamptz not null default now()
);

create table public.cards (
  id               uuid primary key default gen_random_uuid(),
  deck_id          uuid not null references public.decks (id) on delete cascade,
  user_id          uuid not null default auth.uid() references auth.users (id) on delete cascade,
  front            text not null,
  back             text not null,
  -- Scheduling state (Anki-style SM-2)
  state            text not null default 'new'
                   check (state in ('new', 'learning', 'review', 'relearning')),
  step             integer not null default 0,      -- index into learning/relearning steps
  ease             real not null default 2.5,       -- ease factor (min 1.3)
  interval_days    real not null default 0,         -- current review interval in days
  due              timestamptz not null default now(),
  reps             integer not null default 0,
  lapses           integer not null default 0,
  last_reviewed_at timestamptz,
  created_at       timestamptz not null default now()
);

create table public.reviews (
  id                 bigint generated always as identity primary key,
  card_id            uuid not null references public.cards (id) on delete cascade,
  user_id            uuid not null default auth.uid() references auth.users (id) on delete cascade,
  rating             smallint not null check (rating between 1 and 4), -- 1 again, 2 hard, 3 good, 4 easy
  prev_state         text not null,
  new_state          text not null,
  prev_interval_days real not null,
  new_interval_days  real not null,
  reviewed_at        timestamptz not null default now()
);

create index decks_user_id_idx    on public.decks (user_id);
create index cards_user_id_idx    on public.cards (user_id);
create index cards_deck_due_idx   on public.cards (deck_id, due);
create index reviews_user_time_idx on public.reviews (user_id, reviewed_at);
create index reviews_card_id_idx  on public.reviews (card_id);

alter table public.decks   enable row level security;
alter table public.cards   enable row level security;
alter table public.reviews enable row level security;

-- Decks: owner only
create policy "decks_select_own" on public.decks for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "decks_insert_own" on public.decks for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy "decks_update_own" on public.decks for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "decks_delete_own" on public.decks for delete to authenticated
  using ((select auth.uid()) = user_id);

-- Cards: owner only, and the card's deck must also be owned by the user
create policy "cards_select_own" on public.cards for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "cards_insert_own" on public.cards for insert to authenticated
  with check (
    (select auth.uid()) = user_id
    and exists (select 1 from public.decks d where d.id = deck_id and d.user_id = (select auth.uid()))
  );
create policy "cards_update_own" on public.cards for update to authenticated
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and exists (select 1 from public.decks d where d.id = deck_id and d.user_id = (select auth.uid()))
  );
create policy "cards_delete_own" on public.cards for delete to authenticated
  using ((select auth.uid()) = user_id);

-- Reviews: owner can read and append
create policy "reviews_select_own" on public.reviews for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "reviews_insert_own" on public.reviews for insert to authenticated
  with check (
    (select auth.uid()) = user_id
    and exists (select 1 from public.cards c where c.id = card_id and c.user_id = (select auth.uid()))
  );

grant select, insert, update, delete on public.decks, public.cards to authenticated;
grant select, insert on public.reviews to authenticated;
