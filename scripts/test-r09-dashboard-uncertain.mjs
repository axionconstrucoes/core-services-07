// R09 — Dashboard: pendências de reconciliação × casos já reconciliados (histórico preservado). Puro/sem rede.
// Uso: node --import ./scripts/lib/block-live-ai.mjs scripts/test-r09-dashboard-uncertain.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";

register("./ts-module-resolver.mjs", import.meta.url);
register("data:text/javascript," + encodeURIComponent('export async function resolve(s,c,n){ if(s==="server-only") return {url:"data:text/javascript,export{}",shortCircuit:true}; return n(s,c); }'));
const EP = await import("../apps/web/lib/dashboard/email-pipeline-stages");
const { getDashboardOperationalFacts } = await import("../apps/web/lib/dashboard/get-dashboard-operational-facts");

let passed = 0, failed = 0;
async function check(id, fn) { try { await fn(); console.log(`OK   ${id}`); passed += 1; } catch (e) { console.log(`FAIL ${id}\n     ${e.message}`); failed += 1; } }
const base = { serviceStatus: "CONECTADO", ingestionEnabled: true, lastSuccessfulSyncAt: "2026-12-10T10:00:00Z", enabledMailboxes: 2, individualCollectionsEnabled: 1, individualCollectionsTotal: 2, persistedEmails: 10, latestEmailAt: "2026-12-10T10:00:00Z", emailReplyOrigins: 0 };
const sending = (f) => EP.resolveEmailPipelineStages({ ...base, ...f }).stages.find((s) => s.key === "SENDING");
const OB = { sent: 7, suppressed: 28, pending: 0, failed: 2, skipped: 1 };

await check("R09D-1 sem informação de reconciliação o texto e o estado do R06 não mudam (compatibilidade)", () => {
  const s = sending({ outbox: { ...OB, failed: 1 }, uncertainOutbox: 1 });
  assert.equal(s.state, "ATENCAO");
  assert.match(s.detail, /1 com resultado incerto — verificar Enviados antes de reenviar/);
});
await check("R09D-2 distingue pendente de reconciliada: 2 incertas, 1 confirmada => 1 pendente + 1 já reconciliada, estado segue ATENCAO", () => {
  const s = sending({ outbox: OB, uncertainOutbox: 2, uncertainReconciled: { confirmedSent: 1, notSentProven: 0, indeterminate: 0 } });
  assert.match(s.detail, /1 com resultado incerto pendente de reconciliação — verificar Enviados antes de reenviar/);
  assert.match(s.detail, /1 já reconciliada\(s\): 1 envio confirmado/);
  assert.equal(s.state, "ATENCAO");
});
await check("R09D-3 todas as incertas com envio CONFIRMADO deixam de ser pendência (OK), mas o histórico continua visível (falha preservada)", () => {
  const s = sending({ outbox: { ...OB, failed: 1 }, uncertainOutbox: 1, uncertainReconciled: { confirmedSent: 1, notSentProven: 0, indeterminate: 0 } });
  assert.equal(s.state, "OK");
  assert.match(s.detail, /1 com falha/);
  assert.match(s.detail, /1 já reconciliada\(s\): 1 envio confirmado/);
  assert.doesNotMatch(s.detail, /pendente de reconciliação/);
});
await check("R09D-4 'não enviado comprovado' e 'indeterminada' NUNCA saem de ATENCAO (aguardam nova autorização / seguem bloqueadas)", () => {
  const a = sending({ outbox: { ...OB, failed: 1 }, uncertainOutbox: 1, uncertainReconciled: { confirmedSent: 0, notSentProven: 1, indeterminate: 0 } });
  assert.equal(a.state, "ATENCAO"); assert.match(a.detail, /não enviado comprovado \(aguarda nova autorização\)/);
  const b = sending({ outbox: { ...OB, failed: 1 }, uncertainOutbox: 1, uncertainReconciled: { confirmedSent: 0, notSentProven: 0, indeterminate: 1 } });
  assert.equal(b.state, "ATENCAO"); assert.match(b.detail, /indeterminada\(s\), seguem bloqueadas/);
});
await check("R09D-5 falha NÃO incerta continua em ATENCAO mesmo havendo reconciliações confirmadas", () => {
  const s = sending({ outbox: { ...OB, failed: 2 }, uncertainOutbox: 1, uncertainReconciled: { confirmedSent: 1, notSentProven: 0, indeterminate: 0 } });
  assert.equal(s.state, "ATENCAO");
});

function fakeClient({ outboxRows, decisions, decisionsError = false }) {
  const calls = [];
  return {
    calls,
    from(table) {
      const q = { table, ops: [] }; calls.push(q);
      const b = {
        select(c) { q.ops.push(`select:${c}`); return b; }, eq(c, v) { q.ops.push(`eq:${c}=${v}`); return b; }, is() { return b; }, order() { return b; }, limit() { return b; },
        maybeSingle() { return Promise.resolve({ data: null, error: null }); },
        then(res, rej) {
          const out = table === "risk_alert_outbox" ? { data: outboxRows, error: null } : table === "audit_log_entries" ? (decisionsError ? { data: null, error: { message: "x" } } : { data: decisions, error: null }) : { data: [], error: null, count: 0 };
          return Promise.resolve(out).then(res, rej);
        },
      };
      for (const w of ["insert", "update", "upsert", "delete", "rpc"]) b[w] = () => { throw new Error(`escrita proibida: ${w}`); };
      return b;
    },
    rpc() { throw new Error("rpc proibida"); },
  };
}
const U = (id) => ({ id, status: "FAILED", origin: "AUTOMATIC", failure_class: "UNCERTAIN" });
await check("R09D-6 leitor: cruza as incertas com o Event Ledger (primeira decisão é a canônica, só linhas incertas do projeto), somente leitura", async () => {
  const client = fakeClient({
    outboxRows: [U("a"), U("b"), U("c"), { id: "d", status: "SENT", origin: "AUTOMATIC", failure_class: null }],
    decisions: [
      { entity_id: "a", detail: JSON.stringify({ result: "CONFIRMED_SENT" }), created_at: "2026-12-14T10:00:00Z" },
      { entity_id: "a", detail: JSON.stringify({ result: "NOT_SENT_PROVEN" }), created_at: "2026-12-14T11:00:00Z" }, // posterior: ignorada
      { entity_id: "b", detail: { result: "INDETERMINATE" }, created_at: "2026-12-14T10:00:00Z" },
      { entity_id: "zzz", detail: JSON.stringify({ result: "CONFIRMED_SENT" }), created_at: "2026-12-14T10:00:00Z" }, // não é incerta deste projeto
    ],
  });
  const f = await getDashboardOperationalFacts(client, "P1", { isAdmin: true });
  assert.equal(f.uncertainOutbox, 3);
  assert.deepEqual(f.uncertainReconciled, { confirmedSent: 1, notSentProven: 0, indeterminate: 1 });
  const led = client.calls.find((c) => c.table === "audit_log_entries");
  assert.ok(led.ops.includes("eq:action=OUTBOX_UNCERTAIN_RESOLUTION") && led.ops.includes("eq:project_id=P1"));
});
await check("R09D-7 sem incertas o Event Ledger nem é consultado; falha de leitura do ledger => null (tudo pendente, lado seguro)", async () => {
  const none = fakeClient({ outboxRows: [{ id: "x", status: "SENT", origin: "AUTOMATIC", failure_class: null }], decisions: [] });
  const f1 = await getDashboardOperationalFacts(none, "P1", { isAdmin: true });
  assert.equal(f1.uncertainReconciled, null);
  assert.ok(!none.calls.some((c) => c.table === "audit_log_entries"));
  const broken = fakeClient({ outboxRows: [U("a")], decisions: null, decisionsError: true });
  const f2 = await getDashboardOperationalFacts(broken, "P1", { isAdmin: true });
  assert.equal(f2.uncertainOutbox, 1); assert.equal(f2.uncertainReconciled, null);
  assert.match(sending({ outbox: { ...OB, failed: 1 }, uncertainOutbox: 1, uncertainReconciled: null }).detail, /1 com resultado incerto — verificar Enviados/);
});
await check("R09D-8 a página do Dashboard repassa uncertainOutbox e uncertainReconciled ao resolvedor (indicador chega à tela)", () => {
  const page = readFileSync(new URL("../apps/web/app/[projectId]/dashboard/page.tsx", import.meta.url), "utf8");
  assert.match(page, /uncertainOutbox: opFacts\.uncertainOutbox/);
  assert.match(page, /uncertainReconciled: opFacts\.uncertainReconciled/);
});

console.log("");
console.log(`R09 Dashboard UNCERTAIN: ${passed} OK, ${failed} FAIL`);
if (failed > 0) process.exit(1);
