// R21 REV.01 (AUD-R21-04/12) — o SQL de aplicação atômica da R17 (wrapper + registro) em PGlite: tudo-ou-nada, registro na mesma transação, reexecução recusada.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createLocalDb } from "./lib/pglite-supabase-stub.mjs";
import { buildR17ApplySql, R17_VERSION } from "./lib/r17-apply-wrapper.mjs";
let passed = 0, failed = 0;
const check = async (n, f) => { try { await f(); console.log(`OK   ${n}`); passed++; } catch (e) { console.log(`FAIL ${n}\n     ${e.message}`); failed++; } };
const MIG_FILE = `${R17_VERSION}_delivery_lead_days.sql`;
const PRE = ["20261027120000_alert_followups.sql", "20261027130000_project_delivery_items.sql", "20261027150000_delivery_item_respond.sql", "20261027160000_delivery_end_date_change_history.sql"];
const mig = readFileSync(new URL(`../supabase/migrations/${MIG_FILE}`, import.meta.url), "utf8");
async function fresh() {
  const db = await createLocalDb(PRE);
  await db.exec("set acc.a9b_skip_identity = '1'; create schema if not exists supabase_migrations; create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text, created_by text, idempotency_key text, rollback text[]);");
  return db;
}
const state = async (db) => ({
  lead: (await db.query("select count(*)::int c from information_schema.columns where table_schema='public' and column_name in ('lead_days','lead_days_reason','deadline_manual')")).rows[0].c,
  ref: (await db.query("select to_regclass('public.project_delivery_reference_events') t")).rows[0].t,
  fn: (await db.query("select count(*)::int c from pg_proc where proname in ('delivery_item_set_lead_days','project_set_contract_delivery_date')")).rows[0].c,
  reg: (await db.query("select count(*)::int c from supabase_migrations.schema_migrations where version=$1", [R17_VERSION])).rows[0].c,
});
const run = async (db, sql) => { try { await db.exec(sql); return null; } catch (e) { try { await db.exec("rollback"); } catch { /* já encerrada */ } return e.message; } };
await check("aplica tudo e registra na mesma transação (statements guarda o texto exato da migration)", async () => {
  const db = await fresh(); assert.equal(await run(db, buildR17ApplySql(mig)), null);
  const s = await state(db); assert.equal(s.lead, 3); assert.equal(s.reg, 1); assert.notEqual(s.ref, null); assert.equal(s.fn, 2);
  const st = (await db.query("select statements[1] s, name from supabase_migrations.schema_migrations where version=$1", [R17_VERSION])).rows[0];
  assert.equal(st.name, "delivery_lead_days"); assert.equal(st.s.trim(), mig.replace(/\r\n/g, "\n").trim());
});
await check("falha injetada NO FIM da migration => nada aplicado e nada registrado", async () => {
  const db = await fresh(); const err = await run(db, buildR17ApplySql(`${mig}\nselect 1/0;`));
  assert.match(err ?? "", /division by zero/); assert.deepEqual(await state(db), { lead: 0, ref: null, fn: 0, reg: 0 });
});
await check("falha na pós-verificação (objeto ausente) => nada aplicado e nada registrado", async () => {
  const db = await fresh(); const err = await run(db, buildR17ApplySql(mig.replace(/create trigger projects_guard_delivery_reference/i, "create trigger projects_guard_delivery_reference_x")));
  assert.match(err ?? "", /R17_POS_VERIFICACAO_FALHOU|trigger/i); assert.deepEqual(await state(db), { lead: 0, ref: null, fn: 0, reg: 0 });
});
await check("reexecução recusada (R17_JA_REGISTRADA) sem alterar nada; pré-condição de pré-requisito ausente também recusa", async () => {
  const db = await fresh(); await run(db, buildR17ApplySql(mig)); const before = await state(db);
  assert.match((await run(db, buildR17ApplySql(mig))) ?? "", /R17_JA_REGISTRADA/); assert.deepEqual(await state(db), before);
  const vazio = await createLocalDb(PRE.slice(0, 1)); await vazio.exec("set acc.a9b_skip_identity = '1'; create schema if not exists supabase_migrations; create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text, created_by text, idempotency_key text, rollback text[]);");
  assert.match((await run(vazio, buildR17ApplySql(mig))) ?? "", /R17_PRE_REQUISITO_AUSENTE|does not exist/);
});
await check("identidade do destino: sem o projeto WEG de produção (e sem flag de teste) recusa", async () => {
  const db = await fresh(); await db.exec("reset acc.a9b_skip_identity");
  assert.match((await run(db, buildR17ApplySql(mig))) ?? "", /R17_DESTINO_NAO_RECONHECIDO/); assert.equal((await state(db)).reg, 0);
});
await check("wrapper recusa migration com begin/commit de nível superior", async () => { assert.throws(() => buildR17ApplySql("begin;\nselect 1;\ncommit;"), /begin\/commit/); });
console.log(`\nRESULTADO: ${passed} passaram, ${failed} falharam`); process.exit(failed ? 1 : 0);
