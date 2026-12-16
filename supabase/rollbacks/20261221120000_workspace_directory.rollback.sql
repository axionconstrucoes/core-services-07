-- ROLLBACK ANTES DO USO — espelho do diretório corporativo (R25). Recusa (ROLLBACK_BLOCKED) se houver linhas (dados sincronizados/evidência de execução).
begin;
do $$
declare has_rows boolean;
begin
  if to_regclass('public.workspace_directory_users') is not null then
    execute 'select exists (select 1 from public.workspace_directory_users)' into has_rows;
    if has_rows then
      raise exception 'ROLLBACK_BLOCKED: há colaboradores no espelho do diretório; exporte antes e remova com autorização';
    end if;
  end if;
  if to_regclass('public.workspace_directory_sync_runs') is not null then
    execute 'select exists (select 1 from public.workspace_directory_sync_runs)' into has_rows;
    if has_rows then
      raise exception 'ROLLBACK_BLOCKED: há execuções de sincronização registradas; exporte antes e remova com autorização';
    end if;
  end if;
end $$;
drop table if exists public.workspace_directory_sync_runs;
drop table if exists public.workspace_directory_users;
commit;
