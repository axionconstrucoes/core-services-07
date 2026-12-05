// Regressão do KILL SWITCH (ACC_ALERT_KILL_SWITCH=true) em TODOS os caminhos de envio do ACC.
// Somente provedores SIMULADOS (contador). Sem rede, sem banco, sem e-mail real. Complementa test-alert-send-governor.mjs.
//
// Cobre: (1) todos os tipos do catálogo, com/sem governança, tipo desconhecido e configuração inválida => 0 envios ao provedor interno;
// (2) o portão de capacidade (pré-claim) nega cada tipo; (3) estrutura: ponto único de saída, sem transporte alternativo
// (SMTP/SDKs/Gmail direto), todo emissor com `governance:`; (4) workflows agendados do GitHub que chamam rotas /api/cron/* estão
// inventariados (novo workflow agendado que dispara rota de envio sem inventário => falha).
//
// Uso: node scripts/test-kill-switch-all-paths.mjs
import { readdirSync, readFileSync, statSync } from "node:fs";
import { register } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

register("./ts-module-resolver.mjs", import.meta.url);
const G = await import("../apps/web/lib/email/alert-send-governor");
const { GovernedEmailProvider, AlertSendBlockedError, checkAlertCapacity } = await import("../apps/web/lib/email/governed-email-provider");

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const P1 = "00000000-0000-4000-8000-000000000001";
let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`OK   ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error instanceof Error ? error.message : error}`);
  }
}
function assert(cond, msg = "asserção falhou") {
  if (!cond) throw new Error(msg);
}
function countingInner() {
  const inner = { calls: 0, async send() { inner.calls += 1; return { providerMessageId: "x", sentAt: new Date().toISOString() }; } };
  return inner;
}
const input = (governance) => ({ to: "teste@example.invalid", subject: "s", text: "t", ...(governance === undefined ? {} : { governance }) });
const WIDE_OPEN = { ACC_ALERT_KILL_SWITCH: "true", ACC_ALERT_ENABLED_SOURCES: "RISCO,RELATORIO_SEMANAL,CONTRATO,SLA,ACOES,SSMA,SISTEMA,CONSTRUMANAGER,AUTORIZACAO,EMAIL,ENTREGAVEIS,CRONOGRAMA,DIARIO" };
const TYPES = Object.keys(G.ALERT_TYPE_CATALOG);

await check(`catálogo: ${TYPES.length} tipos de alerta conhecidos (novo tipo exige revisar este teste)`, () => {
  assert(TYPES.length === 23, `catálogo mudou: ${TYPES.length} tipos — inclua o novo tipo na revisão do kill switch`);
});

for (const type of TYPES) {
  await check(`kill switch bloqueia ${type}: provedor interno NÃO é chamado (mesmo com todas as fontes habilitadas e prioridade CRITICAL)`, async () => {
    for (const priority of [null, "CRITICAL"]) {
      const inner = countingInner();
      const p = new GovernedEmailProvider({ inner, env: () => WIDE_OPEN });
      let err = null;
      try { await p.send(input({ type, projectId: P1, dedupKey: `k:${type}`, priority })); } catch (e) { err = e; }
      assert(err instanceof AlertSendBlockedError && err.reason === "KILL_SWITCH", `${type}/${priority}: ${err && err.message}`);
      assert(inner.calls === 0, `${type}/${priority}: o provedor interno foi chamado`);
      const cap = await checkAlertCapacity(p, { type, projectId: P1, priority });
      assert(cap.allowed === false && cap.reason === "KILL_SWITCH", `${type}: portão de capacidade permitiu (${JSON.stringify(cap)})`);
    }
  });
}

await check("kill switch bloqueia emissor SEM governança, tipo desconhecido e configuração inválida (fail-closed)", async () => {
  for (const [label, governance, env] of [
    ["sem governança", undefined, WIDE_OPEN],
    ["tipo desconhecido", { type: "NAO_EXISTE", projectId: P1 }, WIDE_OPEN],
    ["tipo nulo", { type: null, projectId: P1 }, WIDE_OPEN],
    ["KILL_SWITCH=TRUE (maiúsculo, inválido)", { type: "SYSTEM_HEALTH", projectId: P1 }, { ACC_ALERT_KILL_SWITCH: "TRUE" }],
    ["KILL_SWITCH=1 (inválido)", { type: "SYSTEM_HEALTH", projectId: P1 }, { ACC_ALERT_KILL_SWITCH: "1" }],
    ["KILL_SWITCH=yes (inválido)", { type: "SYSTEM_HEALTH", projectId: P1 }, { ACC_ALERT_KILL_SWITCH: "yes" }],
  ]) {
    const inner = countingInner();
    const p = new GovernedEmailProvider({ inner, env: () => env });
    let blocked = false;
    try { await p.send(input(governance)); } catch (e) { blocked = e instanceof AlertSendBlockedError; }
    assert(blocked && inner.calls === 0, `${label}: não bloqueou ou chamou o provedor interno`);
  }
});

await check("sanidade (anti falso-positivo): com kill switch=false e fonte habilitada, o envio de tipo válido PASSA ao provedor interno", async () => {
  const inner = countingInner();
  const p = new GovernedEmailProvider({ inner, env: () => ({ ACC_ALERT_KILL_SWITCH: "false", ACC_ALERT_ENABLED_SOURCES: "SISTEMA" }) });
  await p.send(input({ type: "SYSTEM_HEALTH", projectId: P1, dedupKey: "k" }));
  assert(inner.calls === 1, "o teste não distingue bloqueio de ausência de envio");
});

// ------------------------------------------------------------------ estrutural
function walk(dir, out = []) {
  for (const n of readdirSync(dir)) {
    if (n === "node_modules" || n === ".next") continue;
    const p = path.join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mjs)$/.test(n)) out.push(p);
  }
  return out;
}
const rel = (f) => path.relative(repoRoot, f).replace(/\\/g, "/");
const appFiles = walk(path.join(repoRoot, "apps/web")).filter((f) => !/\.test\./.test(f));
// Remove comentários de linha/bloco para que menções em texto não contem como uso de código.
const read = (f) => readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

await check("estrutural: nenhum transporte de e-mail alternativo (nodemailer, SMTP, Resend, SendGrid, Mailgun, AWS SES, Postmark) em apps/web", () => {
  const offenders = appFiles.filter((f) => /from\s+["'](nodemailer|resend|@sendgrid\/mail|mailgun(\.js)?|@aws-sdk\/client-ses|postmark)["']|require\(["'](nodemailer|resend)["']\)|createTransport\(/.test(read(f)));
  assert(offenders.length === 0, offenders.map(rel).join(", "));
});

await check("estrutural: a API de envio do Gmail (messages/send) só é usada dentro de gmail-email-provider.ts", () => {
  const offenders = appFiles.filter((f) => !/gmail-email-provider\.ts$/.test(f) && /messages\/send|users\.messages\.send/.test(read(f)));
  assert(offenders.length === 0, offenders.map(rel).join(", "));
});

await check("estrutural: `new GmailEmailProvider(` só em get-email-provider.ts e o resultado é SEMPRE embrulhado pelo GovernedEmailProvider", () => {
  const offenders = appFiles.filter((f) => !/(get-email-provider|gmail-email-provider)\.ts$/.test(f) && /new GmailEmailProvider\(/.test(read(f)));
  assert(offenders.length === 0, offenders.map(rel).join(", "));
  const src = read(path.join(repoRoot, "apps/web/lib/email/get-email-provider.ts"));
  assert(/return new GovernedEmailProvider\(/.test(src) && !/return inner/.test(src), "getEmailProvider() pode devolver o provedor sem governador");
});

await check("estrutural: todo `.send({` de e-mail declara `governance:` (um emissor sem governança seria bloqueado, mas deve estar classificado)", () => {
  const bad = [];
  for (const f of appFiles.filter((x) => /\.ts$/.test(x) && !/(gmail-email-provider|fake-email-provider|governed-email-provider)\.ts$/.test(x))) {
    const src = read(f);
    for (const m of src.matchAll(/(?:provider|emailProvider)\.send\(\{/g)) {
      const window = src.slice(m.index, m.index + 1800);
      if (!/governance\s*[:,}]/.test(window)) bad.push(`${rel(f)}@${m.index}`);
    }
  }
  assert(bad.length === 0, bad.join(", "));
});

await check("estrutural: rotas /api/cron/* nunca instanciam provedor próprio (só getEmailProvider())", () => {
  const routes = appFiles.filter((f) => /app\/api\/cron\/.+\/route\.ts$/.test(f.replace(/\\/g, "/")));
  assert(routes.length >= 5, `rotas cron encontradas: ${routes.length}`);
  for (const f of routes) {
    const src = read(f);
    // FakeEmailProvider é permitido (dry-run: nunca envia); o transporte real só nasce em getEmailProvider().
    assert(!/new GmailEmailProvider\(/.test(src), `${rel(f)} instancia o provedor Gmail diretamente`);
  }
});

// ------------------------------------------------------------------ workflows agendados
await check("workflows: todo workflow COM schedule que chama /api/cron/* está inventariado; novos exigem revisão explícita", () => {
  const dir = path.join(repoRoot, ".github/workflows");
  // Inventário revisado em 05/12/2026. 'guard' = respeita ACC_SCHEDULER_PG_CRON_ENABLED (pg_cron como agendador único).
  // alert-reminders e contract-alert-batches NÃO têm guard nem equivalente no pg_cron (sem heartbeat): hoje estão desabilitados no GitHub
  // (disabled_manually) e a rota passa pelo governador. Se forem reabilitados, o kill switch os bloqueia; não há duplicidade com pg_cron.
  const INVENTORY = {
    "alert-reminders.yml": { guard: false, concurrency: true },
    "contract-alert-batches.yml": { guard: false, concurrency: true },
    "ssma-notifications.yml": { guard: true },
    "weekly-schedule-email-ingestion.yml": { guard: true },
  };
  const found = [];
  for (const f of readdirSync(dir).filter((n) => /\.ya?ml$/.test(n))) {
    const src = readFileSync(path.join(dir, f), "utf8");
    if (/^\s*schedule:/m.test(src) && /\/api\/cron\//.test(src)) found.push([f, src]);
  }
  assert(found.length === Object.keys(INVENTORY).length, `inventário desatualizado: ${found.map(([f]) => f).join(", ")}`);
  for (const [f, src] of found) {
    const inv = INVENTORY[f];
    assert(inv, `workflow agendado novo que chama rota cron sem inventário: ${f}`);
    assert(/ACC_SCHEDULER_PG_CRON_ENABLED/.test(src) === inv.guard, `${f}: guarda do pg_cron mudou (esperado guard=${inv.guard})`);
    if (inv.concurrency) assert(/concurrency:[\s\S]*cancel-in-progress:\s*false/.test(src), `${f}: sem concurrency (risco de execuções sobrepostas)`);
  }
});

await check("workflows: pilot-single-alert e risk-alerts-weg-dry-run não têm schedule (somente manual) e rodam só em main", () => {
  for (const f of ["pilot-single-alert.yml", "risk-alerts-weg-dry-run.yml"]) {
    const src = readFileSync(path.join(repoRoot, ".github/workflows", f), "utf8");
    assert(!/^\s*schedule:/m.test(src), `${f} tem schedule`);
    assert(/github\.ref == 'refs\/heads\/main'/.test(src), `${f} não restringe a main`);
  }
});

console.log(`\n${passed} OK, ${failed} falha(s)`);
process.exit(failed ? 1 : 0);
