-- VERIFICACAO DE ONDA P (SOMENTE LEITURA) - GERADO por scripts/gen-verificacao-onda.mjs; nao edite a mao.
-- Watchdog de 15 min do system-health via pg_cron: heartbeat system-health e job acc-system-health, criado DESATIVADO (ativacao so apos validar a rota); 20261216100000 aponta o heartbeat para o segredo exclusivo acc_system_health_watchdog_secret. Cauda apos O (ultima onda); ja aplicada em producao em 02/12/2026 com o job desligado. Rollback transacional em supabase/rollbacks.
-- Uso: psql "$CONN" -v fase=antes  -f scripts/sql/verificacao-onda-p.sql   (esperado: falhas = 0 e todos os objetos novos AUSENTES)
--      psql "$CONN" -v fase=depois -f scripts/sql/verificacao-onda-p.sql   (esperado: falhas = 0 e todos presentes)
-- Sempre rode TAMBEM scripts/sql/p0-verificar-record-risk-alert-action.sql (esperado ok = true).
-- Nada e criado, alterado ou apagado: a transacao e READ ONLY e termina em ROLLBACK.
\if :{?fase}
\else
\set fase depois
\endif
begin read only;
with o(migration, tipo, objeto, existe) as (values
    ('20261215100000_system_health_pg_cron', 'sem-objeto-novo', '(redefine funcoes/politicas/dados: conferir P0 e docs/implantacao/03)', null::boolean),
    ('20261216100000_system_health_watchdog_secret', 'sem-objeto-novo', '(redefine funcoes/politicas/dados: conferir P0 e docs/implantacao/03)', null::boolean)
)
select migration, tipo, objeto, existe,
       case when existe is null or tipo = 'funcao' then null else existe = (:'fase' = 'depois') end as ok
  from o order by migration, tipo, objeto;
with o(migration, tipo, objeto, existe) as (values
    ('20261215100000_system_health_pg_cron', 'sem-objeto-novo', '(redefine funcoes/politicas/dados: conferir P0 e docs/implantacao/03)', null::boolean),
    ('20261216100000_system_health_watchdog_secret', 'sem-objeto-novo', '(redefine funcoes/politicas/dados: conferir P0 e docs/implantacao/03)', null::boolean)
)
select :'fase' as fase,
       count(*) filter (where tipo <> 'funcao' and existe is not null) as objetos_verificados,
       count(*) filter (where tipo <> 'funcao' and existe is not null and existe <> (:'fase' = 'depois')) as falhas,
       count(*) filter (where tipo <> 'funcao' and existe is not null and existe <> (:'fase' = 'depois')) = 0 as ok
  from o;
rollback;
