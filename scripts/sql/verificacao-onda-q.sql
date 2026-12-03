-- VERIFICACAO DE ONDA Q (SOMENTE LEITURA) - GERADO por scripts/gen-verificacao-onda.mjs; nao edite a mao.
-- Prazo comprometido (REV.07.4) + jobs de respostas acc-replies/acc-ssma-replies DESLIGADOS (REV.07.5, migration 20261218100000) + resposta parcial do lote caso a caso (20261219100000): colunas committed_due_at/committed_original_due_at/commitment_extensions em sla_actions, historico append-only sla_action_commitments e RPCs register_committed_deadline/extend_committed_deadline. PENDENTE: NAO aplicada em producao; so apos a ratificacao do proprietario (a regra muda o escalonamento de acoes assumidas). Ja aplicada e testada apenas no acc-homolog. Rollback transacional com guarda ROLLBACK_BLOCKED em supabase/rollbacks.
-- Uso: psql "$CONN" -v fase=antes  -f scripts/sql/verificacao-onda-q.sql   (esperado: falhas = 0 e todos os objetos novos AUSENTES)
--      psql "$CONN" -v fase=depois -f scripts/sql/verificacao-onda-q.sql   (esperado: falhas = 0 e todos presentes)
-- Sempre rode TAMBEM scripts/sql/p0-verificar-record-risk-alert-action.sql (esperado ok = true).
-- Nada e criado, alterado ou apagado: a transacao e READ ONLY e termina em ROLLBACK.
\if :{?fase}
\else
\set fase depois
\endif
begin read only;
with o(migration, tipo, objeto, existe) as (values
    ('20261217100000_sla_committed_deadline', 'tabela', 'sla_action_commitments', to_regclass('public.sla_action_commitments') is not null),
    ('20261217100000_sla_committed_deadline', 'coluna', 'sla_actions.committed_due_at', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'sla_actions' and column_name = 'committed_due_at')),
    ('20261217100000_sla_committed_deadline', 'coluna', 'sla_actions.committed_original_due_at', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'sla_actions' and column_name = 'committed_original_due_at')),
    ('20261217100000_sla_committed_deadline', 'coluna', 'sla_actions.commitment_extensions', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'sla_actions' and column_name = 'commitment_extensions')),
    ('20261217100000_sla_committed_deadline', 'indice', 'sla_action_commitments_action_idx', exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'sla_action_commitments_action_idx')),
    ('20261217100000_sla_committed_deadline', 'funcao', 'sla_action_commitments_append_only', exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'sla_action_commitments_append_only')),
    ('20261217100000_sla_committed_deadline', 'funcao', 'sla_commitment_validate_due', exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'sla_commitment_validate_due')),
    ('20261217100000_sla_committed_deadline', 'funcao', 'register_committed_deadline', exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'register_committed_deadline')),
    ('20261217100000_sla_committed_deadline', 'funcao', 'extend_committed_deadline', exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'extend_committed_deadline')),
    ('20261218100000_replies_jobs', 'sem-objeto-novo', '(redefine funcoes/politicas/dados: conferir P0 e docs/implantacao/03)', null::boolean),
    ('20261219100000_contract_alert_batch_partial', 'coluna', 'contract_alert_batch_items.result_status', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'contract_alert_batch_items' and column_name = 'result_status')),
    ('20261219100000_contract_alert_batch_partial', 'coluna', 'contract_alert_batch_items.result_reason', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'contract_alert_batch_items' and column_name = 'result_reason')),
    ('20261219100000_contract_alert_batch_partial', 'coluna', 'contract_alert_batch_items.committed_due_at', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'contract_alert_batch_items' and column_name = 'committed_due_at')),
    ('20261219100000_contract_alert_batch_partial', 'coluna', 'contract_alert_batch_items.plan_text', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'contract_alert_batch_items' and column_name = 'plan_text')),
    ('20261219100000_contract_alert_batch_partial', 'coluna', 'contract_alert_batch_items.consulted_at', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'contract_alert_batch_items' and column_name = 'consulted_at')),
    ('20261219100000_contract_alert_batch_partial', 'funcao', 'submit_contract_alert_batch_response_partial', exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'submit_contract_alert_batch_response_partial'))
)
select migration, tipo, objeto, existe,
       case when existe is null or tipo = 'funcao' then null else existe = (:'fase' = 'depois') end as ok
  from o order by migration, tipo, objeto;
with o(migration, tipo, objeto, existe) as (values
    ('20261217100000_sla_committed_deadline', 'tabela', 'sla_action_commitments', to_regclass('public.sla_action_commitments') is not null),
    ('20261217100000_sla_committed_deadline', 'coluna', 'sla_actions.committed_due_at', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'sla_actions' and column_name = 'committed_due_at')),
    ('20261217100000_sla_committed_deadline', 'coluna', 'sla_actions.committed_original_due_at', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'sla_actions' and column_name = 'committed_original_due_at')),
    ('20261217100000_sla_committed_deadline', 'coluna', 'sla_actions.commitment_extensions', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'sla_actions' and column_name = 'commitment_extensions')),
    ('20261217100000_sla_committed_deadline', 'indice', 'sla_action_commitments_action_idx', exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'sla_action_commitments_action_idx')),
    ('20261217100000_sla_committed_deadline', 'funcao', 'sla_action_commitments_append_only', exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'sla_action_commitments_append_only')),
    ('20261217100000_sla_committed_deadline', 'funcao', 'sla_commitment_validate_due', exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'sla_commitment_validate_due')),
    ('20261217100000_sla_committed_deadline', 'funcao', 'register_committed_deadline', exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'register_committed_deadline')),
    ('20261217100000_sla_committed_deadline', 'funcao', 'extend_committed_deadline', exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'extend_committed_deadline')),
    ('20261218100000_replies_jobs', 'sem-objeto-novo', '(redefine funcoes/politicas/dados: conferir P0 e docs/implantacao/03)', null::boolean),
    ('20261219100000_contract_alert_batch_partial', 'coluna', 'contract_alert_batch_items.result_status', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'contract_alert_batch_items' and column_name = 'result_status')),
    ('20261219100000_contract_alert_batch_partial', 'coluna', 'contract_alert_batch_items.result_reason', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'contract_alert_batch_items' and column_name = 'result_reason')),
    ('20261219100000_contract_alert_batch_partial', 'coluna', 'contract_alert_batch_items.committed_due_at', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'contract_alert_batch_items' and column_name = 'committed_due_at')),
    ('20261219100000_contract_alert_batch_partial', 'coluna', 'contract_alert_batch_items.plan_text', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'contract_alert_batch_items' and column_name = 'plan_text')),
    ('20261219100000_contract_alert_batch_partial', 'coluna', 'contract_alert_batch_items.consulted_at', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'contract_alert_batch_items' and column_name = 'consulted_at')),
    ('20261219100000_contract_alert_batch_partial', 'funcao', 'submit_contract_alert_batch_response_partial', exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'submit_contract_alert_batch_response_partial'))
)
select :'fase' as fase,
       count(*) filter (where tipo <> 'funcao' and existe is not null) as objetos_verificados,
       count(*) filter (where tipo <> 'funcao' and existe is not null and existe <> (:'fase' = 'depois')) as falhas,
       count(*) filter (where tipo <> 'funcao' and existe is not null and existe <> (:'fase' = 'depois')) = 0 as ok
  from o;
rollback;
