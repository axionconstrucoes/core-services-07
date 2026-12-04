-- REV.07.4 — Prazo comprometido (PROPOSTA de homologação; NÃO aplicar em produção antes da ratificação do proprietário).
-- EM ANDAMENTO registra plano + prazo comprometido; o motor existente passa a monitorar `complete_due_at` (NOT_COMPLETED).
-- CRÍTICO/ALTO: data e hora. MÉDIO/BAIXO: data (referência 18:00 America/Sao_Paulo, dia útil). Prorrogação: justificativa,
-- limite (CRÍTICO/ALTO 1; MÉDIO/BAIXO 2; acima, ou após o vencimento, só com aprovação de ADMINISTRADOR). Histórico append-only.
-- Procedimentos SSMA (related_ssma_corrective_action_id) ficam FORA desta regra. Escalonamentos já ocorridos nunca são desfeitos.

alter table public.sla_actions
  add column if not exists committed_due_at timestamptz,
  add column if not exists committed_original_due_at timestamptz,
  add column if not exists commitment_extensions smallint not null default 0 check (commitment_extensions >= 0);

create table if not exists public.sla_action_commitments (
  id uuid primary key default gen_random_uuid(),
  action_id uuid not null references public.sla_actions(id) on delete restrict,
  project_id uuid not null references public.projects(id) on delete restrict,
  kind text not null check (kind in ('COMMITMENT', 'EXTENSION')),
  sequence smallint not null check (sequence >= 1),
  previous_due_at timestamptz,
  due_at timestamptz not null,
  due_input_kind text not null check (due_input_kind in ('DATETIME', 'DATE')),
  plan_text text,
  justification text,
  director_approved boolean not null default false,
  created_by_user_id uuid,
  created_at timestamptz not null default now(),
  unique (action_id, sequence)
);
create index if not exists sla_action_commitments_action_idx on public.sla_action_commitments (action_id, sequence);
alter table public.sla_action_commitments enable row level security;
-- Sem políticas: leitura/escrita só por funções SECURITY DEFINER (abaixo) ou service role.

create or replace function public.sla_action_commitments_append_only() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'sla_action_commitments is append-only';
end $$;
drop trigger if exists sla_action_commitments_no_update on public.sla_action_commitments;
create trigger sla_action_commitments_no_update before update or delete on public.sla_action_commitments
  for each row execute function public.sla_action_commitments_append_only();

create or replace function public.sla_commitment_validate_due(p_risk text, p_kind text, p_due timestamptz)
returns void language plpgsql immutable set search_path = '' as $$
declare v_local timestamp := (p_due at time zone 'America/Sao_Paulo');
begin
  if p_risk in ('CRITICAL', 'HIGH') then
    if p_kind <> 'DATETIME' then raise exception 'CRITICAL/HIGH require date and time'; end if;
  else
    if p_kind <> 'DATE' then raise exception 'MEDIUM/LOW require a date'; end if;
    if v_local::time <> time '18:00' then raise exception 'Date-only deadlines use 18:00 America/Sao_Paulo as reference'; end if;
    if extract(isodow from v_local) > 5 then raise exception 'Date-only deadline must fall on a business day'; end if;
  end if;
end $$;

create or replace function public.register_committed_deadline(p_action_id uuid, p_plan text, p_due_at timestamptz, p_input_kind text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_a public.sla_actions%rowtype; v_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  select * into v_a from public.sla_actions where id = p_action_id for update;
  if not found then raise exception 'SLA action not found'; end if;
  if v_a.responsible_user_id is distinct from auth.uid() and not public.has_project_permission(v_a.project_id, 'ADMINISTRADOR') then
    raise exception 'Only the responsible user or an administrator can register the commitment';
  end if;
  if v_a.related_ssma_corrective_action_id is not null then raise exception 'SSMA actions follow their own emergency procedure'; end if;
  if v_a.status in ('COMPLETED', 'CANCELLED') then raise exception 'Cannot commit a completed/cancelled action'; end if;
  if v_a.committed_due_at is not null then raise exception 'Commitment already registered — use extension'; end if;
  if length(btrim(coalesce(p_plan, ''))) < 15 then raise exception 'EM ANDAMENTO requires a sufficient action plan (min. 15 characters)'; end if;
  if p_due_at is null or p_due_at <= now() then raise exception 'Committed deadline must be in the future'; end if;
  perform public.sla_commitment_validate_due(v_a.risk_level, p_input_kind, p_due_at);
  update public.sla_actions set committed_due_at = p_due_at, committed_original_due_at = p_due_at, complete_due_at = p_due_at,
    acknowledged_at = coalesce(acknowledged_at, now()), acknowledged_by_user_id = coalesce(acknowledged_by_user_id, auth.uid()),
    status = case when status = 'PENDING' then 'IN_PROGRESS' else status end
  where id = p_action_id;
  insert into public.sla_action_commitments (action_id, project_id, kind, sequence, previous_due_at, due_at, due_input_kind, plan_text, created_by_user_id)
  values (p_action_id, v_a.project_id, 'COMMITMENT', 1, null, p_due_at, p_input_kind, btrim(p_plan), auth.uid()) returning id into v_id;
  insert into public.audit_log_entries (project_id, actor_type, actor_user_id, actor_label, action, entity_type, entity_id, detail)
  values (v_a.project_id, 'USER', auth.uid(), null, 'SLA_COMMITMENT_REGISTERED', 'SLA_ACTION', p_action_id::text,
    format('Prazo comprometido registrado: %s (%s). Prazo inicial preservado: %s.', p_due_at, p_input_kind, v_a.assume_due_at));
  return v_id;
end $$;

create or replace function public.extend_committed_deadline(p_action_id uuid, p_new_due_at timestamptz, p_input_kind text, p_justification text, p_director_approved boolean default false)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_a public.sla_actions%rowtype; v_id uuid; v_max smallint; v_is_admin boolean; v_expired boolean;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  select * into v_a from public.sla_actions where id = p_action_id for update;
  if not found then raise exception 'SLA action not found'; end if;
  v_is_admin := public.has_project_permission(v_a.project_id, 'ADMINISTRADOR');
  if v_a.responsible_user_id is distinct from auth.uid() and not v_is_admin then raise exception 'Only the responsible user or an administrator can extend'; end if;
  if v_a.related_ssma_corrective_action_id is not null then raise exception 'SSMA actions follow their own emergency procedure'; end if;
  if v_a.status in ('COMPLETED', 'CANCELLED') then raise exception 'Cannot extend a completed/cancelled action'; end if;
  if v_a.committed_due_at is null then raise exception 'No commitment registered'; end if;
  if length(btrim(coalesce(p_justification, ''))) < 15 then raise exception 'Extension requires a justification (min. 15 characters)'; end if;
  if p_new_due_at is null or p_new_due_at <= v_a.committed_due_at then raise exception 'New deadline must be later than the current one'; end if;
  if p_new_due_at <= now() then raise exception 'Committed deadline must be in the future'; end if;
  perform public.sla_commitment_validate_due(v_a.risk_level, p_input_kind, p_new_due_at);
  v_max := case when v_a.risk_level in ('CRITICAL', 'HIGH') then 1 else 2 end;
  v_expired := v_a.committed_due_at <= now();
  if (v_expired or v_a.commitment_extensions >= v_max) and not (p_director_approved and v_is_admin) then
    raise exception 'Extension % requires administrator approval', case when v_expired then 'after expiry' else 'beyond the limit' end;
  end if;
  update public.sla_actions set committed_due_at = p_new_due_at, complete_due_at = p_new_due_at, commitment_extensions = commitment_extensions + 1 where id = p_action_id;
  insert into public.sla_action_commitments (action_id, project_id, kind, sequence, previous_due_at, due_at, due_input_kind, justification, director_approved, created_by_user_id)
  values (p_action_id, v_a.project_id, 'EXTENSION', v_a.commitment_extensions + 2, v_a.committed_due_at, p_new_due_at, p_input_kind, btrim(p_justification), p_director_approved and v_is_admin, auth.uid()) returning id into v_id;
  insert into public.audit_log_entries (project_id, actor_type, actor_user_id, actor_label, action, entity_type, entity_id, detail)
  values (v_a.project_id, 'USER', auth.uid(), null, 'SLA_COMMITMENT_EXTENDED', 'SLA_ACTION', p_action_id::text,
    format('Prorrogação %s: %s → %s. Prazo original comprometido: %s. Escalonamentos anteriores preservados.', v_a.commitment_extensions + 1, v_a.committed_due_at, p_new_due_at, v_a.committed_original_due_at));
  return v_id;
end $$;

revoke all on function public.register_committed_deadline(uuid, text, timestamptz, text) from public, anon;
revoke all on function public.extend_committed_deadline(uuid, timestamptz, text, text, boolean) from public, anon;
grant execute on function public.register_committed_deadline(uuid, text, timestamptz, text) to authenticated;
grant execute on function public.extend_committed_deadline(uuid, timestamptz, text, text, boolean) to authenticated;
