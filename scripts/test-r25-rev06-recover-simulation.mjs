// CORE FREEZE (R25 REV.06) — recuperação de processamento residual: SIMULAÇÃO somente leitura por padrão; --apply impossível de ativar por acidente.
// Cobre: modo padrão, recusas, exit codes do CLI (sem rede), workflows sem --apply, cliente supabase somente leitura, idempotência, ausência de escrita/reenvio.
// Concorrência/locks/PREPARING/isolamento em PostgreSQL real: ver test-r25-rev06-recover-simulation-realpg.mjs e test-r25-rev06-self-healing-realpg.mjs.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import * as H from "./lib/self-healing.mjs";
const here = path.dirname(fileURLToPath(import.meta.url)); const repo = path.join(here, "..");
let ok = 0, fail = 0; const check = async (n, f) => { try { await f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", String(e.message).split("\n")[0].slice(0, 300)); fail++; } };
const OK_ENV = { [H.APPLY_AUTH_ENV]: H.APPLY_AUTH_VALUE };

await check("modo padrão (sem --apply) = SIMULAÇÃO, mesmo com a variável de autorização presente", () => {
  assert.equal(H.resolveRecoveryMode({ argv: [], env: {} }).apply, false);
  assert.equal(H.resolveRecoveryMode({ argv: ["--preparing"], env: OK_ENV }).apply, false);
});
await check("--apply sem autorização, com valor errado, vazio ou em evento automático (schedule/push/pull_request/workflow_run) é RECUSADO (nunca degrada para gravar)", () => {
  for (const env of [{}, { [H.APPLY_AUTH_ENV]: "" }, { [H.APPLY_AUTH_ENV]: "true" }, { [H.APPLY_AUTH_ENV]: "1" }, { [H.APPLY_AUTH_ENV]: H.APPLY_AUTH_VALUE.toLowerCase() }, ...["schedule", "push", "pull_request", "workflow_run", "repository_dispatch"].map((e) => ({ ...OK_ENV, GITHUB_EVENT_NAME: e }))])
    assert.throws(() => H.resolveRecoveryMode({ argv: ["--apply"], env }), (e) => e.code === "APPLY_NAO_AUTORIZADO");
});
await check("--apply só é aceito com a frase exata E manualmente (sem GITHUB_EVENT_NAME, ou workflow_dispatch)", () => {
  assert.equal(H.resolveRecoveryMode({ argv: ["--apply"], env: OK_ENV }).apply, true);
  assert.equal(H.resolveRecoveryMode({ argv: ["--apply"], env: { ...OK_ENV, GITHUB_EVENT_NAME: "workflow_dispatch" } }).apply, true);
});
await check("CLI: --apply sem autorização termina com código 4 ANTES de ler credenciais ou abrir rede; sem --apply chega à checagem de credenciais (código 2) = caminho de simulação", () => {
  const run = (args, env) => spawnSync(process.execPath, ["--no-warnings", path.join(here, "recover-stale-processing.mjs"), ...args], { env: { PATH: process.env.PATH, ...env }, encoding: "utf8", timeout: 20000 });
  const a = run(["--apply"], { NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:9", SUPABASE_SECRET_KEY: "chave-ficticia" }); assert.equal(a.status, 4, a.stderr); assert.match(a.stderr, /APPLY_NAO_AUTORIZADO/);
  const b = run(["--apply"], { ...OK_ENV, GITHUB_EVENT_NAME: "schedule", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:9", SUPABASE_SECRET_KEY: "chave-ficticia" }); assert.equal(b.status, 4);
  const c = run([], {}); assert.equal(c.status, 2); assert.match(c.stderr, /Credenciais/);
});
await check("workflows: nenhum executa recover-stale-processing com --apply; nenhum define a variável de autorização; o passo do worker é de SIMULAÇÃO", () => {
  const dir = path.join(repo, ".github", "workflows"); let found = 0;
  for (const f of readdirSync(dir).filter((x) => /\.ya?ml$/.test(x))) {
    const t = readFileSync(path.join(dir, f), "utf8");
    assert.ok(!t.includes(H.APPLY_AUTH_ENV) && !t.includes(H.APPLY_AUTH_VALUE), `${f} não pode conter a autorização de apply`);
    for (const line of t.split(/\r?\n/)) if (line.includes("recover-stale-processing")) { found++; assert.ok(!/--apply/.test(line), `${f}: ${line.trim()}`); }
  }
  assert.ok(found >= 1, "o passo de simulação deveria existir no workflow do worker");
  assert.match(readFileSync(path.join(dir, "document-processing-worker.yml"), "utf8"), /Simular recuperação de processamentos residuais \(somente leitura\)/);
});

// ---- mock PostgREST: registra TODA operação; versão PROCESSING parada + PREPARING abandonado
const mkClient = () => { const calls = []; const from = (table) => { const c = { table, op: "select" }; const api = new Proxy({}, { get(_, p) {
  if (p === "then") return (res) => { calls.push(c); const data = table === "document_versions" ? [{ id: "v1" }, { id: "v2" }] : table === "document_extractions" ? [{ started_at: "2026-12-14T09:00:00Z", error_message: null }] : table === "project_email_ingestion_sync_runs" ? [{ id: "r1", started_at: "2026-08-23T17:45:02Z" }] : []; return Promise.resolve({ data, error: null }).then(res); };
  if (["insert", "update", "upsert", "delete"].includes(p)) return () => { c.op = p; return api; };
  return () => api; } }); return api; }; return { calls, from, rpc: () => { calls.push({ op: "rpc" }); return Promise.resolve({ data: null, error: null }); } }; };
const NOW = new Date("2026-12-14T12:00:00Z");
await check("simulação com cliente somente leitura: relata o que seria feito, ZERO escritas, mesmo resultado em 3 execuções (idempotente)", async () => {
  const cl = mkClient(); const store = H.createSupabaseStore(H.readOnlySupabase(cl));
  const runs = []; for (let i = 0; i < 3; i++) runs.push(JSON.stringify([(await H.recoverStaleProcessing(store, { now: NOW, apply: false })).audit, (await H.recoverAbandonedPreparing(store, { now: NOW, apply: false })).audit]));
  assert.equal(new Set(runs).size, 1); assert.match(runs[0], /REENFILEIRADO/); assert.match(runs[0], /MARCADA_ABANDONADA/);
  assert.equal(cl.calls.filter((c) => c.op !== "select").length, 0, "nenhuma escrita/rpc");
});
await check("readOnlySupabase BLOQUEIA insert/update/upsert/delete/rpc mesmo que o código tente (defesa em profundidade)", async () => {
  const cl = H.readOnlySupabase(mkClient());
  for (const op of ["insert", "update", "upsert", "delete"]) assert.throws(() => cl.from("document_versions")[op]({}), (e) => e.code === "SIMULACAO_SOMENTE_LEITURA");
  assert.throws(() => cl.rpc("qualquer"), (e) => e.code === "SIMULACAO_SOMENTE_LEITURA");
  const store = H.createSupabaseStore(cl); await assert.rejects(store.recoverVersion("v1", { exhausted: false, now: NOW.toISOString(), message: "x" }), /SIMULACAO_SOMENTE_LEITURA/);
  await assert.rejects(store.abandonRun("r1", { now: NOW.toISOString(), message: "x" }), /SIMULACAO_SOMENTE_LEITURA/);
});
await check("apply:false nunca chama recoverVersion/abandonRun (spy no store)", async () => {
  const spy = { writes: 0, async listProcessingVersions() { return [{ id: "v1", lastActivityAt: "2026-12-14T09:00:00Z", recoveries: 0 }]; }, async recoverVersion() { spy.writes++; }, async listPreparingRuns() { return [{ id: "r1", startedAt: "2026-08-23T17:45:02Z" }]; }, async abandonRun() { spy.writes++; } };
  await H.recoverStaleProcessing(spy, { now: NOW, apply: false }); await H.recoverAbandonedPreparing(spy, { now: NOW, apply: false }); assert.equal(spy.writes, 0);
});
await check("sem reenvio: o código de recuperação não referencia outbox, envio de e-mail nem estado UNCERTAIN/SENT (UNCERTAIN permanece para a reconciliação humana)", () => {
  const src = readFileSync(path.join(here, "lib", "self-healing.mjs"), "utf8"); const start = src.indexOf("export async function recoverStaleProcessing"); const end = src.indexOf("export function createSqlStore");
  const body = src.slice(start, end) + src.slice(src.indexOf("export function createSupabaseStore"), src.indexOf("// ---------------------------------------------------------------- R25 REV.06"));
  assert.ok(!/outbox|sendMail|sendEmail|nodemailer|gmail|UNCERTAIN|\bSENT\b|risk_alert/i.test(body), "recuperação não pode tocar envio/outbox");
});
console.log(`\nSimulação da recuperação (CORE FREEZE): ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
