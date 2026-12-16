-- ROLLBACK ANTES DO USO — antecedência dos procedimentos de entrega (R17/R18). Transacional; REVERSÃO INTEGRAL só se nada foi gravado.
-- RECUSA (ROLLBACK_BLOCKED) quando há antecedência, histórico ou referência contratual gravados (evidência). Nesse caso use
-- 20261220100000_delivery_lead_days.rollback_apos_uso.sql (reversão FUNCIONAL com preservação; não apaga dados nem histórico).
begin;
-- 2a execução (idempotência): colunas/tabela já removidas => SQL dinâmico dentro da guarda.
do $$
declare v_has boolean;
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'project_delivery_items' and column_name = 'lead_days') then
    execute $q$select exists (select 1 from public.project_delivery_items where lead_days is not null or lead_days_reason is not null or deadline_manual is not null)
          or exists (select 1 from public.project_delivery_item_events where kind in ('LEAD_DAYS_CHANGED', 'DEADLINE_RECALCULATED'))
          or (to_regclass('public.project_delivery_reference_events') is not null and exists (select 1 from public.project_delivery_reference_events))
          or exists (select 1 from public.projects where contract_delivery_date is not null or delivery_reference_date is not null or delivery_reference_pending_date is not null)$q$ into v_has;
    if v_has then
      raise exception 'ROLLBACK_BLOCKED: há antecedências/referências/histórico gravados; use o rollback_apos_uso (preserva os dados) ou exporte e remova manualmente com autorização';
    end if;
  end if;
end $$;
drop trigger if exists projects_recalc_delivery_lead_days on public.projects;
drop trigger if exists projects_guard_delivery_reference on public.projects;
drop trigger if exists project_delivery_items_log_lead_days on public.project_delivery_items;
drop trigger if exists project_delivery_items_apply_lead_days on public.project_delivery_items;
drop function if exists public.project_confirm_delivery_postponement(uuid, text);
drop function if exists public.project_set_contract_delivery_date(uuid, date, text, text);
drop function if exists public.delivery_item_set_lead_days(uuid, integer, text);
drop function if exists public.projects_recalc_delivery_lead_days();
drop function if exists public.projects_guard_delivery_reference();
drop function if exists public.project_delivery_items_log_lead_days();
drop function if exists public.project_delivery_items_apply_lead_days();
drop table if exists public.project_delivery_reference_events;
alter table public.project_delivery_item_events drop constraint if exists project_delivery_item_events_kind_check;
alter table public.project_delivery_item_events
  add constraint project_delivery_item_events_kind_check check (kind in ('CREATED', 'STATUS', 'FIELD', 'EVIDENCE', 'END_DATE_CHANGED'));
alter table public.project_delivery_items
  drop constraint if exists project_delivery_items_lead_days_contractual,
  drop constraint if exists project_delivery_items_lead_days_valid,
  drop column if exists deadline_manual,
  drop column if exists lead_days_reason,
  drop column if exists lead_days;
alter table public.projects
  drop column if exists delivery_reference_pending_date,
  drop column if exists delivery_reference_source,
  drop column if exists delivery_reference_date,
  drop column if exists contract_delivery_basis,
  drop column if exists contract_delivery_date;
-- R21 (AUD-R21-12): reversão integral => o histórico oficial volta a refletir o estado (a versão deixa de constar como aplicada).
do $reg$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20261220100000' and name = 'delivery_lead_days';
  end if;
end
$reg$;
commit;
