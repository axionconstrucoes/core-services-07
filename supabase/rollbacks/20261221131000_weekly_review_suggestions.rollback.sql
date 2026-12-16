-- ROLLBACK ANTES DO USO — ciclo de vida das sugestões de revisão A23 (R25). Recusa (ROLLBACK_BLOCKED) se houver sugestões/histórico (decisões humanas).
begin;
do $$
declare has_rows boolean;
begin
  if to_regclass('public.weekly_report_review_suggestions') is not null then
    execute 'select exists (select 1 from public.weekly_report_review_suggestions)' into has_rows;
    if has_rows then
      raise exception 'ROLLBACK_BLOCKED: há sugestões de revisão registradas; exporte antes e remova com autorização';
    end if;
  end if;
end $$;
drop function if exists public.weekly_review_suggestion_register(uuid, text, jsonb, text[]);
drop function if exists public.weekly_review_suggestion_decide(uuid, text, text);
drop table if exists public.weekly_report_review_suggestion_events;
drop table if exists public.weekly_report_review_suggestions;
commit;
