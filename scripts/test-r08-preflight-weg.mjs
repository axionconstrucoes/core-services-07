// R08-F — pré-voo e critérios de abortagem (puro, somente leitura). Uso: node scripts/test-r08-preflight-weg.mjs
import { register } from "node:module";
register("./ts-module-resolver.mjs", import.meta.url);
const { parseGovernorConfig } = await import("../apps/web/lib/email/alert-send-governor");
const P = await import("./lib/preflight-weg.mjs");
let passed = 0, failed = 0;
async function check(id, fn) { try { await fn(); passed += 1; console.log(`OK   ${id}`); } catch (e) { failed += 1; console.log(`FAIL ${id}\n     ${e.message}`); } }
const assert = (c, m = "asserção falhou") => { if (!c) throw new Error(m); };
const PROJ = "00000000-0000-4000-8000-000000000001";
const SAFE = { ACC_ALERT_KILL_SWITCH: "true", ACC_OUTBOUND_MODE: "pilot" };
const WIN = { ACC_ALERT_KILL_SWITCH: "false", ACC_OUTBOUND_MODE: "pilot", ACC_PILOT_SINGLE_ALERT_CASE_ID: "x", ACC_PILOT_SINGLE_ALERT_RECIPIENT_ID: "y", ACC_ALERT_ENABLED_SOURCES: "RISCO", ACC_ALERT_ENABLED_TYPES: "RISK_PILOT_SINGLE", ACC_ALERT_MAX_PER_HOUR: "1", ACC_ALERT_MAX_PER_DAY: "1", ACC_ALERT_CRITICAL_RESERVE_PER_HOUR: "0", ACC_ALERT_CRITICAL_RESERVE_PER_DAY: "0", ACC_ALERT_BATCH_SIZE: "1", ACC_ALERT_ENABLED_PROJECTS: PROJ, ACC_ALERT_DYNAMIC_CONTROL: "enforce" };
// Evidência (remota) de que a versão que o workflow executa aplica a retenção de risco/por item e SSMA (JOB-2).
const HOLD = { workflowRunHeadSha: "a4f98919", mainHeadSha: "a4f98919", riskAndItemLogLine: true, ssmaLogLine: true };
const VARS = { schedulerPgCron: "true", weeklyReportsEnabled: "false", repliesHoldIncludesPilot: true };
const base = { outbox: { total: 37, byStatus: { SUPPRESSED: 28, SENT: 7, SKIPPED: 1, PENDING: 1 } }, uncertainCount: 0, jobs: { activeIds: [6, 8, 9, 10, 12, 13] }, deployment: { state: "READY", activeCommits: ["a4f98919"], commit: "a4f98919" }, workflows: { pilotSingleEnabled: false }, gmail: { reynaldo: "OPERACIONAL", crm: "OPERACIONAL" }, credentialRevoked: true };
const run = (stage, env, snapshot = base, extra = {}) => P.evaluatePreflight({ stage, env, config: parseGovernorConfig(env), snapshot, git: { head: "a4f98919", clean: true, dirtyCount: 0, publishedContainsHead: true, mainRef: "a4f98919" }, dns: { spf: true, dkim: true, dmarc: true, dmarcPolicy: "quarantine", mx: true }, ...extra });
const st = (r, id) => r.results.find((x) => x.id === id)?.status;

await check("R08F-1 PRE_VOO e DRY_RUN: Kill Switch ligado, sem armamento, baseline da outbox => GO; sem exigir evidência de envio", () => {
  for (const stage of ["PRE_VOO", "DRY_RUN"]) { const r = run(stage, SAFE); assert(r.summary.FAIL === 0, JSON.stringify(r.results.filter((x) => x.status === "FAIL"))); assert(r.go); assert(!r.results.some((x) => x.id.startsWith("EVL"))); }
});
await check("R08F-2 PRE_VOO com Kill Switch desligado ou envio armado => FAIL", () => {
  assert(st(run("PRE_VOO", { ...SAFE, ACC_ALERT_KILL_SWITCH: "false" }), "KS-1") === "FAIL");
  assert(st(run("DRY_RUN", { ...SAFE, ACC_PILOT_SINGLE_ALERT_CASE_ID: "x" }), "ARM-1") === "FAIL");
});
await check("R08F-3 ENVIO: configuração exata da janela 1 (RISCO, RISK_PILOT_SINGLE, 1/h, 1/dia, reserva 0, lote 1, 1 projeto, dinâmico) => GO", () => {
  // Estado real da janela: workflow do envio único habilitado e job 13 contido para o projeto (D2) durante o envio.
  const r = run("ENVIO", WIN, { ...base, workflows: { pilotSingleEnabled: true }, workflowVars: VARS, repliesHold: HOLD });
  assert(r.go, JSON.stringify(r.results.filter((x) => x.status !== "PASS")));
  const noHold = run("ENVIO", WIN, { ...base, workflows: { pilotSingleEnabled: true }, workflowVars: { schedulerPgCron: "true", weeklyReportsEnabled: "false" } });
  assert(st(noHold, "JOB-2") === "WARN" && !noHold.go, "sem retenção do job 13 a etapa de ENVIO não é GO");
});
await check("R08F-4 ENVIO: cada desvio da janela vira FAIL (fonte extra, RELATORIO_SEMANAL, tipo ausente, limite 2, sem dinâmico, sem projeto)", () => {
  const cases = [[{ ACC_ALERT_ENABLED_SOURCES: "RISCO,EMAIL" }, "SRC-1"], [{ ACC_ALERT_ENABLED_SOURCES: "RISCO,RELATORIO_SEMANAL" }, "SRC-2"], [{ ACC_ALERT_ENABLED_TYPES: undefined }, "TYP-1"], [{ ACC_ALERT_MAX_PER_HOUR: "2" }, "LIM-1"], [{ ACC_ALERT_DYNAMIC_CONTROL: undefined }, "DYN-1"], [{ ACC_ALERT_ENABLED_PROJECTS: undefined }, "PRJ-1"], [{ ACC_ALERT_KILL_SWITCH: "true" }, "KS-1"], [{ ACC_PILOT_SINGLE_ALERT_CASE_ID: undefined }, "ARM-1"]];
  for (const [patch, id] of cases) { const r = run("ENVIO", { ...WIN, ...patch }); assert(st(r, id) === "FAIL", `${id}: ${st(r, id)}`); assert(!r.go); }
});
await check("R08F-5 D1: ACC_EMAIL_REPLY_CONFIRMATIONS_ENABLED=true é rejeitado em qualquer etapa", () => {
  for (const stage of ["PRE_VOO", "ENVIO"]) assert(st(run(stage, { ...(stage === "ENVIO" ? WIN : SAFE), ACC_EMAIL_REPLY_CONFIRMATIONS_ENABLED: "true" }), "D1-1") === "FAIL");
});
await check("R08F-6 configuração inválida => FAIL em qualquer etapa", () => { assert(st(run("PRE_VOO", { ...SAFE, ACC_ALERT_MAX_PER_HOUR: "abc" }), "CFG-1") === "FAIL"); });
await check("R08F-7 POS_ENVIO: transição por ID do caso A (PENDING -> SENT, mesma linha, 37 -> 37, SENT 8, PENDING 0), 1 em Enviados, To/Cc/Bcc, Event Ledger", () => {
  const after = { ...base, outbox: { total: 37, byStatus: { SUPPRESSED: 28, SENT: 8, SKIPPED: 1, PENDING: 0 } }, caseRow: { id: P.CASE_A_OUTBOX_ID, status: "SENT", attemptCount: 1, providerMessageIdPresent: true }, messagesInSent: 1, recipients: { to: "reynaldo@axion.com.br", cc: "crm@axion.com.br", bcc: null }, ledger: { emailSent: 1, pilotRun: 1 } };
  const r = run("POS_ENVIO", SAFE, after); assert(r.go, JSON.stringify(r.results.filter((x) => x.status === "FAIL")));
});
await check("R08F-8 POS_ENVIO: linha nova no lugar da transição, 2 mensagens, Bcc, ledger duplicado ou UNCERTAIN => FAIL", () => {
  const ok = { ...base, outbox: { total: 37, byStatus: { SUPPRESSED: 28, SENT: 8, SKIPPED: 1, PENDING: 0 } }, caseRow: { id: P.CASE_A_OUTBOX_ID, status: "SENT", attemptCount: 1, providerMessageIdPresent: true }, messagesInSent: 1, recipients: { to: "reynaldo@axion.com.br", cc: "crm@axion.com.br", bcc: null }, ledger: { emailSent: 1, pilotRun: 1 } };
  const bad = [
    [{ outbox: { total: 38, byStatus: { SUPPRESSED: 28, SENT: 8, SKIPPED: 1, PENDING: 1 } } }, "OBX-2"],
    [{ caseRow: { ...ok.caseRow, id: "outra" } }, "OBX-1"], [{ caseRow: { ...ok.caseRow, attemptCount: 2 } }, "OBX-1"],
    [{ messagesInSent: 2 }, "OBX-3"], [{ recipients: { ...ok.recipients, bcc: "x@y.z" } }, "OBX-4"],
    [{ ledger: { emailSent: 2, pilotRun: 1 } }, "EVL-1"], [{ uncertainCount: 1 }, "UNC-1"],
  ];
  for (const [patch, id] of bad) { const r = run("POS_ENVIO", SAFE, { ...ok, ...patch }); assert(st(r, id) === "FAIL", `${id}: ${st(r, id)}`); assert(!r.go); }
});
await check("R08F-9 ENCERRAMENTO: exige desarme (sem envio único armado, Kill Switch ligado, workflow desabilitado)", () => {
  assert(run("ENCERRAMENTO", SAFE, { ...base, outbox: { total: 37, byStatus: { SUPPRESSED: 28, SENT: 8, SKIPPED: 1, PENDING: 0 } } }).summary.FAIL >= 1, "baseline mudou: esperado FAIL fora do POS_ENVIO");
  assert(st(run("ENCERRAMENTO", WIN), "KS-1") === "FAIL" && st(run("ENCERRAMENTO", WIN), "ARM-1") === "FAIL");
  assert(st(run("ENCERRAMENTO", SAFE, { ...base, workflows: { pilotSingleEnabled: true } }), "WF-1") === "FAIL");
});
await check("R08F-10 sem snapshot/DNS: itens viram NOT_RUN (nunca PASS presumido); ENVIO não é GO com NOT_RUN/WARN", () => {
  const r = P.evaluatePreflight({ stage: "ENVIO", env: WIN, config: parseGovernorConfig(WIN), snapshot: null, git: null, dns: null });
  assert(r.summary.NOT_RUN >= 6 && !r.go);
});
await check("R08F-11 SPF/DKIM ausentes: WARN antes da janela e FAIL na etapa de ENVIO (bloqueio crítico do piloto)", () => {
  const noDns = { spf: false, dkim: false, dmarc: true, dmarcPolicy: "none", mx: true };
  const pre = run("PRE_VOO", SAFE, base, { dns: noDns }); assert(st(pre, "DNS-1") === "WARN" && st(pre, "DNS-2") === "WARN" && st(pre, "DNS-3") === "WARN");
  const send = run("ENVIO", WIN, base, { dns: noDns }); assert(st(send, "DNS-1") === "FAIL" && !send.go);
});
await check("R08F-12 credencial exposta não confirmada => NOT_RUN; confirmada como não revogada => FAIL", () => {
  assert(st(run("PRE_VOO", SAFE, { ...base, credentialRevoked: undefined }), "CRD-1") === "NOT_RUN");
  assert(st(run("PRE_VOO", SAFE, { ...base, credentialRevoked: false }), "CRD-1") === "FAIL");
});
await check("R08F-13 job 13 ativo sem retenção seletiva => WARN (D2); jobs inesperados => FAIL", () => {
  const job2 = (patch, env = SAFE) => st(run("PRE_VOO", env, { ...base, workflowVars: VARS, repliesHold: HOLD, ...patch }), "JOB-2");
  assert(job2({ repliesHold: undefined }) === "WARN", "sem evidência");
  assert(job2({ repliesHold: undefined }, { ...SAFE, ACC_REPLIES_HOLD_PROJECT_IDS: PROJ }) === "WARN", "variável local sozinha não prova contenção");
  assert(job2({}) === "PASS", "evidência completa");
  for (const patch of [{ ssmaLogLine: false }, { riskAndItemLogLine: false }, { workflowRunHeadSha: "1111111a" }, { workflowRunHeadSha: undefined }, { mainHeadSha: undefined }]) assert(job2({ repliesHold: { ...HOLD, ...patch } }) === "WARN", JSON.stringify(patch));
  assert(job2({ workflowVars: { ...VARS, repliesHoldIncludesPilot: false } }) === "WARN", "variável remota sem o piloto");
  assert(job2({ jobs: { activeIds: [6, 8] }, repliesHold: undefined }) === "PASS", "job 13 inativo");
  assert(st(run("PRE_VOO", SAFE, { ...base, jobs: { activeIds: [1, 6, 13] } }), "JOB-1") === "FAIL");
});
await check("R08F-14 nenhum valor de variável aparece no relatório", () => {
  const r = run("ENVIO", { ...WIN, ACC_PILOT_SINGLE_ALERT_CASE_ID: "VALOR-SECRETO-123", ACC_PILOT_SINGLE_ALERT_RECIPIENT_ID: "OUTRO-SEGREDO-456" });
  assert(!JSON.stringify(r).includes("SECRETO") && !JSON.stringify(r).includes("SEGREDO"));
});
await check("R08F-15 abortagem: cada critério do R08 dispara parada com a sequência conter -> não retentar -> preservar -> desarmar -> confirmar -> relatar", () => {
  const keys = ["recipientOutsideAllowlist", "bccPresent", "baselineDivergence", "ambiguousTimeout", "failedOrUncertainInWindow", "duplicate", "unexpectedGovernorError", "sourceOrTypeUnauthorized", "monitoringLost", "containmentFailed", "windowExpired"];
  for (const k of keys) { const a = P.evaluateAbort({ [k]: true }); assert(a.abort && a.reasons.length === 1, k); assert(a.then[0] === "conter" && a.then.includes("não retentar") && a.then.includes("desarmar")); }
  assert(P.evaluateAbort({ messagesSent: 2 }).abort && !P.evaluateAbort({ messagesSent: 1 }).abort && !P.evaluateAbort({}).abort);
});
await check("R08F-16 variáveis do GitHub Actions: pg_cron como agendador único; ACC_WEEKLY_REPORTS_ENABLED decide se o job 13 age", () => {
  assert(st(run("PRE_VOO", SAFE, { ...base, workflowVars: { schedulerPgCron: "true", weeklyReportsEnabled: "false" } }), "VAR-1") === "PASS");
  assert(st(run("PRE_VOO", SAFE, { ...base, workflowVars: { schedulerPgCron: "false", weeklyReportsEnabled: "false" } }), "VAR-1") === "FAIL");
  assert(st(run("PRE_VOO", SAFE, { ...base, workflowVars: { schedulerPgCron: "true", weeklyReportsEnabled: "true" } }), "VAR-2") === "WARN");
  assert(st(run("PRE_VOO", SAFE, { ...base, workflowVars: { schedulerPgCron: "true", weeklyReportsEnabled: "false" } }), "VAR-2") === "PASS");
  assert(st(run("PRE_VOO", SAFE), "VAR-1") === "NOT_RUN");
});
await check("R08F-22 VAR-2: com respostas semanais ligadas só fecha com JOB-2 comprovado no commit vigente; evidência ausente/desatualizada mantém WARN", () => {
  const on = { ...VARS, weeklyReportsEnabled: "true" };
  const v2 = (patch, opts = {}) => st(run("PRE_VOO", SAFE, { ...base, workflowVars: on, repliesHold: HOLD, ...patch }, opts), "VAR-2");
  assert(v2({}) === "PASS", "retenção completa no commit vigente");
  assert(v2({ repliesHold: undefined }) === "WARN", "sem evidência");
  for (const patch of [{ ssmaLogLine: false }, { riskAndItemLogLine: false }, { workflowRunHeadSha: undefined }, { mainHeadSha: undefined }]) assert(v2({ repliesHold: { ...HOLD, ...patch } }) === "WARN", JSON.stringify(patch));
  assert(v2({ repliesHold: { ...HOLD, workflowRunHeadSha: "1111111a" } }) === "WARN", "run de outro commit que não o da main");
  assert(v2({ workflowVars: { ...on, repliesHoldIncludesPilot: false } }) === "WARN", "variável remota sem o piloto");
  assert(v2({ jobs: undefined }) === "WARN", "jobs não informados");
  assert(v2({ jobs: { activeIds: [6, 8] } }) === "WARN", "job 13 inativo não fecha o aviso por presunção");
  const git = { head: "bbbbbbb1234", clean: true, dirtyCount: 0, publishedContainsHead: true, mainRef: "bbbbbbb" };
  assert(v2({ repliesHold: { ...HOLD, workflowRunHeadSha: "bbbbbbb1", mainHeadSha: "bbbbbbb1" } }, { git }) === "PASS", "run do commit candidato");
  assert(v2({}, { git }) === "WARN", "run de commit anterior ao candidato (desatualizada)");
  assert(st(run("ENVIO", WIN, { ...base, workflows: { pilotSingleEnabled: true }, workflowVars: on }), "VAR-2") === "WARN");
});
await check("R09P-1 coexistência de deployments (DEP-2): commit divergente reprova o envio, só avisa antes; sem informação = NOT_RUN", () => {
  const git = { head: "abcdef1234567890", clean: true, dirtyCount: 0, publishedContainsHead: true, mainRef: "abcdef1" };
  const mk = (commits) => ({ ...base, deployment: { state: "READY", commit: "abcdef1234567890", activeCommits: commits } });
  assert(st(run("PRE_VOO", SAFE, mk(["abcdef1", "abcdef1234567890"]), { git }), "DEP-2") === "PASS");
  assert(st(run("PRE_VOO", SAFE, mk(["abcdef1", "1111111aaaa"]), { git }), "DEP-2") === "WARN");
  assert(st(run("ENVIO", WIN, mk(["abcdef1", "1111111aaaa"]), { git }), "DEP-2") === "FAIL");
  assert(st(run("PRE_VOO", SAFE, { ...base, deployment: { state: "READY", commit: "abcdef1234567890" } }, { git }), "DEP-2") === "NOT_RUN");
});
console.log(`\nR08 pré-voo: ${passed} OK, ${failed} FAIL`);
if (failed > 0) process.exit(1);
