-- Identidade estável por parte do anexo (partId do Gmail). Aditiva, idempotente, sem tocar RLS nem dados.
-- O attachmentId do Gmail muda a cada leitura; o partId é imutável dentro de uma mensagem.
alter table public.email_attachments
  add column if not exists gmail_part_ids text[] not null default '{}'::text[];

create index if not exists email_attachments_gmail_part_ids_gin
  on public.email_attachments using gin (gmail_part_ids);
