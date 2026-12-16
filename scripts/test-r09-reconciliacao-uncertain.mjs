// R09 — Reconciliação UNCERTAIN operacional: consulta por Message-ID (somente leitura), identidade, decisão idempotente no Event Ledger,
// estado operacional derivado, limites de sondagem, inconclusivo e invariante "nunca reenvia". Sem Gmail/Supabase reais.
// Uso: node scripts/test-r09-reconciliacao-uncertain.mjs
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RECONCILIATION_POLICY, buildUncertainDecision, deriveMessageIdHeader } from "./lib/uncertain-reconciliation.mjs";
import {
  OPERATIONAL_STATES, UNCERTAIN_ESCALATION_ACTION, UNCERTAIN_POLL_ACTION, createSentSearcher, deriveOperationalState,
  recordDecisionIdempotent, runUncertainReconciliation, validateMessageIdentity,
} from "./lib/uncertain-reconciliation-runner.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(path.join(here, "..", rel), "utf8");
let passed = 0, failed = 0;
async function check(id, fn) { try { await fn(); console.log(`OK   ${id}`); passed += 1; } catch (e) { console.log(`FAIL ${id}\n     ${e.message}`); failed += 1; } }

const NOW = new Date("2026-12-14T15:00:00.000Z");
const MIN = 60000, HOUR = 3600000;
const PROJECT = "00000000-0000-4000-8000-0000000000cc";
const DOMAIN = "example.test";
const ROW = { id: "e91b28e3-a178-41fa-879b-56dd419b9c6d", status: "FAILED", failureClass: "UNCERTAIN", lastAttemptAt: new Date(NOW.getTime() - 30 * MIN).toISOString(), recipient: "destino@example.test", alertId: "al-1", idempotencyKey: "k-1" };

function fakeDb() {
  const audit = []; let seq = 0;
  const client = { from() {
    const f = []; let asc = false;
    const b = { select() { return b; }, eq(c, v) { f.push((r) => r[c] === v); return b; }, in(c, v) { f.push((r) => v.includes(r[c])); return b; }, gte() { return b; }, order(_c, o) { asc = o?.ascending === true; return b; },
      limit(n) { const rows = audit.filter((r) => f.every((x) => x(r))).sort((a, c) => (asc ? 1 : -1) * (a.__n - c.__n)); return Promise.resolve({ data: rows.slice(0, n), error: null }); },
      insert(row) { seq += 1; audit.push({ ...row, __n: seq, created_at: new Date(NOW.getTime() + seq).toISOString() }); return Promise.resolve({ error: null }); } };
    return b; } };
  return { audit, client };
}
/** Gmail FALSO somente-leitura: qualquer chamada de envio é erro de teste. */
function fakeGmail({ messages = [], listError = null } = {}) {
  const calls = [];
  return {
    calls,
    users: {
      messages: {
        async list(p) { calls.push(["list", p.q]); if (listError) throw listError; return { data: { messages: messages.map((m) => ({ id: m.id })) } }; },
        async get(p) { calls.push(["get", p.id]); const m = messages.find((x) => x.id === p.id); return { data: { labelIds: m.labelIds, payload: { headers: m.headers } } }; },
        async send() { throw new Error("ENVIO PROIBIDO NA RECONCILIAÇÃO"); },
      },
    },
  };
}
const goodMsg = (over = {}) => ({ id: "gm-1", labelIds: ["SENT"], headers: [{ name: "Message-ID", value: deriveMessageIdHeader(ROW.id, DOMAIN) }, { name: "To", value: "Destino <destino@example.test>" }], ...over });
const run = (db, gmail, now = NOW, rows = [ROW]) => runUncertainReconciliation({ supabase: db.client, projectId: PROJECT, rows, senderDomain: DOMAIN, getSearcher: (row) => createSentSearcher({ gmail, row, senderDomain: DOMAIN }), now });
const decisions = (db) => db.audit.filter((r) => r.action === "OUTBOX_UNCERTAIN_RESOLUTION");

await check("R09U-1 identidade: Message-ID exato + destinatário + rótulo SENT; qualquer divergência não é a mesma mensagem", () => {
  const ok = validateMessageIdentity({ row: ROW, senderDomain: DOMAIN, message: goodMsg() });
  assert.equal(ok.ok, true);
  assert.equal(validateMessageIdentity({ row: ROW, senderDomain: DOMAIN, message: goodMsg({ headers: [{ name: "message-id", value: "<outro@example.test>" }, { name: "To", value: "destino@example.test" }] }) }).reason, "MESSAGE_ID_MISMATCH");
  assert.equal(validateMessageIdentity({ row: ROW, senderDomain: DOMAIN, message: goodMsg({ labelIds: ["INBOX"] }) }).reason, "NOT_IN_SENT");
  assert.equal(validateMessageIdentity({ row: ROW, senderDomain: DOMAIN, message: goodMsg({ headers: [{ name: "Message-ID", value: deriveMessageIdHeader(ROW.id, DOMAIN) }, { name: "To", value: "terceiro@example.test" }] }) }).reason, "RECIPIENT_MISMATCH");
  assert.equal(validateMessageIdentity({ row: ROW, senderDomain: "", message: goodMsg() }).ok, false);
});
await check("R09U-2 encontrada em Enviados: decisão CONFIRMED_SENT registrada UMA vez no Event Ledger com todos os campos; estado RECONCILED_SENT; nada é enviado", async () => {
  const db = fakeDb(), gmail = fakeGmail({ messages: [goodMsg()] });
  const r = await run(db, gmail);
  assert.deepEqual([r[0].result, r[0].resend, r[0].ledger, r[0].state], ["RESOLVED_SENT", false, "RECORDED", OPERATIONAL_STATES.RECONCILED_SENT]);
  assert.equal(decisions(db).length, 1);
  const d = JSON.parse(decisions(db)[0].detail);
  for (const k of ["outboxId", "alertId", "correlationId", "idempotencyKey", "providerMessageId", "result", "evidence", "decidedAt", "decidedBy", "justification", "effect", "decisionId"]) assert.ok(k in d, k);
  assert.equal(d.effect, "BLOCK_NEW_SEND"); assert.equal(d.autoResend, false); assert.equal(d.providerMessageId, "gm-1");
  assert.ok(gmail.calls.every(([op]) => op === "list" || op === "get"), "apenas leitura");
  assert.match(gmail.calls[0][1], /^rfc822msgid:.+ in:sent$/);
});
await check("R09U-3 idempotência: repetir o ciclo não grava outra decisão; decisão divergente NÃO sobrescreve (CONFLICT)", async () => {
  const db = fakeDb(), gmail = fakeGmail({ messages: [goodMsg()] });
  await run(db, gmail);
  const again = await run(db, gmail, new Date(NOW.getTime() + HOUR));
  assert.equal(again[0].result, "ALREADY_DECIDED");
  assert.equal(decisions(db).length, 1);
  const manual = buildUncertainDecision({ projectId: PROJECT, outboxId: ROW.id, result: "NOT_SENT_PROVEN", evidence: [{ kind: "PROVIDER_AUDIT_LOG_NO_SEND" }], decidedBy: "humano", justification: "x", now: NOW });
  const conflict = await recordDecisionIdempotent({ supabase: db.client, entry: manual });
  assert.equal(conflict.status, "CONFLICT");
  assert.equal(conflict.canonical.result, "CONFIRMED_SENT", "a primeira decisão permanece canônica");
  assert.equal(decisions(db).length, 1, "nada novo gravado");
  const same = buildUncertainDecision({ projectId: PROJECT, outboxId: ROW.id, result: "CONFIRMED_SENT", evidence: [{ kind: "FOUND_IN_SENT" }], decidedBy: "humano", justification: "x", now: NOW });
  assert.equal((await recordDecisionIdempotent({ supabase: db.client, entry: same })).status, "NOOP");
});
await check("R09U-4 NÃO encontrada: INCONCLUSIVO — sem decisão, linha segue bloqueada (PENDING_RECONCILIATION); ausência em Enviados não prova não-envio", async () => {
  const db = fakeDb(), gmail = fakeGmail({ messages: [] });
  const r = await run(db, gmail);
  assert.equal(r[0].result, "INCONCLUSIVE"); assert.equal(r[0].resend, false);
  assert.equal(decisions(db).length, 0);
  const st = deriveOperationalState(db.audit.map((x) => ({ action: x.action, createdAt: x.created_at, detail: JSON.parse(x.detail) })));
  assert.deepEqual([st.state, st.blocksAutoResend], [OPERATIONAL_STATES.PENDING_RECONCILIATION, true]);
  assert.equal(db.audit.filter((x) => x.action === UNCERTAIN_POLL_ACTION).length, 1);
});
await check("R09U-5 limites de sondagem: sem nova consulta antes do assentamento; 24 h inconclusiva => UM escalonamento; depois, silêncio", async () => {
  const db = fakeDb(), gmail = fakeGmail({ messages: [] });
  await run(db, gmail);
  const calls1 = gmail.calls.length;
  const throttled = await run(db, gmail, new Date(NOW.getTime() + 1 * MIN));
  assert.equal(throttled[0].result, "POLL_THROTTLED"); assert.equal(gmail.calls.length, calls1, "nenhuma chamada nova ao provedor");
  const late = await run(db, gmail, new Date(NOW.getTime() + 25 * HOUR));
  assert.equal(late[0].notified, true);
  const later = await run(db, gmail, new Date(NOW.getTime() + 50 * HOUR));
  assert.equal(later[0].notified, false);
  assert.equal(db.audit.filter((x) => x.action === UNCERTAIN_ESCALATION_ACTION).length, 1, "um único pedido de decisão humana");
  assert.equal(decisions(db).length, 0);
});
await check("R09U-6 erro ao consultar o provedor: tentativas limitadas (3), depois um escalonamento; nunca decide e nunca reenvia", async () => {
  const db = fakeDb(), gmail = fakeGmail({ listError: new Error("provedor indisponível") });
  const out = [];
  for (let i = 0; i < 5; i++) out.push((await run(db, gmail, new Date(NOW.getTime() + i * 10 * MIN)))[0]);
  assert.deepEqual(out.slice(0, 3).map((o) => o.result), ["RETRY_LATER", "RETRY_LATER", "ESCALATE"]);
  assert.equal(out.filter((o) => o.notified).length, 1);
  assert.ok(out.every((o) => o.resend === false));
  assert.equal(decisions(db).length, 0);
});
await check("R09U-7 mensagem de OUTRA identidade (Message-ID diferente, linha histórica) não confirma nada: inconclusivo", async () => {
  const db = fakeDb();
  const hist = goodMsg({ headers: [{ name: "Message-ID", value: `<${randomUUID()}@${DOMAIN}>` }, { name: "To", value: "destino@example.test" }] });
  const r = await run(db, fakeGmail({ messages: [hist] }));
  assert.equal(r[0].result, "INCONCLUSIVE");
  assert.equal(decisions(db).length, 0);
});
await check("R09U-8 concorrência: 6 execuções simultâneas sobre a mesma linha => exatamente UMA é a canônica (RECORDED); o estado é único", async () => {
  const db = fakeDb(), gmail = fakeGmail({ messages: [goodMsg()] });
  const all = await Promise.all(Array.from({ length: 6 }, () => run(db, gmail)));
  const statuses = all.map((x) => x[0].ledger ?? x[0].result);
  assert.equal(statuses.filter((s) => s === "RECORDED").length, 1, JSON.stringify(statuses));
  const st = deriveOperationalState(db.audit.map((x) => ({ action: x.action, createdAt: x.created_at, detail: JSON.parse(x.detail) })));
  assert.equal(st.state, OPERATIONAL_STATES.RECONCILED_SENT);
});
await check("R09U-9 linha que não é FAILED/UNCERTAIN é ignorada (nada consultado, nada gravado)", async () => {
  const db = fakeDb(), gmail = fakeGmail({ messages: [goodMsg()] });
  const r = await run(db, gmail, NOW, [{ ...ROW, status: "SENT", failureClass: null }]);
  assert.equal(r[0].result, "NOT_APPLICABLE"); assert.equal(gmail.calls.length, 0); assert.equal(db.audit.length, 0);
});
await check("R09U-10 invariante 'nunca reenvia': o runner não importa provedor de envio nem chama send; resend é sempre false em todos os resultados", () => {
  const src = read("scripts/lib/uncertain-reconciliation-runner.mjs");
  assert.ok(!/messages\.send|\.send\(|email-provider|GovernedEmailProvider|sendMail/i.test(src.replace(/\/\/.*$/gm, "")), "sem caminho de envio");
  assert.ok(!/resend:\s*true/.test(src));
});
await check("R09U-11 patch correlationId/Message-ID: sem colisões (10 mil ids), fórmula idêntica à do provedor Gmail, histórico incompatível tratado como inconclusivo, uma linha = um Message-ID", () => {
  const seen = new Set();
  for (let i = 0; i < 10000; i++) seen.add(deriveMessageIdHeader(randomUUID(), DOMAIN));
  assert.equal(seen.size, 10000);
  assert.notEqual(deriveMessageIdHeader(ROW.id, "a.test"), deriveMessageIdHeader(ROW.id, "b.test"));
  const provider = read("apps/web/lib/email/gmail-email-provider.ts");
  assert.match(provider, /`<\$\{guardedInput\.correlationId\}@\$\{senderDomain\}>`/);
  assert.equal(deriveMessageIdHeader(ROW.id, DOMAIN), `<${ROW.id}@${DOMAIN}>`);
  const cycle = read("apps/web/lib/risk-alerts/run-risk-alert-cycle.ts");
  assert.match(cycle, /correlationId: outboxId,/);
  assert.ok(!/correlationId: crypto\.randomUUID\(\)/.test(cycle.slice(cycle.indexOf("async function deliver"), cycle.indexOf("async function recordAcceptedAfterError"))), "o envio da outbox não usa mais id aleatório");
  // a reivindicação atômica continua sendo a barreira de idempotência (um envio por linha)
  assert.match(cycle, /claimOutbox\(outboxId, ctx\.nowIso\)\)\) return "SKIPPED"/);
});

console.log("");
console.log(`R09 reconciliação UNCERTAIN: ${passed} OK, ${failed} FAIL`);
if (failed > 0) process.exit(1);
