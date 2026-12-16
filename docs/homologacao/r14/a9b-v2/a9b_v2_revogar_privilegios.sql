-- ACC A9b v2.1 (R21) — revoga TRUNCATE/REFERENCES/TRIGGER (+MAINTAIN no PG >= 17) de anon/authenticated em public (tabelas, particionadas, views, matviews, foreign tables)
-- e nos privilégios PADRÃO (ALTER DEFAULT PRIVILEGES) dos papéis que o executor pode alterar. NÃO toca DML (SELECT/INSERT/UPDATE/DELETE) nem service_role.
-- ATÔMICO (begin/commit explícitos) e FAIL-CLOSED: qualquer verificação que falhe aborta tudo (nada fica aplicado). Idempotente.
-- Guarda o estado ORIGINAL em public.acc_a9b_acl_snapshot (privilégios revogados, com grantor e grant option) e em public.acc_a9b_acl_full
-- (ACL completa normalizada por objeto e por default ACL) — base da verificação do rollback.
-- Identidade do destino: exige o projeto WEG de produção (ee003cc2-...), salvo `set acc.a9b_skip_identity = '1'` (uso exclusivo de testes locais).
-- Limite conhecido: o que o papel executor não pode alterar (ex.: default privileges do papel supabase_admin; schemas gerenciados net/storage/graphql)
-- NÃO é alterado e é listado no resultado (RAISE WARNING) — ver docs/homologacao/r21/AUD_R21_A9B_ACLS.md.
begin;
set local lock_timeout = '10s';
set local statement_timeout = '300s';

do $id$
begin
  if coalesce(current_setting('acc.a9b_skip_identity', true), '') <> '1' then
    if not exists (select 1 from public.projects where id = 'ee003cc2-60e9-4fd6-8809-48482c5ab071') then
      raise exception 'A9B_DESTINO_NAO_RECONHECIDO: projeto WEG de produção ausente; este não parece ser o banco de produção do ACC. Nada foi alterado.';
    end if;
  end if;
  if current_user <> 'postgres' and not exists (select 1 from pg_roles where rolname = current_user and rolsuper) then
    raise exception 'A9B_EXECUTOR: execute como o papel postgres (atual: %).', current_user;
  end if;
end
$id$;

create table if not exists public.acc_a9b_acl_snapshot (
  kind text not null check (kind in ('table','default')),
  object_name text not null,
  grantee text not null,
  privilege text not null,
  grantor text,
  is_grantable boolean not null default false,
  taken_at timestamptz not null default now(),
  primary key (kind, object_name, grantee, privilege)
);
create table if not exists public.acc_a9b_acl_full (
  kind text not null check (kind in ('table','default')),
  object_name text not null,
  acl_norm text not null,
  taken_at timestamptz not null default now(),
  primary key (kind, object_name)
);
alter table public.acc_a9b_acl_snapshot enable row level security;
alter table public.acc_a9b_acl_full enable row level security;
revoke all on public.acc_a9b_acl_snapshot from public, anon, authenticated;
revoke all on public.acc_a9b_acl_full from public, anon, authenticated;

do $a9b$
declare
  r record;
  privs text[] := array['TRUNCATE','REFERENCES','TRIGGER'] || case when current_setting('server_version_num')::int >= 170000 then array['MAINTAIN'] else array[]::text[] end;
  creator text;
  nobj int; nleft int; nskipped int := 0;
  dml_before int; dml_after int;
begin
  -- 0) DML efetivo ANTES (anon/authenticated x SELECT/INSERT/UPDATE/DELETE) para provar que nada de DML mudou
  create temp table a9b_dml_before on commit drop as
    select c.oid, g.r as role, p.priv, has_table_privilege(g.r, c.oid, p.priv) as ok
    from pg_class c cross join (values ('anon'),('authenticated')) g(r) cross join (values ('SELECT'),('INSERT'),('UPDATE'),('DELETE')) p(priv)
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','f')
      and c.relname not in ('acc_a9b_acl_snapshot','acc_a9b_acl_full');

  -- 1) snapshot do que EXISTE hoje (privilégios que serão revogados) + ACL completa normalizada
  insert into public.acc_a9b_acl_snapshot (kind, object_name, grantee, privilege, grantor, is_grantable)
  select 'table', c.oid::regclass::text, g.rolname, a.privilege_type, pg_get_userbyid(a.grantor), a.is_grantable
  from pg_class c, lateral aclexplode(c.relacl) a
  join pg_roles g on g.oid = a.grantee
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','f') and c.relname not in ('acc_a9b_acl_snapshot','acc_a9b_acl_full')
    and g.rolname in ('anon','authenticated') and a.privilege_type = any (privs)
  on conflict do nothing;
  insert into public.acc_a9b_acl_full (kind, object_name, acl_norm)
  select 'table', c.oid::regclass::text,
         (select coalesce(string_agg(x, ',' order by x), '') from (select (case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end) || ':' || a.privilege_type || ':' || pg_get_userbyid(a.grantor) || ':' || a.is_grantable::text as x from aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a) q)
  from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','f') and c.relname not in ('acc_a9b_acl_snapshot','acc_a9b_acl_full')
  on conflict do nothing;
  insert into public.acc_a9b_acl_snapshot (kind, object_name, grantee, privilege, grantor, is_grantable)
  select 'default', pg_get_userbyid(d.defaclrole), g.rolname, a.privilege_type, pg_get_userbyid(a.grantor), a.is_grantable
  from pg_default_acl d, lateral aclexplode(d.defaclacl) a
  join pg_roles g on g.oid = a.grantee
  where d.defaclnamespace = 'public'::regnamespace and d.defaclobjtype = 'r' and g.rolname in ('anon','authenticated') and a.privilege_type = any (privs)
  on conflict do nothing;

  -- 2) revoga nas relações existentes (o grantor dos grants é o próprio executor/dono; o que sobrar é detectado na verificação final)
  for r in select c.oid::regclass as t from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','f') and c.relname not in ('acc_a9b_acl_snapshot','acc_a9b_acl_full') loop
    execute format('revoke %s on %s from anon, authenticated', array_to_string(privs, ', '), r.t);
  end loop;

  -- 3) revoga os privilégios padrão (objetos futuros) de cada papel com default ACL em public que o executor pode alterar; registra os demais
  for creator in select distinct pg_get_userbyid(d.defaclrole) from pg_default_acl d where d.defaclnamespace = 'public'::regnamespace and d.defaclobjtype = 'r'
                 union select current_user loop
    if pg_has_role(current_user, creator, 'member') then
      insert into public.acc_a9b_acl_full (kind, object_name, acl_norm)
      select 'default', creator, coalesce((select string_agg(x, ',' order by x) from (select (case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end) || ':' || a.privilege_type || ':' || pg_get_userbyid(a.grantor) || ':' || a.is_grantable::text as x
                                       from pg_default_acl d, lateral aclexplode(d.defaclacl) a where d.defaclnamespace = 'public'::regnamespace and d.defaclobjtype = 'r' and pg_get_userbyid(d.defaclrole) = creator) q), '')
      on conflict do nothing;
      execute format('alter default privileges for role %I in schema public revoke %s on tables from anon, authenticated', creator, array_to_string(privs, ', '));
    else
      nskipped := nskipped + 1;
      raise warning 'A9B_NAO_ALTERADO: default privileges do papel % (sem permissão do executor). Objetos futuros criados por ELE em public continuam com os padrões atuais; verifique que ele não cria objetos em public.', creator;
    end if;
  end loop;

  -- 4) VERIFICAÇÃO FINAL (fail-closed): privilégio EFETIVO (inclui PUBLIC e herança de papéis) removido; DML intacto
  select count(*) into nleft
  from pg_class c cross join (values ('anon'),('authenticated')) g(r) cross join unnest(privs) p(priv)
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','f') and has_table_privilege(g.r, c.oid, p.priv);
  if nleft > 0 then
    raise exception 'A9B_PRIVILEGIO_EFETIVO_REMANESCENTE: % combinação(ões) objeto/papel/privilégio ainda efetivas (PUBLIC, herança ou grantor diferente do executor). Nada foi aplicado.', nleft;
  end if;
  select count(*) into dml_before from a9b_dml_before where ok;
  select count(*) into dml_after from a9b_dml_before b where has_table_privilege(b.role, b.oid, b.priv);
  if dml_before <> dml_after then
    raise exception 'A9B_DML_ALTERADO: privilégios de DML efetivos mudaram (antes %, depois %). Nada foi aplicado.', dml_before, dml_after;
  end if;
  select count(*) into nobj from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','f') and c.relname not in ('acc_a9b_acl_snapshot','acc_a9b_acl_full');
  raise notice 'A9B_V2_1_OK objetos=% dml_efetivo_preservado=% papeis_default_nao_alterados=%', nobj, dml_after, nskipped;
end
$a9b$;
commit;
select 'A9B_V2_1_APLICADA' as resultado;
