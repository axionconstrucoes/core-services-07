-- PROCEDIMENTOS DE ENTREGA — antecedência em DIAS CORRIDOS (R17, revisada no R18). ADITIVA; reutiliza project_delivery_items e o histórico existente.
-- NÃO APLICADA EM PRODUÇÃO (aplicação exige autorização). Depende de 20261027130000 e 20261027160000.
--  - lead_days: inteiro >= 0 (0 = a própria data de entrega); NULL = NÃO configurada (nunca zero);
--  - só para providências da fase ENTREGA com aplicabilidade contratual CONFIRMADA por uma pessoa (sem alerta genérico);
--  - data-limite (deadline) = DATA DE REFERÊNCIA aplicada - lead_days (dias corridos; inclui sábados/domingos/feriados);
--  - limpar a antecedência REMOVE a data operacional calculada e restaura a data EXPRESSA anterior (deadline_manual), se existir;
--  - PRAZO CONTRATUAL x REFERÊNCIA OPERACIONAL (R18): a referência aplicada (projects.delivery_reference_date) só muda
--    (a) por data contratual definida via RPC com fundamento + motivo; (b) por ANTECIPAÇÃO do planejamento (conservador);
--    (c) por ADIAMENTO do planejamento somente após confirmação explícita (RPC com motivo). Adiamento sem confirmação fica PENDENTE e
--    NÃO desloca nenhuma obrigação. Tudo é registrado em project_delivery_reference_events (autor, fundamento, motivo);
--  - SLAs de alerta não são tocados (seguem horas/dias úteis).

alter table public.project_delivery_items
  add column if not exists lead_days integer,
  add column if not exists lead_days_reason text,
  add column if not exists deadline_manual date;

alter table public.project_delivery_items
  add constraint project_delivery_items_lead_days_valid check (lead_days is null or (lead_days between 0 and 3650)),
  add constraint project_delivery_items_lead_days_contractual check (lead_days is null or (phase = 'ENTREGA' and applicability_confirmed));

alter table public.project_delivery_item_events drop constraint if exists project_delivery_item_events_kind_check;
alter table public.project_delivery_item_events
  add constraint project_delivery_item_events_kind_check
  check (kind in ('CREATED', 'STATUS', 'FIELD', 'EVIDENCE', 'END_DATE_CHANGED', 'LEAD_DAYS_CHANGED', 'DEADLINE_RECALCULATED'));

-- Referência de data de entrega SEPARADA do planejamento (baseline_end_date).
alter table public.projects
  add column if not exists contract_delivery_date date,
  add column if not exists contract_delivery_basis text,
  add column if not exists delivery_reference_date date,
  add column if not exists delivery_reference_source text check (delivery_reference_source is null or delivery_reference_source in ('CONTRATO', 'PLANEJAMENTO')),
  add column if not exists delivery_reference_pending_date date;

create table public.project_delivery_reference_events (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  kind text not null check (kind in ('REFERENCIA_DEFINIDA', 'ANTECIPADA_AUTOMATICAMENTE', 'ADIAMENTO_PENDENTE', 'ADIAMENTO_CONFIRMADO', 'DATA_CONTRATUAL_DEFINIDA', 'PLANEJAMENTO_ALTERADO_SEM_EFEITO')),
  previous_date date,
  new_date date,
  basis text,
  reason text,
  actor_user_id uuid,
  created_at timestamptz not null default now()
);
create index project_delivery_reference_events_project_idx on public.project_delivery_reference_events (project_id, created_at);
alter table public.project_delivery_reference_events enable row level security;
revoke all on public.project_delivery_reference_events from anon, authenticated;
grant select on public.project_delivery_reference_events to authenticated;
create policy "project_delivery_reference_events_select_members"
  on public.project_delivery_reference_events for select to authenticated
  using (exists (select 1 from public.project_memberships pm where pm.project_id = project_delivery_reference_events.project_id and pm.user_id = auth.uid() and pm.status = 'ACTIVE'));

-- Guarda: as colunas de referência só mudam pelas funções desta migration (nunca por UPDATE direto de usuário).
create or replace function public.projects_guard_delivery_reference()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated')
     and (new.contract_delivery_date is distinct from old.contract_delivery_date
          or new.contract_delivery_basis is distinct from old.contract_delivery_basis
          or new.delivery_reference_date is distinct from old.delivery_reference_date
          or new.delivery_reference_source is distinct from old.delivery_reference_source
          or new.delivery_reference_pending_date is distinct from old.delivery_reference_pending_date) then
    raise exception 'A referência de data de entrega só pode ser alterada pelas funções de referência (com fundamento e motivo).';
  end if;
  return new;
end;
$$;
revoke all on function public.projects_guard_delivery_reference() from public, anon, authenticated;
create trigger projects_guard_delivery_reference
before update on public.projects
for each row execute function public.projects_guard_delivery_reference();

-- Cálculo (BEFORE): a data-limite acompanha a referência APLICADA; limpar a antecedência desfaz a data calculada.
create or replace function public.project_delivery_items_apply_lead_days()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ref date;
  v_applied date;
  v_baseline date;
begin
  -- R21 (AUD-R21-05): a antecedência só muda pelas RPCs (security definer, GESTOR, com motivo). Escrita direta por anon/authenticated é negada.
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'INSERT' and (new.lead_days is not null or new.lead_days_reason is not null or new.deadline_manual is not null) then
      raise exception 'A antecedência só pode ser configurada por delivery_item_set_lead_days.' using errcode = '42501';
    elsif tg_op = 'UPDATE' and (new.lead_days is distinct from old.lead_days or new.lead_days_reason is distinct from old.lead_days_reason or new.deadline_manual is distinct from old.deadline_manual) then
      raise exception 'A antecedência só pode ser alterada por delivery_item_set_lead_days.' using errcode = '42501';
    end if;
  end if;
  if tg_op = 'UPDATE' then
    if new.lead_days is null and old.lead_days is not null then
      -- limpeza: remove a data operacional calculada; restaura a data EXPRESSA anterior (se o usuário não definiu outra no mesmo ato)
      if new.deadline is not distinct from old.deadline then new.deadline := old.deadline_manual; end if;
      new.deadline_manual := null;
    elsif new.lead_days is not null and old.lead_days is null then
      new.deadline_manual := old.deadline;
    end if;
  elsif new.lead_days is not null then
    new.deadline_manual := new.deadline;
  end if;

  if new.lead_days is not null then
    select p.delivery_reference_date, p.baseline_end_date into v_applied, v_baseline from public.projects p where p.id = new.project_id;
    if v_applied is null and v_baseline is not null then
      -- primeira configuração: a referência inicial é o planejamento vigente, registrada como PLANEJAMENTO
      update public.projects set delivery_reference_date = v_baseline, delivery_reference_source = 'PLANEJAMENTO' where id = new.project_id;
      insert into public.project_delivery_reference_events (project_id, kind, previous_date, new_date, basis, reason, actor_user_id)
      values (new.project_id, 'REFERENCIA_DEFINIDA', null, v_baseline, 'Planejamento (baseline_end_date)', 'Referência inicial ao configurar a primeira antecedência.', auth.uid());
      v_applied := v_baseline;
    end if;
    v_ref := v_applied;
    new.deadline := case when v_ref is null then null else v_ref - new.lead_days end;
  end if;
  return new;
end;
$$;
revoke all on function public.project_delivery_items_apply_lead_days() from public, anon, authenticated;

create trigger project_delivery_items_apply_lead_days
before insert or update on public.project_delivery_items
for each row execute function public.project_delivery_items_apply_lead_days();

-- Histórico (AFTER): antecedência alterada ou data-limite recalculada.
create or replace function public.project_delivery_items_log_lead_days()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.lead_days is distinct from old.lead_days then
    insert into public.project_delivery_item_events (item_id, project_id, kind, actor_user_id, detail)
    values (new.id, new.project_id, 'LEAD_DAYS_CHANGED', auth.uid(),
      'Antecedência: ' || coalesce(old.lead_days::text, 'não configurada') || ' → ' || coalesce(new.lead_days::text, 'não configurada')
      || ' dia(s) corrido(s). Data-limite: ' || coalesce(to_char(old.deadline, 'YYYY-MM-DD'), 'sem data') || ' → ' || coalesce(to_char(new.deadline, 'YYYY-MM-DD'), 'sem data')
      || '. Motivo: ' || coalesce(nullif(btrim(new.lead_days_reason), ''), 'não informado') || '.');
  elsif new.lead_days is not null and new.deadline is distinct from old.deadline then
    insert into public.project_delivery_item_events (item_id, project_id, kind, actor_user_id, detail)
    values (new.id, new.project_id, 'DEADLINE_RECALCULATED', auth.uid(),
      'Referência da data de entrega alterada: data-limite ' || coalesce(to_char(old.deadline, 'YYYY-MM-DD'), 'sem data') || ' → ' || coalesce(to_char(new.deadline, 'YYYY-MM-DD'), 'sem data')
      || ' (antecedência ' || new.lead_days || ' dia(s) corrido(s)). Atrasos já registrados permanecem registrados.');
  end if;
  return new;
end;
$$;
revoke all on function public.project_delivery_items_log_lead_days() from public, anon, authenticated;

create trigger project_delivery_items_log_lead_days
after update on public.project_delivery_items
for each row execute function public.project_delivery_items_log_lead_days();

-- Planejamento (baseline_end_date) mudou: NUNCA desloca silenciosamente uma obrigação para depois.
create or replace function public.projects_recalc_delivery_lead_days()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.baseline_end_date is distinct from old.baseline_end_date then
    if new.contract_delivery_date is not null then
      insert into public.project_delivery_reference_events (project_id, kind, previous_date, new_date, basis, reason, actor_user_id)
      values (new.id, 'PLANEJAMENTO_ALTERADO_SEM_EFEITO', old.baseline_end_date, new.baseline_end_date, new.contract_delivery_basis, 'Planejamento alterado; a referência contratual vigente foi mantida.', auth.uid());
    elsif new.delivery_reference_date is null then
      null; -- nenhuma antecedência aplicada ainda: nada a recalcular
    elsif new.baseline_end_date is not null and new.baseline_end_date < new.delivery_reference_date then
      update public.projects set delivery_reference_date = new.baseline_end_date, delivery_reference_source = 'PLANEJAMENTO', delivery_reference_pending_date = null where id = new.id;
      insert into public.project_delivery_reference_events (project_id, kind, previous_date, new_date, basis, reason, actor_user_id)
      values (new.id, 'ANTECIPADA_AUTOMATICAMENTE', new.delivery_reference_date, new.baseline_end_date, 'Planejamento (baseline_end_date)', 'Antecipação aplicada automaticamente (conservadora).', auth.uid());
      update public.project_delivery_items set lead_days = lead_days where project_id = new.id and lead_days is not null;
    elsif new.baseline_end_date is not distinct from new.delivery_reference_date then
      update public.projects set delivery_reference_pending_date = null where id = new.id;
    else
      update public.projects set delivery_reference_pending_date = new.baseline_end_date where id = new.id;
      insert into public.project_delivery_reference_events (project_id, kind, previous_date, new_date, basis, reason, actor_user_id)
      values (new.id, 'ADIAMENTO_PENDENTE', new.delivery_reference_date, new.baseline_end_date, 'Planejamento (baseline_end_date)', 'Adiamento NÃO aplicado: depende de confirmação explícita com motivo.', auth.uid());
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.projects_recalc_delivery_lead_days() from public, anon, authenticated;

create trigger projects_recalc_delivery_lead_days
after update of baseline_end_date on public.projects
for each row execute function public.projects_recalc_delivery_lead_days();

-- Escrita pela interface: antecedência (gestor, fundamento contratual confirmado, motivo).
create or replace function public.delivery_item_set_lead_days(p_item_id uuid, p_lead_days integer, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_item public.project_delivery_items%rowtype;
begin
  if v_actor is null then raise exception 'Sessão expirada. Faça login novamente.'; end if;
  select * into v_item from public.project_delivery_items where id = p_item_id;
  if not found then raise exception 'Providência não encontrada.'; end if;
  if not public.has_project_permission(v_item.project_id, 'GESTOR') then
    raise exception 'Você não tem permissão para configurar as providências desta obra.';
  end if;
  if p_lead_days is not null and (p_lead_days < 0 or p_lead_days > 3650) then raise exception 'Antecedência deve ser um número inteiro de 0 a 3650 dias corridos.'; end if;
  if p_lead_days is not null and v_item.phase <> 'ENTREGA' then raise exception 'Antecedência só se aplica a procedimentos de entrega.'; end if;
  if p_lead_days is not null and not v_item.applicability_confirmed then
    raise exception 'Confirme antes que o contrato exige este procedimento (aplicabilidade contratual).';
  end if;
  if p_lead_days is distinct from v_item.lead_days and btrim(coalesce(p_reason, '')) = '' then
    raise exception 'Informe o motivo da alteração da antecedência.';
  end if;
  update public.project_delivery_items set lead_days = p_lead_days, lead_days_reason = nullif(btrim(coalesce(p_reason, '')), '') where id = p_item_id;
end;
$$;
revoke all on function public.delivery_item_set_lead_days(uuid, integer, text) from public, anon;
grant execute on function public.delivery_item_set_lead_days(uuid, integer, text) to authenticated;

-- Data de entrega CONTRATUAL (com fundamento e motivo); recalcula as antecedências; NULL remove a data contratual (volta ao planejamento).
create or replace function public.project_set_contract_delivery_date(p_project_id uuid, p_date date, p_basis text, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_p public.projects%rowtype;
  v_new date;
begin
  if v_actor is null then raise exception 'Sessão expirada. Faça login novamente.'; end if;
  select * into v_p from public.projects where id = p_project_id;
  if not found then raise exception 'Obra não encontrada.'; end if;
  if not public.has_project_permission(p_project_id, 'GESTOR') then raise exception 'Você não tem permissão para definir a data de entrega contratual desta obra.'; end if;
  if btrim(coalesce(p_reason, '')) = '' then raise exception 'Informe o motivo.'; end if;
  if p_date is not null and btrim(coalesce(p_basis, '')) = '' then raise exception 'Informe o fundamento contratual (cláusula ou documento).'; end if;
  v_new := coalesce(p_date, v_p.baseline_end_date);
  update public.projects set contract_delivery_date = p_date, contract_delivery_basis = nullif(btrim(coalesce(p_basis, '')), ''),
    delivery_reference_date = v_new, delivery_reference_source = case when p_date is null then 'PLANEJAMENTO' else 'CONTRATO' end,
    delivery_reference_pending_date = null where id = p_project_id;
  insert into public.project_delivery_reference_events (project_id, kind, previous_date, new_date, basis, reason, actor_user_id)
  values (p_project_id, 'DATA_CONTRATUAL_DEFINIDA', v_p.delivery_reference_date, v_new, nullif(btrim(coalesce(p_basis, '')), ''), btrim(p_reason), v_actor);
  update public.project_delivery_items set lead_days = lead_days where project_id = p_project_id and lead_days is not null;
end;
$$;
revoke all on function public.project_set_contract_delivery_date(uuid, date, text, text) from public, anon;
grant execute on function public.project_set_contract_delivery_date(uuid, date, text, text) to authenticated;

-- Confirmação EXPLÍCITA do adiamento do planejamento (com motivo): só então a referência e as datas-limite se deslocam.
create or replace function public.project_confirm_delivery_postponement(p_project_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_p public.projects%rowtype;
begin
  if v_actor is null then raise exception 'Sessão expirada. Faça login novamente.'; end if;
  select * into v_p from public.projects where id = p_project_id;
  if not found then raise exception 'Obra não encontrada.'; end if;
  if not public.has_project_permission(p_project_id, 'GESTOR') then raise exception 'Você não tem permissão para confirmar o adiamento desta obra.'; end if;
  if v_p.contract_delivery_date is not null then raise exception 'A obra tem data de entrega contratual; altere-a pela função da data contratual (com fundamento).'; end if;
  if v_p.delivery_reference_pending_date is null and v_p.baseline_end_date is not distinct from v_p.delivery_reference_date then raise exception 'Não há adiamento pendente.'; end if;
  if btrim(coalesce(p_reason, '')) = '' then raise exception 'Informe o motivo da confirmação do adiamento.'; end if;
  update public.projects set delivery_reference_date = v_p.baseline_end_date, delivery_reference_source = 'PLANEJAMENTO', delivery_reference_pending_date = null where id = p_project_id;
  insert into public.project_delivery_reference_events (project_id, kind, previous_date, new_date, basis, reason, actor_user_id)
  values (p_project_id, 'ADIAMENTO_CONFIRMADO', v_p.delivery_reference_date, v_p.baseline_end_date, 'Planejamento (baseline_end_date)', btrim(p_reason), v_actor);
  update public.project_delivery_items set lead_days = lead_days where project_id = p_project_id and lead_days is not null;
end;
$$;
revoke all on function public.project_confirm_delivery_postponement(uuid, text) from public, anon;
grant execute on function public.project_confirm_delivery_postponement(uuid, text) to authenticated;
