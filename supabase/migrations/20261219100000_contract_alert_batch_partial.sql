-- REV.07.5 — Resposta PARCIAL do lote de alertas, caso a caso (alternativa à resposta atômica tudo-ou-nada; esta migration é ADITIVA e NÃO altera
-- submit_contract_alert_batch_response). Cada caso roda em sua própria subtransação (BEGIN … EXCEPTION): um caso inválido é REJEITADO com motivo e
-- NÃO desfaz os demais. O lote só vira RESPONDED quando todos os casos tiverem ação. Idempotente: repetir a mesma resposta é ignorado.
-- Ações: RESOLVIDO, EM_ANDAMENTO (plano + prazo comprometido; liga ao SLA do evento quando existir), ENVIADO_PARA (colaborador ATIVO do projeto,
-- nunca o próprio), ESPECIALISTA (consulta: não resolve nem assume). Depende de 20261217100000 (sla_commitment_validate_due/register_committed_deadline).

alter table public.contract_alert_batch_items
  add column if not exists result_status text check (result_status is null or result_status in ('PROCESSED', 'CONSULTED', 'REJECTED', 'DUPLICATE_IGNORED')),
  add column if not exists result_reason text,
  add column if not exists committed_due_at timestamptz,
  add column if not exists plan_text text,
  add column if not exists consulted_at timestamptz;

create or replace function public.submit_contract_alert_batch_response_partial(p_batch_id uuid, p_responses jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := auth.uid();
  v_batch public.contract_alert_batches%rowtype;
  v_item public.contract_alert_batch_items%rowtype;
  r jsonb;
  v_results jsonb := '[]'::jsonb;
  v_outcome jsonb;
  v_action text; v_assigned uuid; v_plan text; v_due timestamptz; v_kind text; v_risk text; v_sla uuid; v_event text;
  v_processed int := 0; v_rejected int := 0; v_consulted int := 0; v_dup int := 0; v_pending int;
begin
  if v_actor is null then raise exception 'Sessão expirada. Faça login novamente.'; end if;
  select * into v_batch from public.contract_alert_batches where id = p_batch_id for update;
  if not found then raise exception 'Lote de alertas não encontrado.'; end if;
  if v_batch.recipient_user_id <> v_actor and not public.has_project_permission(v_batch.project_id, 'ADMIN') then
    raise exception 'Você não tem permissão para responder este lote de alertas.';
  end if;
  if v_batch.status = 'RESPONDED' then raise exception 'Este lote de alertas já foi respondido.'; end if;
  if v_batch.status <> 'SENT' then raise exception 'Este lote de alertas ainda não está disponível para resposta.'; end if;
  if jsonb_typeof(p_responses) <> 'array' then raise exception 'Formato de respostas inválido.'; end if;

  for r in select value from jsonb_array_elements(p_responses) loop
    v_event := r ->> 'eventId';
    begin
      select * into v_item from public.contract_alert_batch_items where batch_id = p_batch_id and event_id::text = v_event for update;
      if not found then
        v_outcome := jsonb_build_object('eventId', v_event, 'result', 'REJECTED', 'reason', 'Evento não pertence a esta mensagem.');
        v_rejected := v_rejected + 1;
      else
        v_action := r ->> 'action';
        v_assigned := nullif(r ->> 'assignedUserId', '')::uuid;
        if v_action is null or v_action not in ('RESOLVIDO', 'EM_ANDAMENTO', 'ENVIADO_PARA', 'ESPECIALISTA') then
          raise exception 'Ação inválida.';
        end if;
        if v_item.action is not null then
          if v_item.action = v_action and coalesce(v_item.assigned_user_id::text, '') = coalesce(v_assigned::text, '') then
            v_outcome := jsonb_build_object('eventId', v_event, 'result', 'DUPLICATE_IGNORED', 'reason', 'Resposta idêntica já registrada.');
            v_dup := v_dup + 1;
          else
            raise exception 'Caso já respondido com outra ação (%).', v_item.action;
          end if;
        elsif v_action = 'ESPECIALISTA' then
          update public.contract_alert_batch_items set consulted_at = now(), result_status = 'CONSULTED', result_reason = 'Consulta ao especialista: não equivale a assumir nem resolver.' where id = v_item.id;
          v_outcome := jsonb_build_object('eventId', v_event, 'result', 'CONSULTED', 'reason', 'Consulta registrada; o caso segue pendente.');
          v_consulted := v_consulted + 1;
        else
          if v_action = 'ENVIADO_PARA' then
            if v_assigned is null or v_assigned = v_actor or not exists (
              select 1 from public.project_memberships pm where pm.project_id = v_batch.project_id and pm.user_id = v_assigned and coalesce(pm.status, 'ACTIVE') = 'ACTIVE'
            ) then raise exception 'Encaminhamento exige colaborador ATIVO do mesmo projeto, diferente de quem responde.'; end if;
          else
            v_assigned := null;
          end if;
          if v_action = 'EM_ANDAMENTO' then
            v_plan := btrim(coalesce(r ->> 'plan', ''));
            if length(v_plan) < 15 then raise exception 'EM ANDAMENTO exige providência suficiente (mín. 15 caracteres).'; end if;
            v_due := (r ->> 'committedDueAt')::timestamptz;
            v_kind := r ->> 'committedInputKind';
            if v_due is null or v_due <= now() then raise exception 'Prazo comprometido deve ser futuro.'; end if;
            v_risk := case v_item.severity when 'CRITICA' then 'CRITICAL' when 'ALTA' then 'HIGH' when 'MEDIA' then 'MEDIUM' else 'LOW' end;
            perform public.sla_commitment_validate_due(v_risk, v_kind, v_due);
            select a.id into v_sla from public.sla_actions a where a.related_event_id = v_item.event_id and a.project_id = v_batch.project_id and a.status not in ('COMPLETED', 'CANCELLED') order by a.created_at limit 1;
            if v_sla is not null then perform public.register_committed_deadline(v_sla, v_plan, v_due, v_kind); end if;
          else
            v_plan := null; v_due := null;
          end if;
          update public.contract_alert_batch_items
             set action = v_action, assigned_user_id = v_assigned, answered_at = now(), answered_by_user_id = v_actor,
                 result_status = 'PROCESSED', result_reason = null, committed_due_at = v_due, plan_text = v_plan
           where id = v_item.id;
          insert into public.audit_log_entries (project_id, actor_type, actor_user_id, actor_label, action, entity_type, entity_id, detail)
          values (v_batch.project_id, 'USER', v_actor, null, 'CONTRACT_ALERT_BATCH_ITEM_RESPONDED', 'CONTRACT_EVENT', v_item.event_id::text,
            format('Alerta de contrato respondido (parcial) no lote %s: %s%s%s. correlationId=%s.', p_batch_id, v_action,
              case when v_assigned is not null then format(' para %s', v_assigned) else '' end,
              case when v_due is not null then format(' com prazo comprometido %s', v_due) else '' end, v_batch.correlation_id));
          v_outcome := jsonb_build_object('eventId', v_event, 'result', 'PROCESSED', 'action', v_action, 'committedDueAt', v_due);
          v_processed := v_processed + 1;
        end if;
      end if;
    exception when others then
      -- a subtransação deste caso foi desfeita; os demais seguem
      v_outcome := jsonb_build_object('eventId', v_event, 'result', 'REJECTED', 'reason', sqlerrm);
      v_rejected := v_rejected + 1;
    end;
    v_results := v_results || v_outcome;
  end loop;

  select count(*) into v_pending from public.contract_alert_batch_items where batch_id = p_batch_id and action is null;
  if v_pending = 0 then
    update public.contract_alert_batches set status = 'RESPONDED', responded_at = now(), responded_by_user_id = v_actor where id = p_batch_id;
    insert into public.audit_log_entries (project_id, actor_type, actor_user_id, actor_label, action, entity_type, entity_id, detail)
    values (v_batch.project_id, 'USER', v_actor, null, 'CONTRACT_ALERT_BATCH_RESPONDED', 'CONTRACT_ALERT_BATCH', p_batch_id::text,
      format('Lote respondido por completo após resposta parcial. correlationId=%s.', v_batch.correlation_id));
  end if;
  return jsonb_build_object('batchId', p_batch_id, 'results', v_results, 'processed', v_processed, 'consulted', v_consulted, 'rejected', v_rejected,
    'duplicates', v_dup, 'pending', v_pending, 'batchClosed', v_pending = 0, 'fullSuccess', v_rejected = 0 and v_pending = 0);
end $$;

revoke all on function public.submit_contract_alert_batch_response_partial(uuid, jsonb) from public, anon;
grant execute on function public.submit_contract_alert_batch_response_partial(uuid, jsonb) to authenticated;
