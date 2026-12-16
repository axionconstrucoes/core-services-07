// AUD-R25-63/64/66 — testes POSITIVOS e NEGATIVOS (falha deliberada) do pipeline A1b, SOMENTE com dados sintéticos.
// Requer: PG17 em 127.0.0.1:55434 com base sintética (ACC_A1B_SYNTH_DB), ACC_A1B_SYNTH_PASS, ACC_REALPG_PWFILE, ACC_A1B_FP_ORIGEM (impressão digital da origem).
// Falhas injetadas (ACC_A1B_FAULT) só têm efeito com a frase de ensaio. Nunca toca produção.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, rmSync, copyFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path"; import os from "node:os";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
const need = ["ACC_A1B_SYNTH_PASS", "ACC_REALPG_PWFILE", "ACC_A1B_FP_ORIGEM"]; for (const n of need) if (!process.env[n]) { console.log("PULADO: defina " + need.join(", ")); process.exit(0); }
const tmp = path.join(os.tmpdir(), "acc-a1b-neg-" + process.pid); mkdirSync(tmp, { recursive: true });
let ok = 0, bad = 0; const rows = [];
const run = (script, args, extraEnv = {}) => { const r = spawnSync("node", ["--no-warnings", path.join(here, script), ...args], { encoding: "utf8", env: { ...process.env, ...extraEnv }, timeout: 300000 }); return { rc: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") }; };
const T = (id, cenario, esperado, fn) => { let obs, pass; try { [pass, obs] = fn(); } catch (e) { pass = false; obs = "EXCEÇÃO " + e.message; } rows.push({ id, cenario, esperado, observado: obs, ok: pass }); console.log(`${pass ? "OK  " : "FAIL"} ${id} ${cenario}\n       esperado: ${esperado}\n       observado: ${obs}`); pass ? ok++ : bad++; };
const files = (d) => readdirSync(d).sort();
const fp = process.env.ACC_A1B_FP_ORIGEM;
// ---------- DUMP (AUD-66) ----------
const D0 = path.join(tmp, "ok"); const p = run("dump.mjs", ["--synthetic", "--out-dir", D0]);
T("D1", "dump positivo", "rc 0; .dump.gpg + manifesto; nenhum .INCOMPLETO", () => { const f = files(D0); return [p.rc === 0 && f.some((x) => x.endsWith(".dump.gpg")) && f.some((x) => x.endsWith(".manifest.json")) && !f.some((x) => /INCOMPLETO|FALHA/.test(x)), `rc=${p.rc} arquivos=${f.join(",")}`]; });
const GOOD = path.join(D0, files(D0).find((x) => x.endsWith(".dump.gpg")));
for (const [id, fl, desc] of [["D2", "disk_full", "disco cheio (ENOSPC injetado na escrita)"], ["D3", "gpg_fail", "falha do GnuPG (algoritmo inválido)"], ["D4", "kill_source", "fonte interrompida no meio do fluxo"]]) {
  const D = path.join(tmp, id); const r = run("dump.mjs", ["--synthetic", "--out-dir", D], { ACC_A1B_FAULT: fl });
  T(id, desc, "rc 1; NENHUM .dump.gpg definitivo; .INCOMPLETO + .FALHA.json; sem manifesto", () => { const f = files(D); return [r.rc === 1 && !f.some((x) => x.endsWith(".dump.gpg")) && f.some((x) => x.endsWith(".INCOMPLETO")) && f.some((x) => x.endsWith(".FALHA.json")) && !f.some((x) => x.endsWith(".manifest.json")), `rc=${r.rc} arquivos=${f.join(",")}`]; });
}
{ const D = path.join(tmp, "D5"); const r = run("dump.mjs", ["--synthetic", "--out-dir", D], { ACC_A1B_SYNTH_DB: "base_inexistente_a1b" });
  T("D5", "pg_dump falha de verdade (base inexistente)", "rc 1; nenhum .dump.gpg definitivo", () => { const f = files(D); return [r.rc === 1 && !f.some((x) => x.endsWith(".dump.gpg")), `rc=${r.rc} arquivos=${f.join(",")}`]; }); }
{ const before = files(D0).length; const r1 = run("dump.mjs", ["--synthetic", "--out-dir", D0]); const after = files(D0);
  T("D6", "segundo backup no mesmo diretório não sobrescreve o anterior", "rc 0; backup anterior intacto (mesmo SHA256)", () => [r1.rc === 0 && after.filter((x) => x.endsWith(".dump.gpg")).length === 2 && createHash("sha256").update(readFileSync(GOOD)).digest("hex") === JSON.parse(readFileSync(GOOD.replace(".dump.gpg", ".manifest.json"), "utf8")).sha256_cifrado, `rc=${r1.rc} .gpg=${after.filter((x) => x.endsWith(".dump.gpg")).length}`]); }
// ---------- RESTAURAÇÃO (AUD-63) ----------
const rt = (f, extra = [], env = {}) => run("restore-test.mjs", [f, "--synthetic", ...extra], env);
const good = rt(GOOD, ["--expect", fp, "--out", path.join(tmp, "r_ok.json")]);
T("R1", "restauração positiva", "rc 0; veredito APROVADO_LOGICO; todas as verificações verdadeiras", () => { const j = JSON.parse(readFileSync(path.join(tmp, "r_ok.json"), "utf8")); return [good.rc === 0 && j.veredito === "APROVADO_LOGICO" && Object.values(j.checks).every((v) => v === true), `rc=${good.rc} veredito=${j.veredito} checks=${JSON.stringify(j.checks)}`]; });
const flip = path.join(tmp, "corrompido.dump.gpg"); { const b = readFileSync(GOOD); b[Math.floor(b.length / 2)] ^= 0xff; writeFileSync(flip, b); copyFileSync(GOOD.replace(".dump.gpg", ".manifest.json"), flip.replace(".dump.gpg", ".manifest.json")); }
T("R2", "arquivo cifrado corrompido (1 byte alterado)", "rc 1 (FALHA_RECUPERACAO)", () => { const r = rt(flip, ["--expect", fp]); return [r.rc === 1 && /FALHA_RECUPERACAO/.test(r.out), `rc=${r.rc}`]; });
const trunc = path.join(tmp, "truncado.dump.gpg"); { const b = readFileSync(GOOD); writeFileSync(trunc, b.subarray(0, Math.floor(b.length * 0.6))); copyFileSync(GOOD.replace(".dump.gpg", ".manifest.json"), trunc.replace(".dump.gpg", ".manifest.json")); }
T("R3", "arquivo truncado (60%)", "rc 1", () => { const r = rt(trunc, ["--expect", fp]); return [r.rc === 1, `rc=${r.rc}`]; });
T("R4", "frase incorreta", "rc 1", () => { const r = rt(GOOD, ["--expect", fp], { ACC_A1B_SYNTH_PASS: "frase-errada-de-teste-0000" }); return [r.rc === 1, `rc=${r.rc}`]; });
// FALSO POSITIVO: conteúdo decifra sem erro, mas NÃO é um dump válido
const garbage = path.join(tmp, "lixo.dump.gpg"); { const g = spawnSync("gpg", ["--batch", "--yes", "--pinentry-mode", "loopback", "--passphrase-fd", "0", "--symmetric", "--cipher-algo", "AES256", "--no-symkey-cache", "-o", garbage], { input: process.env.ACC_A1B_SYNTH_PASS + "\n" + "isto não é um dump do PostgreSQL\n".repeat(200) }); if (g.status !== 0) throw new Error("gpg de teste falhou"); }
T("R5", "FALSO POSITIVO: decifra OK (gpg rc 0) mas conteúdo não é dump", "rc 1 — decifragem sozinha NÃO aprova", () => { const r = rt(garbage, ["--expect", fp, "--out", path.join(tmp, "r5.json")]); const j = JSON.parse(readFileSync(path.join(tmp, "r5.json"), "utf8")); return [r.rc === 1 && j.decifrar_rc === 0 && j.checks.decifragem === true && j.checks.pg_restore === false, `rc=${r.rc} decifrar_rc=${j.decifrar_rc} pg_restore_rc=${j.pg_restore_rc} checks.pg_restore=${j.checks.pg_restore}`]; });
const altFp = path.join(tmp, "fp_alterada.txt"); writeFileSync(altFp, readFileSync(fp, "utf8").replace(/^(tabelas\|)(\d+)/m, (_m, a, n) => a + (+n + 1)));
T("R6", "impressão digital de origem diferente da restaurada", "rc 1", () => { const r = rt(GOOD, ["--expect", altFp]); return [r.rc === 1, `rc=${r.rc}`]; });
T("R7", "sem impressão digital de origem", "rc 4 (NAO_VERIFICADO) — nunca aprova", () => { const r = rt(GOOD); return [r.rc === 4, `rc=${r.rc}`]; });
{ const noMan = path.join(tmp, "semman.dump.gpg"); copyFileSync(GOOD, noMan);
  T("R8", "manifesto ausente", "rc 1", () => { const r = rt(noMan, ["--expect", fp]); return [r.rc === 1, `rc=${r.rc}`]; }); }
T("R9", "falha de LIMPEZA distinta de falha de recuperação (container não removido)", "rc 3 + container ainda existe; remoção posterior por nome", () => {
  const r = rt(GOOD, ["--expect", fp, "--out", path.join(tmp, "r9.json")], { ACC_A1B_FAULT: "cleanup_fail" }); const j = JSON.parse(readFileSync(path.join(tmp, "r9.json"), "utf8"));
  const rm = spawnSync("docker", ["rm", "-f", "-v", j.container], { encoding: "utf8" }); // remove SOMENTE o container criado por este teste
  return [r.rc === 3 && j.veredito === "RECUPERACAO_APROVADA_LIMPEZA_FALHOU" && j.falha_de_recuperacao === false && j.falha_de_limpeza === true && rm.status === 0, `rc=${r.rc} veredito=${j.veredito} recup_falhou=${j.falha_de_recuperacao} limpeza_falhou=${j.falha_de_limpeza}`]; });
T("R10", ".INCOMPLETO recusado", "rc 1", () => { const inc = path.join(tmp, "x.dump.gpg.INCOMPLETO"); copyFileSync(GOOD, inc); const r = rt(inc, ["--expect", fp]); return [r.rc === 1, `rc=${r.rc}`]; });
// ---------- TLS (AUD-64) — sem rede, sem autenticação ----------
const tls = (conn, hasCa) => { const code = `import('${path.join(here, "lib.mjs").replace(/\\/g, "/").replace(/^/, "file:///")}').then(m=>{try{m.tlsEnv(${JSON.stringify(conn)});console.log('PASSOU')}catch(e){console.log('RECUSADO:'+e.message.slice(0,90))}})`; return spawnSync("node", ["-e", code], { encoding: "utf8", env: { ...process.env, USERPROFILE: path.join(tmp, hasCa ? "home_ca" : "home_semca") } }).stdout.trim(); };
for (const m of ["require", "verify-ca", "disable", "prefer"]) T("TLS-" + m, `sslmode=${m}`, "recusado (nunca abaixo de verify-full)", () => { const o = tls({ sslmode: m }, false); return [/^RECUSADO:TLS recusado/.test(o), o]; });
T("TLS-semCA", "verify-full sem CA do servidor", "recusado (CA ausente); não cai para modo mais fraco", () => { const o = tls({}, false); return [/^RECUSADO:CA do servidor ausente/.test(o), o]; });
console.log(`\nRESULTADO: ${ok} OK, ${bad} FALHAS`); writeFileSync(path.join(tmp, "resultado.json"), JSON.stringify(rows, null, 1)); if (process.env.ACC_A1B_NEG_OUT) writeFileSync(process.env.ACC_A1B_NEG_OUT, JSON.stringify(rows, null, 1));
rmSync(tmp, { recursive: true, force: true }); process.exit(bad ? 1 : 0);
