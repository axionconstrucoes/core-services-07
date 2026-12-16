-- ROLLBACK ANTES DO USO — caminhos de escrita de exigências/validações de seguro + validação versionada (R25). Recusa se houver exigência revogada ou validação versionada (auditoria seria perdida).
begin;
do $$
declare has_rows boolean;
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'insurance_requirements' and column_name = 'revoked_at') then
    execute 'select exists (select 1 from public.insurance_requirements where revoked_at is not null or revoked_by is not null or revoke_reason is not null)' into has_rows;
    if has_rows then
      raise exception 'ROLLBACK_BLOCKED: há exigências revogadas com auditoria; exporte antes e remova com autorização';
    end if;
  end if;
end $$;
do $$
declare has_rows boolean;
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'insurance_policy_validations' and column_name = 'content_hash') then
    execute 'select exists (select 1 from public.insurance_policy_validations where content_hash is not null)' into has_rows;
    if has_rows then
      raise exception 'ROLLBACK_BLOCKED: há validações de apólice versionadas (hash do conteúdo aprovado); exporte antes e remova com autorização';
    end if;
  end if;
end $$;
drop function if exists public.insurance_policy_validations_status(uuid);
drop function if exists public.insurance_policy_content_hash(uuid);
drop function if exists public.insurance_policy_content(uuid);
drop trigger if exists insurance_requirements_document_guard on public.insurance_requirements;
drop trigger if exists insurance_policies_document_guard on public.insurance_policies;
drop function if exists public.insurance_document_project_guard();
drop index if exists public.insurance_policy_validations_one_active;
alter table public.insurance_policy_validations drop constraint if exists insurance_policy_validations_policy_project_fk;
alter table public.insurance_policy_validations drop column if exists revoked_by;
alter table public.insurance_policy_validations drop column if exists approved_params;
alter table public.insurance_policy_validations drop column if exists content_hash;
alter table public.insurance_policy_validations drop column if exists policy_version_no;
alter table public.insurance_policies drop constraint if exists insurance_policies_id_project_key;
drop function if exists public.insurance_requirement_save(uuid, text, text, uuid, text, numeric, jsonb, date, date, date, date, date, integer, date);
drop function if exists public.insurance_requirement_confirm(uuid);
drop function if exists public.insurance_requirement_revoke(uuid, text);
drop function if exists public.insurance_policy_validate(uuid, text);
drop function if exists public.insurance_policy_validation_revoke(uuid);
alter table public.insurance_requirements drop column if exists revoked_by;
alter table public.insurance_requirements drop column if exists revoked_at;
alter table public.insurance_requirements drop column if exists revoke_reason;
commit;
