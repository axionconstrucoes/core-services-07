-- R25 / A16 — espelho LOCAL do diretório corporativo (Google Workspace). Aditivo; NÃO aplicada em produção sem autorização.
-- Nenhuma integração real nesta etapa: a tabela é alimentada por service_role (sincronização futura ou dados sintéticos). Ter uma linha aqui
-- NÃO concede acesso ao ACC: pré-cadastro e habilitação seguem pelos fluxos existentes (RPC pre_register_project_member), por ação explícita.
create table if not exists public.workspace_directory_users (
  id uuid primary key default gen_random_uuid(),
  directory_id text not null check (char_length(btrim(directory_id)) > 0),
  primary_email text not null check (primary_email = lower(btrim(primary_email)) and position('@' in primary_email) > 1),
  full_name text not null default '',
  department text,
  job_title text,
  suspended boolean not null default false,
  source text not null default 'DIRECTORY_API' check (source in ('DIRECTORY_API', 'SYNTHETIC')),
  last_seen_at timestamptz not null default now(),
  profile_id uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Identidade estável: um directory_id = uma linha; um e-mail = uma linha (conflitos viram erro explícito, nunca fusão silenciosa).
create unique index if not exists workspace_directory_users_directory_id_uidx on public.workspace_directory_users (directory_id);
create unique index if not exists workspace_directory_users_email_uidx on public.workspace_directory_users (primary_email);

create table if not exists public.workspace_directory_sync_runs (
  id uuid primary key default gen_random_uuid(),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'RUNNING' check (status in ('RUNNING', 'OK', 'PARTIAL', 'FAILED')),
  source text not null default 'DIRECTORY_API' check (source in ('DIRECTORY_API', 'SYNTHETIC')),
  users_seen integer not null default 0 check (users_seen >= 0),
  users_created integer not null default 0 check (users_created >= 0),
  users_updated integer not null default 0 check (users_updated >= 0),
  conflicts integer not null default 0 check (conflicts >= 0),
  checkpoint text,
  error_summary text
);

do $$
declare t text;
begin
  foreach t in array array['workspace_directory_users', 'workspace_directory_sync_runs'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_select_admins', t);
    -- Diretório é global (não pertence a um projeto): só quem é ADMINISTRADOR ATIVO em algum projeto lê.
    execute format($f$create policy %I on public.%I for select to authenticated using (exists (select 1 from public.project_memberships pm where pm.user_id = auth.uid() and pm.status = 'ACTIVE' and pm.permission = 'ADMINISTRADOR'))$f$, t || '_select_admins', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end $$;
