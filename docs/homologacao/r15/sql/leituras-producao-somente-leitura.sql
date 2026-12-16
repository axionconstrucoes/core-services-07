-- ACC — LEITURAS DE PRODUÇÃO (R16, corrigido). SOMENTE METADADOS E CONTAGENS. NÃO EXECUTADO. Exige autorização A18.
-- Nenhum corpo/assunto/endereço/nome de arquivo/valor contratual é retornado. Sem to_jsonb de linha. Sem LIMIT (agregações pequenas e verificáveis).
-- Uso:  psql "$URL_SOMENTE_LEITURA" -v ON_ERROR_STOP=1 -v pid='<uuid-projeto-WEG>' -f leituras-producao-somente-leitura.sql
-- IMPORTANTE (AUD-R15-04): estas consultas medem SOMENTE o que existe NO ACC. Cobertura da ORIGEM exige a contagem da origem
-- (Gmail API/DOMAIN_DELEGATION/CRM) por participante e período, fornecida à parte; reconciliar com `reconciliacao-origem.csv` (modelo em docs).
begin read only;
set local statement_timeout = '15s';
set local idle_in_transaction_session_timeout = '30s';

-- Q1. SLA vigente da WEG (colunas explícitas). Confrontar com 6h úteis / 12h úteis / 2 d úteis / 5 d úteis.
select r.risk_level, r.area, r.time_unit, r.assume_deadline_value, r.respond_deadline_value, r.complete_deadline_value,
       r.escalation_2_after_value, r.board_after_value, r.is_default, r.active, r.updated_at
  from public.sla_matrix_rules r
 where r.project_id = :'pid'::uuid and r.active
 order by r.risk_level, r.area nulls first;

-- Q1b. Duplicidade de regras ATIVAS por (risco, área): >1 = ambiguidade de precedência.
select r.risk_level, coalesce(r.area, '(geral)') as area, count(*) as regras_ativas
  from public.sla_matrix_rules r
 where r.project_id = :'pid'::uuid and r.active
 group by 1, 2 having count(*) > 1 order by 1, 2;

-- Q2. E-mails NO ACC por mês, deduplicados por id do provedor (mensagem) e thread. Não prova cobertura da origem.
select date_trunc('month', e.sent_at) as mes,
       count(*) as linhas,
       count(distinct coalesce(e.provider_message_id, e.id::text)) as mensagens_distintas,
       count(*) filter (where e.provider_message_id is null) as sem_id_do_provedor,
       count(distinct e.provider_thread_id) as threads_distintas,
       count(*) filter (where e.project_scope_status <> 'IN_SCOPE') as fora_de_escopo,
       count(*) filter (where e.body_fetched_at is null) as corpo_nao_coletado,
       min(e.sent_at) as primeiro, max(e.sent_at) as ultimo
  from public.emails e
 where e.project_id = :'pid'::uuid
 group by 1 order by 1;

-- Q2b. Anexos por situação de processamento.
select a.processing_status, count(*) as anexos
  from public.email_attachments a
 where a.project_id = :'pid'::uuid
 group by 1 order by 1;

-- Q2c. Controles de coleta por caixa (contagem por modalidade/estado; sem endereços).
select count(*) as controles from public.email_mailbox_collection_controls;

-- Q3. Semanas esperadas × recebidas × processadas (semana ISO do ENVIO do e-mail de origem). Semana sem registro aparece com zeros.
with limites as (
  select date_trunc('week', min(e.sent_at))::date as ini, date_trunc('week', max(e.sent_at))::date as fim
    from public.weekly_report_workbooks w join public.emails e on e.id = w.email_id
   where w.project_id = :'pid'::uuid
), semanas as (
  select generate_series(l.ini, l.fim, interval '7 days')::date as semana from limites l where l.ini is not null
), dados as (
  select date_trunc('week', e.sent_at)::date as semana,
         count(*) as workbooks,
         count(*) filter (where w.status = 'EXTRACTED') as extraidos,
         count(*) filter (where w.status <> 'EXTRACTED') as nao_integrais,
         count(*) filter (where (w.summary -> 'sheetCoverage' ->> 'integral')::boolean) as abas_integrais,
         count(*) filter (where w.summary -> 'sheetCoverage' is null) as sem_cobertura_por_aba
    from public.weekly_report_workbooks w join public.emails e on e.id = w.email_id
   where w.project_id = :'pid'::uuid
   group by 1
)
select s.semana, coalesce(d.workbooks, 0) as workbooks, coalesce(d.extraidos, 0) as extraidos, coalesce(d.nao_integrais, 0) as nao_integrais,
       coalesce(d.abas_integrais, 0) as abas_integrais, coalesce(d.sem_cobertura_por_aba, 0) as sem_cobertura_por_aba,
       case when d.workbooks is null then 'NAO_RECEBIDO' when d.extraidos = 0 then 'RECEBIDO_NAO_PROCESSADO' else 'PROCESSADO_VERIFICAR_ABAS' end as estado
  from semanas s left join dados d using (semana) order by s.semana;
rollback;
