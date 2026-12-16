// R25 REV.05 / A57 — Centro de Saúde: estados por componente a partir de fatos sintéticos. Sem indicador fictício; sem evidência => INDETERMINADO.
import { register } from "node:module";
import assert from "node:assert/strict";
register("./ts-module-resolver.mjs", import.meta.url);
const H = await import("../apps/web/lib/health/health-center");
let ok = 0, fail = 0; const check = async (n, f) => { try { await f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", e.message); fail++; } };
const NOW = "2026-12-14T12:00:00Z";
const hb = (job, o = {}) => ({ job, kind: "GITHUB_WORKFLOW", expected_interval_seconds: 900, max_run_seconds: 1200, last_dispatch_at: "2026-12-14T11:46:00Z", last_started_at: "2026-12-14T11:46:10Z", last_finished_at: "2026-12-14T11:48:00Z", last_conclusion: "success", last_success_at: "2026-12-14T11:48:00Z", last_failure_at: null, last_failure_code: null, ...o });
const inc = (job, reason, status = "OPEN") => ({ fingerprint: `scheduler:${job}:${reason}`, status, summary: `${job} ${reason}`, first_detected_at: "2026-11-27T21:10:00Z", last_detected_at: NOW });
const facts = (o = {}) => ({ now: NOW, heartbeats: [], incidents: [], lastEmailReceivedAt: "2026-12-07T13:36:28Z", attachmentsPending: 420, attachmentsFailed: 0, documentsAwaitingProcessing: 3, directoryApiEnabled: false, ...o });
const get = (r, id) => r.components.find((c) => c.id === id);

await check("job com sucesso dentro de 3 intervalos e sem incidente ⇒ OPERACIONAL", () => { assert.equal(get(H.buildHealthCenter(facts({ heartbeats: [hb("gmail-sync")] })), "gmail").state, "OPERACIONAL"); });
await check("sem heartbeat ou sem leitura de incidentes ⇒ INDETERMINADO (nunca OPERACIONAL)", () => {
  assert.equal(get(H.buildHealthCenter(facts()), "gmail").state, "INDETERMINADO"); assert.equal(get(H.buildHealthCenter(facts({ heartbeats: [hb("gmail-sync")], incidents: null })), "gmail").state, "INDETERMINADO");
  const r = H.buildHealthCenter(facts({ heartbeats: null, incidents: null })); assert.equal(get(r, "supabase").state, "INDETERMINADO");
});
await check("job pausado (incidente PAUSED) ⇒ BLOQUEADO aguardando decisão — não é falha nem operacional", () => {
  const r = H.buildHealthCenter(facts({ heartbeats: [hb("document-worker", { last_success_at: "2026-11-25T00:42:56Z" })], incidents: [inc("document-worker", "PAUSED")] }));
  const c = get(r, "document-worker"); assert.equal(c.state, "BLOQUEADO"); assert.match(c.nextAction, /autorização/); assert.equal(c.backlog, 420); assert.ok(c.evidence.some((e) => /PENDING: 420/.test(e)));
});
await check("falha aberta SEM sucesso posterior ⇒ DEGRADADO; sucesso posterior à falha ⇒ EM_RECUPERACAO", () => {
  const f1 = H.buildHealthCenter(facts({ heartbeats: [hb("diario", { last_failure_at: "2026-12-14T11:50:00Z", last_failure_code: "JOB_FAILURE", last_conclusion: "failure" })], incidents: [inc("diario", "JOB_FAILED")] }));
  assert.equal(get(f1, "diario").state, "DEGRADADO");
  const f2 = H.buildHealthCenter(facts({ heartbeats: [hb("diario", { last_failure_at: "2026-12-14T11:30:00Z" })], incidents: [inc("diario", "JOB_FAILED")] }));
  assert.equal(get(f2, "diario").state, "EM_RECUPERACAO"); assert.match(get(f2, "diario").recovery, /sucesso posterior/);
});
await check("execução em andamento com falha anterior ⇒ EM_RECUPERACAO (nova execução)", () => {
  const r = H.buildHealthCenter(facts({ heartbeats: [hb("replies", { last_started_at: "2026-12-14T11:55:00Z", last_finished_at: "2026-12-14T11:40:00Z", last_failure_at: "2026-12-14T11:45:00Z", last_success_at: "2026-12-14T11:30:00Z" })], incidents: [inc("replies", "DISPATCH_FAILED")] }));
  assert.equal(get(r, "replies").state, "EM_RECUPERACAO");
});
await check("sem sucesso em 3 intervalos e sem pausa ⇒ DEGRADADO; nunca teve sucesso ⇒ INDETERMINADO", () => {
  assert.equal(get(H.buildHealthCenter(facts({ heartbeats: [hb("gmail-sync", { last_success_at: "2026-12-14T08:00:00Z" })], incidents: [] })), "gmail").state, "DEGRADADO");
  assert.equal(get(H.buildHealthCenter(facts({ heartbeats: [hb("ssma-replies", { last_success_at: null, last_dispatch_at: null })], incidents: [] })), "ssma-replies").state, "INDETERMINADO");
});
await check("Gmail: transporte OPERACIONAL com último e-mail há 7 dias NÃO prova saúde do dado — evidência e próxima ação explicitam a ambiguidade", () => {
  const c = get(H.buildHealthCenter(facts({ heartbeats: [hb("gmail-sync")] })), "gmail");
  assert.equal(c.state, "OPERACIONAL"); assert.equal(c.lastDataAt, "2026-12-07T13:36:28Z"); assert.ok(c.delayMinutes > 6 * 1440); assert.match(c.nextAction, /rejeitadas_pelo_perimetro/); assert.ok(c.evidence.some((e) => /transporte ≠ dado/.test(e)));
});
await check("Directory API: desabilitada ⇒ BLOQUEADO (aguarda autorização), nunca OPERACIONAL", () => { const c = get(H.buildHealthCenter(facts()), "directory-api"); assert.equal(c.state, "BLOQUEADO"); assert.match(c.nextAction, /NÃO ativada/); });
await check("estado geral = pior estado; todos os componentes pedidos existem", () => {
  const r = H.buildHealthCenter(facts({ heartbeats: [hb("gmail-sync")], incidents: [] }));
  for (const id of ["gmail", "drive", "construmanager", "diario", "document-worker", "mpp-worker", "supabase", "vercel", "risk-alerts", "weekly", "ssma-notifications", "replies", "ssma-replies", "directory-api"]) assert.ok(get(r, id), id);
  assert.notEqual(r.overall, "OPERACIONAL");
});
await check("PRODUÇÃO 14/12 (fatos reais lidos): estado coerente — gmail/replies/diario/construmanager OPERACIONAIS; jobs pausados BLOQUEADOS; geral não é OPERACIONAL", () => {
  const prod = ["gmail-sync", "replies", "construmanager", "diario", "system-health"].map((j) => hb(j, j === "diario" ? { expected_interval_seconds: 86400, last_success_at: "2026-12-14T00:44:25Z" } : j === "construmanager" ? { expected_interval_seconds: 21600, last_success_at: "2026-12-14T11:18:18Z" } : {}));
  const paused = ["document-worker", "mpp-worker", "risk-alerts", "ssma-drive", "ssma-notifications", "ssma-replies", "weekly-all"];
  const r = H.buildHealthCenter(facts({ heartbeats: [...prod, ...paused.map((j) => hb(j, { last_success_at: "2026-11-25T00:00:00Z" }))], incidents: paused.map((j) => inc(j, "PAUSED")) }));
  for (const id of ["gmail", "replies", "construmanager", "diario", "vercel"]) assert.equal(get(r, id).state, "OPERACIONAL", id);
  for (const id of ["document-worker", "mpp-worker", "risk-alerts", "drive", "ssma-notifications", "ssma-replies", "weekly"]) assert.equal(get(r, id).state, "BLOQUEADO", id);
  assert.equal(r.overall, "BLOQUEADO");
});
console.log(`\nR25 REV.05 A57 centro de saúde: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
