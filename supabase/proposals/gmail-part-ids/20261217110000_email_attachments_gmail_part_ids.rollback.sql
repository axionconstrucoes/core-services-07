-- Rollback: remove apenas o índice e a coluna aditiva (os anexos e seus hashes permanecem intactos).
drop index if exists public.email_attachments_gmail_part_ids_gin;
alter table public.email_attachments drop column if exists gmail_part_ids;
