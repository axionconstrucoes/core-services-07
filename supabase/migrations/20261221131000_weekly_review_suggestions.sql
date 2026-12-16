-- R25 / A23 (AUD-R25-06) — CICLO DE VIDA das sugestões de revisão: quando o reprocessamento lê, numa aba já VALIDADA por humano, um valor diferente, o valor
-- validado é preservado e a nova leitura vira uma SUGESTÃO persistida (ATIVA → ACEITA | REJEITADA | SUBSTITUIDA | INVALIDADA | RESOLVIDA), com histórico.
-- Aditivo; NÃO aplicada em produção sem autorização. Escrita pelo worker só via service_role (register/resolve); decisão humana só via decide (GERENTE+).
create table if not exists public.weekly_report_review_suggestions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  workbook_id uuid not null references public.weekly_report_workbooks (id) on delete cascade,
  sheet_id uuid not null references public.weekly_report_sheets (id) on delete cascade,
  category text not null,
  content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  suggested_data jsonb not null,
  validated_snapshot jsonb not null,
  diff_keys text[] not null default '{}',
  status text not null default 'ATIVA' check (status in ('ATIVA', 'ACEITA', 'REJEITADA', 'SUBSTITUIDA', 'INVALIDADA', 'RESOLVIDA')),
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status not in ('ACEITA', 'REJEITADA') or decided_at is not null),
  unique (sheet_id, content_hash)
);
create unique index if not exists weekly_review_suggestions_one_active on public.weekly_report_review_suggestions (sheet_id) where status = 'ATIVA';
create index if not exists weekly_review_suggestions_project_idx on public.weekly_report_review_suggestions (project_id, status);

create table if not exists public.weekly_report_review_suggestion_events (
  id uuid primary key default gen_random_uuid(),
  suggestion_id uuid not null references public.weekly_report_review_suggestions (id) on delete cascade,
  event text not null check (event in ('CRIADA', 'REATIVADA', 'SUBSTITUIDA', 'ACEITA', 'REJEITADA', 'INVALIDADA', 'RESOLVIDA')),
  actor uuid references public.profiles (id) on delete set null,
  note text,
  created_at timestamptz not null default now()
);
create index if not exists weekly_review_suggestion_events_idx on public.weekly_report_review_suggestion_events (suggestion_id, created_at);

do $$
declare t text;
begin
  foreach t in array array['weekly_report_review_suggestions', 'weekly_report_review_suggestion_events'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_select_members', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end $$;
drop policy if exists weekly_report_review_suggestions_select_members on public.weekly_report_review_suggestions;
create policy weekly_report_review_suggestions_select_members on public.weekly_report_review_suggestions for select to authenticated
  using (public.is_project_member(project_id) and (category <> 'FINANCEIRO' or public.can_view_project_financial_dashboard(project_id)));
drop policy if exists weekly_report_review_suggestion_events_select_members on public.weekly_report_review_suggestion_events;
create policy weekly_report_review_suggestion_events_select_members on public.weekly_report_review_suggestion_events for select to authenticated
  using (exists (select 1 from public.weekly_report_review_suggestions s where s.id = suggestion_id and public.is_project_member(s.project_id) and (s.category <> 'FINANCEIRO' or public.can_view_project_financial_dashboard(s.project_id))));

create or replace function public.weekly_review_suggestion_register(p_sheet_id uuid, p_hash text, p_data jsonb, p_diff_keys text[])
returns table (id uuid, status text) language plpgsql security definer set search_path = '' as $$
declare s public.weekly_report_sheets; ex public.weekly_report_review_suggestions; v_id uuid; r record; v_found boolean;
begin
  select * into s from public.weekly_report_sheets where public.weekly_report_sheets.id = p_sheet_id for update;
  if not found then raise exception 'SHEET_NOT_FOUND'; end if;
  if s.status <> 'HUMAN_VALIDATED' then raise exception 'SHEET_NOT_VALIDATED: só abas validadas por humano recebem sugestões'; end if;
  if p_data is not distinct from s.data then
    -- a nova leitura coincide com o valor validado: nada a sugerir; sugestões ativas ficam RESOLVIDAS
    for r in select * from public.weekly_report_review_suggestions x where x.sheet_id = p_sheet_id and x.status = 'ATIVA' loop
      update public.weekly_report_review_suggestions set status = 'RESOLVIDA', updated_at = now() where public.weekly_report_review_suggestions.id = r.id;
      insert into public.weekly_report_review_suggestion_events (suggestion_id, event, note) values (r.id, 'RESOLVIDA', 'Nova leitura igual ao valor validado.');
    end loop;
    return;
  end if;
  select * into ex from public.weekly_report_review_suggestions x where x.sheet_id = p_sheet_id and x.content_hash = p_hash for update;
  v_found := found;
  if v_found and ex.status in ('ACEITA', 'REJEITADA') then
    return query select ex.id, ex.status; return;   -- decisão humana vale: não reabre
  end if;
  if v_found and ex.status = 'ATIVA' then
    if ex.validated_snapshot is distinct from s.data then
      update public.weekly_report_review_suggestions set validated_snapshot = s.data, updated_at = now() where public.weekly_report_review_suggestions.id = ex.id;
    else
      update public.weekly_report_review_suggestions set updated_at = now() where public.weekly_report_review_suggestions.id = ex.id;
    end if;
    return query select ex.id, 'ATIVA'::text; return;
  end if;
  -- outra sugestão ativa (conteúdo diferente) é SUBSTITUÍDA
  for r in select * from public.weekly_report_review_suggestions x where x.sheet_id = p_sheet_id and x.status = 'ATIVA' loop
    update public.weekly_report_review_suggestions set status = 'SUBSTITUIDA', updated_at = now() where public.weekly_report_review_suggestions.id = r.id;
    insert into public.weekly_report_review_suggestion_events (suggestion_id, event, note) values (r.id, 'SUBSTITUIDA', 'Nova leitura diferente.');
  end loop;
  if v_found then
    update public.weekly_report_review_suggestions set status = 'ATIVA', suggested_data = p_data, validated_snapshot = s.data, diff_keys = coalesce(p_diff_keys, '{}'), updated_at = now() where public.weekly_report_review_suggestions.id = ex.id;
    insert into public.weekly_report_review_suggestion_events (suggestion_id, event) values (ex.id, 'REATIVADA');
    return query select ex.id, 'ATIVA'::text; return;
  end if;
  insert into public.weekly_report_review_suggestions (project_id, workbook_id, sheet_id, category, content_hash, suggested_data, validated_snapshot, diff_keys)
  values (s.project_id, s.workbook_id, s.id, s.category, p_hash, p_data, s.data, coalesce(p_diff_keys, '{}')) returning public.weekly_report_review_suggestions.id into v_id;
  insert into public.weekly_report_review_suggestion_events (suggestion_id, event) values (v_id, 'CRIADA');
  return query select v_id, 'ATIVA'::text;
end $$;

create or replace function public.weekly_review_suggestion_decide(p_id uuid, p_decision text, p_note text)
returns text language plpgsql security definer set search_path = '' as $$
declare sg public.weekly_report_review_suggestions; s public.weekly_report_sheets; v_alerts jsonb;
begin
  if auth.uid() is null then raise exception 'Sessão não autenticada.'; end if;
  select * into sg from public.weekly_report_review_suggestions where id = p_id for update;
  if not found then raise exception 'Sugestão não encontrada.'; end if;
  -- Gerente e administrador ATIVOS do projeto (a escada de has_project_permission trata GERENTE como nível operacional; aqui a regra é explícita).
  if not exists (select 1 from public.project_memberships pm where pm.project_id = sg.project_id and pm.user_id = auth.uid() and pm.status = 'ACTIVE' and pm.permission in ('ADMINISTRADOR', 'ADMIN', 'GERENTE', 'GESTOR')) then
    raise exception 'Apenas gerentes/administradores do projeto decidem sugestões.';
  end if;
  if p_decision not in ('ACEITAR', 'REJEITAR') then raise exception 'Decisão inválida: %', p_decision; end if;
  if sg.status <> 'ATIVA' then raise exception 'SUGESTAO_NAO_ATIVA: situação atual %', sg.status; end if;
  select * into s from public.weekly_report_sheets where id = sg.sheet_id for update;
  if s.status <> 'HUMAN_VALIDATED' or s.data is distinct from sg.validated_snapshot then
    update public.weekly_report_review_suggestions set status = 'INVALIDADA', updated_at = now() where id = sg.id;
    insert into public.weekly_report_review_suggestion_events (suggestion_id, event, actor, note) values (sg.id, 'INVALIDADA', auth.uid(), 'O valor validado mudou depois da sugestão.');
    return 'INVALIDADA';
  end if;
  if p_decision = 'REJEITAR' and char_length(btrim(coalesce(p_note, ''))) < 5 then raise exception 'Motivo da rejeição é obrigatório (mínimo 5 caracteres).'; end if;
  v_alerts := coalesce((select jsonb_agg(a) from jsonb_array_elements(s.alerts) a where a ->> 'code' <> 'REVIEW_SUGGESTION_PENDING'), '[]'::jsonb);
  if p_decision = 'ACEITAR' then
    update public.weekly_report_sheets set data = sg.suggested_data, alerts = v_alerts, mapped_by_user_id = auth.uid(), mapped_at = now(), updated_at = now() where id = s.id;
    update public.weekly_report_review_suggestions set status = 'ACEITA', decided_by = auth.uid(), decided_at = now(), decision_note = nullif(btrim(coalesce(p_note, '')), ''), updated_at = now() where id = sg.id;
    insert into public.weekly_report_review_suggestion_events (suggestion_id, event, actor, note) values (sg.id, 'ACEITA', auth.uid(), p_note);
    return 'ACEITA';
  end if;
  update public.weekly_report_sheets set alerts = v_alerts, updated_at = now() where id = s.id;
  update public.weekly_report_review_suggestions set status = 'REJEITADA', decided_by = auth.uid(), decided_at = now(), decision_note = btrim(p_note), updated_at = now() where id = sg.id;
  insert into public.weekly_report_review_suggestion_events (suggestion_id, event, actor, note) values (sg.id, 'REJEITADA', auth.uid(), p_note);
  return 'REJEITADA';
end $$;

revoke all on function public.weekly_review_suggestion_register(uuid, text, jsonb, text[]) from public, anon, authenticated;
grant execute on function public.weekly_review_suggestion_register(uuid, text, jsonb, text[]) to service_role;
revoke all on function public.weekly_review_suggestion_decide(uuid, text, text) from public, anon;
grant execute on function public.weekly_review_suggestion_decide(uuid, text, text) to authenticated;
