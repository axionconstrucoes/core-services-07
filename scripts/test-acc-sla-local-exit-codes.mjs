// R11 — Testa a PROPAGAÇÃO DE CÓDIGOS DE SAÍDA de scripts/acc-sla-local.mjs, sem Docker/Supabase reais.
// Monta uma árvore descartável (cópia do orquestrador + Docker/Supabase/teste FALSOS + API HTTP local falsa) e exige que
// nenhuma falha vire sucesso. Não usa rede externa, não toca banco, não precisa de Docker. Uso: node scripts/test-acc-sla-local-exit-codes.mjs
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const win = process.platform === "win32";
const tmp = mkdtempSync(path.join(os.tmpdir(), "acc-sla-exit-"));
const fake = path.join(tmp, "root");
const bin = path.join(tmp, "bin");
for (const d of [path.join(fake, "scripts"), path.join(fake, "supabase", "migrations"), path.join(fake, "node_modules", ".bin"), path.join(fake, "node_modules", "@supabase"), bin]) mkdirSync(d, { recursive: true });
cpSync(path.join(repo, "scripts", "acc-sla-local.mjs"), path.join(fake, "scripts", "acc-sla-local.mjs"));
writeFileSync(path.join(fake, "supabase", "config.toml"), 'project_id = "acc-exit-selftest"\n');
writeFileSync(path.join(fake, "supabase", "migrations", "20260101000000_x.sql"), "select 1;\n");
symlinkSync(path.join(repo, "node_modules", "@supabase", "supabase-js"), path.join(fake, "node_modules", "@supabase", "supabase-js"), "junction");
// supabase-js importa dependências do node_modules do repositório: aponta o resolvedor para ele.
const nodePathExtra = path.join(repo, "node_modules");

const callsLog = path.join(tmp, "calls.log");
writeFileSync(path.join(fake, "scripts", "test-sla-escalation.mjs"), `
const TEST_AUTHOR_EMAIL = "autor@exemplo.invalid"; const REFERENCE_PROJECT_ID = "00000000-0000-4000-8000-000000000001";
const m = process.env.FAKE_TEST_MODE ?? "ok";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (m === "hang") await sleep(8000);
if (m === "selfkill") process.kill(process.pid, "SIGKILL");
if (m === "skip") { console.log("SKIP testes reais de SLA/escalonamento — Supabase não configurado."); process.exit(0); }
if (m === "zero") { console.log("RESULTADO: 0 passaram, 0 falharam"); process.exit(0); }
if (m === "fail") { console.log("FAIL algo"); console.log("RESULTADO: 50 passaram, 1 falharam"); process.exit(1); }
if (m === "fail-silent") process.exit(1);
console.log("OK   caso"); console.log("RESULTADO: 51 passaram, 0 falharam");
`);
const fakeSb = path.join(tmp, "fake-supabase.mjs");
writeFileSync(fakeSb, `
import { appendFileSync } from "node:fs";
const a = process.argv.slice(2); const mode = process.env.FAKE_SB_MODE ?? "ok";
appendFileSync(${JSON.stringify(callsLog)}, a.join(" ") + "\\n");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (a[0] === "--version") { console.log("2.114.0"); process.exit(0); }
if (a[0] === "start") { if (mode === "start-hang") await sleep(8000); if (mode === "start-fail") process.exit(7); process.exit(0); }
if (a[0] === "status") {
  if (mode === "status-fail") process.exit(1);
  if (mode === "status-garbage") { console.log("nao eh json"); process.exit(0); }
  const url = mode === "remote" ? "http://example.invalid:54321" : "http://127.0.0.1:" + process.env.FAKE_API_PORT;
  console.log(JSON.stringify({ API_URL: url, SECRET_KEY: "k-secret", PUBLISHABLE_KEY: "k-pub" })); process.exit(0);
}
if (a[0] === "stop") process.exit(mode === "stop-fail" ? 3 : 0);
process.exit(9);
`);
if (win) {
  writeFileSync(path.join(fake, "node_modules", ".bin", "supabase.cmd"), `@echo off\r\nnode "${fakeSb}" %*\r\n`);
  writeFileSync(path.join(bin, "docker.cmd"), `@echo off\r\nif "%FAKE_DOCKER%"=="down" exit /b 1\r\nif "%1"=="ps" if not "%FAKE_PS%"=="" echo %FAKE_PS%\r\nexit /b 0\r\n`);
} else {
  writeFileSync(path.join(fake, "node_modules", ".bin", "supabase"), `#!/bin/sh\nexec node "${fakeSb}" "$@"\n`, { mode: 0o755 });
  writeFileSync(path.join(bin, "docker"), `#!/bin/sh\n[ "$FAKE_DOCKER" = down ] && exit 1\n[ "$1" = ps ] && [ -n "$FAKE_PS" ] && echo "$FAKE_PS"\nexit 0\n`, { mode: 0o755 });
}

// API falsa: aceita admin/users e upserts do PostgREST.
const api = http.createServer((req, res) => {
  req.resume(); req.on("end", () => {
    res.setHeader("content-type", "application/json");
    if (req.url.includes("/auth/v1/admin/users")) { res.statusCode = 200; res.end(JSON.stringify({ id: "11111111-1111-4111-8111-111111111111", email: "autor@exemplo.invalid" })); }
    else { res.statusCode = 201; res.end(""); }
  });
});
await new Promise((r) => api.listen(0, "127.0.0.1", r));
const apiPort = api.address().port;

const runOrch = (envExtra, args = []) => new Promise((resolve) => {
  const resultFile = path.join(tmp, `res-${Math.random().toString(36).slice(2)}.json`);
  rmSync(callsLog, { force: true });
  const p = spawn(process.execPath, ["--no-warnings", path.join(fake, "scripts", "acc-sla-local.mjs"), ...args], {
    cwd: fake, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, NODE_PATH: nodePathExtra, FAKE_API_PORT: String(apiPort), ACC_SLA_RESULT_FILE: resultFile, ACC_SLA_WORKDIR: path.join(tmp, "workdir"), ...envExtra },
  });
  let out = ""; p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d));
  p.on("close", (code, signal) => resolve({ code, signal, out, result: existsSync(resultFile) ? JSON.parse(readFileSync(resultFile, "utf8")) : null, calls: existsSync(callsLog) ? readFileSync(callsLog, "utf8") : "" }));
});

let passed = 0, failed = 0;
const ok = (name, cond, extra = "") => { if (cond) { passed++; console.log(`OK   ${name}`); } else { failed++; console.log(`FAIL ${name} ${extra}`); } };
const T = { ACC_SLA_START_TIMEOUT_MS: "1500", ACC_SLA_TEST_TIMEOUT_MS: "1500" };

let r = await runOrch({});
ok("sucesso completo → exit 0 e arquivo de resultado coerente", r.code === 0 && r.result?.exit === 0 && r.result.reason === "sucesso-verificado" && r.result.steps.test.passaram === 51, JSON.stringify([r.code, r.result?.reason, r.out.slice(-300)]));
r = await runOrch({ FAKE_DOCKER: "down" });
ok("Docker indisponível → exit 2 (pré-requisito), nada iniciado", r.code === 2 && r.result?.reason === "pre-requisito-ausente" && !/^start/m.test(r.calls), JSON.stringify([r.code, r.calls]));
r = await runOrch({ FAKE_SB_MODE: "start-fail" });
ok("falha de migration/start (exit 7 interno) → propaga 7, nunca 0", r.code === 7 && r.result?.steps.start.status === 7, JSON.stringify([r.code, r.result?.steps]));
r = await runOrch({ FAKE_SB_MODE: "start-hang", ...T });
ok("timeout no start → exit ≠ 0 com razão start-timeout", r.code !== 0 && r.result?.reason === "start-timeout", JSON.stringify([r.code, r.result?.reason]));
r = await runOrch({ FAKE_SB_MODE: "status-fail" });
ok("falha de conexão/status → exit 1", r.code === 1 && r.result?.reason === "status-falhou", JSON.stringify([r.code, r.result?.reason]));
r = await runOrch({ FAKE_SB_MODE: "status-garbage" });
ok("status com saída não-JSON → exit 1 (sem exceção solta)", r.code === 1 && r.result?.reason === "status-json-invalido", JSON.stringify([r.code, r.result?.reason]));
r = await runOrch({ FAKE_SB_MODE: "remote" });
ok("URL não local → RECUSADO, exit 1, teste não executado", r.code === 1 && /RECUSADO/.test(r.out) && !r.result?.steps.test, JSON.stringify([r.code, r.result?.reason]));
r = await runOrch({ FAKE_TEST_MODE: "fail" });
ok("assertion do teste falha (exit 1 + RESULTADO com falhas) → exit 1", r.code === 1 && r.result?.reason === "teste-falhou", JSON.stringify([r.code, r.result?.reason]));
r = await runOrch({ FAKE_TEST_MODE: "hang", ...T });
ok("timeout do teste → exit ≠ 0, razão teste-timeout", r.code !== 0 && r.result?.reason === "teste-timeout", JSON.stringify([r.code, r.result?.reason]));
r = await runOrch({ FAKE_TEST_MODE: "selfkill" });
ok("teste morto por sinal/interrompido → exit ≠ 0", r.code !== 0 && r.result?.exit !== 0 && r.result?.steps.test.status !== 0, JSON.stringify([r.code, r.result?.steps?.test]));
r = await runOrch({ FAKE_TEST_MODE: "skip" });
ok("teste saiu 0 mas com SKIP → exit 3 (nunca sucesso)", r.code === 3 && r.result?.reason === "teste-sem-prova-de-sucesso", JSON.stringify([r.code, r.result?.reason]));
r = await runOrch({ FAKE_TEST_MODE: "zero" });
ok("teste saiu 0 com 0 verificações → exit 3", r.code === 3, JSON.stringify([r.code]));
r = await runOrch({ FAKE_TEST_MODE: "fail-silent" }, ["--stop"]);
ok("falha com --stop → exit 1 E o stack é derrubado (stop chamado)", r.code === 1 && /^stop/m.test(r.calls), JSON.stringify([r.code, r.calls]));
r = await runOrch({ FAKE_SB_MODE: "start-fail" }, ["--stop"]);
ok("start falha com --stop → propaga 7 E tenta derrubar containers parciais", r.code === 7 && /^stop/m.test(r.calls), JSON.stringify([r.code, r.calls]));
r = await runOrch({ FAKE_SB_MODE: "stop-fail" }, ["--stop"]);
ok("R12: sucesso do teste mas `supabase stop` falha → exit 4 (cleanup NÃO é ignorado)", r.code === 4, JSON.stringify([r.code]));
r = await runOrch({ FAKE_PS: "supabase_db_acc-exit-selftest" }, ["--stop"]);
ok("R12: stop ok mas container do projeto remanescente → exit 4", r.code === 4, JSON.stringify([r.code]));
r = await runOrch({ FAKE_PS: "supabase_db_outro-projeto" }, ["--stop"]);
ok("R12: container de OUTRO projeto não é tocado nem acusado → exit 0", r.code === 0, JSON.stringify([r.code]));
r = await runOrch({ FAKE_TEST_MODE: "fail-silent", FAKE_SB_MODE: "stop-fail" }, ["--stop"]);
ok("R12: falha do teste prevalece sobre falha de cleanup (exit 1)", r.code === 1, JSON.stringify([r.code]));
r = await runOrch({}, ["--stop"]);
ok("sucesso com --stop → exit 0 e stop chamado", r.code === 0 && /^stop/m.test(r.calls), JSON.stringify([r.code, r.calls]));

api.close();
rmSync(tmp, { recursive: true, force: true });
console.log(`\nRESULTADO: ${passed} passaram, ${failed} falharam`);
process.exit(failed ? 1 : 0);
