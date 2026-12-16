// CORE FREEZE (R25 REV.06) — recuperação em SIMULAÇÃO contra PostgreSQL 17 REAL descartável: sem escrita sob concorrência, idempotente, sem bloquear em lock de linha, isolada entre projetos,
// e execução real autorizada preservada. Dados 100% sintéticos. NÃO roda no CI. Uso: ACC_REALPG_URL=... ACC_REALPG_PKG_DIR=... node scripts/test-r25-rev06-recover-simulation-realpg.mjs
import { createRequire } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import * as H from "./lib/self-healing.mjs";
const url = process.env.ACC_REALPG_URL;
if (!url) { console.log("PULADO: defina ACC_REALPG_URL (PostgreSQL real local) e ACC_REALPG_PKG_DIR. Este teste não roda no CI."); process.exit(0); }
const U0 = new URL(url);
if (U0.hostname !== "127.0.0.1" || U0.port !== "55434") { console.error("RECUSADO: só aceito 127.0.0.1:55434."); process.exit(2); }
const here = path.dirname(fileURLToPath(import.meta.url));
const pg = createRequire(path.join(process.env.ACC_REALPG_PKG_DIR ?? here, "x.js"))("pg");
const dir = path.join(here, "..", "supabase", "migrations");
const PLATFORM = readFileSync(path.join(here, "test-migrations-full-replay.mjs"), "utf8").match(/const PLATFORM = `([\s\S]*?)`;/)[1].replace(/^create role .*$/gm, "");
let ok = 0, fail = 0; const check = async (n, f) => { try { await f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", String(e.message).split("\n")[0].slice(0, 300)); fail++; } };

const admin = new pg.Client({ connectionString: url }); await admin.connect();
const dbName = `acc_core_${Date.now().toString(36)}`;
await admin.query(`create database ${dbName} template template0 encoding 'UTF8' lc_collate 'C' lc_ctype 'C'`);
for (const [role, extra] of [["anon", "nologin"], ["authenticated", "nologin"], ["service_role", "nologin bypassrls"]]) await admin.query(`do $$ begin create role ${role} ${extra}; exception when duplicate_object then null; end $$`);
const dbUrl = (() => { const b = new URL(url); b.pathname = `/${dbName}`; return b.toString(); })();
const conns = [];
const conn = async () => { const c = new pg.Client({ connectionString: dbUrl }); await c.connect(); conns.push(c); return c; };
try {
  const db = await conn();
  await db.query(PLATFORM);
  const files = readdirSync(dir).filter((x) => x.endsWith(".sql")).sort();
  for (const f of files) { try { await db.query(readFileSync(path.join(dir, f), "utf8").replace(/^﻿/, "")); } catch (e) { console.log(`FAIL replay ${f}: ${e.message}`); throw e; } }
  console.log(`${files.length} migrations reexecutadas em PostgreSQL real — base ${dbName}`);
  const q = async (s, p, c = db) => (await c.query(s, p)).rows;
  const P1 = "00000000-0000-4000-8000-0000000000a1", P2 = "00000000-0000-4000-8000-0000000000b2";
  for (const [id, c] of [[P1, "P1"], [P2, "P2"]]) await db.query("insert into public.projects (id,name,code,client,location,start_date,baseline_end_date) values ($1,$2,$2,'C','L','2026-01-01','2028-01-01')", [id, c]);
  const mkDoc = async (proj, status, title) => {
    const d = (await q("insert into public.documents (project_id, kind, title) values ($1,'RELATORIO_SEMANAL',$2) returning id", [proj, title]))[0].id;
    return (await q("insert into public.document_versions (document_id, version_label, version_index, document_date, source_type, author, summary, processing_status, project_id, original_file_name) values ($1,'1',1,'2026-01-01','CONTRATO','sintético','s',$2,$3,$4) returning id", [d, status, proj, title + ".pdf"]))[0].id;
  };
  const ext = (v, status, startedAt) => q("insert into public.document_extractions (document_version_id, extractor, extractor_version, status, started_at) values ($1,'pdf','1',$2,$3)", [v, status, startedAt]);
  const st = async (id) => (await q("select processing_status s, processing_error e from public.document_versions where id=$1", [id]))[0];
  const marks = async (v) => (await q("select count(*)::int n from public.document_extractions where document_version_id=$1 and error_message like 'STALE_LOCK_RECOVERED%'", [v]))[0].n;
  const NOW = new Date("2026-12-14T12:00:00Z");
  const store = H.createSqlStore(db);
  const O = "00000000-0000-4000-8000-0000000000c3"; await db.query("insert into auth.users (id, email) values ($1,'u@sintetico.test')", [O]); await db.query("insert into public.profiles (id, name, email) values ($1,'u','u@sintetico.test') on conflict (id) do nothing", [O]);
  const cfg = (await q("insert into public.project_email_ingestion_configs (project_id, enabled, window_mode) values ($1,true,'FROM_NOW') returning id", [P1]))[0].id;
  const s1 = await mkDoc(P1, "PROCESSING", "p1-parado-1"); await ext(s1, "PROCESSING", "2026-12-14T09:00:00Z");
  const s2 = await mkDoc(P1, "PROCESSING", "p1-parado-2"); await ext(s2, "PROCESSING", "2026-12-14T08:00:00Z");
  const s3 = await mkDoc(P2, "PROCESSING", "p2-parado"); await ext(s3, "PROCESSING", "2026-12-14T07:00:00Z");
  const vivo = await mkDoc(P2, "PROCESSING", "p2-vivo"); await ext(vivo, "PROCESSING", "2026-12-14T11:50:00Z");
  const ok2 = await mkDoc(P2, "PROCESSED", "p2-ok");
  await db.query("insert into public.project_email_ingestion_sync_runs (config_id, project_id, status, started_at, started_by_user_id) values ($1,$2,'PREPARING','2026-08-23T17:45:02Z',$3)", [cfg, P1, O]);
  const checksum = async (c = db) => (await q("select md5(coalesce((select string_agg(t::text, '|' order by t::text) from public.document_versions t),'')||coalesce((select string_agg(t::text, '|' order by t::text) from public.document_extractions t),'')||coalesce((select string_agg(t::text, '|' order by t::text) from public.project_email_ingestion_sync_runs t),'')) h", [], c))[0].h;
  const before = await checksum();

  await check("simulação com 8 conexões concorrentes: ZERO alteração nas 3 tabelas (checksum idêntico) e a auditoria aponta os 3 parados + 1 PREPARING; o worker vivo e o PROCESSED não entram como ação", async () => {
    const cs = await Promise.all(Array.from({ length: 8 }, () => conn()));
    const out = await Promise.all(cs.map(async (c) => { const st = H.createSqlStore(c); return [(await H.recoverStaleProcessing(st, { now: NOW, apply: false })).audit, (await H.recoverAbandonedPreparing(st, { now: NOW, apply: false })).audit]; }));
    assert.equal(await checksum(), before, "a simulação gravou algo");
    for (const [a, b] of out) { assert.deepEqual(a.filter((x) => x.action === "REENFILEIRADO").map((x) => x.id).sort(), [s1, s2, s3].sort()); assert.equal(a.find((x) => x.id === vivo).action, "SKIP_ATIVO"); assert.equal(b.filter((x) => x.action === "MARCADA_ABANDONADA").length, 1); assert.ok(!a.some((x) => x.id === ok2)); }
    assert.equal(new Set(out.map((o) => JSON.stringify(o))).size, 1, "as 8 simulações deveriam concordar");
  });
  await check("idempotência: simulação repetida (3x) devolve a mesma auditoria e mantém o checksum", async () => {
    const r = []; for (let i = 0; i < 3; i++) r.push(JSON.stringify((await H.recoverStaleProcessing(store, { now: NOW, apply: false })).audit)); assert.equal(new Set(r).size, 1); assert.equal(await checksum(), before);
  });
  await check("lock de linha: com a versão travada por outra transação (FOR UPDATE), a simulação NÃO bloqueia (termina < 3 s) e nada muda", async () => {
    const holder = await conn(); await holder.query("begin"); await holder.query("select id from public.document_versions where id=$1 for update", [s1]);
    const t0 = Date.now(); const r = await H.recoverStaleProcessing(H.createSqlStore(await conn()), { now: NOW, apply: false }); const dt = Date.now() - t0;
    await holder.query("rollback"); assert.ok(dt < 3000, `simulação levou ${dt} ms`); assert.ok(r.audit.some((x) => x.id === s1)); assert.equal(await checksum(), before);
  });
  await check("isolamento: a simulação lê todos os projetos mas não altera nenhum; linhas do projeto P2 (parado, vivo, PROCESSED) permanecem exatamente como estavam", async () => {
    assert.deepEqual([await st(s3), await st(vivo), await st(ok2)].map((x) => x.s), ["PROCESSING", "PROCESSING", "PROCESSED"]); assert.equal(await checksum(), before);
  });
  await check("execução REAL autorizada continua possível (apply:true pela biblioteca): recupera os parados UMA vez, preserva vivo e PROCESSED, é idempotente", async () => {
    const cs = await Promise.all(Array.from({ length: 4 }, () => conn()));
    await Promise.all(cs.map((c) => H.recoverStaleProcessing(H.createSqlStore(c), { now: NOW })));
    assert.deepEqual([await st(s1), await st(s2), await st(s3), await st(vivo), await st(ok2)].map((x) => x.s), ["AWAITING_PROCESSING", "AWAITING_PROCESSING", "AWAITING_PROCESSING", "PROCESSING", "PROCESSED"]);
    assert.deepEqual([await marks(s1), await marks(s2), await marks(s3)], [1, 1, 1]);
    const a = await checksum(); await H.recoverStaleProcessing(store, { now: NOW }); assert.equal(await checksum(), a);
  });
} finally {
  for (const c of conns) await c.end().catch(() => {});
  await admin.query(`drop database if exists ${dbName} with (force)`).catch(() => {}); await admin.end().catch(() => {});
}
console.log(`\nRESULTADO: ${ok} passaram, ${fail} falharam (base ${dbName} apagada)`); process.exit(fail ? 1 : 0);
