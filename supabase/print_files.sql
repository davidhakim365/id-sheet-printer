-- Tayeh Design and Print · keep uploaded PDFs online for 24 hours
--
-- Run this AFTER print_balance.sql: SQL Editor → New query → paste → Run.
-- BEFORE running, put YOUR passcode (the same one the website uses) on the last statement.
--
-- Files go into a private Storage bucket, inside a folder whose name is worked out from the
-- passcode. The website can only reach that folder when it knows the passcode.
-- The website deletes files older than 24 hours each time it opens.

-- A schema the website's API cannot see, for the helper below.
create schema if not exists print_private;
grant usage on schema print_private to anon, authenticated;

alter table public.print_settings add column if not exists files_folder text;

create or replace function print_private.files_folder()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select files_folder from public.print_settings where id = 1
$$;
grant execute on function print_private.files_folder() to anon, authenticated;

-- Private bucket for the PDFs (50 MB per file, the free plan's limit).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('print-files', 'print-files', false, 52428800, array['application/pdf', 'application/json'])
on conflict (id) do update
set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "print files: read" on storage.objects;
drop policy if exists "print files: add" on storage.objects;
drop policy if exists "print files: change" on storage.objects;
drop policy if exists "print files: delete" on storage.objects;

create policy "print files: read" on storage.objects for select to anon
  using (bucket_id = 'print-files' and (storage.foldername(name))[1] = print_private.files_folder());
create policy "print files: add" on storage.objects for insert to anon
  with check (bucket_id = 'print-files' and (storage.foldername(name))[1] = print_private.files_folder());
create policy "print files: change" on storage.objects for update to anon
  using (bucket_id = 'print-files' and (storage.foldername(name))[1] = print_private.files_folder())
  with check (bucket_id = 'print-files' and (storage.foldername(name))[1] = print_private.files_folder());
create policy "print files: delete" on storage.objects for delete to anon
  using (bucket_id = 'print-files' and (storage.foldername(name))[1] = print_private.files_folder());

-- Your passcode. Put the same passcode in BOTH places, then run.
-- This also sets the balance passcode, so use this statement from now on to change it.
-- Changing it moves to a new, empty files folder (files are only kept 24 hours anyway).
update public.print_settings
set passcode_hash = extensions.crypt('YOUR-PASSCODE', extensions.gen_salt('bf')),
    files_folder = encode(extensions.digest('tayeh-files:' || 'YOUR-PASSCODE', 'sha256'), 'hex'),
    updated_at = now()
where id = 1;
