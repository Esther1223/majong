create table if not exists public.mahjong_rooms (
  id uuid primary key default gen_random_uuid(),
  room_code text not null unique,
  state jsonb not null,
  updated_at timestamptz not null default timezone('utc'::text, now())
);

alter table public.mahjong_rooms enable row level security;

drop policy if exists "anon can read rooms" on public.mahjong_rooms;
create policy "anon can read rooms"
on public.mahjong_rooms
for select
to anon
using (true);

drop policy if exists "anon can insert rooms" on public.mahjong_rooms;
create policy "anon can insert rooms"
on public.mahjong_rooms
for insert
to anon
with check (true);

drop policy if exists "anon can update rooms" on public.mahjong_rooms;
create policy "anon can update rooms"
on public.mahjong_rooms
for update
to anon
using (true)
with check (true);

alter publication supabase_realtime add table public.mahjong_rooms;
