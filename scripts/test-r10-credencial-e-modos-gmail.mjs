// R10 — (1) classificador de credencial (nunca vaza o valor; fixtures sintéticos montados em tempo de execução)
//       (2) recuperação do Gmail nos modos OAUTH_USUARIO (padrão), PER_MAILBOX e DOMAIN_DELEGATION e lacunas > 30 dias.
// Sem rede, Gmail, Supabase ou IA. Uso: node scripts/test-r10-credencial-e-modos-gmail.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classifyCredential } from "./lib/credential-classifier.mjs";
import { decideProbe, credentialFingerprint, resolveResumeWindow } from "./lib/gmail-incident-policy.mjs";
import { resolveDelegatedReadWindow } from "./lib/gmail-mailbox-gate.mjs";
import { resolvePerMailboxWindow, nextCursor } from "./lib/gmail-per-mailbox.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = (rel) => readFileSync(path.join(here, "..", rel), "utf8");
let passed = 0, failed = 0;
async function check(id, fn) { try { await fn(); console.log(`OK   ${id}`); passed += 1; } catch (e) { console.log(`FAIL ${id}\n     ${e.message}`); failed += 1; } }
const rep = (c, n) => c.repeat(n);
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (payload) => `${b64u({ alg: "HS256", typ: "JWT" })}.${b64u(payload)}.${rep("s", 20)}`;
const DAY = 24 * 3600 * 1000;

await check("R10K-1 classifica cada família de credencial pelo formato (fixtures sintéticos)", () => {
  const cases = [
    [`ghp_${rep("A", 36)}`, "GITHUB_TOKEN"], [`github_pat_${rep("B", 50)}`, "GITHUB_TOKEN"], [`1//${rep("c", 40)}`, "GOOGLE_OAUTH_REFRESH_TOKEN"],
    [`ya29.${rep("d", 50)}`, "GOOGLE_OAUTH_ACCESS_TOKEN"], [`GOCSPX-${rep("e", 28)}`, "GOOGLE_OAUTH_CLIENT_SECRET"], [`AIza${rep("f", 35)}`, "GOOGLE_API_KEY"],
    [`sb_secret_${rep("g", 30)}`, "SUPABASE_SECRET_KEY"], [`sb_publishable_${rep("h", 30)}`, "SUPABASE_PUBLISHABLE_KEY"], [`sk-ant-${rep("i", 40)}`, "ANTHROPIC_API_KEY"],
    [`sk-proj-${rep("j", 40)}`, "OPENAI_API_KEY"], [`vcp_${rep("k", 30)}`, "VERCEL_TOKEN"], ["-----" + "BEGIN PRIVATE KEY-----\nxx", "PRIVATE_KEY_PEM"],
    [jwt({ role: "service_role", iss: "supabase" }), "SUPABASE_SERVICE_ROLE_JWT"], [jwt({ role: "anon", iss: "supabase" }), "SUPABASE_ANON_JWT"],
    [jwt({ sub: "x" }), "JWT_UNKNOWN"], ["segredo-proprio-qualquer", "UNKNOWN"], ["", "EMPTY"],
  ];
  for (const [value, cls] of cases) assert.equal(classifyCredential(value).cls, cls, `esperado ${cls}`);
  assert.equal(classifyCredential(jwt({ role: "service_role" })).critical, true);
  assert.equal(classifyCredential(jwt({ role: "anon" })).critical, false);
});

await check("R10K-2 a saída NUNCA contém o valor (nem trechos) e o fingerprint é estável e curto", () => {
  const secret = `ghp_${rep("Z", 20)}${rep("Q", 16)}`;
  const out = JSON.stringify(classifyCredential(secret));
  assert.ok(!out.includes(secret) && !out.includes("ZZZZZ") && !out.includes("QQQQQ"));
  const again = classifyCredential(secret);
  assert.equal(again.fingerprint, classifyCredential(secret).fingerprint);
  assert.match(again.fingerprint, /^[0-9a-f]{8}$/);
  assert.notEqual(classifyCredential(`${secret}x`).fingerprint, again.fingerprint);
  const cli = src("scripts/acc-classify-credential.mjs");
  assert.ok(cli.includes("process.stdin") && !/process\.argv\[2\]/.test(cli), "lê só da entrada padrão (não de argumento)");
  assert.ok(!/console\.log\([^)]*\bdata\b/.test(cli.replace(/data\.split/g, "")), "não imprime a entrada");
});

await check("R10K-3 OAUTH_USUARIO (padrão): credencial nova libera UMA sonda; sem credencial nova permanece isolada; cota nunca antecipada", () => {
  const fp = credentialFingerprint(`1//${rep("o", 40)}`), fp2 = credentialFingerprint(`1//${rep("p", 40)}`);
  assert.equal(decideProbe({ state: { blocked: true, lastFailureKind: "AUTH", credentialFingerprint: fp }, currentFingerprint: fp2 }).reason, "CREDENTIAL_CHANGED");
  assert.equal(decideProbe({ state: { blocked: true, lastFailureKind: "AUTH", credentialFingerprint: fp }, currentFingerprint: fp }).proceed, false);
  assert.equal(decideProbe({ state: { blocked: true, lastFailureKind: "QUOTA", credentialFingerprint: fp }, currentFingerprint: fp2, forceProbe: true }).proceed, false);
});

await check("R10K-4 PER_MAILBOX e DELEGATION: sem fingerprint, só a sonda forçada pelo operador libera o isolamento AUTH (limitação declarada)", () => {
  const state = { blocked: true, lastFailureKind: "AUTH", credentialFingerprint: null };
  assert.equal(decideProbe({ state, currentFingerprint: null }).proceed, false);
  assert.equal(decideProbe({ state, currentFingerprint: null, forceProbe: true }).reason, "OPERATOR_FORCED");
  const s = src("scripts/gmail-inbound-sync.mjs");
  assert.ok(/!PER_MAILBOX && !DELEGATION \? credentialFingerprint/.test(s), "fingerprint só no modo padrão (documentado)");
  assert.ok(/ACC_GMAIL_FORCE_PROBE/.test(s));
});

await check("R10K-5 lacuna de 45 dias, DELEGATION: lê do cursor até agora numa janela (nenhuma omissão)", () => {
  const now = new Date("2026-12-12T12:00:00Z"), cursor = new Date(now.getTime() - 45 * DAY);
  const w = resolveDelegatedReadWindow({ last_sync_at: cursor.toISOString(), period_start: new Date(now.getTime() - 400 * DAY).toISOString() }, { now });
  assert.ok(w.overlapStart <= cursor && w.end.getTime() === now.getTime());
});

await check("R10K-6 lacuna de 45 dias, PER_MAILBOX: fatias de 7 dias, cursor monotônico, cobertura contínua até o presente (nenhuma omissão)", () => {
  const now = new Date("2026-12-12T12:00:00Z");
  let cursor = new Date(now.getTime() - 45 * DAY).toISOString();
  const start0 = new Date(cursor);
  let covered = new Date(start0), runs = 0;
  while (runs < 20) {
    const w = resolvePerMailboxWindow({ last_sync_at: cursor, period_start: new Date(now.getTime() - 400 * DAY).toISOString() }, { now, maxWindowDays: 7 });
    assert.ok(w.overlapStart <= covered, "cada fatia começa antes (ou no) fim da anterior: sem buraco");
    covered = new Date(Math.max(covered.getTime(), w.end.getTime()));
    const next = nextCursor(w);
    assert.ok(new Date(next) >= new Date(cursor), "cursor nunca recua");
    cursor = next; runs += 1;
    if (!w.capped) break;
  }
  assert.equal(covered.getTime(), now.getTime());
  assert.ok(runs >= 7 && runs <= 8, `45 dias / 7 = ${runs} execuções`);
});

await check("R10K-7 modo padrão: janela vai de last_sync_at-10min até agora, SEM teto de 30 dias (nenhuma omissão); a política 'resolveResumeWindow' é só consultiva", () => {
  const s = src("scripts/gmail-inbound-sync.mjs");
  assert.ok(/new Date\(config\.last_sync_at\)/.test(s) && /lastSyncAt\.getTime\(\) -\s*10 \* 60 \* 1000/.test(s));
  assert.ok(!/resolveResumeWindow/.test(s), "R10: não aplicado ao sync (aplicar o teto de 30 d OMITIRIA mensagens)");
  const w = resolveResumeWindow({ cursor: new Date("2026-10-28T12:00:00Z"), now: new Date("2026-12-12T12:00:00Z") });
  assert.equal(w.exceedsLookback, true, "a função sinaliza lacuna > 30 d (aviso humano), sem ser usada para cortar a leitura");
  assert.ok(/nextPageToken/.test(s), "listagem paginada");
});

console.log(`\nR10 credencial e modos Gmail: ${passed} OK, ${failed} FAIL`);
process.exit(failed ? 1 : 0);
