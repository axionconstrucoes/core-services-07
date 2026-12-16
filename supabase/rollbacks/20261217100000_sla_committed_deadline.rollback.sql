-- Rollback REV.07.4 prazo comprometido (proposta). Transacional; RECUSA (ROLLBACK_BLOCKED) quando há compromisso/prorrogação gravados (evidência).
begin;
-- 2a execução (idempotência): tabela/coluna já removidas. As guardas usam SQL dinâmico para que objeto ausente não seja resolvido em tempo de análise.
do $$
declare v_has boolean;
begin
  if to_regclass('public.sla_action_commitments') is not null then
    execute 'select exists (select 1 from public.sla_action_commitments)' into v_has;
    if v_has then
      raise exception 'ROLLBACK_BLOCKED: há compromissos/prorrogações gravados em sla_action_commitments; exporte e remova manualmente com autorização';
    end if;
  end if;
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'sla_actions' and column_name = 'committed_due_at') then
    execute 'select exists (select 1 from public.sla_actions where committed_due_at is not null)' into v_has;
    if v_has then
      raise exception 'ROLLBACK_BLOCKED: há ações com prazo comprometido gravado em sla_actions';
    end if;
  end if;
end $$;
drop function if exists public.extend_committed_deadline(uuid, timestamptz, text, text, boolean);
drop function if exists public.register_committed_deadline(uuid, text, timestamptz, text);
drop function if exists public.sla_commitment_validate_due(text, text, timestamptz);
drop trigger if exists sla_action_commitments_no_update on public.sla_action_commitments;
drop table if exists public.sla_action_commitments;
drop function if exists public.sla_action_commitments_append_only();
alter table public.sla_actions drop column if exists commitment_extensions, drop column if exists committed_original_due_at, drop column if exists committed_due_at;
commit;
