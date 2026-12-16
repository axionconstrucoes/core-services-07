-- ACC A9b v2.1 (R21) — ROLLBACK com VERIFICAÇÃO DE EQUIVALÊNCIA: restaura os privilégios registrados (grantor e grant option) e só conclui se a ACL COMPLETA normalizada
-- de cada objeto (e dos defaults alterados) for IDÊNTICA à de antes da A9b (comparação por conjunto de grantee:privilégio:grantor:grantable). Se qualquer objeto divergir
-- (ex.: grantor original não reproduzível), a transação inteira é ABORTADA ("ROLLBACK_NAO_EXATO") e nada é restaurado — nunca declara exatidão sem provar.
-- Tabelas criadas depois da A9b não são tocadas. Mantém os snapshots (apague manualmente após validar).
begin;
set local lock_timeout = '10s';
set local statement_timeout = '300s';
do $rb$
declare
  r record;
  nobj int := 0; ndef int := 0; ndiv int := 0; cur text; me text := current_user;
begin
  if to_regclass('public.acc_a9b_acl_snapshot') is null or to_regclass('public.acc_a9b_acl_full') is null then
    raise exception 'ROLLBACK_SEM_SNAPSHOT: a A9b v2.1 não foi aplicada (snapshots ausentes).';
  end if;
  for r in select object_name, grantee, privilege, grantor, is_grantable from public.acc_a9b_acl_snapshot where kind = 'table' order by object_name, grantee, privilege loop
    if to_regclass(r.object_name) is not null then
      if r.grantor is not null and r.grantor <> me and pg_has_role(me, r.grantor, 'member') then
        execute format('set local role %I', r.grantor);
      elsif r.grantor is not null and r.grantor <> me then
        raise exception 'ROLLBACK_NAO_EXATO: grantor original % não reproduzível pelo executor % (%)', r.grantor, me, r.object_name;
      end if;
      execute format('grant %s on %s to %I%s', r.privilege, r.object_name::regclass, r.grantee, case when r.is_grantable then ' with grant option' else '' end);
      execute format('set local role %I', me);
    end if;
  end loop;
  for r in select object_name as creator, grantee, privilege, is_grantable from public.acc_a9b_acl_snapshot where kind = 'default' loop
    if pg_has_role(me, r.creator, 'member') then
      execute format('alter default privileges for role %I in schema public grant %s on tables to %I%s', r.creator, r.privilege, r.grantee, case when r.is_grantable then ' with grant option' else '' end);
    end if;
  end loop;
  -- verificação de equivalência INTEGRAL das ACLs (objetos)
  for r in select object_name, acl_norm from public.acc_a9b_acl_full where kind = 'table' loop
    if to_regclass(r.object_name) is null then continue; end if;
    select coalesce(string_agg(x, ',' order by x), '') into cur from (select (case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end) || ':' || a.privilege_type || ':' || pg_get_userbyid(a.grantor) || ':' || a.is_grantable::text as x
      from pg_class c, lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a where c.oid = r.object_name::regclass) q;
    nobj := nobj + 1;
    if cur <> r.acl_norm then ndiv := ndiv + 1; raise warning 'ROLLBACK_DIVERGENCIA %: esperado [%] obtido [%]', r.object_name, r.acl_norm, cur; end if;
  end loop;
  -- ... e dos default ACLs que a A9b alterou
  for r in select object_name as creator, acl_norm from public.acc_a9b_acl_full where kind = 'default' loop
    select coalesce(string_agg(x, ',' order by x), '') into cur from (select (case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end) || ':' || a.privilege_type || ':' || pg_get_userbyid(a.grantor) || ':' || a.is_grantable::text as x
      from pg_default_acl d, lateral aclexplode(d.defaclacl) a where d.defaclnamespace = 'public'::regnamespace and d.defaclobjtype = 'r' and pg_get_userbyid(d.defaclrole) = r.creator) q;
    ndef := ndef + 1;
    if cur <> r.acl_norm then ndiv := ndiv + 1; raise warning 'ROLLBACK_DIVERGENCIA default %: esperado [%] obtido [%]', r.creator, r.acl_norm, cur; end if;
  end loop;
  if ndiv > 0 then raise exception 'ROLLBACK_NAO_EXATO: % divergência(s) de ACL; transação abortada, nada foi restaurado.', ndiv; end if;
  raise notice 'ROLLBACK_EXATO_VERIFICADO objetos=% defaults=%', nobj, ndef;
end
$rb$;
commit;
select 'ROLLBACK_EXATO_VERIFICADO' as resultado;
