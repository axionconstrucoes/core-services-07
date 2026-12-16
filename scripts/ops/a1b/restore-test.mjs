// A1b — teste de recuperação: gpg --decrypt | pg_restore em PG17 ISOLADO (--network none, dados em tmpfs). AUD-R25-63/65.
// APROVAÇÃO exige TODOS: decifragem rc=0 · SHA256 decifrado = manifesto · pg_restore rc=0 (ou só erros da lista de limitações conhecidas,
// com contagem igual à reportada pelo pg_restore) · impressão digital da origem fornecida · comparação 100% igual · isolamento · limpeza.
// Uso: node restore-test.mjs <arquivo.dump.gpg> [--synthetic] --expect <fingerprint_origem.txt> [--manifest <m.json>] [--out <relatorio.json>]
// Saída: 0 APROVADO · 1 FALHA DE RECUPERAÇÃO · 3 recuperação aprovada mas LIMPEZA falhou · 4 NÃO VERIFICADO (sem impressão digital de origem) · 2 erro de ambiente.
import { classify } from "./classify.mjs";
import { readFileSync, createReadStream, writeFileSync, existsSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getSecret, gpgDecrypt, Meter, sanitize, fault, IMAGE } from "./lib.mjs";
const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const file = process.argv[2]; const synth = process.argv.includes("--synthetic");
const pass = synth ? process.env.ACC_A1B_SYNTH_PASS : getSecret("chave-cripto");
const name = `acc-a1b-restore-${Date.now()}-${process.pid}`; const pw = randomBytes(18).toString("hex");
const sh = (args, o = {}) => spawnSync("docker", args, { encoding: "utf8", ...o });
const T = {}; const tick = (k, t) => (T[k] = +((Date.now() - t) / 1000).toFixed(2));
const tAll = Date.now(); const R = { container: name, arquivo: path.basename(file ?? "") }; const C = {}; // C = verificações
R.nivel_recuperacao = "LOGICA_DOS_DADOS — NÃO comprova recuperação funcional do aplicativo nem da infraestrutura gerenciada (ver ACC_AUDITORIA_A1B_63_66.md, AUD-R25-65)";
let cleaned = false;
const cleanup = () => { if (cleaned) return; cleaned = true; if (!fault("cleanup_fail")) sh(["rm", "-f", "-v", name]); };
const finish = (code) => { R.checks = C; R.tempos = T; R.exit = code; const o = arg("--out"); if (o) writeFileSync(o, JSON.stringify(R, null, 1)); console.log(JSON.stringify(R, null, 1).slice(0, 7000)); process.exit(code); };
if (!file || !existsSync(file)) { R.erro = "arquivo de backup ausente"; R.veredito = "ERRO_AMBIENTE"; finish(2); }
if (/\.INCOMPLETO$/.test(file)) { R.erro = "arquivo marcado INCOMPLETO não é backup válido"; R.veredito = "FALHA_RECUPERACAO"; finish(1); }
process.on("exit", cleanup);
let r = sh(["run", "-d", "--name", name, "--network", "none", "--tmpfs", "/var/lib/postgresql/data:rw,size=4g", "-e", `POSTGRES_PASSWORD=${pw}`, IMAGE, "-c", "fsync=off", "-c", "max_connections=50"]);
if (r.status) { R.erro = "falha ao criar container: " + (r.stderr ?? "").slice(0, 200); R.veredito = "ERRO_AMBIENTE"; finish(2); }
const insp = JSON.parse(sh(["inspect", name, "--format", "{{json .}}"]).stdout);
R.isolamento = { network_mode: insp.HostConfig.NetworkMode, redes: Object.keys(insp.NetworkSettings.Networks), portas_publicadas: Object.keys(insp.NetworkSettings.Ports ?? {}).length, mounts: insp.Mounts.map((m) => m.Type + ":" + m.Destination), tmpfs: Object.keys(insp.HostConfig.Tmpfs ?? {}) };
C.isolamento = R.isolamento.network_mode === "none" && R.isolamento.portas_publicadas === 0 && R.isolamento.mounts.length === 0 && R.isolamento.tmpfs.length > 0;
const t1 = Date.now(); let up = false; for (let i = 0; i < 90 && !up; i++) { if (sh(["exec", name, "pg_isready", "-U", "postgres"]).status === 0) { await new Promise((x) => setTimeout(x, 2500)); up = sh(["exec", name, "pg_isready", "-U", "postgres"]).status === 0; } if (!up) await new Promise((x) => setTimeout(x, 1000)); }
tick("subida_pg_s", t1); C.pg_pronto = up;
const roles = ["anon", "authenticated", "service_role", "authenticator", "supabase_admin", "supabase_auth_admin", "supabase_storage_admin", "dashboard_user", "pgbouncer", "supabase_read_only_user", "supabase_replication_admin", "supabase_etl_admin", "pgsodium_keyholder", "pgsodium_keyiduser", "pgsodium_keymaker"];
sh(["exec", "-i", name, "psql", "-U", "postgres"], { input: roles.map((x) => `do $$ begin create role ${x} nologin; exception when duplicate_object then null; end $$;`).join("\n") });
const t2 = Date.now();
const dec = gpgDecrypt(pass); let derr = ""; dec.stderr.on("data", (d) => (derr += d)); dec.on("error", () => {});
const rs = spawn("docker", ["exec", "-i", name, "pg_restore", "-U", "postgres", "-d", "postgres", "--no-owner", "-v"], { stdio: ["pipe", "ignore", "pipe"] });
let rerr = ""; rs.stderr.on("data", (d) => (rerr += d)); rs.on("error", () => {}); rs.stdin.on("error", () => {});
const plain = new Meter();
dec.stdout.on("data", (b) => { plain.add(b); if (!rs.stdin.write(b)) { dec.stdout.pause(); rs.stdin.once("drain", () => dec.stdout.resume()); } });
dec.stdout.on("end", () => rs.stdin.end());
dec.stdin.on("error", () => {}); createReadStream(file).pipe(dec.stdin);
const decRc = await new Promise((x) => dec.on("close", (c) => x(c ?? 1))); const rsRc = await new Promise((x) => rs.on("close", (c) => x(c ?? 1)));
tick("decifrar_e_restaurar_s", t2);
R.decifrar_rc = decRc; R.pg_restore_rc = rsRc; const pm = plain.done(); R.sha256_dump_decifrado = pm.sha256; R.bytes_dump_decifrado = pm.bytes;
C.decifragem = decRc === 0 && pm.bytes > 0;
// integridade contra o manifesto do dump (SHA256 do fluxo em claro registrado na criação)
const mfile = arg("--manifest") ?? file.replace(/\.dump\.gpg$/, ".manifest.json");
if (existsSync(mfile)) { const m = JSON.parse(readFileSync(mfile, "utf8")); C.sha256_igual_ao_manifesto = m.sha256_dump_claro_em_fluxo === pm.sha256; R.manifesto = path.basename(mfile); } else { C.sha256_igual_ao_manifesto = false; R.manifesto = "AUSENTE"; }
// pg_restore: rc 0, ou rc≠0 SOMENTE com erros de limitações conhecidas do PG vanilla e contagem igual à declarada por pg_restore
const errs = sanitize(rerr, [pw, pass]).split("\n").filter((l) => /^pg_restore: error:/i.test(l)); // so linhas de erro do pg_restore (linhas DETAIL/Command was nao sao erros adicionais; a contagem tem de bater com "errors ignored on restore")
const { classes, inesperados, porLinha } = classify(errs);
const decl = /errors ignored on restore: (\d+)/.exec(rerr); const declN = decl ? +decl[1] : 0;
const rl = sanitize(rerr, [pw, pass]).split("\n"); const ctx = []; for (let i = 0; i < rl.length; i++) if (/^pg_restore: error:/i.test(rl[i])) { let toc = ""; for (let j = i - 1; j >= Math.max(0, i - 3); j--) if (/^pg_restore: from TOC entry/.test(rl[j])) { toc = rl[j].slice(0, 200); break; } const cmd = (rl[i + 1] ?? "").startsWith("Command was:") ? rl[i + 1].slice(0, 160) : ""; ctx.push({ toc, comando_inicio: cmd }); }
R.pg_restore_erros_contexto = ctx.map((c, i) => ({ n: i + 1, classe: porLinha[i], mensagem: errs[i].replace(/^pg_restore: error: could not execute query: /, "").slice(0, 200), ...c }));
R.pg_restore_erros_lista = errs.map((l) => l.slice(0, 300)); R.pg_restore_erros = errs.length; R.pg_restore_erros_declarados = declN; R.pg_restore_erros_por_classe_conhecida = classes; R.pg_restore_erros_inesperados = inesperados.slice(0, 8);
C.pg_restore = rsRc === 0 || (rsRc === 1 && inesperados.length === 0 && declN === errs.length);
C.sem_erros_inesperados = inesperados.length === 0;
const t3 = Date.now();
const fp = sh(["exec", "-i", name, "psql", "-U", "postgres", "-d", "postgres", "-X", "-A", "-t", "-F", "|", "-f", "-"], { input: readFileSync(path.join(here, "fingerprint.sql"), "utf8") });
tick("impressao_digital_s", t3); R.impressao_digital = fp.stdout.trim().split("\n").filter(Boolean);
C.impressao_restaurada_obtida = fp.status === 0 && R.impressao_digital.length > 5;
const postSql = arg("--post-sql"); // SQL adicional SOMENTE no banco restaurado (descartavel); a saida entra no relatorio (sem comparacao com a origem)
if (postSql && existsSync(postSql)) { const px = sh(["exec", "-i", name, "psql", "-U", "postgres", "-d", "postgres", "-X", "-A", "-t", "-F", "|", "-f", "-"], { input: readFileSync(postSql, "utf8") }); R.consulta_adicional_restaurado = px.stdout.trim().split("\n").filter(Boolean); }
const exp = arg("--expect");
if (exp && existsSync(exp)) {
  const mp = (arr) => new Map(arr.map((l) => [l.split("|")[0], l.split("|").slice(1).join("|")]));
  const noInfo = (m) => new Map([...m].filter(([k]) => !k.startsWith("info:"))); const aAll = mp(readFileSync(exp, "utf8").trim().split("\n")), bAll = mp(R.impressao_digital); const a = noInfo(aAll), b = noInfo(bAll); R.informativo_nao_comparado = { origem: aAll.get("info:tabelas_gerenciadas") ?? null, restaurado: bAll.get("info:tabelas_gerenciadas") ?? null };
  const diff = []; for (const [k, v] of a) if (b.get(k) !== v) diff.push({ chave: k, origem: v, restaurado: b.get(k) ?? null }); for (const k of b.keys()) if (!a.has(k)) diff.push({ chave: k, origem: null, restaurado: b.get(k) });
  R.comparacao = { chaves_origem: a.size, chaves_restauradas: b.size, diferencas: diff.length, diferencas_amostra: diff.slice(0, 10) };
  C.impressao_igual = a.size > 5 && diff.length === 0;
} else { R.comparacao = "SEM impressão digital de origem: a aprovação NÃO é possível"; C.impressao_igual = null; }
tick("total_s", tAll);
cleanup(); const left = sh(["ps", "-a", "--filter", `name=${name}`, "--format", "{{.Names}}"]).stdout.trim();
C.limpeza = left === ""; R.container_removido = C.limpeza; R.encerramento = C.limpeza ? "container removido por nome/ID criado nesta execução" : `FALHA DE LIMPEZA: container ${name} ainda existe (remover manualmente por nome)`;
const rec = ["isolamento", "pg_pronto", "decifragem", "sha256_igual_ao_manifesto", "pg_restore", "sem_erros_inesperados", "impressao_restaurada_obtida"].every((k) => C[k] === true);
R.falha_de_recuperacao = !rec || C.impressao_igual === false; R.falha_de_limpeza = !C.limpeza;
if (R.falha_de_recuperacao) { R.veredito = "FALHA_RECUPERACAO"; finish(1); }
if (C.impressao_igual === null) { R.veredito = "NAO_VERIFICADO"; finish(4); }
if (R.falha_de_limpeza) { R.veredito = "RECUPERACAO_APROVADA_LIMPEZA_FALHOU"; finish(3); }
R.veredito = "APROVADO_LOGICO"; finish(0);
