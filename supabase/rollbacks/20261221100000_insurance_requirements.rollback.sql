-- ROLLBACK ANTES DO USO — exigências contratuais de seguro (R25). Transacional; RECUSA (ROLLBACK_BLOCKED) se houver linhas (evidência).
begin;
do $$
declare has_rows boolean;
begin
  if to_regclass('public.insurance_requirements') is not null then
    execute 'select exists (select 1 from public.insurance_requirements)' into has_rows;
    if has_rows then
      raise exception 'ROLLBACK_BLOCKED: há exigências de seguro gravadas; exporte-as antes (evidência) e remova com autorização';
    end if;
  end if;
  if to_regclass('public.insurance_policy_validations') is not null then
    execute 'select exists (select 1 from public.insurance_policy_validations)' into has_rows;
    if has_rows then
      raise exception 'ROLLBACK_BLOCKED: há validações de apólice gravadas; exporte-as antes (evidência) e remova com autorização';
    end if;
  end if;
end $$;
drop table if exists public.insurance_policy_validations;
drop table if exists public.insurance_requirements;
commit;
