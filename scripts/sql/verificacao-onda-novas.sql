-- VERIFICACAO DE ONDA novas (SOMENTE LEITURA) - GERADO por scripts/gen-verificacao-onda.mjs; nao edite a mao.
-- Migrations novas ainda fora do JSON (ex.: H2a/H2b/H2c); ver procedimento em docs/implantacao/12
-- Uso: psql "$CONN" -v fase=antes  -f scripts/sql/verificacao-onda-novas.sql   (esperado: falhas = 0 e todos os objetos novos AUSENTES)
--      psql "$CONN" -v fase=depois -f scripts/sql/verificacao-onda-novas.sql   (esperado: falhas = 0 e todos presentes)
-- Sempre rode TAMBEM scripts/sql/p0-verificar-record-risk-alert-action.sql (esperado ok = true).
-- Nada e criado, alterado ou apagado: a transacao e READ ONLY e termina em ROLLBACK.
\if :{?fase}
\else
\set fase depois
\endif
begin read only;
with o(migration, tipo, objeto, existe) as (values
    ('20261220100000_delivery_lead_days', 'coluna', 'project_delivery_items.lead_days', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'project_delivery_items' and column_name = 'lead_days')),
    ('20261220100000_delivery_lead_days', 'coluna', 'project_delivery_items.lead_days_reason', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'project_delivery_items' and column_name = 'lead_days_reason')),
    ('20261220100000_delivery_lead_days', 'funcao', 'project_delivery_items_apply_lead_days', exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'project_delivery_items_apply_lead_days')),
    ('20261220100000_delivery_lead_days', 'funcao', 'project_delivery_items_log_lead_days', exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'project_delivery_items_log_lead_days')),
    ('20261220100000_delivery_lead_days', 'funcao', 'projects_recalc_delivery_lead_days', exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'projects_recalc_delivery_lead_days')),
    ('20261220100000_delivery_lead_days', 'funcao', 'delivery_item_set_lead_days', exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'delivery_item_set_lead_days'))
)
select migration, tipo, objeto, existe,
       case when existe is null or tipo = 'funcao' then null else existe = (:'fase' = 'depois') end as ok
  from o order by migration, tipo, objeto;
with o(migration, tipo, objeto, existe) as (values
    ('20261220100000_delivery_lead_days', 'coluna', 'project_delivery_items.lead_days', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'project_delivery_items' and column_name = 'lead_days')),
    ('20261220100000_delivery_lead_days', 'coluna', 'project_delivery_items.lead_days_reason', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'project_delivery_items' and column_name = 'lead_days_reason')),
    ('20261220100000_delivery_lead_days', 'funcao', 'project_delivery_items_apply_lead_days', exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'project_delivery_items_apply_lead_days')),
    ('20261220100000_delivery_lead_days', 'funcao', 'project_delivery_items_log_lead_days', exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'project_delivery_items_log_lead_days')),
    ('20261220100000_delivery_lead_days', 'funcao', 'projects_recalc_delivery_lead_days', exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'projects_recalc_delivery_lead_days')),
    ('20261220100000_delivery_lead_days', 'funcao', 'delivery_item_set_lead_days', exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'delivery_item_set_lead_days'))
)
select :'fase' as fase,
       count(*) filter (where tipo <> 'funcao' and existe is not null) as objetos_verificados,
       count(*) filter (where tipo <> 'funcao' and existe is not null and existe <> (:'fase' = 'depois')) as falhas,
       count(*) filter (where tipo <> 'funcao' and existe is not null and existe <> (:'fase' = 'depois')) = 0 as ok
  from o;
rollback;
