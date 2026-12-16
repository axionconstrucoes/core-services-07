// R07 — autorrecuperação do Gmail: política versionada (AUTH isolado, pedido de reconexão único, sondas limitadas),
// reconciliação de UNCERTAIN (nunca reenvia), contenção seletiva da fase replies e Message-ID determinístico.
// Sem Gmail, Supabase ou rede reais. Uso: node scripts/test-r07-gmail-recovery.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GaxiosError } from "gaxios";
import { MAILBOX_STATES, readMailboxState, recordMailboxFailure, recordMailboxRecovery } from "./lib/gmail-rate-limit.mjs";
import { GMAIL_RECOVERY_POLICY, GMAIL_RECOVERY_POLICY_VERSION, RECONNECT_REQUEST_ACTION, authProbeDelayMs, decideGmailRecovery } from "./lib/gmail-incident-policy.mjs";
import { RECONCILIATION_POLICY, UNCERTAIN_DECISION_ACTION, buildSentSearchQuery, buildUncertainDecision, deriveMessageIdHeader, reconcileUncertain } from "./lib/uncertain-reconciliation.mjs";
import { applyRepliesHold, parseRepliesHold } from "./lib/replies-hold.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (relative) => readFileSync(path.join(here, "..", relative), "utf8");
let passed = 0;
let failed = 0;
async function check(id, fn) {
  try { await fn(); console.log(`OK   ${id}`); passed += 1; } catch (error) { console.log(`FAIL ${id}\n     ${error.message}`); failed += 1; }
}

const HOUR = 3600 * 1000;
const NOW = new Date("2026-12-12T12:00:00.000Z");
const at = (ms) => new Date(NOW.getTime() + ms);
const NO_JITTER = () => 0;
const MAX_JITTER = () => 1;

function gaxios(status, message, oauth = null, reason = null) {
  const data = oauth ? { error: oauth } : { error: { code: status, message, errors: reason ? [{ message, reason }] : [] } };
  const config = { url: "https://gmail.googleapis.com/gmail/v1/users/me/profile", responseType: "json" }; // sem responseType o Gaxios descarta o corpo
  const error = new GaxiosError(message, config, { status, data, headers: {}, config, statusText: "" });
  if (reason) error.errors = [{ message, reason }];
  return error;
}
const REVOKED = () => gaxios(400, "invalid_grant", "invalid_grant");
const SERVER_503 = () => gaxios(503, "Service Unavailable");
const RATE = () => gaxios(429, "User-rate limit exceeded", null, "rateLimitExceeded");

function fakeDb() {
  const audit = [];
  let clock = 0;
  const client = {
    from(table) {
      const filters = [];
      const b = {
        select() { return b; },
        eq(c, v) { filters.push((r) => r[c] === v); return b; },
        in(c, v) { filters.push((r) => v.includes(r[c])); return b; },
        order() { return b; },
        limit(n) { return Promise.resolve({ data: audit.filter((r) => filters.every((f) => f(r))).sort((a, c) => c.created_at.localeCompare(a.created_at) || c.__n - a.__n).slice(0, n), error: null }); },
        insert(row) { assert.equal(table, "audit_log_entries"); clock += 1; audit.push({ ...row, __n: clock, created_at: row.__at ?? NOW.toISOString() }); return Promise.resolve({ error: null }); },
        update() { return { eq: () => ({ eq: () => Promise.resolve({ error: null }) }) }; },
      };
      return b;
    },
  };
  return { audit, client };
}
async function fail(db, when, error, mailbox = "caixa@example.test") {
  const before = db.audit.length;
  const result = await recordMailboxFailure({ supabase: db.client, projectId: "p", mailbox, error, operation: "gmail.users.getProfile", now: when, random: NO_JITTER });
  db.audit[before].created_at = when.toISOString(); // o registro de estado é sempre o primeiro inserido
  for (let i = before + 1; i < db.audit.length; i += 1) db.audit[i].created_at = when.toISOString();
  return result;
}
const stateAt = (db, when, mailbox = "caixa@example.test") => readMailboxState({ supabase: db.client, projectId: "p", mailbox, now: when });
const reconnects = (db) => db.audit.filter((r) => r.action === RECONNECT_REQUEST_ACTION);

// ------------------------------------------------------------------ política
await check("R07-POL-1 política versionada e limites declarados", () => {
  assert.equal(GMAIL_RECOVERY_POLICY.version, GMAIL_RECOVERY_POLICY_VERSION);
  assert.equal(GMAIL_RECOVERY_POLICY.auth.firstProbeMs, 6 * HOUR);
  assert.equal(GMAIL_RECOVERY_POLICY.auth.maxProbeMs, 24 * HOUR);
  assert.equal(GMAIL_RECOVERY_POLICY.maxProbesPerRun, 1);
  assert.ok(Object.isFrozen(GMAIL_RECOVERY_POLICY) && Object.isFrozen(GMAIL_RECOVERY_POLICY.auth));
});
await check("R07-POL-2 sonda de credencial revogada: 6 h, 12 h, 24 h (teto) e jitter até +10%", () => {
  assert.equal(authProbeDelayMs(1, NO_JITTER), 6 * HOUR);
  assert.equal(authProbeDelayMs(2, NO_JITTER), 12 * HOUR);
  assert.equal(authProbeDelayMs(3, NO_JITTER), 24 * HOUR);
  assert.equal(authProbeDelayMs(50, NO_JITTER), 24 * HOUR);
  assert.equal(authProbeDelayMs(1, MAX_JITTER), Math.round(6 * HOUR * 1.1));
  assert.equal(authProbeDelayMs(0, NO_JITTER), 6 * HOUR);
});
await check("R07-POL-3 decisão: AUTH isola e pede reconexão uma vez; repetição é silenciosa", () => {
  const first = decideGmailRecovery({ kind: "AUTH", consecutiveFailures: 1 });
  assert.deepEqual([first.isolate, first.requestReconnect, first.notify], [true, true, "ONCE"]);
  const again = decideGmailRecovery({ kind: "AUTH", consecutiveFailures: 2, priorKind: "AUTH" });
  assert.deepEqual([again.isolate, again.requestReconnect, again.notify], [true, false, "NONE"]);
  const switched = decideGmailRecovery({ kind: "AUTH", consecutiveFailures: 2, priorKind: "RATE_LIMIT" });
  assert.equal(switched.requestReconnect, true, "tipo mudou para AUTH: o pedido nunca foi feito neste incidente");
});
await check("R07-POL-4 429/5xx/timeout: recuperação automática silenciosa; falha persistente escala UMA vez", () => {
  for (const kind of ["RATE_LIMIT", "SHARED_QUOTA", "SERVER", "TIMEOUT"]) {
    const d = decideGmailRecovery({ kind, consecutiveFailures: 2 });
    assert.deepEqual([d.isolate, d.requestReconnect, d.escalate, d.notify, d.reason], [false, false, false, "NONE", "AUTO_RECOVERING_SILENT"]);
  }
  const p = decideGmailRecovery({ kind: "SERVER", consecutiveFailures: GMAIL_RECOVERY_POLICY.persistentFailureThreshold });
  assert.deepEqual([p.escalate, p.notify], [true, "ONCE"]);
  const dedup = decideGmailRecovery({ kind: "SERVER", consecutiveFailures: 9, escalated: true });
  assert.deepEqual([dedup.escalate, dedup.notify], [false, "NONE"]);
});
await check("R07-POL-5 permissão/outros: isola e escala uma vez", () => {
  assert.equal(decideGmailRecovery({ kind: "PERMISSION", consecutiveFailures: 1 }).notify, "ONCE");
  assert.equal(decideGmailRecovery({ kind: "PERMISSION", consecutiveFailures: 2, escalated: true }).notify, "NONE");
});

// ------------------------------------------------------------------ integração com o circuit breaker
await check("R07-AUTH-1 refresh token revogado: 1 solicitação de reconexão, sonda só após 6 h, caixa isolada", async () => {
  const db = fakeDb();
  const r = await fail(db, NOW, REVOKED());
  assert.equal(r.state, MAILBOX_STATES.FALHA_AUTENTICACAO);
  assert.equal(r.nextAttemptAt.getTime(), NOW.getTime() + 6 * HOUR);
  assert.equal(reconnects(db).length, 1);
  assert.equal((await stateAt(db, at(5 * HOUR))).blocked, true, "isolada: nenhuma chamada ao Google antes da sonda");
  assert.equal((await stateAt(db, at(6 * HOUR + 1))).blocked, false, "libera exatamente UMA sonda");
  const detail = JSON.parse(db.audit.find((x) => x.action !== RECONNECT_REQUEST_ACTION).detail);
  assert.equal(detail.policyVersion, GMAIL_RECOVERY_POLICY_VERSION);
  assert.equal(detail.kind, "AUTH");
});
await check("R07-AUTH-2 sondas seguintes (credencial ainda revogada) NÃO repetem o pedido e espaçam 12 h → 24 h", async () => {
  const db = fakeDb();
  await fail(db, NOW, REVOKED());
  const second = await fail(db, at(6 * HOUR + 60_000), REVOKED());
  assert.equal(second.nextAttemptAt.getTime() - (NOW.getTime() + 6 * HOUR + 60_000), 12 * HOUR);
  const third = await fail(db, at(20 * HOUR), REVOKED());
  assert.equal(third.nextAttemptAt.getTime() - at(20 * HOUR).getTime(), 24 * HOUR);
  const fourth = await fail(db, at(50 * HOUR), REVOKED());
  assert.equal(fourth.nextAttemptAt.getTime() - at(50 * HOUR).getTime(), 24 * HOUR, "teto de 24 h");
  assert.equal(reconnects(db).length, 1, "um único pedido por incidente, mesmo com várias sondas");
});
await check("R07-AUTH-3 reinício durante a recuperação: estado persistido mantém o isolamento e a deduplicação", async () => {
  const db = fakeDb();
  await fail(db, NOW, REVOKED());
  // "novo processo": nenhuma memória, só o que está no ledger
  const restarted = await stateAt(db, at(HOUR));
  assert.deepEqual([restarted.blocked, restarted.state, restarted.lastFailureKind], [true, MAILBOX_STATES.FALHA_AUTENTICACAO, "AUTH"]);
  await fail(db, at(7 * HOUR), REVOKED());
  assert.equal(reconnects(db).length, 1);
});
await check("R07-AUTH-4 recuperação é silenciosa e um novo incidente volta a pedir reconexão uma vez", async () => {
  const db = fakeDb();
  await fail(db, NOW, REVOKED());
  const previous = await stateAt(db, at(7 * HOUR));
  const before = db.audit.length;
  assert.equal(await recordMailboxRecovery({ supabase: db.client, projectId: "p", mailbox: "caixa@example.test", previous, now: at(7 * HOUR) }), true);
  db.audit.at(-1).created_at = at(7 * HOUR).toISOString();
  assert.equal(db.audit.length, before + 1, "recuperação grava só o registro de auditoria (sem solicitação nem alerta)");
  assert.equal((await stateAt(db, at(8 * HOUR))).state, MAILBOX_STATES.OPERACIONAL);
  await fail(db, at(30 * HOUR), REVOKED());
  assert.equal(reconnects(db).length, 2, "novo incidente, novo (único) pedido");
});
await check("R07-AUTH-5 429 seguido de revogação: o pedido de reconexão ainda é emitido", async () => {
  const db = fakeDb();
  await fail(db, NOW, RATE());
  assert.equal(reconnects(db).length, 0, "429 nunca pede reconexão");
  await fail(db, at(20 * 60_000), REVOKED());
  assert.equal(reconnects(db).length, 1);
});
await check("R07-GMAIL-1 5xx e 429 seguem o backoff existente (15 min, sem pedido de reconexão e sem isolamento permanente)", async () => {
  const db = fakeDb();
  const a = await fail(db, NOW, SERVER_503());
  assert.ok(a.nextAttemptAt.getTime() - NOW.getTime() <= 24 * HOUR);
  assert.equal(a.nextAttemptAt.getTime() - NOW.getTime(), 15 * 60_000);
  assert.equal(reconnects(db).length, 0);
});
await check("R07-GMAIL-2 esgotamento: 429 repetido mantém o teto de backoff e nunca chama o Google antes do horário", async () => {
  const db = fakeDb();
  let t = NOW;
  let last;
  for (let i = 0; i < 12; i += 1) { last = await fail(db, t, RATE()); t = new Date(last.nextAttemptAt.getTime() + 1000); }
  assert.ok(last.nextAttemptAt.getTime() - (t.getTime() - 1000) <= 6 * HOUR + 0.2 * 6 * HOUR, "backoff limitado ao teto exponencial (6 h + jitter)");
  const s = await stateAt(db, new Date(t.getTime() - 2000));
  assert.equal(s.blocked, true);
  assert.equal(reconnects(db).length, 0);
});

// ------------------------------------------------------------------ reconciliação de UNCERTAIN
const ROW = { id: "e91b28e3-a178-41fa-879b-56dd419b9c6d", status: "FAILED", failureClass: "UNCERTAIN", lastAttemptAt: NOW.toISOString() };
const ctx = (searchSent, now = at(10 * 60_000)) => ({ senderDomain: "axion.com.br", now, searchSent });

await check("R07-UNC-1 Message-ID derivado do id da linha e consulta rfc822msgid em Enviados", () => {
  assert.equal(deriveMessageIdHeader(ROW.id, "axion.com.br"), `<${ROW.id}@axion.com.br>`);
  assert.equal(buildSentSearchQuery(`<${ROW.id}@axion.com.br>`), `rfc822msgid:${ROW.id}@axion.com.br in:sent`);
  assert.equal(deriveMessageIdHeader("", "axion.com.br"), null);
  assert.equal(buildSentSearchQuery(null), null);
});
await check("R07-UNC-2 encontrada em Enviados => RESOLVED_SENT com evidência; nunca reenvia", async () => {
  let query = null;
  const r = await reconcileUncertain(ROW, ctx(async (q) => { query = q; return { found: true, providerMessageId: "gm-123" }; }));
  assert.deepEqual([r.outcome, r.resend, r.providerMessageId, r.record, r.notify], ["RESOLVED_SENT", false, "gm-123", true, "NONE"]);
  assert.equal(query, `rfc822msgid:${ROW.id}@axion.com.br in:sent`);
});
await check("R07-UNC-3 NÃO encontrada => INCONCLUSIVE (ausência não prova que não foi enviada); nunca reenvia", async () => {
  const r = await reconcileUncertain(ROW, ctx(async () => ({ found: false })));
  assert.deepEqual([r.outcome, r.resend, r.record, r.notify], ["INCONCLUSIVE", false, false, "NONE"]);
  assert.equal(r.reason, "NOT_FOUND_IN_SENT_DOES_NOT_PROVE_UNSENT");
});
await check("R07-UNC-4 inconclusiva por mais de 24 h => UM pedido de decisão humana; depois silêncio", async () => {
  const late = at(RECONCILIATION_POLICY.escalateAfterMs + 60_000);
  const r1 = await reconcileUncertain(ROW, ctx(async () => ({ found: false }), late));
  assert.deepEqual([r1.outcome, r1.record, r1.notify, r1.resend], ["INCONCLUSIVE", true, "ONCE", false]);
  const r2 = await reconcileUncertain({ ...ROW, escalated: true }, ctx(async () => ({ found: false }), late));
  assert.deepEqual([r2.record, r2.notify, r2.resend], [false, "NONE", false]);
});
await check("R07-UNC-5 consulta inconclusiva por erro: tentativas limitadas (3) e depois escalonamento único", async () => {
  const boom = async () => { throw new Error("gmail 503"); };
  const a = await reconcileUncertain({ ...ROW, lookupAttempts: 0 }, ctx(boom));
  const b = await reconcileUncertain({ ...ROW, lookupAttempts: 1 }, ctx(boom));
  const c = await reconcileUncertain({ ...ROW, lookupAttempts: 2 }, ctx(boom));
  assert.deepEqual([a.outcome, b.outcome, c.outcome], ["RETRY_LATER", "RETRY_LATER", "ESCALATE"]);
  assert.deepEqual([c.notify, c.resend], ["ONCE", false]);
  assert.equal((await reconcileUncertain({ ...ROW, lookupAttempts: 2, escalated: true }, ctx(boom))).notify, "NONE");
});
await check("R07-UNC-6 antes do período de assentamento e linhas que não são UNCERTAIN não consultam o Gmail", async () => {
  let calls = 0;
  const spy = async () => { calls += 1; return { found: true }; };
  assert.equal((await reconcileUncertain(ROW, ctx(spy, at(60_000)))).outcome, "TOO_EARLY");
  assert.equal((await reconcileUncertain({ ...ROW, failureClass: "PERMANENT" }, ctx(spy))).outcome, "NOT_APPLICABLE");
  assert.equal((await reconcileUncertain({ ...ROW, status: "SENT" }, ctx(spy))).outcome, "NOT_APPLICABLE");
  assert.equal(calls, 0);
});
await check("R07-UNC-7 invariante: em nenhuma combinação o resultado manda reenviar", async () => {
  const searches = [async () => ({ found: true }), async () => ({ found: false }), async () => { throw new Error("x"); }];
  for (const s of searches) for (const age of [0, 6 * 60_000, 25 * HOUR]) for (const attempts of [0, 1, 2, 5]) for (const escalated of [false, true]) {
    const r = await reconcileUncertain({ ...ROW, lookupAttempts: attempts, escalated }, ctx(s, at(age)));
    assert.equal(r.resend, false);
    assert.ok(!("action" in r) || r.action !== "RESEND");
  }
  const sources = read("scripts/lib/uncertain-reconciliation.mjs") + read("scripts/lib/gmail-incident-policy.mjs");
  assert.ok(!/fetch\(|googleapis|nodemailer|\.send\(|messages\.send|markSent|createSupabase/.test(sources.replace(/\/\/.*$/gm, "")), "as bibliotecas de decisão não têm caminho de envio nem de rede");
});


// ------------------------------------------------------------------ decisão estruturada (R08-E)
const DEC = { projectId: "p", outboxId: ROW.id, alertId: "a-1", idempotencyKey: "k", decidedBy: "operador", justification: "conferido em Enviados", now: NOW };
await check("R08E-1 CONFIRMED_SENT exige prova de envio; fica no Event Ledger com todos os campos e bloqueia novo envio", () => {
  const d = buildUncertainDecision({ ...DEC, result: "CONFIRMED_SENT", providerMessageId: "gm-9", evidence: [{ kind: "FOUND_IN_SENT" }] });
  assert.equal(d.action, UNCERTAIN_DECISION_ACTION);
  for (const k of ["outboxId", "alertId", "correlationId", "idempotencyKey", "providerMessageId", "result", "evidence", "decidedAt", "decidedBy", "justification", "effect"]) assert.ok(k in d.detail, k);
  assert.deepEqual([d.detail.effect, d.detail.autoResend], ["BLOCK_NEW_SEND", false]);
  assert.throws(() => buildUncertainDecision({ ...DEC, result: "CONFIRMED_SENT", evidence: [] }), /prova de envio/);
});
await check("R08E-2 NOT_SENT_PROVEN: a ausência em Enviados, isoladamente, NÃO comprova; evidência forte sim; só aguarda nova autorização", () => {
  assert.throws(() => buildUncertainDecision({ ...DEC, result: "NOT_SENT_PROVEN", evidence: [{ kind: "ABSENT_IN_SENT" }] }), /ausência em Enviados/);
  assert.throws(() => buildUncertainDecision({ ...DEC, result: "NOT_SENT_PROVEN", evidence: [] }), /evidência forte/);
  assert.throws(() => buildUncertainDecision({ ...DEC, result: "NOT_SENT_PROVEN", evidence: [{ kind: "PROVIDER_AUDIT_LOG_NO_SEND" }, { kind: "FOUND_IN_SENT" }] }), /contradit/);
  const d = buildUncertainDecision({ ...DEC, result: "NOT_SENT_PROVEN", evidence: [{ kind: "PROVIDER_AUDIT_LOG_NO_SEND" }, { kind: "ABSENT_IN_SENT" }] });
  assert.deepEqual([d.detail.effect, d.detail.autoResend], ["AWAIT_NEW_EXPLICIT_AUTHORIZATION", false]);
});
await check("R08E-3 INDETERMINATE mantém bloqueado; responsável, justificativa e resultado válido são obrigatórios; nunca há reenvio automático", () => {
  const d = buildUncertainDecision({ ...DEC, result: "INDETERMINATE", evidence: [{ kind: "ABSENT_IN_SENT" }] });
  assert.deepEqual([d.detail.effect, d.detail.autoResend], ["KEEP_BLOCKED", false]);
  assert.throws(() => buildUncertainDecision({ ...DEC, result: "INDETERMINATE", decidedBy: " " }), /responsável/);
  assert.throws(() => buildUncertainDecision({ ...DEC, result: "INDETERMINATE", justification: "" }), /justificativa/);
  assert.throws(() => buildUncertainDecision({ ...DEC, result: "RESEND" }), /inválido/);
  for (const r of ["CONFIRMED_SENT", "NOT_SENT_PROVEN", "INDETERMINATE"]) assert.ok(!/RESEND/.test(JSON.stringify(buildUncertainDecision({ ...DEC, result: r, evidence: [{ kind: r === "CONFIRMED_SENT" ? "PROVIDER_MESSAGE_ID" : r === "NOT_SENT_PROVEN" ? "PROVIDER_REJECTED_BEFORE_ACCEPT" : "ABSENT_IN_SENT" }] }))));
});

// ------------------------------------------------------------------ contenção seletiva (job 13)
const P = "11111111-1111-4111-8111-111111111111";
const Q = "22222222-2222-4222-8222-222222222222";
await check("R07-HOLD-1 sem variável nada é retido; lista retém só os projetos citados, sem afetar os demais", () => {
  assert.equal(parseRepliesHold(undefined).held.size, 0);
  assert.equal(parseRepliesHold("   ").held.size, 0);
  const hold = parseRepliesHold(` ${P.toUpperCase()} , `);
  const { active, held } = applyRepliesHold([{ projectId: P }, { projectId: Q }], hold);
  assert.deepEqual(held.map((x) => x.projectId), [P]);
  assert.deepEqual(active.map((x) => x.projectId), [Q]);
});
await check("R07-HOLD-2 valor inválido não retém nada em silêncio: é sinalizado", () => {
  const hold = parseRepliesHold(`${P}, nao-e-uuid`);
  assert.equal(hold.held.size, 1);
  assert.deepEqual(hold.invalid, ["nao-e-uuid"]);
});
await check("R07-HOLD-3 o worker aplica a retenção às respostas de risco e às respostas por token", () => {
  const ingest = read("scripts/weekly-schedule-email-ingest.mjs");
  assert.match(ingest, /applyRepliesHold\(configs, repliesHold\)/);
  assert.match(ingest, /for \(const config of gmail \? repliesConfigs : \[\]\)/);
  assert.match(ingest, /projectIds: repliesConfigs\.map/);
  assert.ok(!/projectIds: configs\.map\(\(config\) => config\.projectId\) \}\);\s*\r?\n\s*console\.log\(`Respostas por item/.test(ingest));
});

// ------------------------------------------------------------------ Message-ID determinístico
await check("R07-MID-1 o envio da outbox usa o id da linha como correlationId (Message-ID derivável)", () => {
  const cycle = read("apps/web/lib/risk-alerts/run-risk-alert-cycle.ts");
  assert.match(cycle, /correlationId: outboxId,/);
  const send = cycle.slice(cycle.indexOf("const sent = await ctx.provider.send({"));
  assert.ok(!/correlationId: crypto\.randomUUID\(\)/.test(send.slice(0, 1500)), "o envio da outbox não usa mais UUID aleatório");
  const gmail = read("apps/web/lib/email/gmail-email-provider.ts");
  assert.match(gmail, /const messageIdHeader = `<\$\{guardedInput\.correlationId\}@\$\{senderDomain\}>`;/);
});

console.log("");
console.log(`R07 Gmail/recuperação: ${passed} OK, ${failed} FAIL`);
if (failed > 0) process.exit(1);
