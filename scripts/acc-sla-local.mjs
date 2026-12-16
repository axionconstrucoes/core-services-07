// R10/R11 — Orquestrador DESCARTÁVEL e LOCAL dos testes reais de SLA/escalonamento (scripts/test-sla-escalation.mjs).
// Pré-requisitos (instalação exige autorização humana): Docker em execução + Supabase CLI local (devDependency). Rodar PELO OPERADOR (ex.: `! node scripts/acc-sla-local.mjs`).
//   - nunca toca banco remoto: usa `supabase start` (stack local, 127.0.0.1) e recusa qualquer URL que não seja local;
//   - as chaves locais vêm de `supabase status -o json` e ficam só no ambiente do processo filho (nunca impressas nem gravadas);
//   - cria, SÓ no banco local, o usuário autor lido do próprio teste e o projeto de referência; não altera regras de negócio nem o teste;
//   - `--stop` derruba a stack ao final (inclusive em falha). Padrão: mantém para reexecução.
// CÓDIGOS DE SAÍDA (R11): 0 = sucesso VERIFICADO (teste saiu 0 + "RESULTADO: N passaram, 0 falharam" com N>0 + sem SKIP);
//   4 = cleanup falhou (stop != 0 ou containers do projeto remanescentes) com o resto OK;
//   1 = falha (migration/start, status, seed, assertion do teste, interrupção, timeout); 2 = pré-requisito ausente;
//   3 = teste "passou" mas sem prova (SKIP, sem linha RESULTADO ou 0 verificações) — NUNCA tratado como sucesso.
// O resultado por etapa (status/signal de cada processo interno) é gravado em ACC_SLA_RESULT_FILE
// (padrão: %TEMP%/acc-sla-local-result.json); não depender só da mensagem final do wrapper/monitor.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const resultFile = process.env.ACC_SLA_RESULT_FILE ?? path.join(os.tmpdir(), "acc-sla-local-result.json");
const startTimeout = Number(process.env.ACC_SLA_START_TIMEOUT_MS ?? 20 * 60_000);
const testTimeout = Number(process.env.ACC_SLA_TEST_TIMEOUT_MS ?? 15 * 60_000);
const stopRequested = process.argv.includes("--stop");
const steps = {};
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { cwd: root, encoding: "utf8", shell: process.platform === "win32", ...opts });
const note = (name, r, extra = {}) => { steps[name] = { status: r.status, signal: r.signal ?? null, timedOut: r.error?.code === "ETIMEDOUT", ...extra }; return r; };
const have = (cmd, probe) => run(cmd, probe, { timeout: 120_000 }).status === 0;

// R11: Supabase CLI já é devDependency do repositório (2.114.0) — usa o binário local, sem instalar nem baixar nada.
const SUPABASE = path.join(root, "node_modules", ".bin", process.platform === "win32" ? "supabase.cmd" : "supabase");
// R11: Docker pode estar por máquina (Program Files) ou por usuário (%LOCALAPPDATA%\Programs\DockerDesktop); só ANEXA ao PATH (não sobrepõe o do operador).
const dockerDirs = ["C:\\Program Files\\Docker\\Docker\\resources\\bin", path.join(process.env.LOCALAPPDATA ?? "", "Programs", "DockerDesktop", "resources", "bin")];
if (process.platform === "win32") process.env.PATH = `${process.env.PATH};${dockerDirs.join(";")}`;

// R11: paridade de privilégios padrão com a produção. As migrations (ex.: 20260920170000) dependem de o schema `public`
// conceder arwdDxtm a anon/authenticated/service_role em tabelas novas (default da produção, documentado no cabeçalho dessa
// migration). O Supabase CLI 2.114.0 local cria tabelas novas só com Dxtm. Para não alterar migrations nem testes, o stack sobe a
// partir de um diretório de trabalho DESCARTÁVEL (cópia de config + migrations) com UMA migration extra inicial, só local.
const work = process.env.ACC_SLA_WORKDIR ?? path.join(os.tmpdir(), "acc-sla-local-workdir"); // ACC_SLA_WORKDIR: isola execuções (ex.: autoteste) do workdir real
const inWork = { cwd: work };
let stackStarted = false;

// R12: cleanup verificável. Falha de `supabase stop` ou containers remanescentes DO PROJETO desta execução nunca passam em silêncio
// (exit 4 quando o resto estava OK). Volumes só são removidos, por nome exato, quando o id do projeto é ÚNICO desta execução.
const PROJECT_ID = process.env.ACC_SLA_PROJECT_ID ?? /^project_id\s*=\s*"([^"]+)"/m.exec(readFileSync(path.join(root, "supabase", "config.toml"), "utf8"))?.[1] ?? "";
const uniqueId = Boolean(process.env.ACC_SLA_PROJECT_ID);
const owned = (names) => names.split(/\r?\n/).map((x) => x.trim()).filter((n) => PROJECT_ID && n.endsWith(`_${PROJECT_ID}`));
function finish(code, reason) {
  let finalCode = code, finalReason = reason;
  if (stopRequested && stackStarted) {
    console.log("5/5 supabase stop");
    const stopR = note("stop", run(SUPABASE, ["stop", "--no-backup"], { stdio: "inherit", timeout: 300_000, ...inWork }));
    const left = owned(run("docker", ["ps", "-a", "--format", "{{.Names}}"], { timeout: 60_000 }).stdout ?? "");
    note("cleanup", { status: left.length ? 1 : 0, signal: null }, { containers_remanescentes: left });
    if (uniqueId) {
      const vols = owned(run("docker", ["volume", "ls", "--format", "{{.Name}}"], { timeout: 60_000 }).stdout ?? "");
      for (const v of vols) run("docker", ["volume", "rm", v], { timeout: 60_000 }); // nome exato, id único desta execução
      steps.cleanup.volumes_removidos = vols;
    }
    if (finalCode === 0 && (stopR.status !== 0 || left.length)) { finalCode = 4; finalReason = "cleanup-falhou"; console.error(`CLEANUP FALHOU: stop=${stopR.status} containers remanescentes=${left.join(",") || "-"}`); }
  }
  else if (stackStarted) console.log("5/5 stack local mantida (use --stop para derrubar).");
  code = finalCode; reason = finalReason;
  try { writeFileSync(resultFile, JSON.stringify({ at: new Date().toISOString(), exit: code, reason, steps }, null, 2) + "\n"); } catch { /* sem escrita: segue só com o exit code */ }
  console.log(`ORQUESTRADOR_EXIT=${code} (${reason}) — detalhes por etapa em ${resultFile}`);
  process.exit(code);
}

if (!have("docker", ["info"]) || !have(SUPABASE, ["--version"])) {
  console.error("PRÉ-REQUISITO AUSENTE: Docker (em execução) e/ou Supabase CLI. Nada foi alterado.");
  finish(2, "pre-requisito-ausente");
}

rmSync(work, { recursive: true, force: true });
mkdirSync(path.join(work, "supabase"), { recursive: true });
cpSync(path.join(root, "supabase", "config.toml"), path.join(work, "supabase", "config.toml"));
cpSync(path.join(root, "supabase", "migrations"), path.join(work, "supabase", "migrations"), { recursive: true });
// Padrão = paridade com a produção (arwdDxtm). ACC_SLA_BOOTSTRAP_SQL=<arquivo> troca o bootstrap (usado pelo experimento A9 de menor privilégio).
const defaultBootstrap =
  "-- SOMENTE LOCAL/DESCARTÁVEL (R11): reproduz o default de privilégios da produção.\n" +
  "alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;\n" +
  "alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated, service_role;\n" +
  "alter default privileges for role postgres in schema public grant all on functions to anon, authenticated, service_role;\n";
if (process.env.ACC_SLA_PROJECT_ID) { // R12: isola containers/volumes desta execução (nenhum recurso compartilhado com outras execuções)
  const cfg = path.join(work, "supabase", "config.toml");
  writeFileSync(cfg, readFileSync(cfg, "utf8").replace(/^project_id\s*=\s*".*"/m, `project_id = "${process.env.ACC_SLA_PROJECT_ID}"`));
  console.log(`project_id isolado desta execução: ${process.env.ACC_SLA_PROJECT_ID}`);
}
for (const f of (process.env.ACC_SLA_EXTRA_MIGRATIONS ?? "").split(",").map((x) => x.trim()).filter(Boolean)) { // R12: migrations candidatas (ex.: A9b) aplicadas NA SUBIDA, em banco novo
  cpSync(f, path.join(work, "supabase", "migrations", path.basename(f)));
  console.log(`migration extra (só neste workdir): ${path.basename(f)}`);
}
const bootstrapFile = process.env.ACC_SLA_BOOTSTRAP_SQL;
if (bootstrapFile) console.log(`ATENÇÃO: bootstrap de privilégios EXPERIMENTAL (${bootstrapFile}) — não é a paridade de produção.`);
writeFileSync(path.join(work, "supabase", "migrations", "00000000000000_local_default_privileges.sql"), bootstrapFile ? readFileSync(bootstrapFile, "utf8") : defaultBootstrap);

console.log("1/5 supabase start (aplica supabase/migrations no banco LOCAL, via workdir descartável)…");
stackStarted = true; // mesmo falhando no meio, há containers parciais a derrubar com --stop
const start = note("start", run(SUPABASE, ["start"], { stdio: "inherit", timeout: startTimeout, ...inWork }));
if (start.status !== 0) finish(start.status && start.status > 0 ? start.status : 1, start.error?.code === "ETIMEDOUT" ? "start-timeout" : "start-falhou");

const st = note("status", run(SUPABASE, ["status", "-o", "json"], { timeout: 120_000, ...inWork }));
if (st.status !== 0) { console.error("supabase status falhou"); finish(1, "status-falhou"); }
let s;
try { s = JSON.parse(st.stdout); } catch { console.error("supabase status: saída não é JSON"); finish(1, "status-json-invalido"); }
const url = s.API_URL ?? s.api_url;
const serviceKey = s.SERVICE_ROLE_KEY ?? s.SECRET_KEY ?? s.service_role_key;
const anonKey = s.PUBLISHABLE_KEY ?? s.ANON_KEY ?? s.anon_key;
const host = (() => { try { return new URL(url).hostname; } catch { return ""; } })();
if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(host) || !serviceKey || !anonKey) {
  console.error("RECUSADO: a stack não é local ou faltam chaves. Nenhuma escrita feita.");
  finish(1, "stack-nao-local-ou-sem-chaves");
}

// Autor e projeto de referência exatamente como o teste os espera (lidos do arquivo do teste; sem reescrever o teste).
const testSrc = readFileSync(path.join(root, "scripts", "test-sla-escalation.mjs"), "utf8");
const authorEmail = /TEST_AUTHOR_EMAIL\s*=\s*"([^"]+)"/.exec(testSrc)?.[1];
const projectId = /REFERENCE_PROJECT_ID\s*=\s*"([^"]+)"/.exec(testSrc)?.[1];
if (!authorEmail || !projectId) { console.error("não localizei autor/projeto de referência no teste"); finish(1, "autor-projeto-nao-encontrados"); }

try {
  const { createClient } = await import("@supabase/supabase-js");
  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  console.log("2/5 usuário autor (somente banco local)…");
  const created = await admin.auth.admin.createUser({ email: authorEmail, email_confirm: true });
  if (created.error && !/already|registered|exists/i.test(created.error.message)) { console.error("createUser:", created.error.message); finish(1, "seed-createUser"); }
  let userId = created.data?.user?.id;
  if (!userId) {
    const list = await admin.auth.admin.listUsers({ page: 1, perPage: 200 });
    userId = list.data?.users?.find((u) => u.email === authorEmail)?.id;
  }
  if (!userId) { console.error("não obtive o id do usuário autor"); finish(1, "seed-sem-userId"); }

  console.log("3/5 projeto de referência e permissão ADMINISTRADOR (somente banco local)…");
  const proj = await admin.from("projects").upsert({ id: projectId, code: "AXION-DEV-001", name: "[DEV] Projeto de Testes", client: "Cliente Fictício DEV", status: "ATIVO", location: "Ambiente de Desenvolvimento", start_date: "2026-01-01", baseline_end_date: "2026-12-31" });
  if (proj.error) { console.error("projects:", proj.error.message); finish(1, "seed-projects"); }
  const mem = await admin.from("project_memberships").upsert({ project_id: projectId, user_id: userId, permission: "ADMINISTRADOR" }, { onConflict: "project_id,user_id" });
  if (mem.error) { console.error("project_memberships:", mem.error.message); finish(1, "seed-memberships"); }
} catch (e) {
  console.error("falha na preparação local:", e?.message ?? e);
  finish(1, "seed-excecao");
}

console.log("4/5 testes reais de SLA/escalonamento…");
const env = { ...process.env, NEXT_PUBLIC_SUPABASE_URL: url, SUPABASE_SECRET_KEY: serviceKey, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: anonKey };
const t = note("test", spawnSync(process.execPath, ["--no-warnings", "scripts/test-sla-escalation.mjs"], { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], timeout: testTimeout, maxBuffer: 64 * 1024 * 1024 }));
const out = t.stdout ?? "";
process.stdout.write(out);
if (t.status !== 0) finish(t.status && t.status > 0 ? t.status : 1, t.error?.code === "ETIMEDOUT" ? "teste-timeout" : t.signal ? `teste-interrompido-${t.signal}` : "teste-falhou");
const res = /RESULTADO:\s*(\d+)\s+passaram,\s*(\d+)\s+falharam/.exec(out);
note("test", t, { passaram: res ? Number(res[1]) : null, falharam: res ? Number(res[2]) : null, skip: /\bSKIP\b/.test(out) });
if (/\bSKIP\b/.test(out) || !res || Number(res[1]) === 0 || Number(res[2]) > 0) finish(3, "teste-sem-prova-de-sucesso");
finish(0, "sucesso-verificado");
