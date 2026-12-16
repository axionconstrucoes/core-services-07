-- Rollback REV.07.5 resposta parcial do lote. Transacional; RECUSA (ROLLBACK_BLOCKED) quando há resultado por caso/prazo/plano/consulta gravados (evidência).
begin;
-- 2a execução (idempotência): colunas já removidas => SQL dinâmico dentro da guarda.
do $$
declare v_has boolean;
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'contract_alert_batch_items' and column_name = 'result_status') then
    execute 'select exists (select 1 from public.contract_alert_batch_items where result_status is not null or committed_due_at is not null or plan_text is not null or consulted_at is not null)' into v_has;
    if v_has then
      raise exception 'ROLLBACK_BLOCKED: há respostas parciais gravadas em contract_alert_batch_items; exporte e remova manualmente com autorização';
    end if;
  end if;
end $$;
drop function if exists public.submit_contract_alert_batch_response_partial(uuid, jsonb);
alter table public.contract_alert_batch_items
  drop column if exists consulted_at, drop column if exists plan_text, drop column if exists committed_due_at, drop column if exists result_reason, drop column if exists result_status;
commit;
