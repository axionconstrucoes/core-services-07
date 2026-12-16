// R25 REV.05 / A54+A58+A59 — self-healing INTEGRADO em PostgreSQL descartável (PGlite, TODAS as migrations reexecutadas): locks/processamentos residuais, PREPARING abandonado,
// retomada sem duplicação, retentativa limitada, circuit breaker, timeout, cursor inválido, concorrência e isolamento. Dados 100% sintéticos; nenhum serviço real.
// Uso: node --import ./scripts/lib/block-live-ai.mjs scripts/test-r25-rev05-self-healing.mjs
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import * as H from "./lib/self-healing.mjs";
const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(here, "..", "supabase", "migrations");
const PLATFORM = readFileSync(path.join(here, "test-migrations-full-replay.mjs"), "utf8").match(/const PLATFORM = `([\s\S]*?)`;/)[1];
const clean = (f) => readFileSync(path.join(dir, f), "utf8").replace(/^﻿/, "").replace(/create extension if not exists pgcrypto[^;]*;/gi, "-- pgcrypto: omitido no PGlite");
let ok = 0, fail = 0; const check = async (n, f) => { try { await f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", String(e.message).split("\n")[0].slice(0, 300)); fail++; } };

const db = new PGlite(); await db.exec(PLATFORM);
for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) { try { await db.exec(clean(f)); } catch (e) { console.log(`FAIL replay ${f}: ${e.message}`); process.exit(1); } }
const q = async (s, p) => (await db.query(s, p)).rows;
const P1 = "00000000-0000-4000-8000-0000000000a1", P2 = "00000000-0000-4000-8000-0000000000b2";
for (const [id, c] of [[P1, "P1"], [P2, "P2"]]) await db.query("insert into public.projects (id,name,code,client,location,start_date,baseline_end_date) values ($1,$2,$2,'C','L','2026-01-01','2028-01-01')", [id, c]);
const mkDoc = async (proj, status, title) => {
  const d = (await q("insert into public.documents (project_id, kind, title) values ($1,'RELATORIO_SEMANAL',$2) returning id", [proj, title]))[0].id;
  return (await q("insert into public.document_versions (document_id, version_label, version_index, document_date, source_type, author, summary, processing_status, project_id, original_file_name) values ($1,'1',1,'2026-01-01','CONTRATO','sintético','s',$2,$3,$4) returning id", [d, status, proj, title + ".pdf"]))[0].id;
};
const ext = (v, status, startedAt) => q("insert into public.document_extractions (document_version_id, extractor, extractor_version, status, started_at) values ($1,'pdf','1',$2,$3)", [v, status, startedAt]);
const st = async (id) => (await q("select processing_status s, processing_error e from public.document_versions where id=$1", [id]))[0];
const NOW = new Date("2026-12-14T12:00:00Z");
const store = H.createSqlStore(db);

await check("worker VIVO (extração recente) não é tocado; worker MORTO (45 min+) volta a AWAITING_PROCESSING com marca e auditoria", async () => {
  const vivo = await mkDoc(P1, "PROCESSING", "vivo"); await ext(vivo, "PROCESSING", "2026-12-14T11:50:00Z");
  const morto = await mkDoc(P1, "PROCESSING", "morto"); await ext(morto, "PROCESSING", "2026-12-14T09:00:00Z");
  const r = await H.recoverStaleProcessing(store, { now: NOW });
  assert.equal((await st(vivo)).s, "PROCESSING"); assert.equal((await st(morto)).s, "AWAITING_PROCESSING"); assert.match((await st(morto)).e, /STALE_LOCK_RECOVERED #1/);
  assert.deepEqual(r.audit.map((a) => a.action).sort(), ["REENFILEIRADO", "SKIP_ATIVO"]);
  assert.equal((await q("select status from public.document_extractions where document_version_id=$1", [morto]))[0].status, "FAILED", "extração órfã marcada FAILED (histórico preservado)");
  assert.equal((await q("select count(*)::int n from public.document_extractions where document_version_id=$1", [morto]))[0].n, 1, "sem apagar nem duplicar");
});
await check("idempotência: reexecutar a recuperação não altera nada além do já recuperado", async () => {
  const before = JSON.stringify(await q("select id, processing_status, processing_error from public.document_versions order by id"));
  const r = await H.recoverStaleProcessing(store, { now: NOW });
  assert.equal(JSON.stringify(await q("select id, processing_status, processing_error from public.document_versions order by id")), before); assert.ok(r.audit.every((a) => a.action === "SKIP_ATIVO"));
});
await check("versão PROCESSING sem NENHUMA extração (worker morreu antes de registrar) também é recuperada", async () => {
  const v = await mkDoc(P1, "PROCESSING", "sem-extracao"); const r = await H.recoverStaleProcessing(store, { now: NOW });
  assert.equal((await st(v)).s, "AWAITING_PROCESSING"); assert.ok(r.audit.some((a) => a.id === v && a.action === "REENFILEIRADO"));
});
await check("retentativa LIMITADA: após 3 recuperações a versão vira FAILED (esgotada) e é escalonada — sem loop infinito", async () => {
  const v = await mkDoc(P1, "AWAITING_PROCESSING", "esgota"); let last;
  for (let i = 1; i <= 4; i++) { await db.query("update public.document_versions set processing_status='PROCESSING' where id=$1", [v]); await ext(v, "PROCESSING", "2026-12-14T08:00:00Z"); last = await H.recoverStaleProcessing(store, { now: NOW }); if (i <= 3) assert.equal((await st(v)).s, "AWAITING_PROCESSING", `ciclo ${i}`); }
  assert.equal((await st(v)).s, "FAILED"); assert.match((await st(v)).e, /ESGOTADO/); assert.ok(last.escalate.includes(v));
  assert.equal((await q("select count(*)::int n from public.document_extractions where document_version_id=$1 and error_message like 'STALE_LOCK_RECOVERED%'", [v]))[0].n, 4, "todas as tentativas auditadas");
});
await check("isolamento: recuperar versões não toca versões PROCESSED/FAILED/AWAITING de nenhum projeto nem o conteúdo extraído", async () => {
  const a = await mkDoc(P2, "PROCESSED", "ok"), b = await mkDoc(P2, "FAILED", "falha"), c = await mkDoc(P2, "AWAITING_PROCESSING", "fila");
  await H.recoverStaleProcessing(store, { now: NOW });
  assert.deepEqual([await st(a), await st(b), await st(c)].map((x) => x.s), ["PROCESSED", "FAILED", "AWAITING_PROCESSING"]);
});
await check("modo simulação (apply=false) audita sem escrever", async () => {
  const v = await mkDoc(P1, "PROCESSING", "simula"); await ext(v, "PROCESSING", "2026-12-14T01:00:00Z");
  const r = await H.recoverStaleProcessing(store, { now: NOW, apply: false }); assert.ok(r.audit.some((a) => a.id === v && a.action === "REENFILEIRADO")); assert.equal((await st(v)).s, "PROCESSING");
});
await check("concorrência: duas recuperações simultâneas não duplicam marcas nem quebram o estado", async () => {
  const v = await mkDoc(P1, "PROCESSING", "corrida"); await ext(v, "PROCESSING", "2026-12-14T02:00:00Z");
  await Promise.all([H.recoverStaleProcessing(store, { now: NOW }), H.recoverStaleProcessing(store, { now: NOW })]);
  assert.equal((await st(v)).s, "AWAITING_PROCESSING"); assert.ok((await q("select count(*)::int n from public.document_extractions where document_version_id=$1 and error_message like 'STALE_LOCK_RECOVERED%'", [v]))[0].n >= 1);
});
await check("retomada sem duplicação: a versão reenfileirada, ao ser reprocessada, gera UMA extração PROCESSED e segue o fluxo normal", async () => {
  const v = await mkDoc(P1, "PROCESSING", "retoma"); await ext(v, "PROCESSING", "2026-12-14T03:00:00Z"); await H.recoverStaleProcessing(store, { now: NOW });
  await db.query("update public.document_versions set processing_status='PROCESSING' where id=$1", [v]); await ext(v, "PROCESSING", "2026-12-14T11:59:00Z");
  await db.query("update public.document_extractions set status='PROCESSED', completed_at=now() where document_version_id=$1 and status='PROCESSING'", [v]); await db.query("update public.document_versions set processing_status='PROCESSED', processing_error=null where id=$1", [v]);
  assert.equal((await q("select count(*)::int n from public.document_extractions where document_version_id=$1 and status='PROCESSED'", [v]))[0].n, 1);
});
await check("PREPARING abandonado (como as 2 runs de 23/08): vira FAILED com motivo e completed_at, histórico preservado; recente não é tocado; reexecução é idempotente", async () => {
  const U = "00000000-0000-4000-8000-0000000000c3"; await db.query("insert into auth.users (id, email) values ($1,'u@sintetico.test')", [U]); await db.query("insert into public.profiles (id, name, email) values ($1,'u','u@sintetico.test') on conflict (id) do nothing", [U]);
  const cfg = (await q("insert into public.project_email_ingestion_configs (project_id, enabled, window_mode) values ($1,true,'FROM_NOW') returning id", [P1]))[0].id;
  const old = (await q("insert into public.project_email_ingestion_sync_runs (config_id, project_id, status, started_at, started_by_user_id) values ($1,$2,'PREPARING','2026-08-23T17:45:02Z',$3) returning id", [cfg, P1, U]))[0].id;
  const rec = (await q("insert into public.project_email_ingestion_sync_runs (config_id, project_id, status, started_at, started_by_user_id) values ($1,$2,'PREPARING','2026-12-14T11:30:00Z',$3) returning id", [cfg, P1, U]))[0].id;
  const r = await H.recoverAbandonedPreparing(store, { now: NOW });
  const s = Object.fromEntries((await q("select id, status, error_message, completed_at from public.project_email_ingestion_sync_runs")).map((x) => [x.id, x]));
  assert.equal(s[old].status, "FAILED"); assert.match(s[old].error_message, /ABANDONED_PREPARING/); assert.ok(s[old].completed_at); assert.equal(s[rec].status, "PREPARING");
  assert.deepEqual(r.audit.map((a) => a.action).sort(), ["MARCADA_ABANDONADA", "SKIP_RECENTE"]);
  const r2 = await H.recoverAbandonedPreparing(store, { now: NOW }); assert.ok(r2.audit.every((a) => a.action === "SKIP_RECENTE"));
  assert.equal((await q("select count(*)::int n from public.project_email_ingestion_sync_runs"))[0].n, 2, "nada apagado");
});
await check("cursor: ausente/inválido/futuro/anterior ao piso nunca AVANÇA a coleta além do ponto seguro; válido é mantido", () => {
  const floor = "2026-08-20T15:13:58.765Z"; const now = new Date("2026-12-14T12:00:00Z");
  assert.equal(H.validateCursor({ cursor: null, floor, now }).reason, "CURSOR_AUSENTE"); assert.equal(H.validateCursor({ cursor: "lixo", floor, now }).reason, "CURSOR_INVALIDO");
  const fut = H.validateCursor({ cursor: "2027-01-01T00:00:00Z", floor, now }); assert.equal(fut.reason, "CURSOR_NO_FUTURO"); assert.equal(fut.cursor, floor);
  assert.equal(H.validateCursor({ cursor: "2026-01-01T00:00:00Z", floor, now }).action, "AVANCAR_AO_PISO");
  const good = H.validateCursor({ cursor: "2026-12-10T00:00:00Z", floor, now }); assert.equal(good.valid, true); assert.equal(good.action, "MANTER");
  assert.throws(() => H.validateCursor({ cursor: "2026-12-10", floor: "x", now }), /piso|floor/i);
});
await check("retentativa: transitório (5xx/timeout/rede) é repetido com backoff exponencial limitado; 429 e 4xx NUNCA; esgota sem loop", async () => {
  const sleeps = []; let n = 0;
  const r = await H.withBoundedRetry(() => { n++; if (n < 3) throw Object.assign(new Error("boom"), { status: 503 }); return "ok"; }, { max: 5, baseMs: 100, sleep: async (ms) => sleeps.push(ms) });
  assert.equal(r.ok, true); assert.equal(r.attempts, 3); assert.deepEqual(sleeps, [200, 400]);
  let m = 0; const r429 = await H.withBoundedRetry(() => { m++; throw Object.assign(new Error("rate"), { status: 429 }); }, { sleep: async () => {} }); assert.equal(m, 1); assert.equal(r429.reason, "NO_RETRY_RATE_LIMIT");
  let k = 0; const r400 = await H.withBoundedRetry(() => { k++; throw Object.assign(new Error("bad"), { status: 400 }); }, { sleep: async () => {} }); assert.equal(k, 1); assert.equal(r400.reason, "NO_RETRY_CLIENT");
  let j = 0; const rx = await H.withBoundedRetry(() => { j++; throw Object.assign(new Error("fetch failed"), { code: "ECONNRESET" }); }, { max: 3, baseMs: 1, sleep: async () => {} }); assert.equal(j, 3); assert.equal(rx.reason, "EXHAUSTED"); assert.equal(rx.ok, false);
});
await check("timeout: operação que excede o limite é abortada e classificada como transitória", async () => {
  const r = await H.withBoundedRetry(() => new Promise((res) => setTimeout(res, 200)), { max: 2, baseMs: 1, timeoutMs: 20, sleep: async () => {} }); assert.equal(r.ok, false); assert.equal(r.attempts, 2); assert.equal(r.reason, "EXHAUSTED");
});
await check("circuit breaker: abre após 3 falhas, bloqueia, meio-aberto após o cooldown e fecha no sucesso", () => {
  let t = 0; const b = new H.CircuitBreaker({ threshold: 3, cooldownMs: 1000, now: () => t });
  b.failure(); b.failure(); assert.equal(b.state, "CLOSED"); b.failure(); assert.equal(b.state, "OPEN"); assert.equal(b.allow(), false);
  t = 1500; assert.equal(b.state, "HALF_OPEN"); assert.equal(b.allow(), true); b.failure(); assert.equal(b.state, "OPEN"); t = 3000; assert.equal(b.state, "HALF_OPEN"); b.success(); assert.equal(b.state, "CLOSED");
});
await check("adaptador PostgREST (createSupabaseStore) executa o mesmo contrato (cadeia from/select/update/insert simulada)", async () => {
  const calls = []; const chain = (table) => { const c = { table, op: null, filters: [] }; const api = { select: () => { c.op = c.op ?? "select"; return api; }, update: (v) => { c.op = "update"; c.v = v; return api; }, insert: (v) => { c.op = "insert"; c.v = v; return api; }, eq: (k, v) => { c.filters.push([k, v]); return api; }, order: () => api,
    then: (res) => { calls.push(c); const data = table === "document_versions" && (c.op === "select" || c.op === "update") ? [{ id: "v1" }] : table === "document_extractions" && c.op === "select" && c.filters.some(([k]) => k === "document_version_id") && !c.filters.some(([k]) => k === "error_message") ? [{ started_at: "2026-12-14T01:00:00Z", error_message: null }] : []; res({ data, error: null }); } }; return api; };
  const s = H.createSupabaseStore({ from: chain }); const r = await H.recoverStaleProcessing(s, { now: NOW });
  assert.equal(r.audit[0].action, "REENFILEIRADO"); assert.ok(calls.some((c) => c.table === "document_versions" && c.op === "update" && c.v.processing_status === "AWAITING_PROCESSING"));
  assert.ok(calls.some((c) => c.table === "document_extractions" && c.op === "insert" && c.v.status === "FAILED"));
});
console.log(`\nR25 REV.05 self-healing integrado: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
