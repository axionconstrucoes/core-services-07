// R09 — Gmail self-healing completo: recuperação imediata após reconexão OAuth, reinício do circuit breaker, validação objetiva,
// deduplicação de incidentes concorrentes, janela de retomada, sucesso silencioso. Sem Gmail, Supabase ou rede reais.
// Uso: node scripts/test-r09-gmail-self-healing.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GaxiosError } from "gaxios";
import { MAILBOX_STATES, readMailboxState, recordMailboxFailure, recordMailboxRecovery } from "./lib/gmail-rate-limit.mjs";
import { RECONNECT_REQUEST_ACTION, RESUME_POLICY, credentialFingerprint, decideProbe, pickCanonicalRequest, resolveResumeWindow, validateRecovery } from "./lib/gmail-incident-policy.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(path.join(here, "..", rel), "utf8");
let passed = 0, failed = 0;
async function check(id, fn) { try { await fn(); console.log(`OK   ${id}`); passed += 1; } catch (e) { console.log(`FAIL ${id}\n     ${e.message}`); failed += 1; } }

const NOW = new Date("2026-12-12T12:00:00.000Z");
const HOUR = 3600 * 1000;
const MBX = "caixa@example.test";
const PROJECT = "00000000-0000-4000-8000-0000000000bb";
const NO_JITTER = () => 0;
function gaxios(status, message, oauth = null) {
  const data = oauth ? { error: oauth } : { error: { code: status, message, errors: [] } };
  const config = { url: "https://gmail.googleapis.com/gmail/v1/users/me/profile", responseType: "json" };
  return new GaxiosError(message, config, { status, data, headers: {}, config, statusText: "" });
}
const REVOKED = () => gaxios(400, "invalid_grant", "invalid_grant");

/** Banco em memória com gte/order/limit; created_at cresce 1 ms por inserção (horário do "banco"). */
function fakeDb() {
  const audit = [];
  let seq = 0;
  const client = {
    from() {
      const f = []; let asc = false;
      const b = {
        select() { return b; }, eq(c, v) { f.push((r) => r[c] === v); return b; }, in(c, v) { f.push((r) => v.includes(r[c])); return b; },
        gte(c, v) { f.push((r) => r[c] >= v); return b; }, order(_c, o) { asc = o?.ascending === true; return b; },
        limit(n) { const rows = audit.filter((r) => f.every((x) => x(r))).sort((a, c) => (asc ? 1 : -1) * (a.created_at < c.created_at ? -1 : a.created_at > c.created_at ? 1 : a.__n - c.__n)); return Promise.resolve({ data: rows.slice(0, n), error: null }); },
        insert(row) { seq += 1; audit.push({ ...row, __n: seq, created_at: new Date(NOW.getTime() + seq).toISOString() }); return Promise.resolve({ error: null }); },
        update() { return { eq: () => ({ eq: () => Promise.resolve({ error: null }) }) }; },
      };
      return b;
    },
  };
  return { audit, client };
}
const state = (db, now = NOW) => readMailboxState({ supabase: db.client, projectId: PROJECT, mailbox: MBX, now });
const failAuth = (db, fp, prev, now = NOW) => recordMailboxFailure({ supabase: db.client, projectId: PROJECT, mailbox: MBX, error: REVOKED(), operation: "users.getProfile", now, random: NO_JITTER, previous: prev, credentialFingerprint: fp });

await check("R09G-1 impressão digital da credencial: não reversível, estável, nula sem credencial; o segredo nunca aparece", () => {
  const secret = "1//refresh-token-ficticio-de-teste";
  const a = credentialFingerprint(secret);
  assert.match(a, /^sha256:[0-9a-f]{16}$/);
  assert.equal(a, credentialFingerprint(secret));
  assert.notEqual(a, credentialFingerprint(`${secret}x`));
  assert.ok(!a.includes("refresh") && !a.includes(secret));
  assert.equal(credentialFingerprint(""), null);
  assert.equal(credentialFingerprint(undefined), null);
});
await check("R09G-2 decideProbe: cota/backoff NUNCA é antecipado; AUTH só é liberada com credencial nova (ou força do operador)", () => {
  const A = "sha256:aaaaaaaaaaaaaaaa", B = "sha256:bbbbbbbbbbbbbbbb";
  assert.deepEqual(decideProbe({ state: { blocked: false } }), { proceed: true, reason: "NOT_BLOCKED" });
  assert.equal(decideProbe({ state: { blocked: true, lastFailureKind: "RATE_LIMIT" }, currentFingerprint: B }).proceed, false, "cota não é antecipada nem com credencial nova");
  assert.equal(decideProbe({ state: { blocked: true, lastFailureKind: "SHARED_QUOTA", credentialFingerprint: A }, currentFingerprint: B }).proceed, false);
  assert.equal(decideProbe({ state: { blocked: true, lastFailureKind: "AUTH", credentialFingerprint: A }, currentFingerprint: A }).reason, "BLOCKED_AUTH_NO_NEW_CREDENTIAL");
  assert.equal(decideProbe({ state: { blocked: true, lastFailureKind: "AUTH", credentialFingerprint: null }, currentFingerprint: B }).proceed, false, "sem fingerprint gravado não se presume reconexão");
  assert.equal(decideProbe({ state: { blocked: true, lastFailureKind: "AUTH", credentialFingerprint: A }, currentFingerprint: null }).proceed, false);
  assert.deepEqual(decideProbe({ state: { blocked: true, lastFailureKind: "AUTH", credentialFingerprint: A }, currentFingerprint: B }), { proceed: true, reason: "CREDENTIAL_CHANGED" });
  assert.equal(decideProbe({ state: { blocked: true, lastFailureKind: "AUTH", credentialFingerprint: A }, forceProbe: true }).reason, "OPERATOR_FORCED");
});
await check("R09G-3 recuperação imediata após reconexão: isolamento de 6 h é suspenso na hora, a sonda valida, o circuito reinicia e nada é notificado", async () => {
  const db = fakeDb();
  const A = credentialFingerprint("token-antigo-ficticio"), B = credentialFingerprint("token-novo-ficticio");
  const first = await failAuth(db, A, null);
  assert.equal(first.reconnectCanonical, true, "o pedido de reconexão é feito uma vez");
  const blocked = await state(db, new Date(NOW.getTime() + 1 * HOUR));
  assert.equal(blocked.state, MAILBOX_STATES.FALHA_AUTENTICACAO);
  assert.equal(blocked.blocked, true, "bloqueada por ~6 h");
  assert.equal(blocked.credentialFingerprint, A);
  assert.equal(decideProbe({ state: blocked, currentFingerprint: A }).proceed, false, "sem reconexão continua isolada");
  const probe = decideProbe({ state: blocked, currentFingerprint: B });
  assert.equal(probe.proceed, true, "reconectada 1 h depois: não espera as 6 h");
  const ok = validateRecovery({ expectedMailbox: MBX, profile: { emailAddress: MBX.toUpperCase() }, listOk: true });
  assert.equal(ok.ok, true);
  const requestsBefore = db.audit.filter((r) => r.action === RECONNECT_REQUEST_ACTION).length;
  assert.equal(await recordMailboxRecovery({ supabase: db.client, projectId: PROJECT, mailbox: MBX, previous: blocked, now: new Date(NOW.getTime() + 1 * HOUR) }), true);
  const after = await state(db, new Date(NOW.getTime() + 1 * HOUR + 5));
  assert.equal(after.state, MAILBOX_STATES.OPERACIONAL);
  assert.equal(after.blocked, false);
  assert.equal(after.consecutiveFailures, 0, "circuit breaker reiniciado");
  // sucesso silencioso: a recuperação só gera o registro de auditoria; nenhum novo pedido nem nova falha
  assert.equal(db.audit.filter((r) => r.action === RECONNECT_REQUEST_ACTION).length, requestsBefore);
  assert.equal(db.audit.filter((r) => r.action === "GMAIL_MAILBOX_RECOVERED").length, 1);
});
await check("R09G-4 reconexão que NÃO resolveu: um novo pedido (uma vez); a mesma credencial recusada de novo não repete o pedido", async () => {
  const db = fakeDb();
  const A = credentialFingerprint("a"), B = credentialFingerprint("b");
  await failAuth(db, A, null);
  let st = await state(db, new Date(NOW.getTime() + 1 * HOUR));
  const second = await failAuth(db, B, st, new Date(NOW.getTime() + 1 * HOUR));
  assert.equal(second.reconnectCanonical, true, "reconexão falhou => novo pedido");
  st = await state(db, new Date(NOW.getTime() + 2 * HOUR));
  assert.equal(st.credentialFingerprint, B);
  const third = await failAuth(db, B, st, new Date(NOW.getTime() + 2 * HOUR));
  assert.equal(third.reconnectCanonical, false, "mesma credencial: sem novo pedido");
  assert.equal(db.audit.filter((r) => r.action === RECONNECT_REQUEST_ACTION).length, 2);
});
await check("R09G-5 incidentes concorrentes: 6 execuções simultâneas gravam falha e pedem reconexão, mas exatamente UMA é a canônica (uma notificação)", async () => {
  const db = fakeDb();
  const results = await Promise.all(Array.from({ length: 6 }, () => failAuth(db, credentialFingerprint("x"), null)));
  assert.equal(results.filter((r) => r.reconnectCanonical).length, 1, `canônicas: ${results.map((r) => r.reconnectCanonical)}`);
  assert.equal(pickCanonicalRequest([{ requestId: "b", createdAt: NOW.toISOString() }, { requestId: "a", createdAt: NOW.toISOString() }]).requestId, "a", "empate de horário: id menor");
  assert.equal(pickCanonicalRequest([]), null);
  assert.equal(pickCanonicalRequest([{ requestId: 1, createdAt: "x" }]), null, "registro inválido é ignorado");
});
await check("R09G-6 validação objetiva: perfil de outra conta, sem perfil ou listagem com falha NÃO contam como recuperação", () => {
  assert.deepEqual(validateRecovery({ expectedMailbox: MBX, profile: { emailAddress: "outra@example.test" }, listOk: true }), { ok: false, reason: "MAILBOX_MISMATCH" });
  assert.equal(validateRecovery({ expectedMailbox: MBX, profile: null, listOk: true }).reason, "PROFILE_MISSING");
  assert.equal(validateRecovery({ expectedMailbox: MBX, profile: { emailAddress: MBX }, listOk: false }).reason, "LIST_FAILED");
  assert.equal(validateRecovery({ expectedMailbox: MBX, profile: { emailAddress: MBX }, listOk: undefined }).ok, false, "ausência de prova não é prova");
});
await check("R09G-7 janela de retomada: parte do cursor menos a sobreposição; lacuna longa é sinalizada; além do limite exige intervenção humana", () => {
  const cursor = new Date(NOW.getTime() - 3 * HOUR);
  const w = resolveResumeWindow({ cursor, now: NOW });
  assert.equal(w.ok, true);
  assert.equal(w.start.getTime(), cursor.getTime() - RESUME_POLICY.overlapMs, "sobreposição preservada (nada perdido na fronteira)");
  assert.equal(w.gapDetected, true);
  assert.equal(w.requiresHuman, false);
  const normal = resolveResumeWindow({ cursor: new Date(NOW.getTime() - 20 * 60000), now: NOW });
  assert.equal(normal.gapDetected, false);
  const old = resolveResumeWindow({ cursor: new Date(NOW.getTime() - 45 * 24 * HOUR), now: NOW });
  assert.equal(old.exceedsLookback, true);
  assert.equal(old.requiresHuman, true);
  assert.equal(old.start.getTime(), NOW.getTime() - RESUME_POLICY.maxLookbackMs, "limitada ao teto, sem leitura indefinida");
  assert.equal(resolveResumeWindow({ cursor: "lixo", now: NOW }).ok, false);
  assert.equal(resolveResumeWindow({ cursor: new Date(NOW.getTime() + HOUR), now: NOW }).ok, false, "cursor no futuro é inválido");
});
await check("R09G-8 integração (estática): o sync usa decideProbe/credentialFingerprint, grava o fingerprint nas falhas, não imprime segredo e mascara a caixa na recuperação", () => {
  const sync = read("scripts/gmail-inbound-sync.mjs");
  assert.match(sync, /decideProbe\(\{ state: mailboxState/);
  assert.match(sync, /credentialFingerprint: currentCredentialFingerprint/);
  assert.match(sync, /Caixa \$\{shown\} RECUPERADA/, "log público da recuperação usa a caixa mascarada");
  assert.ok(!/console\.(log|error)\([^)]*process\.env\[/.test(sync), "nenhum log imprime variável de ambiente");
  assert.ok(!/console\.(log|error)\([^)]*currentCredentialFingerprint/.test(sync), "nem o fingerprint é impresso");
  const rl = read("scripts/lib/gmail-rate-limit.mjs");
  assert.match(rl, /pickCanonicalRequest/);
  // continua respeitando o Retry-After do Google: nenhum desvio no caminho de cota
  assert.match(read("scripts/lib/gmail-incident-policy.mjs"), /state\.lastFailureKind !== "AUTH"\) return \{ proceed: false, reason: "BLOQUEIO|state\.lastFailureKind !== "AUTH"\) return \{ proceed: false, reason: "BLOCKED_BACKOFF"/);
});

console.log("");
console.log(`R09 Gmail self-healing: ${passed} OK, ${failed} FAIL`);
if (failed > 0) process.exit(1);
