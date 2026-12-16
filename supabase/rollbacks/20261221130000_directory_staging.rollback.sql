-- ROLLBACK ANTES DO USO — preparação do pré-cadastro (R25). Recusa (ROLLBACK_BLOCKED) se houver preparações (evidência de decisão do administrador).
begin;
do $$
declare has_rows boolean;
begin
  if to_regclass('public.workspace_directory_staged') is not null then
    execute 'select exists (select 1 from public.workspace_directory_staged)' into has_rows;
    if has_rows then
      raise exception 'ROLLBACK_BLOCKED: há preparações de pré-cadastro registradas; exporte antes e remova com autorização';
    end if;
  end if;
end $$;
drop function if exists public.directory_stage_preregistration(uuid, text, text, text, text, text);
drop function if exists public.directory_confirm_staged(uuid);
drop function if exists public.directory_cancel_staged(uuid);
drop table if exists public.workspace_directory_staged;
commit;
