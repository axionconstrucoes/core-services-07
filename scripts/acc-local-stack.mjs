// R18 AUD-R17-01 — Sobe a STACK SUPABASE COMPLETA LOCAL (Docker + Supabase CLI do repositório) em diretório DESCARTÁVEL e valida:
//   --mode clean   : instalação LIMPA com TODAS as migrations (inclui a R17);
//   --mode upgrade : ambiente EXISTENTE (todas exceto a R17) + `migration up` da R17;
//   --a9b          : aplica a A9b v2 no banco local, mede o efeito e prova o ROLLBACK EXATO.
// Nunca toca banco remoto. Migrations históricas NÃO são alteradas: o bootstrap de privilégios (paridade com o default da produção, arwdDxtm)
// é uma migration EXTRA inicial só neste workdir (a CLI local atual cria tabelas só com Dxtm — causa da falha da 20260920170000).
// --no-bootstrap prova a falha sem a paridade (diagnóstico). Containers/volumes são os desta execução (project_id único) e são removidos ao final.
// Saída: JSON em --out (padrão %TEMP%/acc-local-stack-result.json). Exit 0 somente com todas as etapas verificadas.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildR17ApplySql, R17_VERSION } from "./lib/r17-apply-wrapper.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d; };
const mode = arg("--mode", "clean");
const withA9b = process.argv.includes("--a9b");
const noBootstrap = process.argv.includes("--no-bootstrap");
const outFile = arg("--out", path.join(os.tmpdir(), "acc-local-stack-result.json"));
const R17 = "20261220100000_delivery_lead_days.sql";
const id = `acc-r18-${crypto.randomBytes(3).toString("hex")}`;
const work = path.join(os.tmpdir(), `acc-local-stack-${id}`);
const SUPABASE = path.join(root, "node_modules", ".bin", process.platform === "win32" ? "supabase.cmd" : "supabase");
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { cwd: root, encoding: "utf8", shell: process.platform === "win32" && !/^docker$/.test(cmd), maxBuffer: 64 * 1024 * 1024, ...opts });
const steps = {};
const note = (k, v) => { steps[k] = v; console.log(`[${k}]`, typeof v === "object" ? JSON.stringify(v).slice(0, 300) : v); };
let started = false, code = 1;

function finish(c, reason) {
  if (started) {
    const stop = run(SUPABASE, ["stop", "--no-backup"], { cwd: work, timeout: 300_000 });
    const left = (run("docker", ["ps", "-a", "--format", "{{.Names}}"]).stdout ?? "").split(/\r?\n/).filter((n) => n.endsWith(`_${id}`));
    const vols = (run("docker", ["volume", "ls", "--format", "{{.Name}}"]).stdout ?? "").split(/\r?\n/).filter((n) => n.endsWith(`_${id}`));
    for (const v of vols) run("docker", ["volume", "rm", v]);
    note("cleanup", { stop: stop.status, containers_remanescentes: left, volumes_removidos: vols });
    if (c === 0 && (stop.status !== 0 || left.length)) { c = 4; reason = "cleanup-falhou"; }
  }
  try { rmSync(work, { recursive: true, force: true }); } catch { /* melhor esforço */ }
  writeFileSync(outFile, JSON.stringify({ at: new Date().toISOString(), id, mode, a9b: withA9b, bootstrap: !noBootstrap, exit: c, reason, steps }, null, 2) + "\n");
  console.log(`STACK_EXIT=${c} (${reason}) -> ${outFile}`);
  process.exit(c);
}

if (run("docker", ["info"], { timeout: 120_000 }).status !== 0 || run(SUPABASE, ["--version"], { timeout: 120_000 }).status !== 0) { console.error("PRÉ-REQUISITO AUSENTE: Docker e/ou Supabase CLI."); finish(2, "pre-requisito-ausente"); }
mkdirSync(path.join(work, "supabase", "migrations"), { recursive: true });
const cfg = readFileSync(path.join(root, "supabase", "config.toml"), "utf8").replace(/^project_id\s*=\s*".*"/m, `project_id = "${id}"`);
writeFileSync(path.join(work, "supabase", "config.toml"), cfg);
for (const f of readdirSync(path.join(root, "supabase", "migrations"))) {
  if (mode === "upgrade" && f === R17) continue;
  cpSync(path.join(root, "supabase", "migrations", f), path.join(work, "supabase", "migrations", f));
}
if (!noBootstrap) writeFileSync(path.join(work, "supabase", "migrations", "00000000000000_local_default_privileges.sql"),
  "-- SOMENTE LOCAL/DESCARTÁVEL: reproduz o default de privilégios da produção (arwdDxtm) que as migrations históricas pressupõem.\n" +
  "alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;\n" +
  "alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated, service_role;\n" +
  "alter default privileges for role postgres in schema public grant all on functions to anon, authenticated, service_role;\n");
note("workdir", { id, mode, migrations: readdirSync(path.join(work, "supabase", "migrations")).length, bootstrap: !noBootstrap });

started = true;
const t0 = Date.now();
const start = run(SUPABASE, ["start"], { cwd: work, timeout: 25 * 60_000, stdio: ["ignore", "pipe", "pipe"] });
const startOut = `${start.stdout ?? ""}${start.stderr ?? ""}`;
const lastErr = /ERROR[^\n]*|Error[^\n]*/.exec(startOut)?.[0] ?? "";
note("start", { status: start.status, segundos: Math.round((Date.now() - t0) / 1000), erro: start.status === 0 ? null : lastErr.slice(0, 400) });
if (start.status !== 0) finish(noBootstrap ? 0 : 1, noBootstrap ? "falha-esperada-sem-bootstrap-comprovada" : "start-falhou");
if (noBootstrap) finish(1, "sem-bootstrap-nao-falhou-inesperado");

const container = `supabase_db_${id}`;
const psql = (sql, role = "postgres") => run("docker", ["exec", "-i", container, "psql", "-U", role, "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-X", "-q", "-t", "-A"], { input: sql, timeout: 600_000 });
const count = psql("select count(*) from supabase_migrations.schema_migrations;");
note("migrations_registradas", count.stdout?.trim());

if (mode === "upgrade") {
  // ATUALIZAÇÃO de ambiente EXISTENTE: dados preexistentes (obra + providência com data) antes da R17; a migration é aplicada via psql no banco LOCAL
  // (dentro de transação) e registrada em schema_migrations, como a CLI faria. Depois confere que nada preexistente foi alterado.
  const pre = psql("insert into public.projects (id, code, name, client, status, location, start_date, baseline_end_date) values ('00000000-0000-4000-8000-0000000000e1','R18-UPG','Obra existente','Cliente','ATIVO','Local','2026-01-01','2026-12-31');\n" +
    "insert into public.project_delivery_items (project_id, title, phase, checklist_key, deadline, status, applicability_confirmed) values ('00000000-0000-4000-8000-0000000000e1','Item preexistente','ENTREGA','PREEXISTENTE_R18','2026-11-20','PENDENTE',true);\nselect 'PRE_OK';");
  note("pre_upgrade_seed", { status: pre.status, saida: `${pre.stdout ?? ""}${pre.stderr ?? ""}`.trim().slice(-200) });
  if (pre.status !== 0) finish(1, "pre-upgrade-seed-falhou");
  const wrapper = "set acc.a9b_skip_identity = '1';\n" + buildR17ApplySql(readFileSync(path.join(root, "supabase", "migrations", R17), "utf8"));
  const up = psql(wrapper);
  note("upgrade_r17", { status: up.status, saida: `${up.stdout ?? ""}${up.stderr ?? ""}`.trim().slice(-300) });
  if (up.status !== 0 || !/R17_APLICADA_E_REGISTRADA/.test(up.stdout ?? "")) finish(1, "upgrade-falhou");
  const post = psql("select case when (select deadline from public.project_delivery_items where project_id='00000000-0000-4000-8000-0000000000e1' and checklist_key='PREEXISTENTE_R18') = date '2026-11-20' and (select lead_days from public.project_delivery_items where project_id='00000000-0000-4000-8000-0000000000e1') is null and (select baseline_end_date from public.projects where id='00000000-0000-4000-8000-0000000000e1') = date '2026-12-31' then 'DADOS_PREEXISTENTES_INTACTOS' else 'DADOS_ALTERADOS' end;");
  note("pos_upgrade", { status: post.status, saida: (post.stdout ?? "").trim() });
  if (!/DADOS_PREEXISTENTES_INTACTOS/.test(post.stdout ?? "")) finish(1, "dados-preexistentes-alterados");
  // R21 (AUD-R21-04/12): idempotência/atomicidade do wrapper, rollback integral coerente com o histórico e reaplicação
  const cnt = (q) => (psql(q).stdout ?? "").trim();
  const again = psql(wrapper);
  note("wrapper_reexecucao_recusada", { status: again.status, recusa: /R17_JA_REGISTRADA/.test(`${again.stderr}${again.stdout}`), registros: cnt(`select count(*) from supabase_migrations.schema_migrations where version = '${R17_VERSION}';`) });
  if (again.status === 0 || !/R17_JA_REGISTRADA/.test(`${again.stderr}${again.stdout}`) || cnt(`select count(*) from supabase_migrations.schema_migrations where version = '${R17_VERSION}';`) !== "1") finish(1, "wrapper-nao-idempotente");
  const rb = psql(readFileSync(path.join(root, "supabase", "rollbacks", "20261220100000_delivery_lead_days.rollback.sql"), "utf8") + "\nselect 'RB_OK';");
  const rbState = { status: rb.status, registros: cnt(`select count(*) from supabase_migrations.schema_migrations where version = '${R17_VERSION}';`), colunas_lead: cnt("select count(*) from information_schema.columns where table_schema='public' and column_name in ('lead_days','lead_days_reason','deadline_manual');"), preexistente: cnt("select deadline from public.project_delivery_items where checklist_key='PREEXISTENTE_R18';") };
  note("rollback_integral_coerente", rbState);
  if (rb.status !== 0 || rbState.registros !== "0" || rbState.colunas_lead !== "0" || rbState.preexistente !== "2026-11-20") finish(1, "rollback-integral-incoerente");
  const re = psql(wrapper);
  note("reaplicacao_apos_rollback", { status: re.status, registros: cnt(`select count(*) from supabase_migrations.schema_migrations where version = '${R17_VERSION}';`) });
  if (re.status !== 0 || !/R17_APLICADA_E_REGISTRADA/.test(re.stdout ?? "")) finish(1, "reaplicacao-falhou");
}

const r17sql = readFileSync(path.join(root, "docs", "homologacao", "r21", "sql", "stack-r17-validacao.sql"), "utf8");
const v1 = psql(r17sql);
note("validacao_r17", { status: v1.status, saida: `${v1.stdout ?? ""}${v1.stderr ?? ""}`.trim().slice(-400) });
if (v1.status !== 0 || !/OK_R17_STACK_COMPLETA/.test(v1.stdout ?? "")) finish(1, "validacao-r17-falhou");

if (withA9b) {
  const d = path.join(root, "docs", "homologacao", "r14", "a9b-v2"), q = path.join(root, "docs", "homologacao", "r21", "sql");
  const rd = (f) => readFileSync(f, "utf8");
  const f1 = psql(rd(path.join(q, "stack-a9b-fase1.sql")).replace("%%A9B%%", () => rd(path.join(d, "a9b_v2_revogar_privilegios.sql"))));
  note("a9b_fase1_aplicacao", { status: f1.status, saida: `${f1.stdout ?? ""}${f1.stderr ?? ""}`.trim().slice(-3500) });
  if (f1.status !== 0 || !/A9B_FASE1_OK/.test(f1.stdout ?? "")) finish(1, "a9b-fase1-falhou");
  const f2 = psql(rd(path.join(q, "stack-a9b-fase2-supabase-admin.sql")), "supabase_admin");
  note("a9b_fase2_impacto_supabase_admin", { status: f2.status, saida: `${f2.stdout ?? ""}${f2.stderr ?? ""}`.trim().slice(-1500) });
  if (f2.status !== 0) finish(1, "a9b-fase2-falhou");
  const f3 = psql(rd(path.join(q, "stack-a9b-fase3.sql")).replace("%%ROLLBACK%%", () => rd(path.join(d, "a9b_v2_rollback_exato.sql"))));
  note("a9b_fase3_rollback", { status: f3.status, saida: `${f3.stdout ?? ""}${f3.stderr ?? ""}`.trim().slice(-2500) });
  if (f3.status !== 0 || !/ROLLBACK_EXATO_VERIFICADO/.test(f3.stdout ?? "") || !/ROLLBACK_INDEPENDENTE_OK/.test(f3.stdout ?? "")) finish(1, "a9b-rollback-falhou");
}
finish(0, "ok");
