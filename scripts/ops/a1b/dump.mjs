// A1b — backup lógico cifrado: pg_dump -Fc (container) -> gpg AES-256 -> <nome>.INCOMPLETO -> verificação -> nome definitivo.
// AUD-R25-64 (TLS verify-full) e AUD-R25-66 (pipeline atômico): sem arquivo em claro; nunca sobrescreve; falha deixa .INCOMPLETO + .FALHA.json.
// Uso: node dump.mjs [--synthetic]   (--synthetic: fonte local 127.0.0.1:55434 'a1b_synth', frase de ensaio própria; grava em RESTORE_TESTS)
// Saída: 0 = backup válido promovido; 1 = falha (nenhum arquivo definitivo criado).
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { getSecret, readJson, dockerPg, encryptStreamToFile, tlsEnv, sanitize, utcStamp, fault, ROOT, IMAGE } from "./lib.mjs";
const synth = process.argv.includes("--synthetic");
const outDirArg = process.argv.includes("--out-dir") ? process.argv[process.argv.indexOf("--out-dir") + 1] : null;
let pass, dbpw, host, port, user, db, env, mount = [], outDir, tag;
if (synth) {
  pass = process.env.ACC_A1B_SYNTH_PASS; dbpw = readFileSync(process.env.ACC_REALPG_PWFILE, "utf8").trim();
  host = "host.docker.internal"; port = 55434; user = "postgres"; db = process.env.ACC_A1B_SYNTH_DB ?? "a1b_synth"; env = ["PGSSLMODE=disable"]; outDir = outDirArg ?? path.join(ROOT, "RESTORE_TESTS", "_ensaio_sintetico"); tag = "sintetico";
} else {
  pass = getSecret("chave-cripto"); dbpw = getSecret("db-senha"); const c = readJson("db-conexao.json");
  const t = tlsEnv(c); env = t.env; mount = t.mount; host = c.host; port = c.port; user = c.user; db = c.dbname; outDir = path.join(ROOT, "DATABASE"); tag = "producao";
}
mkdirSync(outDir, { recursive: true });
const ts = utcStamp() + (synth ? "-" + process.pid : ""); const base = `acc_${tag}_${ts}`; const file = path.join(outDir, `${base}.dump.gpg`);
const t0 = Date.now(); const secrets = [dbpw, pass]; let err = "";
const dump = dockerPg(`pg_dump -h ${host} -p ${port} -U ${user} -d ${db} -Fc --serializable-deferrable -v`, { password: dbpw, extraEnv: env, mount, name: `acc-a1b-dump-${ts.toLowerCase()}` });
dump.stdin.end(); dump.stderr.on("data", (d) => (err += d)); dump.on("error", () => {});
const srcExit = new Promise((r) => dump.on("close", (c) => r(c ?? 1)));
const logLines = () => sanitize(err, secrets).split("\n").filter((l) => !/^pg_dump: (dumping contents of table|processing data for table)/.test(l));
let rec, rc = 0;
try {
  const r = await encryptStreamToFile(dump.stdout, srcExit, pass, file);
  rec = { alvo: tag, estado: "COMPLETO_VALIDADO", arquivo: path.basename(file), inicio_utc: new Date(t0).toISOString(), duracao_s: (Date.now() - t0) / 1000, bytes_dump_claro_em_fluxo: r.plain.bytes, sha256_dump_claro_em_fluxo: r.plain.sha256, bytes_cifrado: r.cipher.bytes, sha256_cifrado: r.cipher.sha256, verificacao: "releitura gpg --decrypt com SHA256 igual ao do fluxo; pg_dump rc=0; gpg rc=0; tamanho em disco = bytes cifrados", tls: synth ? "desabilitado (ensaio local sintético)" : "verify-full", cifra: "GnuPG AES256 simétrico (s2k SHA512, count 65011712), sem compressão extra", imagem: IMAGE };
  writeFileSync(path.join(outDir, `${base}.manifest.json`), JSON.stringify(rec, null, 1));
  writeFileSync(path.join(outDir, `${base}.pgdump.log`), logLines().join("\n"));
} catch (e) {
  rc = 1; try { dump.kill(); } catch {} spawnSync("docker", ["rm", "-f", `acc-a1b-dump-${ts.toLowerCase()}`]); // container criado por esta execução
  rec = { alvo: tag, estado: "FALHA", arquivo_incompleto: e.incompleto ? path.basename(e.incompleto) : null, razoes: e.razoes ?? [String(e.message).split("\n")[0]], gpg_stderr: sanitize(e.gpgStderr ?? "", secrets), erros_pg_dump: logLines().filter((l) => /error|erro|fatal/i.test(l)).slice(0, 5), observacao: "nenhum arquivo com nome definitivo foi criado; o .INCOMPLETO não é backup válido e não deve ser usado" };
  writeFileSync(path.join(outDir, `${base}.FALHA.json`), JSON.stringify(rec, null, 1));
}
console.log(JSON.stringify(rec, null, 1));
process.exit(rc);
