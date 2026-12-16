// R21 (AUD-R21-04/12): gera o SQL de aplicação da migration R17 para o SQL Editor — ATÔMICO (begin/commit explícitos), com pré-condições fail-closed,
// verificação pós-aplicação e REGISTRO da versão em supabase_migrations.schema_migrations na MESMA transação (aplicação, registro e rollback consistentes).
// O caminho oficial preferido continua sendo `supabase db push --linked` (ver docs/homologacao/r21/LEIAME_APLICACAO.md); este wrapper é a alternativa auditável.
import { createHash } from "node:crypto";
export const R17_VERSION = "20261220100000";
export const R17_NAME = "delivery_lead_days";
export function buildR17ApplySql(migrationSql) {
  const mig = migrationSql.replace(/^﻿/, "").replace(/\r\n/g, "\n");
  if (/^\s*(begin|commit|rollback)\s*;/im.test(mig)) throw new Error("A migration R17 não pode conter begin/commit/rollback de nível superior (o wrapper controla a transação).");
  const tag = "acc_r17_" + createHash("sha256").update(mig).digest("hex").slice(0, 8);
  if (mig.includes(`$${tag}$`)) throw new Error("colisão de dollar-quote");
  return `-- ACC R17 — APLICAÇÃO CONTROLADA (SQL Editor). Gerado por scripts/lib/r17-apply-wrapper.mjs a partir de supabase/migrations/${R17_VERSION}_${R17_NAME}.sql
-- sha256(migration) = ${createHash("sha256").update(mig).digest("hex")}
-- ATÔMICO: tudo ou nada. Se qualquer verificação falhar, NADA é aplicado nem registrado. Execute UMA vez, como o papel postgres, sem editar o texto.
begin;
set local lock_timeout = '10s';
set local statement_timeout = '300s';
do $pre$
begin
  if coalesce(current_setting('acc.a9b_skip_identity', true), '') <> '1' then
    if not exists (select 1 from public.projects where id = 'ee003cc2-60e9-4fd6-8809-48482c5ab071') then raise exception 'R17_DESTINO_NAO_RECONHECIDO: não parece ser o banco de produção do ACC. Nada foi alterado.'; end if;
  end if;
  if exists (select 1 from supabase_migrations.schema_migrations where version = '${R17_VERSION}') then raise exception 'R17_JA_REGISTRADA: versão ${R17_VERSION} já consta no histórico. Nada foi alterado.'; end if;
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'project_delivery_items' and column_name = 'lead_days') then raise exception 'R17_PARCIALMENTE_APLICADA: lead_days já existe sem registro. Investigue antes de continuar.'; end if;
  if to_regclass('public.project_delivery_items') is null or to_regclass('public.project_delivery_item_events') is null
     or not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'has_project_permission')
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'projects' and column_name = 'baseline_end_date')
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'project_delivery_items' and column_name = 'applicability_confirmed') then
    raise exception 'R17_PRE_REQUISITO_AUSENTE: migrations anteriores de procedimentos de entrega não aplicadas. Nada foi alterado.';
  end if;
end
$pre$;

${mig.trimEnd()}

do $post$
begin
  if (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'project_delivery_items' and column_name in ('lead_days','lead_days_reason','deadline_manual')) <> 3
     or (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'projects' and (column_name like 'delivery_reference%' or column_name like 'contract_delivery%')) <> 5
     or to_regclass('public.project_delivery_reference_events') is null
     or (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('delivery_item_set_lead_days','project_set_contract_delivery_date','project_confirm_delivery_postponement')) <> 3
     or (select count(*) from pg_trigger t where not t.tgisinternal and t.tgname in ('project_delivery_items_apply_lead_days','project_delivery_items_log_lead_days','projects_recalc_delivery_lead_days','projects_guard_delivery_reference')) <> 4 then
    raise exception 'R17_POS_VERIFICACAO_FALHOU: objetos esperados ausentes. Transação abortada; nada foi aplicado.';
  end if;
end
$post$;

insert into supabase_migrations.schema_migrations (version, name, statements)
values ('${R17_VERSION}', '${R17_NAME}', array[$${tag}$${mig.trimEnd()}
$${tag}$]);
commit;
select 'R17_APLICADA_E_REGISTRADA' as resultado, '${R17_VERSION}' as versao;
`;
}
