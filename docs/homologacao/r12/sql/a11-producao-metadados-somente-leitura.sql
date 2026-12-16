-- ACC R12 / A11 — Metadados de PRIVILÉGIOS em produção. SOMENTE LEITURA. NÃO lê dados contratuais.
-- Lê apenas catálogos (pg_class, pg_proc, pg_default_acl, pg_namespace, pg_roles, pg_auth_members, pg_policies).
-- Nenhum SELECT em tabela de negócio; nenhuma escrita; sem pg_authid (sem hashes de senha).
-- Execução (qualquer uma, a critério do proprietário):
--   a) Supabase Dashboard > SQL Editor: colar TUDO e executar (devolve UMA linha com UM JSON);
--   b) psql:  psql "<string de conexão>" -v ON_ERROR_STOP=1 -X -q -t -A -f a11-producao-metadados-somente-leitura.sql
-- Segurança: é um único SELECT sobre catálogos (não escreve por natureza). Guardas de timeout no statement são 'melhor esforço';
-- a garantia FORTE de somente-leitura é no psql:  PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=10s -c lock_timeout=2s'
-- (o set_config interno de transaction_read_only NÃO foi comprovado e não deve ser tratado como proteção).
-- Resultado esperado: um JSON pequeno (< 20 KB) com contagens e nomes de objetos/roles — sem valores de dados.
with _guard as (
  select set_config('statement_timeout','10s',true) s, set_config('lock_timeout','2s',true) l,
         set_config('idle_in_transaction_session_timeout','30s',true) i, set_config('transaction_read_only','on',true) r
),
t as (select c.oid, c.relname, c.relrowsecurity rls, c.relforcerowsecurity frls, c.relacl
      from pg_class c, _guard where c.relnamespace='public'::regnamespace and c.relkind in ('r','p')),
roles(role) as (values ('anon'),('authenticated'),('service_role')),
privs(priv) as (values ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER')),
tab_priv as (
  select r.role, p.priv, count(*) filter (where has_table_privilege(r.role, t.oid, p.priv)) n
  from t, roles r, privs p group by 1,2),
-- PUBLIC (grantee 0) em ACLs de tabelas: has_table_privilege não aceita PUBLIC, então lemos a ACL
public_tab as (
  select count(*) n from t, lateral aclexplode(coalesce(t.relacl, acldefault('r', (select relowner from pg_class where oid=t.oid)))) a where a.grantee=0),
fn as (
  select p.oid, p.proname, p.prosecdef, p.proconfig, p.proacl from pg_proc p, _guard
  where p.pronamespace='public'::regnamespace and p.prokind='f'),
fn_public as (
  select count(*) n from fn, lateral aclexplode(coalesce(fn.proacl, acldefault('f', (select proowner from pg_proc where oid=fn.oid)))) a where a.grantee=0 and a.privilege_type='EXECUTE'),
seq as (select c.oid from pg_class c, _guard where c.relnamespace='public'::regnamespace and c.relkind='S')
select jsonb_pretty(jsonb_build_object(
  'coleta', jsonb_build_object('em', now(), 'versao', version(), 'banco', current_database(), 'usuario_da_consulta', current_user),
  'default_privileges', coalesce((select jsonb_agg(jsonb_build_object('role', pg_get_userbyid(defaclrole), 'tipo', defaclobjtype, 'schema', coalesce(defaclnamespace::regnamespace::text,'(global)'), 'acl', defaclacl::text) order by 1) from pg_default_acl, _guard), '[]'::jsonb),
  'tabelas_public', jsonb_build_object(
      'total', (select count(*) from t), 'rls_on', (select count(*) filter (where rls) from t), 'rls_off', (select count(*) filter (where not rls) from t), 'force_rls', (select count(*) filter (where frls) from t),
      'sem_rls', coalesce((select jsonb_agg(relname order by relname) from t where not rls), '[]'::jsonb),
      'com_rls_sem_policy', (select count(*) from t where rls and not exists (select 1 from pg_policies pp where pp.schemaname='public' and pp.tablename=t.relname)),
      'policies', (select count(*) from pg_policies where schemaname='public'),
      'grantee_PUBLIC_em_tabelas', (select n from public_tab)),
  'privilegios_por_papel', coalesce((select jsonb_object_agg(role, d) from (select role, jsonb_object_agg(priv, n) d from tab_priv group by role) x), '{}'::jsonb),
  'risco_anon_em_tabela_sem_rls', coalesce((select jsonb_agg(relname order by relname) from t where not rls and (has_table_privilege('anon',oid,'SELECT') or has_table_privilege('anon',oid,'INSERT') or has_table_privilege('anon',oid,'UPDATE') or has_table_privilege('anon',oid,'DELETE'))), '[]'::jsonb),
  'sequences', jsonb_build_object('total', (select count(*) from seq), 'anon_usage', (select count(*) from seq where has_sequence_privilege('anon',oid,'USAGE')), 'authenticated_usage', (select count(*) from seq where has_sequence_privilege('authenticated',oid,'USAGE'))),
  'funcoes_public', jsonb_build_object(
      'total', (select count(*) from fn), 'security_definer', (select count(*) from fn where prosecdef),
      'secdef_sem_search_path', (select count(*) from fn where prosecdef and not exists (select 1 from unnest(coalesce(proconfig,'{}')) x where x like 'search_path=%')),
      'executaveis_por_anon', (select count(*) from fn where has_function_privilege('anon',oid,'EXECUTE')),
      'secdef_executaveis_por_anon', coalesce((select jsonb_agg(proname order by proname) from fn where prosecdef and has_function_privilege('anon',oid,'EXECUTE')), '[]'::jsonb),
      'executaveis_por_authenticated', (select count(*) from fn where has_function_privilege('authenticated',oid,'EXECUTE')),
      'execute_para_PUBLIC', (select n from fn_public),
      'execute_PUBLIC_de_extensao', (select count(*) from fn where exists (select 1 from pg_depend d where d.classid='pg_proc'::regclass and d.objid=fn.oid and d.deptype='e') and has_function_privilege('anon',fn.oid,'EXECUTE')),
      'execute_anon_proprias_nao_secdef', coalesce((select jsonb_agg(proname order by proname) from fn where not prosecdef and has_function_privilege('anon',oid,'EXECUTE') and not exists (select 1 from pg_depend d where d.classid='pg_proc'::regclass and d.objid=fn.oid and d.deptype='e')), '[]'::jsonb)),
  'schema_public', (select jsonb_object_agg(r, jsonb_build_object('usage', has_schema_privilege(r,'public','USAGE'), 'create', has_schema_privilege(r,'public','CREATE'))) from unnest(array['anon','authenticated','service_role']) r),
  'tabelas_sensiveis_acl', coalesce((select jsonb_object_agg(relname, relacl::text) from t where relname in ('audit_log_entries','project_weekly_schedule_ingestion_configs','risk_alert_outbox')), '{}'::jsonb),
  'roles', coalesce((select jsonb_agg(jsonb_build_object('role', rolname, 'super', rolsuper, 'createrole', rolcreaterole, 'createdb', rolcreatedb, 'bypassrls', rolbypassrls, 'login', rolcanlogin, 'inherit', rolinherit) order by rolname) from pg_roles where rolname !~ '^pg_'), '[]'::jsonb),
  'membros_de_anon_authenticated_service', coalesce((select jsonb_agg(jsonb_build_object('papel', pg_get_userbyid(roleid), 'membro', pg_get_userbyid(member)) order by 1,2) from pg_auth_members where pg_get_userbyid(roleid) in ('anon','authenticated','service_role')), '[]'::jsonb)
)) as a11_metadados;
