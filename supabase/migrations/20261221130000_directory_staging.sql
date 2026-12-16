-- R25 / A16 (AUD-R25-04) — PREPARAÇÃO do pré-cadastro a partir do diretório, SEM ativação antecipada de privilégios. Aditivo; NÃO aplicada em produção sem autorização.
-- Motivo: public.pre_register_project_member cria um convite PENDING que é ATIVADO no primeiro login com o papel indicado (concede acesso ao projeto).
-- Portanto selecionar/pré-cadastrar em lote NÃO pode chamar essa RPC diretamente. Fluxo novo:
--   1) directory_stage_preregistration: administrador do projeto PREPARA (papel/área propostos); nada é concedido, nenhum convite é criado.
--   2) directory_confirm_staged: UMA pessoa por vez, confirmação explícita do administrador; só então a RPC oficial cria o convite PENDING.
-- Papel ADMINISTRADOR e LEITURA não podem ser propostos em lote (exigem o fluxo individual existente).
create table if not exists public.workspace_directory_staged (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  email text not null check (email = lower(btrim(email)) and email like '%@axion.com.br'),
  name text not null check (char_length(btrim(name)) > 0),
  job_title text,
  proposed_area text,
  proposed_permission text not null check (proposed_permission in ('COLABORADOR', 'GERENTE')),
  status text not null default 'PREPARADO' check (status in ('PREPARADO', 'CONFIRMADO', 'CANCELADO')),
  staged_by uuid not null references public.profiles (id) on delete restrict,
  staged_at timestamptz not null default now(),
  decided_by uuid references public.profiles (id) on delete restrict,
  decided_at timestamptz,
  check (status = 'PREPARADO' or (decided_by is not null and decided_at is not null))
);
create unique index if not exists workspace_directory_staged_one_open on public.workspace_directory_staged (project_id, email) where status = 'PREPARADO';
create index if not exists workspace_directory_staged_project_idx on public.workspace_directory_staged (project_id, status);

alter table public.workspace_directory_staged enable row level security;
drop policy if exists workspace_directory_staged_select_admins on public.workspace_directory_staged;
create policy workspace_directory_staged_select_admins on public.workspace_directory_staged for select to authenticated using (public.has_project_permission(project_id, 'ADMINISTRADOR'));
revoke all on public.workspace_directory_staged from public, anon, authenticated;
grant select on public.workspace_directory_staged to authenticated;

create or replace function public.directory_stage_preregistration(p_project_id uuid, p_email text, p_name text, p_job_title text, p_area text, p_permission text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_email text; v_id uuid;
begin
  if auth.uid() is null then raise exception 'Sessão não autenticada.'; end if;
  if not public.has_project_permission(p_project_id, 'ADMINISTRADOR') then raise exception 'Apenas administradores do projeto podem preparar pré-cadastros.'; end if;
  v_email := lower(btrim(coalesce(p_email, '')));
  if v_email !~ '^[^@[:space:]]+@axion\.com\.br$' then raise exception 'Preparação restrita a e-mails @axion.com.br: %', p_email; end if;
  if btrim(coalesce(p_name, '')) = '' then raise exception 'Nome é obrigatório.'; end if;
  if p_permission not in ('COLABORADOR', 'GERENTE') then raise exception 'Papel não permitido em lote: % (ADMINISTRADOR/LEITURA exigem o fluxo individual).', p_permission; end if;
  if p_area is not null and p_area not in ('DIRETORIA', 'ADMINISTRATIVO', 'COMERCIAL', 'FINANCEIRO', 'ENGENHARIA', 'ORÇAMENTO', 'JURÍDICO', 'PLANEJAMENTO', 'COMPRAS', 'SSMA/ESG') then raise exception 'Área inválida: %', p_area; end if;
  if exists (select 1 from public.profiles where lower(email) = v_email) then raise exception 'JA_TEM_PERFIL: use a busca por e-mail em vez do pré-cadastro.'; end if;
  insert into public.workspace_directory_staged (project_id, email, name, job_title, proposed_area, proposed_permission, staged_by)
  values (p_project_id, v_email, btrim(p_name), nullif(btrim(coalesce(p_job_title, '')), ''), p_area, p_permission, auth.uid())
  on conflict (project_id, email) where status = 'PREPARADO' do update
    set name = excluded.name, job_title = excluded.job_title, proposed_area = excluded.proposed_area, proposed_permission = excluded.proposed_permission, staged_by = auth.uid(), staged_at = now()
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.directory_confirm_staged(p_staged_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v public.workspace_directory_staged;
begin
  if auth.uid() is null then raise exception 'Sessão não autenticada.'; end if;
  select * into v from public.workspace_directory_staged where id = p_staged_id for update;
  if not found then raise exception 'Preparação não encontrada.'; end if;
  if not public.has_project_permission(v.project_id, 'ADMINISTRADOR') then raise exception 'Apenas administradores do projeto podem confirmar.'; end if;
  if v.status <> 'PREPARADO' then raise exception 'PREPARACAO_NAO_ABERTA: situação atual %', v.status; end if;
  perform public.pre_register_project_member(v.project_id, v.email, v.name, v.job_title, v.proposed_area, v.proposed_permission);
  update public.workspace_directory_staged set status = 'CONFIRMADO', decided_by = auth.uid(), decided_at = now() where id = v.id;
  return v.id;
end $$;

create or replace function public.directory_cancel_staged(p_staged_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v public.workspace_directory_staged;
begin
  if auth.uid() is null then raise exception 'Sessão não autenticada.'; end if;
  select * into v from public.workspace_directory_staged where id = p_staged_id for update;
  if not found then raise exception 'Preparação não encontrada.'; end if;
  if not public.has_project_permission(v.project_id, 'ADMINISTRADOR') then raise exception 'Apenas administradores do projeto podem cancelar.'; end if;
  if v.status <> 'PREPARADO' then raise exception 'PREPARACAO_NAO_ABERTA: situação atual %', v.status; end if;
  update public.workspace_directory_staged set status = 'CANCELADO', decided_by = auth.uid(), decided_at = now() where id = v.id;
  return v.id;
end $$;

revoke all on function public.directory_stage_preregistration(uuid, text, text, text, text, text) from public, anon;
revoke all on function public.directory_confirm_staged(uuid) from public, anon;
revoke all on function public.directory_cancel_staged(uuid) from public, anon;
grant execute on function public.directory_stage_preregistration(uuid, text, text, text, text, text) to authenticated;
grant execute on function public.directory_confirm_staged(uuid) to authenticated;
grant execute on function public.directory_cancel_staged(uuid) to authenticated;
