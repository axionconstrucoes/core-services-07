-- ACC — GUARDA DETERMINÍSTICA DE PRIVILÉGIOS (controle compensatório). Rodar APÓS CADA MIGRATION (somente leitura; termina em ROLLBACK).
-- Falha (exceção GUARDA_PRIVILEGIOS_FALHOU) se, em `public`, anon/authenticated tiverem TRUNCATE/REFERENCES/TRIGGER/MAINTAIN efetivos em qualquer
-- tabela/view/matview/foreign table, se PUBLIC tiver esses privilégios, ou se os default privileges de `postgres` em `public` voltarem a concedê-los.
-- Causa típica de falha: migration que cria tabela sem passar pelos defaults já corrigidos (ex.: criada por supabase_admin) ou que faz GRANT ALL.
-- Correção: revogar o privilégio listado (nunca reabrir a A9b); o relatório lista os 20 primeiros objetos.
begin read only;
set local statement_timeout = '60s';
do $g$
declare n int; amostra text; d int;
begin
  select count(*), string_agg(x, ', ' order by x) filter (where rn <= 20) into n, amostra from (
    select format('%s:%s:%s', c.oid::regclass, g.r, p.priv) x, row_number() over (order by c.oid::regclass::text) rn
    from pg_class c cross join (values ('anon'),('authenticated')) g(r) cross join (values ('TRUNCATE'),('REFERENCES'),('TRIGGER'),('MAINTAIN')) p(priv)
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','f') and c.relname not like 'acc\_a9b\_%'
      and (current_setting('server_version_num')::int >= 170000 or p.priv <> 'MAINTAIN')
      and has_table_privilege(g.r, c.oid, p.priv)) q;
  if n > 0 then raise exception 'GUARDA_PRIVILEGIOS_FALHOU: % privilégio(s) excessivo(s) efetivo(s) para anon/authenticated (ex.: %)', n, amostra; end if;
  if exists (select 1 from pg_class c, lateral aclexplode(c.relacl) a where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','f') and a.grantee = 0 and a.privilege_type in ('TRUNCATE','REFERENCES','TRIGGER','MAINTAIN')) then
    raise exception 'GUARDA_PRIVILEGIOS_FALHOU: PUBLIC com TRUNCATE/REFERENCES/TRIGGER/MAINTAIN em objeto de public';
  end if;
  select count(*) into d from pg_default_acl df, lateral aclexplode(df.defaclacl) a join pg_roles g on g.oid = a.grantee
    where df.defaclnamespace = 'public'::regnamespace and df.defaclobjtype = 'r' and pg_get_userbyid(df.defaclrole) = 'postgres'
      and g.rolname in ('anon','authenticated') and a.privilege_type in ('TRUNCATE','REFERENCES','TRIGGER','MAINTAIN');
  if d > 0 then raise exception 'GUARDA_PRIVILEGIOS_FALHOU: default privileges de postgres em public voltaram a conceder privilégios excessivos (% entradas)', d; end if;
  raise notice 'GUARDA_PRIVILEGIOS_OK (residual conhecido: defaults de supabase_admin e schema net — ver AUD_R21_A9B_ACLS.md)';
end
$g$;
select 'GUARDA_PRIVILEGIOS_OK' as resultado;
rollback;
