// A73 (R25 REV.06) — migration 20261123302000 (revoga escrita direta de `authenticated` nas tabelas de Qualidade/Garantias)
// em PostgreSQL REAL descartável: privilégios efetivos ANTES/DEPOIS, rollback (compatibilidade com app antigo),
// reaplicação idempotente, RLS e RPCs. NÃO roda no CI. Uso: ACC_REALPG_URL=... ACC_REALPG_PKG_DIR=... node scripts/test-r25-rev06-quality-privileges-realpg.mjs
import { createRequire } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const url = process.env.ACC_REALPG_URL;
if (!url) { console.log("PULADO: defina ACC_REALPG_URL (PostgreSQL real local) e ACC_REALPG_PKG_DIR. Este teste não roda no CI."); process.exit(0); }
const U0 = new URL(url);
if (U0.hostname !== "127.0.0.1" || U0.port !== "55434") { console.error("RECUSADO: só aceito 127.0.0.1:55434."); process.exit(2); }
const here = path.dirname(fileURLToPath(import.meta.url));
const pg = createRequire(path.join(process.env.ACC_REALPG_PKG_DIR ?? here, "x.js"))("pg");
const dir = path.join(here, "..", "supabase", "migrations");
const HELD = "20261123302000_quality_revoke_direct_writes.sql";
const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
const heldSql = readFileSync(path.join(dir, HELD), "utf8");
const rollbackSql = readFileSync(path.join(here, "..", "supabase", "rollbacks", HELD.replace(".sql", ".rollback.sql")), "utf8");
const PLATFORM = readFileSync(path.join(here, "test-migrations-full-replay.mjs"), "utf8").match(/const PLATFORM = `([\s\S]*?)`;/)[1];

const TABLES = ["quality_requirements", "quality_ncrs", "quality_warranty_cases", "quality_customer_complaints", "quality_inspections", "quality_tests", "quality_evidence", "quality_corrective_actions", "quality_warranty_maintenance", "quality_warranty_surveys", "quality_warranty_repairs", "quality_effectiveness_verifications", "quality_recurrences", "quality_nonquality_costs", "quality_consequences"];
let passed = 0, failed = 0;
const check = async (name, fn) => { try { await fn(); console.log(`OK   ${name}`); passed++; } catch (e) { console.log(`FAIL ${name}\n     ${String(e.message).split("\n")[0].slice(0, 400)}`); failed++; } };
const ok = (c, m) => { if (!c) throw new Error(m); };

const admin = new pg.Client({ connectionString: url });
await admin.connect();
const dbName = `acc_a73_${Date.now().toString(36)}`;
await admin.query(`create database ${dbName} template template0 encoding 'UTF8' lc_collate 'C' lc_ctype 'C'`);
const dbUrl = (() => { const b = new URL(url); b.pathname = `/${dbName}`; return b.toString(); })();
for (const [role, extra] of [["anon", "nologin"], ["authenticated", "nologin"], ["service_role", "nologin bypassrls"]]) {
  await admin.query(`do $$ begin create role ${role} ${extra}; exception when duplicate_object then null; end $$`);
}
const su = new pg.Client({ connectionString: dbUrl });
await su.connect();
const priv = async (priv_) => (await su.query(
  `select t as tbl, has_table_privilege('authenticated', format('public.%I', t), $2) as p from unnest($1::text[]) t`, [TABLES, priv_])).rows;
try {
  await su.query(PLATFORM.replace(/^create role .*$/gm, ""));
  let applied = 0;
  for (const f of files) {
    if (f === HELD) continue; // 302000 fica de fora: primeiro medimos o estado "app antigo"
    try { await su.query(readFileSync(path.join(dir, f), "utf8").replace(/^﻿/, "")); applied++; }
    catch (e) { console.log(`FAIL replay ${f}: ${e.message.split("\n")[0]}`); throw e; }
  }
  console.log(`${applied} migrations (todas exceto ${HELD}) aplicadas — base ${dbName}`);

  await check("as 15 tabelas existem", async () => {
    const r = await su.query("select count(*)::int n from information_schema.tables where table_schema='public' and table_name = any($1)", [TABLES]);
    ok(r.rows[0].n === 15, `existem ${r.rows[0].n}/15`);
  });
  await check("ANTES (app antigo): authenticated tem INSERT e UPDATE direto nas tabelas de Qualidade", async () => {
    const ins = await priv("INSERT"), upd = await priv("UPDATE");
    const sem = [...ins, ...upd].filter((r) => !r.p).map((r) => r.tbl);
    console.log(`     tabelas com escrita direta antes: INSERT ${ins.filter((r) => r.p).length}/15, UPDATE ${upd.filter((r) => r.p).length}/15`);
    ok(ins.filter((r) => r.p).length > 0, "nenhuma tabela com INSERT antes — premissa N12 não confirmada");
    console.log(`     sem privilégio já antes (informativo): ${[...new Set(sem)].join(", ") || "nenhuma"}`);
  });

  await su.query(heldSql);
  await check("DEPOIS: INSERT/UPDATE/DELETE/TRUNCATE revogados nas 15 tabelas", async () => {
    for (const p of ["INSERT", "UPDATE", "DELETE", "TRUNCATE"]) {
      const com = (await priv(p)).filter((r) => r.p).map((r) => r.tbl);
      ok(com.length === 0, `${p} ainda concedido em: ${com.join(", ")}`);
    }
  });
  await check("DEPOIS: SELECT preservado (leitura e RLS de leitura intactas)", async () => {
    const sel = (await priv("SELECT")).filter((r) => !r.p).map((r) => r.tbl);
    ok(sel.length === 0, `SELECT perdido em: ${sel.join(", ")}`);
  });
  await check("RLS habilitado nas 15 tabelas e cada uma tem ao menos uma policy de SELECT", async () => {
    const r = await su.query(`select c.relname, c.relrowsecurity, (select count(*) from pg_policies p where p.schemaname='public' and p.tablename=c.relname and p.cmd in ('SELECT','ALL'))::int sel
      from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname = any($1)`, [TABLES]);
    const bad = r.rows.filter((x) => !x.relrowsecurity || x.sel < 1).map((x) => `${x.relname}(rls=${x.relrowsecurity},sel=${x.sel})`);
    ok(bad.length === 0, `sem RLS/policy de leitura: ${bad.join(", ")}`);
  });
  await check("RPCs transacionais de escrita existem, são SECURITY DEFINER com search_path fixo e não são executáveis por anon/public", async () => {
    const r = await su.query(`select p.proname, p.prosecdef, p.proconfig::text cfg,
        has_function_privilege('anon', p.oid, 'execute') anon_x, has_function_privilege('authenticated', p.oid, 'execute') auth_x
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname ~ '^quality_.*(register|revise|update_status)$'`);
    ok(r.rows.length >= 15, `só ${r.rows.length} RPCs de escrita encontradas`);
    for (const f of r.rows) {
      ok(f.prosecdef, `${f.proname} não é SECURITY DEFINER`);
      ok((f.cfg ?? "").includes("search_path"), `${f.proname} sem search_path fixo`);
      ok(!f.anon_x, `${f.proname} executável por anon`);
      ok(f.auth_x, `${f.proname} não executável por authenticated (app novo não conseguiria escrever)`);
    }
    console.log(`     ${r.rows.length} RPCs verificadas`);
  });
  await check("escrita direta como authenticated é NEGADA depois da 302000 (permission denied)", async () => {
    const c = new pg.Client({ connectionString: dbUrl }); await c.connect();
    try {
      await c.query("set role authenticated");
      let denied = false;
      try { await c.query("insert into public.quality_ncrs default values"); } catch (e) { denied = /permission denied/i.test(e.message); }
      ok(denied, "INSERT direto não foi negado por permissão");
    } finally { await c.end(); }
  });
  await check("ROLLBACK devolve os privilégios (app antigo volta a funcionar) sem perder SELECT", async () => {
    await su.query(rollbackSql);
    const ins = (await priv("INSERT")).filter((r) => r.p).length, upd = (await priv("UPDATE")).filter((r) => r.p).length, sel = (await priv("SELECT")).filter((r) => r.p).length;
    ok(ins > 0 && upd > 0, `rollback não restaurou INSERT/UPDATE (ins=${ins}, upd=${upd})`);
    ok(sel === 15, `SELECT ${sel}/15 após rollback`);
  });
  await check("REAPLICAÇÃO é idempotente (2× sem erro) e o estado final é o revogado", async () => {
    await su.query(heldSql); await su.query(heldSql);
    const com = (await priv("INSERT")).filter((r) => r.p).length + (await priv("UPDATE")).filter((r) => r.p).length;
    ok(com === 0, `ainda há ${com} privilégios de escrita`);
  });
  await check("INFORMATIVO: outras tabelas quality_* ainda graváveis por authenticated (fora das 15)", async () => {
    const r = await su.query(`select table_name from information_schema.tables where table_schema='public' and table_name like 'quality\\_%' and table_type='BASE TABLE'
      and has_table_privilege('authenticated', format('public.%I', table_name), 'INSERT') and table_name <> all($1) order by 1`, [TABLES]);
    console.log(`     fora da 302000 e graváveis: ${r.rows.map((x) => x.table_name).join(", ") || "nenhuma"}`);
  });
} finally {
  await su.end().catch(() => {});
  await admin.query(`drop database if exists ${dbName} with (force)`).catch(() => {});
  await admin.end().catch(() => {});
}
console.log(`\nRESULTADO: ${passed} passaram, ${failed} falharam (base ${dbName} apagada)`);
process.exit(failed > 0 ? 1 : 0);
