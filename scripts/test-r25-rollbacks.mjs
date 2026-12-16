// R25 — os rollbacks das 3 migrations aditivas executam (PGlite), recusam quando há dado e são idempotentes. Sem produção.
import { readFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createLocalDb, expectError } from "./lib/pglite-supabase-stub.mjs";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rb = (n) => readFileSync(path.join(root, "supabase/rollbacks", n + ".rollback.sql"), "utf8");
let ok = 0, fail = 0;
const check = async (n, f) => { try { await f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", String(e.message).split("\n")[0].slice(0, 300)); fail++; } };
const exists = async (db, t) => (await db.query("select to_regclass($1) r", ["public." + t])).rows[0].r !== null;

await check("diretório: rollback remove as tabelas vazias, é idempotente e RECUSA com dados", async () => {
  const db = await createLocalDb(["20261221120000_workspace_directory.sql"]);
  await db.exec("insert into public.workspace_directory_users(directory_id,primary_email) values ('d1','a@axion.com.br')");
  await expectError(db.exec(rb("20261221120000_workspace_directory")), /ROLLBACK_BLOCKED/); await db.exec("rollback");
  assert.equal(await exists(db, "workspace_directory_users"), true);
  await db.exec("delete from public.workspace_directory_users");
  await db.exec(rb("20261221120000_workspace_directory")); assert.equal(await exists(db, "workspace_directory_users"), false);
  await db.exec(rb("20261221120000_workspace_directory"));
});
await check("seguros: rollback remove tabelas vazias e é idempotente", async () => {
  const db = await createLocalDb(["20261122200000_seguros_garantias_model.sql", "20261221100000_insurance_requirements.sql"], "create table public.documents (id uuid primary key);");
  await db.exec(rb("20261221100000_insurance_requirements")); assert.equal(await exists(db, "insurance_requirements"), false);
  await db.exec(rb("20261221100000_insurance_requirements"));
});
await check("seis pilares: rollback restaura a constraint de 4 pilares e RECUSA com sinal dos novos pilares", async () => {
  const db = await createLocalDb([], "create table public.email_risk_signals (id serial primary key, pillar text);");
  await db.exec(readFileSync(path.join(root, "supabase/migrations/20261221110000_email_signal_six_pillars.sql"), "utf8"));
  await db.exec("insert into public.email_risk_signals(pillar) values ('SEGUROS')");
  await expectError(db.exec(rb("20261221110000_email_signal_six_pillars")), /ROLLBACK_BLOCKED/); await db.exec("rollback");
  await db.exec("delete from public.email_risk_signals");
  await db.exec(rb("20261221110000_email_signal_six_pillars"));
  await expectError(db.exec("insert into public.email_risk_signals(pillar) values ('SEGUROS')"), /check|violates/i);
  await db.exec("insert into public.email_risk_signals(pillar) values ('PRAZO')");
});
console.log(`\nR25 rollbacks: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
