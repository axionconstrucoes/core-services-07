-- NÃO APLICAR sem autorização específica (alteração de produção). Escopo EXCLUSIVO: um projeto (WEG). Não altera defaults globais nem outros projetos.
-- Valores do proprietário (R16 §10): CRÍTICA 6 h úteis; ALTA 12 h úteis; MÉDIA 2 d úteis; BAIXA 5 d úteis (prazo para ASSUMIR).
-- Estratégia: nada é apagado. Regras gerais ativas atuais do projeto são DESATIVADAS (histórico preservado) e substituídas por UMA regra geral ativa por risco.
-- Intervalos de escalonamento (Nível 2/Diretoria): preservados da regra geral mais antiga existente; se não houver, usam os defaults aprovados (CRÍTICO 1/1? ver abaixo).
-- Rollback: sla_weg_rollback.sql (reativa as linhas desativadas e DESATIVA as inseridas, via snapshot; nada é apagado).
-- Uso: psql ... -v ON_ERROR_STOP=1 -v pid='<uuid-projeto-WEG>' -f sla_weg_aplicar.sql
begin;
set local statement_timeout = '30s';
create table if not exists public.acc_r16_sla_weg_snapshot (
  batch uuid not null, kind text not null check (kind in ('deactivated', 'inserted')), rule_id uuid not null, taken_at timestamptz not null default now(), primary key (batch, rule_id)
);
alter table public.acc_r16_sla_weg_snapshot enable row level security; -- sem policies: só papéis privilegiados
select gen_random_uuid() as batch \gset
-- 1) snapshot e desativação das regras gerais ativas atuais (4 riscos)
insert into public.acc_r16_sla_weg_snapshot (batch, kind, rule_id)
  select :'batch'::uuid, 'deactivated', r.id from public.sla_matrix_rules r where r.project_id = :'pid'::uuid and r.active and r.area is null;
create temp table _esc on commit drop as
  select distinct on (r.risk_level) r.risk_level, r.escalation_2_after_value, r.board_after_value
    from public.sla_matrix_rules r where r.project_id = :'pid'::uuid and r.area is null order by r.risk_level, r.created_at asc, r.id asc;
update public.sla_matrix_rules set active = false, updated_at = now() where id in (select rule_id from public.acc_r16_sla_weg_snapshot where batch = :'batch'::uuid and kind = 'deactivated');
-- 2) uma regra geral ativa por risco (valores do proprietário); escalonamento preservado quando existia
with novos(risk_level, time_unit, assume, esc2, board) as (values
  ('CRITICAL', 'BUSINESS_HOURS', 6, 1, 2), ('HIGH', 'BUSINESS_HOURS', 12, 4, 8), ('MEDIUM', 'BUSINESS_DAYS', 2, 1, 1), ('LOW', 'BUSINESS_DAYS', 5, 3, 2)
), ins as (
  insert into public.sla_matrix_rules (project_id, risk_level, area, time_unit, assume_deadline_value, escalation_2_after_value, board_after_value, is_default, active, updated_by_user_id)
    select :'pid'::uuid, n.risk_level, null, n.time_unit, n.assume, coalesce(e.escalation_2_after_value, n.esc2), coalesce(e.board_after_value, n.board), false, true,
           (select updated_by_user_id from public.sla_matrix_rules where project_id = :'pid'::uuid order by created_at asc limit 1)
      from novos n left join _esc e using (risk_level)
    returning id)
insert into public.acc_r16_sla_weg_snapshot (batch, kind, rule_id) select :'batch'::uuid, 'inserted', id from ins;
-- 3) verificação: exatamente 1 regra geral ativa por risco
do $$ begin
  if exists (select 1 from public.sla_matrix_rules where project_id = :'pid'::uuid and active and area is null group by risk_level having count(*) <> 1) then raise exception 'verificação falhou: regra geral ativa duplicada'; end if;
end $$;
commit;
