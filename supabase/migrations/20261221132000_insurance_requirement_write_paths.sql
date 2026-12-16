-- R25 / A25 (AUD-R25-05) — caminhos de ESCRITA governados para exigências contratuais de seguro e validação humana de apólices. Aditivo; NÃO aplicada em produção.
-- Sem fundamento contratual não há exigência (cláusula e fonte obrigatórias). Cadastro (rascunho) por MANAGE; confirmação/revogação por ADMIN; nunca INSERT direto.
alter table public.insurance_requirements add column if not exists revoked_by uuid references public.profiles (id) on delete restrict;
alter table public.insurance_requirements add column if not exists revoked_at timestamptz;
alter table public.insurance_requirements add column if not exists revoke_reason text;

create or replace function public.insurance_requirement_save(
  p_project_id uuid, p_modality text, p_clause_ref text, p_source_document_id uuid, p_source_ref text, p_required_amount numeric,
  p_required_params jsonb, p_presentation_due date, p_contract_date date, p_explicit_start date, p_explicit_end date, p_contract_end date,
  p_post_delivery_months integer, p_delivery_date date)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; ex public.insurance_requirements;
begin
  if auth.uid() is null then raise exception 'Sessão não autenticada.'; end if;
  if not public.insurance_access(p_project_id, 'MANAGE') then raise exception 'Apenas gerentes/administradores do projeto cadastram exigências de seguro.'; end if;
  if char_length(btrim(coalesce(p_clause_ref, ''))) = 0 then raise exception 'CLAUSULA_OBRIGATORIA: exigência sem cláusula contratual não é aceita.'; end if;
  if p_source_document_id is null and nullif(btrim(coalesce(p_source_ref, '')), '') is null then raise exception 'FONTE_OBRIGATORIA: informe o documento ou a referência da fonte.'; end if;
  if p_source_document_id is not null and not exists (select 1 from public.documents d where d.id = p_source_document_id and d.project_id = p_project_id) then raise exception 'DOCUMENTO_DE_OUTRO_PROJETO_OU_INEXISTENTE'; end if;
  select * into ex from public.insurance_requirements where project_id = p_project_id and modality = p_modality and clause_ref = btrim(p_clause_ref) and status <> 'REVOGADA' for update;
  if found and ex.status = 'CONFIRMADA' then raise exception 'EXIGENCIA_CONFIRMADA: revogue a exigência confirmada antes de cadastrar nova versão.'; end if;
  if found then
    update public.insurance_requirements set source_document_id = p_source_document_id, source_ref = p_source_ref, required_amount = p_required_amount,
      required_params = coalesce(p_required_params, required_params), presentation_due = p_presentation_due, contract_date = p_contract_date, explicit_start = p_explicit_start,
      explicit_end = p_explicit_end, contract_end = p_contract_end, post_delivery_months = p_post_delivery_months, delivery_date = p_delivery_date, updated_at = now()
    where id = ex.id returning id into v_id;
    return v_id;
  end if;
  insert into public.insurance_requirements (project_id, modality, clause_ref, source_document_id, source_ref, required_amount, required_params, presentation_due, contract_date,
    explicit_start, explicit_end, contract_end, post_delivery_months, delivery_date, status)
  values (p_project_id, p_modality, btrim(p_clause_ref), p_source_document_id, p_source_ref, p_required_amount,
    coalesce(p_required_params, '{"term":true,"amount":true,"coverages":[],"beneficiary":null,"endorsements":[]}'::jsonb), p_presentation_due, p_contract_date,
    p_explicit_start, p_explicit_end, p_contract_end, p_post_delivery_months, p_delivery_date, 'RASCUNHO')
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.insurance_requirement_confirm(p_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare r public.insurance_requirements;
begin
  if auth.uid() is null then raise exception 'Sessão não autenticada.'; end if;
  select * into r from public.insurance_requirements where id = p_id for update;
  if not found then raise exception 'Exigência não encontrada.'; end if;
  if not public.insurance_access(r.project_id, 'ADMIN') then raise exception 'Apenas administradores do projeto confirmam exigências de seguro.'; end if;
  if r.status <> 'RASCUNHO' then raise exception 'EXIGENCIA_NAO_RASCUNHO: situação atual %', r.status; end if;
  update public.insurance_requirements set status = 'CONFIRMADA', confirmed_by = auth.uid(), confirmed_at = now(), updated_at = now() where id = r.id;
  return 'CONFIRMADA';
end $$;

create or replace function public.insurance_requirement_revoke(p_id uuid, p_reason text)
returns text language plpgsql security definer set search_path = '' as $$
declare r public.insurance_requirements;
begin
  if auth.uid() is null then raise exception 'Sessão não autenticada.'; end if;
  select * into r from public.insurance_requirements where id = p_id for update;
  if not found then raise exception 'Exigência não encontrada.'; end if;
  if not public.insurance_access(r.project_id, 'ADMIN') then raise exception 'Apenas administradores do projeto revogam exigências de seguro.'; end if;
  if r.status = 'REVOGADA' then raise exception 'EXIGENCIA_JA_REVOGADA'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'Motivo da revogação é obrigatório (mínimo 5 caracteres).'; end if;
  update public.insurance_requirements set status = 'REVOGADA', revoked_by = auth.uid(), revoked_at = now(), revoke_reason = btrim(p_reason), updated_at = now() where id = r.id;
  return 'REVOGADA';
end $$;

create or replace function public.insurance_policy_validation_revoke(p_validation_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare v public.insurance_policy_validations;
begin
  if auth.uid() is null then raise exception 'Sessão não autenticada.'; end if;
  select * into v from public.insurance_policy_validations where id = p_validation_id for update;
  if not found then raise exception 'Validação não encontrada.'; end if;
  if not public.insurance_access(v.project_id, 'MANAGE') then raise exception 'Apenas gerentes/administradores do projeto revogam validações.'; end if;
  if v.revoked_at is not null then raise exception 'VALIDACAO_JA_REVOGADA'; end if;
  update public.insurance_policy_validations set revoked_at = now() where id = v.id;
  return 'REVOGADA';
end $$;

revoke all on function public.insurance_requirement_save(uuid, text, text, uuid, text, numeric, jsonb, date, date, date, date, date, integer, date) from public, anon;
revoke all on function public.insurance_requirement_confirm(uuid) from public, anon;
revoke all on function public.insurance_requirement_revoke(uuid, text) from public, anon;
revoke all on function public.insurance_policy_validation_revoke(uuid) from public, anon;
grant execute on function public.insurance_requirement_save(uuid, text, text, uuid, text, numeric, jsonb, date, date, date, date, date, integer, date) to authenticated;
grant execute on function public.insurance_requirement_confirm(uuid) to authenticated;
grant execute on function public.insurance_requirement_revoke(uuid, text) to authenticated;
grant execute on function public.insurance_policy_validation_revoke(uuid) to authenticated;

-- ============================================================
-- A29 (AUD-R25-11/13/14/25/26) — validação humana VERSIONADA e vinculada ao conteúdo aprovado; integridade projeto×apólice×documento; concorrência.
-- ============================================================
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'insurance_policies_id_project_key') then
    alter table public.insurance_policies add constraint insurance_policies_id_project_key unique (id, project_id);
  end if;
end $$;
alter table public.insurance_policy_validations add column if not exists policy_version_no integer;
alter table public.insurance_policy_validations add column if not exists content_hash text;
alter table public.insurance_policy_validations add column if not exists approved_params jsonb;
alter table public.insurance_policy_validations add column if not exists revoked_by uuid references public.profiles (id) on delete restrict;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'insurance_policy_validations_policy_project_fk') then
    alter table public.insurance_policy_validations add constraint insurance_policy_validations_policy_project_fk
      foreign key (policy_id, project_id) references public.insurance_policies (id, project_id) on delete restrict;
  end if;
end $$;
-- no máximo UMA validação ativa por apólice (mesmo sob concorrência)
create unique index if not exists insurance_policy_validations_one_active on public.insurance_policy_validations (policy_id) where revoked_at is null;

-- Integridade: documento citado como fonte precisa pertencer ao MESMO projeto (RLS de leitura não garante integridade referencial).
create or replace function public.insurance_document_project_guard() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.source_document_id is not null and not exists (select 1 from public.documents d where d.id = new.source_document_id and d.project_id = new.project_id) then
    raise exception 'DOCUMENTO_DE_OUTRO_PROJETO_OU_INEXISTENTE: source_document_id não pertence ao projeto %', new.project_id;
  end if;
  return new;
end $$;
drop trigger if exists insurance_requirements_document_guard on public.insurance_requirements;
create trigger insurance_requirements_document_guard before insert or update of source_document_id, project_id on public.insurance_requirements for each row execute function public.insurance_document_project_guard();
drop trigger if exists insurance_policies_document_guard on public.insurance_policies;
create trigger insurance_policies_document_guard before insert or update of source_document_id, project_id on public.insurance_policies for each row execute function public.insurance_document_project_guard();

-- Conteúdo canônico da apólice (o que a validação humana aprova). Alteração MATERIAL muda o hash e invalida a validação anterior.
create or replace function public.insurance_policy_content(p_policy_id uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'modality', p.modality, 'policy_number', p.policy_number, 'insurer', p.insurer_name,
    'start', p.coverage_start, 'end', p.coverage_end, 'amount', p.max_amount, 'currency', p.currency,
    'source_document_id', p.source_document_id, 'source_ref', p.source_ref,
    'coverages', coalesce((select jsonb_agg(upper(btrim(c.title)) order by upper(btrim(c.title))) from public.insurance_policy_clauses c where c.policy_id = p.id and c.kind = 'COBERTURA'), '[]'::jsonb),
    'beneficiaries', coalesce((select jsonb_agg(upper(btrim(x.party_name)) order by upper(btrim(x.party_name))) from public.insurance_policy_parties x where x.policy_id = p.id and x.party_role = 'BENEFICIARIO' and x.active and x.party_name is not null), '[]'::jsonb),
    'endorsements', coalesce((select jsonb_agg(upper(btrim(e.requested_text)) order by upper(btrim(e.requested_text))) from public.insurance_endorsements e where e.policy_id = p.id and e.coverage_effective), '[]'::jsonb))
  from public.insurance_policies p where p.id = p_policy_id
$$;
create or replace function public.insurance_policy_content_hash(p_policy_id uuid) returns text language sql stable security definer set search_path = '' as $$
  select encode(sha256(convert_to(public.insurance_policy_content(p_policy_id)::text, 'UTF8')), 'hex')
$$;
revoke all on function public.insurance_policy_content(uuid) from public, anon, authenticated;
revoke all on function public.insurance_policy_content_hash(uuid) from public, anon, authenticated;

create or replace function public.insurance_policy_validate(p_policy_id uuid, p_note text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare pol public.insurance_policies; v_id uuid; v_content jsonb;
begin
  if auth.uid() is null then raise exception 'Sessão não autenticada.'; end if;
  select * into pol from public.insurance_policies where id = p_policy_id for update;   -- serializa validações simultâneas da mesma apólice
  if not found then raise exception 'Apólice não encontrada.'; end if;
  if not public.insurance_access(pol.project_id, 'MANAGE') then raise exception 'Apenas gerentes/administradores do projeto validam apólices.'; end if;
  if pol.status in ('RASCUNHO', 'CANCELADA') then raise exception 'APOLICE_NAO_VALIDAVEL: situação %', pol.status; end if;
  if pol.source_document_id is null and nullif(btrim(coalesce(pol.source_ref, '')), '') is null then raise exception 'SEM_EVIDENCIA: a apólice não tem documento/fonte'; end if;
  v_content := public.insurance_policy_content(p_policy_id);
  update public.insurance_policy_validations set revoked_at = now(), revoked_by = auth.uid() where policy_id = p_policy_id and revoked_at is null;
  insert into public.insurance_policy_validations (project_id, policy_id, validated_by, note, policy_version_no, content_hash, approved_params)
  values (pol.project_id, p_policy_id, auth.uid(), nullif(btrim(coalesce(p_note, '')), ''), pol.version_no, encode(sha256(convert_to(v_content::text, 'UTF8')), 'hex'), v_content)
  returning id into v_id;
  return v_id;
end $$;

-- Situação das validações ativas do projeto (is_current = o conteúdo atual da apólice ainda é o aprovado)
create or replace function public.insurance_policy_validations_status(p_project_id uuid)
returns table (policy_id uuid, validation_id uuid, validated_by uuid, validated_at timestamptz, stored_hash text, current_hash text, is_current boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.insurance_access(p_project_id, 'READ') then raise exception 'Sem acesso ao módulo de seguros do projeto.'; end if;
  return query
    select v.policy_id, v.id, v.validated_by, v.validated_at, v.content_hash, public.insurance_policy_content_hash(v.policy_id), v.content_hash is not distinct from public.insurance_policy_content_hash(v.policy_id)
    from public.insurance_policy_validations v where v.project_id = p_project_id and v.revoked_at is null;
end $$;

revoke all on function public.insurance_policy_validate(uuid, text) from public, anon;
revoke all on function public.insurance_policy_validations_status(uuid) from public, anon;
grant execute on function public.insurance_policy_validate(uuid, text) to authenticated;
grant execute on function public.insurance_policy_validations_status(uuid) to authenticated;
