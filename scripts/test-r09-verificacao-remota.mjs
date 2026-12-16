// R09 — Verificação remota SOMENTE LEITURA (GitHub Actions) e integração com o pré-voo. Fetch simulado: sem rede.
// Uso: node scripts/test-r09-verificacao-remota.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectGithubSnapshot, parseRepo } from "./lib/remote-readonly.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
let passed = 0, failed = 0;
async function check(id, fn) { try { await fn(); console.log(`OK   ${id}`); passed += 1; } catch (e) { console.log(`FAIL ${id}\n     ${e.message}`); failed += 1; } }
const TOKEN = "ghp_TOKEN_FICTICIO_DE_TESTE_0000000000000000";
function fakeFetch({ vars, wfs, varsStatus = 200, wfsStatus = 200 }) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, method: init.method, auth: init.headers.Authorization });
    const isVars = url.includes("/variables");
    const status = isVars ? varsStatus : wfsStatus;
    return { ok: status === 200, status, json: async () => (isVars ? vars : wfs) };
  };
  impl.calls = calls;
  return impl;
}
const VARS = { variables: [{ name: "ACC_SCHEDULER_PG_CRON_ENABLED", value: "true" }, { name: "ACC_WEEKLY_REPORTS_ENABLED", value: "false" }, { name: "ACC_REPLIES_HOLD_PROJECT_IDS", value: "segredo-lista-de-projetos" }] };
const WFS = { workflows: [
  { path: ".github/workflows/pilot-single-alert.yml", state: "disabled_manually" },
  { path: ".github/workflows/weekly-schedule-email-ingestion.yml", state: "active" },
  { path: ".github/workflows/risk-alerts-weg-dry-run.yml", state: "disabled_manually" },
  { path: ".github/workflows/gmail-inbound-sync.yml", state: "active" },
] };

await check("R09R-1 parseRepo descarta credenciais embutidas na URL e aceita https/ssh", () => {
  assert.deepEqual(parseRepo("https://usuario:SEGREDO@github.com/org/repo.git"), { owner: "org", repo: "repo" });
  assert.deepEqual(parseRepo("git@github.com:org/repo.git"), { owner: "org", repo: "repo" });
  assert.equal(parseRepo("https://exemplo.test/x"), null);
  assert.ok(!JSON.stringify(parseRepo("https://usuario:SEGREDO@github.com/org/repo.git")).includes("SEGREDO"));
});
await check("R09R-2 sem token: NOT_RUN com os comandos manuais; nenhuma chamada de rede", async () => {
  const f = fakeFetch({ vars: VARS, wfs: WFS });
  const r = await collectGithubSnapshot({ token: "", owner: "o", repo: "r", fetchImpl: f });
  assert.equal(r.status, "NOT_RUN"); assert.ok(r.manual.length >= 2); assert.equal(f.calls.length, 0);
});
await check("R09R-3 com token: SOMENTE GET, mapeia variáveis e estado dos workflows; o token nunca aparece no resultado", async () => {
  const f = fakeFetch({ vars: VARS, wfs: WFS });
  const r = await collectGithubSnapshot({ token: TOKEN, owner: "o", repo: "r", fetchImpl: f });
  assert.equal(r.status, "OK");
  assert.ok(f.calls.length === 2 && f.calls.every((c) => c.method === "GET"));
  assert.deepEqual([r.workflowVars.schedulerPgCron, r.workflowVars.weeklyReportsEnabled, r.workflowVars.repliesHoldConfigured], ["true", "false", true]);
  assert.equal(r.workflows.pilotSingleEnabled, false);
  assert.equal(r.workflows.states.weeklyIngestion, "active");
  assert.equal(r.workflows.states.alertReminders, "not_found");
  assert.ok(r.workflows.suspended.includes("pilot-single-alert.yml:disabled_manually"));
  const dump = JSON.stringify(r);
  assert.ok(!dump.includes(TOKEN) && !dump.includes("segredo-lista-de-projetos"), "nem token nem a lista de projetos retidos vazam");
});
await check("R09R-4 variável ausente vira 'unset' (nunca presumida); recusa de acesso vira ERROR sem inventar dados", async () => {
  const r = await collectGithubSnapshot({ token: TOKEN, owner: "o", repo: "r", fetchImpl: fakeFetch({ vars: { variables: [] }, wfs: WFS }) });
  assert.deepEqual([r.workflowVars.schedulerPgCron, r.workflowVars.weeklyReportsEnabled, r.workflowVars.repliesHoldConfigured], ["unset", "unset", false]);
  const denied = await collectGithubSnapshot({ token: TOKEN, owner: "o", repo: "r", fetchImpl: fakeFetch({ varsStatus: 403, wfsStatus: 403 }) });
  assert.equal(denied.status, "ERROR"); assert.ok(!denied.workflowVars && !denied.workflows);
});
await check("R09R-5 integração com o pré-voo: snapshot OK preenche VAR-1/VAR-2; NOT_RUN não preenche nada (item segue NOT_RUN)", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "acc-r09-"));
  const ok = await collectGithubSnapshot({ token: TOKEN, owner: "o", repo: "r", fetchImpl: fakeFetch({ vars: VARS, wfs: WFS }) });
  const f1 = path.join(dir, "ok.json"), f2 = path.join(dir, "nr.json");
  writeFileSync(f1, JSON.stringify(ok)); writeFileSync(f2, JSON.stringify({ status: "NOT_RUN", reason: "x" }));
  const cli = path.join(here, "acc-preflight-weg.mjs");
  const run = (ev) => spawnSync(process.execPath, [cli, "--stage=PRE_VOO", `--evidence=${ev}`, "--json"], { encoding: "utf8", env: { PATH: process.env.PATH } });
  const a = run(f1);
  const ja = JSON.parse(a.stdout.slice(a.stdout.indexOf("{")));
  const items = (j) => Object.fromEntries((j.results ?? j.items ?? []).map((x) => [x.id, x.status]));
  assert.equal(items(ja)["VAR-1"], "PASS"); assert.equal(items(ja)["VAR-2"], "PASS");
  const b = run(f2);
  const jb = JSON.parse(b.stdout.slice(b.stdout.indexOf("{")));
  assert.equal(items(jb)["VAR-1"], "NOT_RUN");
});
await check("R09R-6 estático: o módulo remoto não contém nenhuma operação de escrita (POST/PUT/PATCH/DELETE, gh workflow enable/disable/run)", () => {
  const src = readFileSync(path.join(here, "lib", "remote-readonly.mjs"), "utf8").replace(/\/\/.*$/gm, "");
  assert.ok(!/method:\s*"(POST|PUT|PATCH|DELETE)"/i.test(src));
  assert.ok(!/workflow\s+(enable|disable|run)/i.test(src.replace(/gh workflow (list|view)/g, "")));
});

console.log("");
console.log(`R09 verificação remota: ${passed} OK, ${failed} FAIL`);
if (failed > 0) process.exit(1);
