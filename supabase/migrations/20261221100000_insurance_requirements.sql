-- R25 / A25 — exigências de seguro EXTRAÍDAS DO CONTRATO + validação humana de apólices (aditivo; NÃO aplicada em produção sem autorização).
-- Sem fundamento contratual não há exigência (clause_ref e fonte obrigatórios). Lista vazia = pilar SEGUROS INDETERMINADO (nunca NORMAL).
-- Escrita só por service_role/RPC futura; leitura por quem tem acesso READ ao módulo de seguros do projeto (mesmo gate das demais tabelas).
create table if not exists public.insurance_requirements (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete restrict,
  modality text not null check (modality in (
    'SEGURO_GARANTIA_EXECUTANTE', 'ADIANTAMENTO_PAGAMENTO', 'RETENCAO_PAGAMENTOS', 'POS_ENTREGA',
    'RISCOS_ENGENHARIA', 'RC_GERAL', 'RC_CRUZADA', 'RC_PROFISSIONAL', 'MAQUINAS_EQUIPAMENTOS')),
  clause_ref text not null check (char_length(btrim(clause_ref)) > 0),
  source_document_id uuid references public.documents (id) on delete restrict,
  source_ref text,
  required_amount numeric(18, 2) check (required_amount is null or required_amount >= 0),
  required_params jsonb not null default '{"term":true,"amount":true,"coverages":[],"beneficiary":null,"endorsements":[]}'::jsonb,
  presentation_due date,
  contract_date date,
  explicit_start date,
  explicit_end date,
  contract_end date,
  post_delivery_months integer check (post_delivery_months is null or post_delivery_months >= 0),
  delivery_date date,
  status text not null default 'RASCUNHO' check (status in ('RASCUNHO', 'CONFIRMADA', 'REVOGADA')),
  confirmed_by uuid references public.profiles (id) on delete restrict,
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (source_document_id is not null or nullif(btrim(coalesce(source_ref, '')), '') is not null),
  check (status <> 'CONFIRMADA' or (confirmed_by is not null and confirmed_at is not null)),
  check (explicit_end is null or explicit_start is null or explicit_end >= explicit_start)
);
create index if not exists insurance_requirements_project_idx on public.insurance_requirements (project_id, status);
create unique index if not exists insurance_requirements_unique_active on public.insurance_requirements (project_id, modality, clause_ref) where status <> 'REVOGADA';

create table if not exists public.insurance_policy_validations (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete restrict,
  policy_id uuid not null references public.insurance_policies (id) on delete restrict,
  validated_by uuid not null references public.profiles (id) on delete restrict,
  validated_at timestamptz not null default now(),
  note text,
  revoked_at timestamptz
);
create index if not exists insurance_policy_validations_policy_idx on public.insurance_policy_validations (policy_id) where revoked_at is null;

do $$
declare t text;
begin
  foreach t in array array['insurance_requirements', 'insurance_policy_validations'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_select_members', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.insurance_access(project_id, ''READ''))', t || '_select_members', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end $$;
