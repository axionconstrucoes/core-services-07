-- ROLLBACK APÓS O USO — reversão FUNCIONAL COM PRESERVAÇÃO (NÃO é reversão integral). Transacional.
-- Desliga a automação (triggers e RPCs) e ARQUIVA o estado; NÃO apaga colunas, histórico (project_delivery_item_events /
-- project_delivery_reference_events) nem datas: as datas-limite calculadas permanecem como valores congelados e as antecedências
-- ficam preservadas nas colunas e no arquivo. Para voltar a automação, reaplique a migration 20261220100000 (idempotência manual) ou
-- recrie os triggers. A versão do aplicativo que usa as RPCs deve ser revertida junto.
begin;
create table if not exists public.project_delivery_lead_days_archive (
  item_id uuid not null,
  project_id uuid not null,
  lead_days integer,
  lead_days_reason text,
  deadline date,
  deadline_manual date,
  archived_at timestamptz not null default now()
);
-- R21 (AUD-R21-05): arquivo SOMENTE servidor — RLS ligada sem políticas (negação total) e nenhum privilégio para PUBLIC/anon/authenticated.
alter table public.project_delivery_lead_days_archive enable row level security;
revoke all on public.project_delivery_lead_days_archive from public, anon, authenticated;
create table if not exists public.project_delivery_reference_archive (
  project_id uuid not null,
  contract_delivery_date date,
  contract_delivery_basis text,
  delivery_reference_date date,
  delivery_reference_source text,
  delivery_reference_pending_date date,
  archived_at timestamptz not null default now()
);
alter table public.project_delivery_reference_archive enable row level security;
revoke all on public.project_delivery_reference_archive from public, anon, authenticated;
insert into public.project_delivery_lead_days_archive (item_id, project_id, lead_days, lead_days_reason, deadline, deadline_manual)
  select id, project_id, lead_days, lead_days_reason, deadline, deadline_manual from public.project_delivery_items where lead_days is not null;
insert into public.project_delivery_reference_archive (project_id, contract_delivery_date, contract_delivery_basis, delivery_reference_date, delivery_reference_source, delivery_reference_pending_date)
  select id, contract_delivery_date, contract_delivery_basis, delivery_reference_date, delivery_reference_source, delivery_reference_pending_date from public.projects
  where contract_delivery_date is not null or delivery_reference_date is not null or delivery_reference_pending_date is not null;
drop trigger if exists projects_recalc_delivery_lead_days on public.projects;
drop trigger if exists project_delivery_items_log_lead_days on public.project_delivery_items;
drop trigger if exists project_delivery_items_apply_lead_days on public.project_delivery_items;
drop function if exists public.project_confirm_delivery_postponement(uuid, text);
drop function if exists public.project_set_contract_delivery_date(uuid, date, text, text);
drop function if exists public.delivery_item_set_lead_days(uuid, integer, text);
-- A guarda das colunas de referência permanece (impede edição direta enquanto os dados existirem).
commit;
