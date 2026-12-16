// R25 / A25 — migration aditiva de exigências de seguro e validação de apólice, em PGlite LOCAL descartável: restrições de fundamento contratual,
// RLS por projeto (isolamento), unicidade, idempotência da migration. Dados sintéticos. NÃO toca produção.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createLocalDb, as, expectError, migrationsDir } from "./lib/pglite-supabase-stub.mjs";

let ok = 0, fail = 0;
const check = async (n, f) => {
  try { await f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", String(e.message).split("\n")[0].slice(0, 300)); fail++; }
};
const MODEL = "20261122200000_seguros_garantias_model.sql";
const MINE = "20261221100000_insurance_requirements.sql";
const P1 = "00000000-0000-4000-8000-0000000000a1";
const P2 = "00000000-0000-4000-8000-0000000000a2";
const U1 = "00000000-0000-4000-8000-0000000000b1";
const U2 = "00000000-0000-4000-8000-0000000000b2";

const db = await createLocalDb([MODEL, MINE], "create table public.documents (id uuid primary key);");
await db.exec(`insert into public.profiles(id,name,email) values ('${U1}','u1','u1@x'),('${U2}','u2','u2@x');
 insert into public.projects(id,code,name) values ('${P1}','P1','Proj1'),('${P2}','P2','Proj2');
 insert into public.project_memberships(project_id,user_id,permission,status) values ('${P1}','${U1}','GESTOR','ACTIVE'),('${P2}','${U2}','GESTOR','ACTIVE');`);

const ins = (o = {}) => {
  const r = { project_id: P1, modality: "RC_GERAL", clause_ref: "Cl. 12.1", source_ref: "contrato p.9", ...o };
  const cols = Object.keys(r);
  return db.query(`insert into public.insurance_requirements(${cols.join(",")}) values (${cols.map((_, i) => `$${i + 1}`).join(",")}) returning id`, Object.values(r));
};

await check("insere exigência com cláusula e fonte", async () => { const r = await ins(); assert.ok(r.rows[0].id); });
await check("sem fundamento contratual é recusado: cláusula em branco", async () => expectError(ins({ clause_ref: "   ", modality: "RC_CRUZADA" }), /check|violates/i));
await check("sem fonte (documento nem referência) é recusado", async () => expectError(ins({ source_ref: null, clause_ref: "Cl. 3", modality: "RC_CRUZADA" }), /check|violates/i));
await check("CONFIRMADA exige quem e quando confirmou", async () => expectError(ins({ status: "CONFIRMADA", clause_ref: "Cl. 4", modality: "RC_CRUZADA" }), /check|violates/i));
await check("duplicidade ativa (projeto+modalidade+cláusula) é recusada; revogada libera", async () => {
  await expectError(ins(), /unique|duplicate/i);
  await db.query("update public.insurance_requirements set status='REVOGADA' where clause_ref='Cl. 12.1'");
  await ins();
});
await check("término anterior ao início explícito e meses pós-entrega negativos são recusados", async () => {
  await expectError(ins({ clause_ref: "Cl. 5", modality: "RC_PROFISSIONAL", explicit_start: "2026-05-01", explicit_end: "2026-04-01" }), /check|violates/i);
  await expectError(ins({ clause_ref: "Cl. 6", modality: "POS_ENTREGA", post_delivery_months: -1 }), /check|violates/i);
});
await check("RLS: cada membro vê só as exigências do próprio projeto", async () => {
  await ins({ project_id: P2, clause_ref: "Cl. 99" });
  const a = await as(db, { role: "authenticated", uid: U1 }, () => db.query("select project_id from public.insurance_requirements"));
  assert.ok(a.rows.length > 0 && a.rows.every((r) => r.project_id === P1));
  const b = await as(db, { role: "authenticated", uid: U2 }, () => db.query("select project_id from public.insurance_requirements"));
  assert.ok(b.rows.length > 0 && b.rows.every((r) => r.project_id === P2));
});
await check("sem usuário autenticado (fail-closed) não lê nada", async () => {
  const r = await as(db, { role: "authenticated", uid: null }, () => db.query("select count(*)::int c from public.insurance_requirements"));
  assert.equal(r.rows[0].c, 0);
});
await check("validação de apólice exige validador; RLS isola por projeto", async () => {
  const pol = (await db.query(`insert into public.insurance_policies(project_id,modality,insurer_name,source_ref) values ('${P1}','RC_GERAL','Seg','x') returning id`)).rows[0].id;
  await db.query(`insert into public.insurance_policy_validations(project_id,policy_id,validated_by) values ('${P1}','${pol}','${U1}')`);
  await expectError(db.query(`insert into public.insurance_policy_validations(project_id,policy_id,validated_by) values ('${P1}','${pol}',null)`), /null|violates/i);
  const o = await as(db, { role: "authenticated", uid: U2 }, () => db.query("select count(*)::int c from public.insurance_policy_validations"));
  assert.equal(o.rows[0].c, 0);
});
await check("migration é idempotente (reaplicar não falha nem duplica políticas)", async () => {
  await db.exec(readFileSync(path.join(migrationsDir, MINE), "utf8"));
  const c = await db.query("select count(*)::int c from pg_policies where tablename='insurance_requirements'");
  assert.equal(c.rows[0].c, 1);
});

console.log(`\nR25 migration seguros (PGlite): ${ok} OK, ${fail} falha(s).`);
process.exit(fail ? 1 : 0);
