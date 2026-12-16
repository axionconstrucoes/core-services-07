// R14 — A9b v2 (AUD-01 rollback exato, AUD-02 objetos futuros) em PGlite local, sem rede. Uso: node scripts/test-a9b-v2-rollback-pglite.mjs
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const dir = new URL("../docs/homologacao/r14/a9b-v2/", import.meta.url);
const A9B = readFileSync(new URL("a9b_v2_revogar_privilegios.sql", dir), "utf8"), RB = readFileSync(new URL("a9b_v2_rollback_exato.sql", dir), "utf8");
let ok = 0, fail = 0;
const check = async (n, fn) => { try { await fn(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", e.message); fail++; } };
const db = new PGlite();
await db.exec("set acc.a9b_skip_identity = '1'"); // R21: identidade de produção só é exigida fora de testes locais
for (const r of ["anon", "authenticated", "service_role"]) await db.exec(`create role ${r} nologin`);
await db.exec(`
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  create table public.t_amplo (id int); create table public.t_so_leitura (id int);
  revoke all on public.t_so_leitura from anon, authenticated; grant select on public.t_so_leitura to authenticated;
  create table public.t_grant_option (id int); grant truncate, references on public.t_grant_option to authenticated with grant option;
  create table public.t_so_anon_dml (id int); revoke all on public.t_so_anon_dml from authenticated; revoke truncate, references, trigger on public.t_so_anon_dml from anon;`);
const acl = async () => (await db.query(`select c.relname, coalesce(c.relacl::text,'') acl from pg_class c where c.relnamespace='public'::regnamespace and c.relkind='r' and c.relname like 't\\_%' order by 1`)).rows;
const defacl = async () => (await db.query(`select coalesce(defaclacl::text,'') a from pg_default_acl where defaclnamespace='public'::regnamespace and defaclobjtype='r'`)).rows;
const grantable = async (t, role, p) => (await db.query(`select exists(select 1 from pg_class c, aclexplode(c.relacl) a join pg_roles g on g.oid=a.grantee where c.oid='public.${t}'::regclass and g.rolname='${role}' and a.privilege_type='${p}' and a.is_grantable) v`)).rows[0].v;
const has = async (t, role, p) => (await db.query(`select has_table_privilege('${role}','public.${t}','${p}') v`)).rows[0].v;
const before = await acl(), beforeDef = await defacl();

await check("A9b v2 aplica sem erro e é idempotente (2x)", async () => { await db.exec(A9B); await db.exec(A9B); });
await check("tabelas existentes: TRUNCATE/REFERENCES/TRIGGER = 0 para anon e authenticated; DML legítimo preservado", async () => {
  for (const t of ["t_amplo", "t_so_leitura", "t_so_anon_dml"]) for (const r of ["anon", "authenticated"]) for (const p of ["TRUNCATE", "REFERENCES", "TRIGGER"]) assert.equal(await has(t, r, p), false, `${t} ${r} ${p}`);
  for (const p of ["SELECT", "INSERT", "UPDATE", "DELETE"]) assert.equal(await has("t_amplo", "authenticated", p), true, p);
  assert.equal(await has("t_so_leitura", "authenticated", "SELECT"), true);
  assert.equal(await has("t_amplo", "service_role", "TRUNCATE"), true, "service_role intocado");
});
await check("AUD-02: tabela criada DEPOIS não nasce com TRUNCATE/REFERENCES/TRIGGER, mas mantém DML padrão", async () => {
  await db.exec("create table public.t_futura (id int)");
  for (const r of ["anon", "authenticated"]) for (const p of ["TRUNCATE", "REFERENCES", "TRIGGER"]) assert.equal(await has("t_futura", r, p), false, `${r} ${p}`);
  for (const p of ["SELECT", "INSERT", "UPDATE", "DELETE"]) assert.equal(await has("t_futura", "authenticated", p), true, p);
});
await check("snapshot guarda só o que existia (t_so_leitura não aparece; t_amplo aparece para anon e authenticated)", async () => {
  const s = (await db.query(`select object_name, grantee, privilege from public.acc_a9b_acl_snapshot where kind='table'`)).rows;
  assert.ok(!s.some((x) => x.object_name.includes("t_so_leitura")));
  assert.ok(s.some((x) => x.object_name.includes("t_amplo") && x.grantee === "anon" && x.privilege === "TRUNCATE"));
  assert.ok(!s.some((x) => x.object_name.includes("t_so_anon_dml") && x.grantee === "authenticated"));
});
await check("snapshot protegido: anon/authenticated sem acesso e RLS ligada", async () => {
  assert.equal(await has("acc_a9b_acl_snapshot", "anon", "SELECT"), false); assert.equal(await has("acc_a9b_acl_snapshot", "authenticated", "SELECT"), false);
  assert.equal((await db.query(`select relrowsecurity r from pg_class where oid='public.acc_a9b_acl_snapshot'::regclass`)).rows[0].r, true);
});
await check("AUD-01: rollback EXATO restaura os ACLs originais de todas as tabelas pré-existentes e os defaults", async () => {
  await db.exec(RB);
  const after = (await acl()).filter((r) => r.relname !== "t_futura");
  assert.deepEqual(after, before.filter((r) => r.relname !== "t_futura"));
  const d = await defacl();
  assert.deepEqual(d.map((x) => x.a).sort(), beforeDef.map((x) => x.a).sort());
});
await check("AUD-01: GRANT OPTION é preservada pelo snapshot e restaurada pelo rollback (mesmo ACL textual)", async () => { assert.equal(await grantable("t_grant_option", "authenticated", "TRUNCATE"), true); assert.equal(await grantable("t_amplo", "authenticated", "TRUNCATE"), false); });
await check("rollback não concede nada a mais (t_so_leitura continua só SELECT; t_so_anon_dml sem authenticated)", async () => {
  assert.equal(await has("t_so_leitura", "authenticated", "TRUNCATE"), false);
  assert.equal(await has("t_so_anon_dml", "authenticated", "TRUNCATE"), false);
  assert.equal(await has("t_so_anon_dml", "anon", "TRUNCATE"), false);
});
// ---- R21 (AUD-R21-01/02/03): bancos novos e isolados para cenários de falha ----
const fresh = async (setup) => {
  const d = new PGlite();
  for (const r of ["anon", "authenticated", "service_role", "estranho"]) await d.exec(`create role ${r} nologin`);
  await d.exec(`grant usage on schema public to anon, authenticated, service_role; alter default privileges in schema public grant all on tables to anon, authenticated, service_role; ${setup ?? ""}`);
  return d;
};
const aclText = async (d) => (await d.query(`select c.relname, coalesce(c.relacl::text,'') a from pg_class c where c.relnamespace='public'::regnamespace and c.relkind in ('r','v') order by 1`)).rows;
const refuses = async (d, sql, re) => { try { await d.exec(sql); } catch (e) { try { await d.exec("rollback"); } catch { /* já abortada */ } assert.match(e.message, re); return; } throw new Error("esperava recusa"); };
await check("R21 destino: sem a identidade de produção a A9b RECUSA e não deixa nada (nem snapshot)", async () => {
  const d = await fresh("create table public.t1 (id int);"); const b = await aclText(d);
  await refuses(d, A9B, /A9B_DESTINO_NAO_RECONHECIDO|projects/);
  assert.deepEqual(await aclText(d), b); assert.equal((await d.query("select to_regclass('public.acc_a9b_acl_snapshot') r")).rows[0].r, null);
});
await check("R21 views: privilégios de views também são revogados e restaurados (ACL completa idêntica)", async () => {
  const d = await fresh("create table public.t1 (id int); create view public.v1 as select * from public.t1;"); await d.exec("set acc.a9b_skip_identity = '1'");
  const b = await aclText(d);
  await d.exec(A9B);
  for (const r of ["anon", "authenticated"]) for (const p of ["TRUNCATE", "REFERENCES", "TRIGGER"]) assert.equal((await d.query(`select has_table_privilege('${r}','public.v1','${p}') v`)).rows[0].v, false, `view ${r} ${p}`);
  assert.equal((await d.query(`select has_table_privilege('authenticated','public.v1','SELECT') v`)).rows[0].v, true);
  await d.exec(RB); assert.deepEqual((await aclText(d)).filter((x) => !x.relname.startsWith("acc_a9b")), b);
});
await check("R21 PUBLIC/herança: privilégio efetivo por PUBLIC faz a A9b ABORTAR sem aplicar nada (fail-closed)", async () => {
  const d = await fresh("create table public.t1 (id int); create table public.t2 (id int); grant truncate on public.t2 to public;"); await d.exec("set acc.a9b_skip_identity = '1'");
  const b = await aclText(d);
  await refuses(d, A9B, /A9B_PRIVILEGIO_EFETIVO_REMANESCENTE/);
  assert.deepEqual(await aclText(d), b, "ACL alterada apesar do aborto"); assert.equal((await d.query("select to_regclass('public.acc_a9b_acl_snapshot') r")).rows[0].r, null, "snapshot sobrou");
});
await check("R21 grantor: grantor original não reproduzível => ROLLBACK ABORTA ('NAO_EXATO') e nada é restaurado", async () => {
  const d = await fresh("create table public.t1 (id int);"); await d.exec("set acc.a9b_skip_identity = '1'"); await d.exec(A9B);
  await d.exec("update public.acc_a9b_acl_snapshot set grantor = 'papel_inexistente' where object_name like '%t1' and grantee = 'anon' and privilege = 'TRUNCATE'");
  const mid = await aclText(d); await refuses(d, RB, /papel_inexistente|ROLLBACK_NAO_EXATO|role/);
  assert.deepEqual(await aclText(d), mid, "rollback parcial aplicado");
});
await check("R21 verificação do rollback: ACL alterada fora do snapshot (grant extra) => 'NAO_EXATO' e abortado", async () => {
  const d = await fresh("create table public.t1 (id int);"); await d.exec("set acc.a9b_skip_identity = '1'"); await d.exec(A9B);
  await d.exec("create role intruso nologin; grant select on public.t1 to intruso");
  await refuses(d, RB, /ROLLBACK_NAO_EXATO/);
});
await check("R21 rollback sem A9b aplicada: recusa clara (sem snapshot)", async () => {
  const d = await fresh("create table public.t1 (id int);"); await refuses(d, RB, /ROLLBACK_SEM_SNAPSHOT/);
});
console.log(`\nA9b v2: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
