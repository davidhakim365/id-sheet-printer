-- Tayeh Design and Print · print balance and print log
--
-- Run this once in Supabase: SQL Editor → New query → paste → Run.
-- BEFORE running, change the passcode on the last line to your own
-- (at least 8 characters; letters and numbers mixed is best).
--
-- The tables are locked: the website cannot read or change them directly.
-- It can only call the functions below, and every function checks the passcode first.

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.print_settings (
  id smallint primary key default 1 check (id = 1),
  passcode_hash text not null,
  price_double numeric(10, 2) not null default 0.80,
  price_single numeric(10, 2) not null default 0.70,
  updated_at timestamptz not null default now()
);

create table if not exists public.print_jobs (
  id uuid primary key,
  name text not null,
  pages integer not null check (pages > 0),
  sides text not null check (sides in ('double', 'single')),
  copies integer not null check (copies > 0),
  sheets integer not null check (sheets >= 0),
  price_per_sheet numeric(10, 2) not null,
  cost numeric(12, 2) not null,
  printed_at timestamptz not null,
  paid boolean not null default false,
  paid_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.print_settings enable row level security;
alter table public.print_jobs enable row level security;
revoke all on public.print_settings from anon, authenticated;
revoke all on public.print_jobs from anon, authenticated;

-- Wrong passcodes are slowed down so the passcode cannot be guessed quickly.
create or replace function public.print_check(p_passcode text)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  stored text;
begin
  select passcode_hash into stored from public.print_settings where id = 1;
  if stored is null or stored <> crypt(coalesce(p_passcode, ''), stored) then
    perform pg_sleep(1.5);
    raise exception 'wrong passcode' using errcode = '28P01';
  end if;
end;
$$;

-- Returns the prices and every print job.
create or replace function public.print_load(p_passcode text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform public.print_check(p_passcode);
  return jsonb_build_object(
    'prices', (
      select jsonb_build_object('double', price_double, 'single', price_single)
      from public.print_settings where id = 1
    ),
    'jobs', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', id, 'name', name, 'pages', pages, 'sides', sides, 'copies', copies,
        'sheets', sheets, 'pricePerSheet', price_per_sheet, 'cost', cost,
        'printedAt', printed_at, 'paid', paid, 'paidAt', paid_at
      ) order by printed_at desc)
      from public.print_jobs
    ), '[]'::jsonb)
  );
end;
$$;

-- Saves the whole balance from the website: updates prices, adds or changes jobs,
-- and removes jobs that were removed on the website.
create or replace function public.print_save(p_passcode text, p_prices jsonb, p_jobs jsonb)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform public.print_check(p_passcode);

  update public.print_settings
  set price_double = (p_prices ->> 'double')::numeric,
      price_single = (p_prices ->> 'single')::numeric,
      updated_at = now()
  where id = 1;

  delete from public.print_jobs
  where id not in (select (j ->> 'id')::uuid from jsonb_array_elements(p_jobs) j);

  insert into public.print_jobs as t
    (id, name, pages, sides, copies, sheets, price_per_sheet, cost, printed_at, paid, paid_at, updated_at)
  select (j ->> 'id')::uuid, j ->> 'name', (j ->> 'pages')::int, j ->> 'sides', (j ->> 'copies')::int,
         (j ->> 'sheets')::int, (j ->> 'pricePerSheet')::numeric, (j ->> 'cost')::numeric,
         (j ->> 'printedAt')::timestamptz, coalesce((j ->> 'paid')::boolean, false),
         (j ->> 'paidAt')::timestamptz, now()
  from jsonb_array_elements(p_jobs) j
  on conflict (id) do update set
    name = excluded.name, pages = excluded.pages, sides = excluded.sides, copies = excluded.copies,
    sheets = excluded.sheets, price_per_sheet = excluded.price_per_sheet, cost = excluded.cost,
    printed_at = excluded.printed_at, paid = excluded.paid, paid_at = excluded.paid_at,
    updated_at = now();
end;
$$;

revoke all on function public.print_check(text) from public, anon, authenticated;
grant execute on function public.print_load(text) to anon;
grant execute on function public.print_save(text, jsonb, jsonb) to anon;

-- Your passcode. Change 'CHANGE-ME-2027' before running.
-- To change it later, run only this statement again with the new passcode.
insert into public.print_settings (id, passcode_hash)
values (1, extensions.crypt('CHANGE-ME-2027', extensions.gen_salt('bf')))
on conflict (id) do update set passcode_hash = excluded.passcode_hash, updated_at = now();
