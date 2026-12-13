-- Kraal Declare: Count Check (safe to run more than once)

create table if not exists public.count_check_lines (
  id uuid primary key,
  establishment_id uuid not null references public.establishments(id) on delete cascade,
  check_id uuid not null,
  check_date date not null,
  owner_key text not null,          -- owner id, 'farm' (shared/communal) or 'unsplit'
  species text not null,
  category text not null,
  actual integer,                   -- what you counted (null = not counted)
  system_at_check integer,          -- what the app held when you saved the count
  created_at timestamptz not null default now()
);

create index if not exists count_check_lines_est_date_idx
  on public.count_check_lines (establishment_id, check_date desc);

alter table public.count_check_lines enable row level security;

drop policy if exists "count checks: members read" on public.count_check_lines;
create policy "count checks: members read" on public.count_check_lines
  for select to authenticated
  using (public.is_establishment_member(establishment_id));

drop policy if exists "count checks: admins insert" on public.count_check_lines;
create policy "count checks: admins insert" on public.count_check_lines
  for insert to authenticated
  with check (public.is_establishment_admin(establishment_id));

drop policy if exists "count checks: admins update" on public.count_check_lines;
create policy "count checks: admins update" on public.count_check_lines
  for update to authenticated
  using (public.is_establishment_admin(establishment_id))
  with check (public.is_establishment_admin(establishment_id));

drop policy if exists "count checks: admins delete" on public.count_check_lines;
create policy "count checks: admins delete" on public.count_check_lines
  for delete to authenticated
  using (public.is_establishment_admin(establishment_id));
