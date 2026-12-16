// A75 (R25 REV.06) — self-healing em PostgreSQL 17 REAL descartável (não PGlite): concorrência com conexões independentes, locks de linha,
// transação interrompida, PREPARING, idempotência e isolamento entre projetos. Dados 100% sintéticos. NÃO roda no CI.
// Uso: ACC_REALPG_URL=... ACC_REALPG_PKG_DIR=... node scripts/test-r25-rev06-self-healing-realpg.mjs   (sem URL é PULADO)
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
const dbName = `acc_a75_${Date.now().toString(36)}`;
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

  await check("worker VIVO não é tocado; worker MORTO volta a AWAITING_PROCESSING com marca, extração órfã FAILED e histórico preservado", async () => {
    const vivo = await mkDoc(P1, "PROCESSING", "vivo"); await ext(vivo, "PROCESSING", "2026-12-14T11:50:00Z");
    const morto = await mkDoc(P1, "PROCESSING", "morto"); await ext(morto, "PROCESSING", "2026-12-14T09:00:00Z");
    await H.recoverStaleProcessing(store, { now: NOW });
    assert.equal((await st(vivo)).s, "PROCESSING"); assert.equal((await st(morto)).s, "AWAITING_PROCESSING"); assert.match((await st(morto)).e, /STALE_LOCK_RECOVERED #1/);
    assert.equal((await q("select count(*)::int n from public.document_extractions where document_version_id=$1", [morto]))[0].n, 1);
  });
  await check("idempotência: reexecutar não altera nada", async () => {
    const snap = async () => JSON.stringify(await q("select id, processing_status, processing_error from public.document_versions order by id"));
    const a = await snap(); await H.recoverStaleProcessing(store, { now: NOW }); assert.equal(await snap(), a);
  });
  await check("retentativa limitada: 3 recuperações e depois FAILED/ESGOTADO + escalonamento", async () => {
    const v = await mkDoc(P1, "AWAITING_PROCESSING", "esgota"); let last;
    for (let i = 1; i <= 4; i++) { await db.query("update public.document_versions set processing_status='PROCESSING' where id=$1", [v]); await ext(v, "PROCESSING", "2026-12-14T08:00:00Z"); last = await H.recoverStaleProcessing(store, { now: NOW }); }
    assert.equal((await st(v)).s, "FAILED"); assert.match((await st(v)).e, /ESGOTADO/); assert.ok(last.escalate.includes(v));
  });
  await check("CONCORRÊNCIA REAL: 8 recuperadores simultâneos (conexões independentes) geram EXATAMENTE 1 marca e estado final consistente", async () => {
    const v = await mkDoc(P1, "PROCESSING", "corrida"); await ext(v, "PROCESSING", "2026-12-14T02:00:00Z");
    const cs = await Promise.all(Array.from({ length: 8 }, () => conn()));
    await Promise.all(cs.map((c) => H.recoverStaleProcessing(H.createSqlStore(c), { now: NOW })));
    assert.equal((await st(v)).s, "AWAITING_PROCESSING"); assert.equal(await marks(v), 1, `marcas duplicadas: ${await marks(v)}`);
  });
  await check("CONCORRÊNCIA REAL (sem extração prévia): 8 recuperadores → 1 marca", async () => {
    const v = await mkDoc(P1, "PROCESSING", "corrida-sem-ext");
    const cs = await Promise.all(Array.from({ length: 8 }, () => conn()));
    await Promise.all(cs.map((c) => H.recoverStaleProcessing(H.createSqlStore(c), { now: NOW })));
    assert.equal((await st(v)).s, "AWAITING_PROCESSING"); assert.equal(await marks(v), 1, `marcas: ${await marks(v)}`);
  });
  await check("LOCK: worker vivo segura a linha (SELECT … FOR UPDATE em transação aberta); o recuperador aguarda, não dá deadlock e, após COMMIT do worker (PROCESSED), NÃO reenfileira", async () => {
    const v = await mkDoc(P1, "PROCESSING", "lock"); await ext(v, "PROCESSING", "2026-12-14T01:00:00Z");
    const w = await conn(); await w.query("begin"); await w.query("select 1 from public.document_versions where id=$1 for update", [v]);
    const rec = H.recoverStaleProcessing(H.createSqlStore(await conn()), { now: NOW });
    const raced = await Promise.race([rec.then(() => "done"), new Promise((r) => setTimeout(() => r("waiting"), 600))]);
    assert.equal(raced, "waiting", "o recuperador deveria aguardar o lock do worker");
    await w.query("update public.document_versions set processing_status='PROCESSED', processing_error=null where id=$1", [v]); await w.query("commit");
    await rec;
    assert.equal((await st(v)).s, "PROCESSED", "não pode sobrescrever o resultado do worker"); assert.equal(await marks(v), 0, "sem marca indevida");
  });
  await check("TRANSAÇÃO INTERROMPIDA: worker que cai (ROLLBACK/queda de conexão) não deixa lock; recuperador reenfileira normalmente", async () => {
    const v = await mkDoc(P1, "PROCESSING", "tx-caiu"); await ext(v, "PROCESSING", "2026-12-14T01:00:00Z");
    const w = await conn(); await w.query("begin"); await w.query("update public.document_versions set processing_error='parcial' where id=$1", [v]);
    await w.end(); // queda abrupta: o servidor faz rollback
    await new Promise((r) => setTimeout(r, 300));
    await H.recoverStaleProcessing(store, { now: NOW });
    assert.equal((await st(v)).s, "AWAITING_PROCESSING"); assert.match((await st(v)).e, /STALE_LOCK_RECOVERED/); assert.equal(await marks(v), 1);
  });
  await check("falha NO MEIO da recuperação (erro injetado após marcar) não deixa estado meio-aplicado que quebre a próxima rodada", async () => {
    const v = await mkDoc(P1, "PROCESSING", "meio"); await ext(v, "PROCESSING", "2026-12-14T01:00:00Z");
    const s2 = H.createSqlStore(db); const orig = s2.recoverVersion;
    s2.recoverVersion = async (...a) => { await orig(...a); throw new Error("queda simulada"); };
    await assert.rejects(H.recoverStaleProcessing(s2, { now: NOW }), /queda simulada/);
    await H.recoverStaleProcessing(store, { now: NOW });
    assert.ok(["AWAITING_PROCESSING"].includes((await st(v)).s)); assert.equal(await marks(v), 1);
  });
  await check("isolamento entre projetos: versões PROCESSED/FAILED/AWAITING de P2 intactas após recuperar P1", async () => {
    const a = await mkDoc(P2, "PROCESSED", "ok"), b = await mkDoc(P2, "FAILED", "falha"), c = await mkDoc(P2, "AWAITING_PROCESSING", "fila");
    await H.recoverStaleProcessing(store, { now: NOW });
    assert.deepEqual([await st(a), await st(b), await st(c)].map((x) => x.s), ["PROCESSED", "FAILED", "AWAITING_PROCESSING"]);
  });
  await check("PREPARING abandonado: FAILED com motivo; recente intocado; reexecução idempotente; 8 recuperadores concorrentes não quebram; nada apagado", async () => {
    const U = "00000000-0000-4000-8000-0000000000c3"; await db.query("insert into auth.users (id, email) values ($1,'u@sintetico.test')", [U]); await db.query("insert into public.profiles (id, name, email) values ($1,'u','u@sintetico.test') on conflict (id) do nothing", [U]);
    const cfg = (await q("insert into public.project_email_ingestion_configs (project_id, enabled, window_mode) values ($1,true,'FROM_NOW') returning id", [P1]))[0].id;
    const old = (await q("insert into public.project_email_ingestion_sync_runs (config_id, project_id, status, started_at, started_by_user_id) values ($1,$2,'PREPARING','2026-08-23T17:45:02Z',$3) returning id", [cfg, P1, U]))[0].id;
    const rec = (await q("insert into public.project_email_ingestion_sync_runs (config_id, project_id, status, started_at, started_by_user_id) values ($1,$2,'PREPARING','2026-12-14T11:30:00Z',$3) returning id", [cfg, P1, U]))[0].id;
    const cs = await Promise.all(Array.from({ length: 8 }, () => conn()));
    await Promise.all(cs.map((c) => H.recoverAbandonedPreparing(H.createSqlStore(c), { now: NOW })));
    const s = Object.fromEntries((await q("select id, status, error_message, completed_at from public.project_email_ingestion_sync_runs")).map((x) => [x.id, x]));
    assert.equal(s[old].status, "FAILED"); assert.match(s[old].error_message, /ABANDONED_PREPARING/); assert.ok(s[old].completed_at); assert.equal(s[rec].status, "PREPARING");
    assert.equal((await q("select count(*)::int n from public.project_email_ingestion_sync_runs"))[0].n, 2);
  });
} finally {
  for (const c of conns) await c.end().catch(() => {});
  await admin.query(`drop database if exists ${dbName} with (force)`).catch(() => {}); await admin.end().catch(() => {});
}
console.log(`\nRESULTADO: ${ok} passaram, ${fail} falharam (base ${dbName} apagada)`); process.exit(fail ? 1 : 0);
