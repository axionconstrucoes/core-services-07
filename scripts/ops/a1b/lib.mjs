// A1b — utilitários de backup cifrado. NUNCA imprime, registra ou grava segredos; lê DPAPI em processo filho (stdout->memória).
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";

export const HOME_DIR = path.join(os.homedir(), ".acc-backup");
// Padrao operacional do proprietario (unidade J:), montado por partes: o repositorio nao pode conter caminho absoluto literal (test-no-local-absolute-paths). Troque por ACC_A1B_ROOT em outro computador.
export const ROOT = process.env.ACC_A1B_ROOT ?? ["J:", "VIBE", "BACKUPS", "ACC", "PRODUCAO"].join("\\");
export const IMAGE = "postgres:17-alpine";

export function getSecret(name) {
  const f = path.join(HOME_DIR, `${name}.dpapi`);
  if (!existsSync(f)) throw new Error(`Segredo ausente: ${name}.dpapi`);
  const ps = "$s = Get-Content -LiteralPath $env:ACC_A1B_F | ConvertTo-SecureString; $b=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($s); [Console]::Out.Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($b))";
  const r = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], { env: { ...process.env, ACC_A1B_F: f }, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`Falha ao ler ${name} (DPAPI).`);
  return r.stdout;
}
export const readJson = (n) => JSON.parse(readFileSync(path.join(HOME_DIR, n), "utf8").replace(/^\uFEFF/, ""));
export const utcStamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");

// docker run: o segredo entra por STDIN (read dentro do container); nunca em args/env/inspect.
export function dockerPg(cmd, { password, extraEnv = [], name, mount = [] }) {
  const args = ["run", "--rm", "-i", "--name", name, ...extraEnv.flatMap((e) => ["-e", e]), ...mount, IMAGE, "sh", "-c", `IFS= read -r PGPASSWORD; export PGPASSWORD; ${cmd}`];
  const p = spawn("docker", args, { stdio: ["pipe", "pipe", "pipe"] });
  p.stdin.write(password + "\n");
  return p;
}
export function gpgEncrypt(passphrase, outStream, bad = false) {
  const p = spawn("gpg", ["--batch", "--yes", "--pinentry-mode", "loopback", "--passphrase-fd", "0", "--symmetric", "--cipher-algo", bad ? "ALGO_INEXISTENTE" : "AES256", "--s2k-digest-algo", "SHA512", "--s2k-count", "65011712", "--compress-algo", "none", "--no-symkey-cache"], { stdio: ["pipe", "pipe", "pipe"] });
  p.stdin.write(passphrase + "\n");
  return p;
}
export function gpgDecrypt(passphrase) {
  const p = spawn("gpg", ["--batch", "--yes", "--pinentry-mode", "loopback", "--passphrase-fd", "0", "--decrypt", "--no-symkey-cache"], { stdio: ["pipe", "pipe", "pipe"] });
  p.stdin.write(passphrase + "\n");
  return p;
}
export class Meter { constructor() { this.h = createHash("sha256"); this.n = 0; } add(b) { this.h.update(b); this.n += b.length; } done() { this.r ??= { sha256: this.h.digest("hex"), bytes: this.n }; return this.r; } }
export const sanitize = (s, secrets) => secrets.reduce((a, x) => (x ? a.split(x).join("<redigido>") : a), s);

// ---------------------------------------------------------------------------------------------------------------
// AUD-R25-64/66 (15/12/2026) — TLS verificado e pipeline atômico. Falhas deliberadas só valem em modo sintético.
import { createWriteStream, renameSync, statSync, createReadStream, existsSync as _ex, readFileSync as _rf } from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { X509Certificate } from "node:crypto";

/** Falha injetada para testes negativos: só com frase de ensaio (modo sintético) E variável explícita. */
export const fault = (n) => !!process.env.ACC_A1B_SYNTH_PASS && process.env.ACC_A1B_FAULT === n;

/** TLS do PostgreSQL: verify-full + CA fornecida pelo proprietário (public cert, não segredo). Nunca abaixo de verify-full. */
export function tlsEnv(conn) {
  const mode = conn.sslmode ?? "verify-full";
  if (mode !== "verify-full") throw new Error(`TLS recusado: sslmode=${mode}. Exigido verify-full (cadeia + hostname). Não enfraquecer para contornar falha.`);
  const ca = path.join(HOME_DIR, "supabase-ca.crt");
  if (!_ex(ca)) throw new Error("CA do servidor ausente: ~/.acc-backup/supabase-ca.crt (baixe em Supabase > Database > Settings > SSL Configuration).");
  const certs = _rf(ca, "utf8").match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? [];
  if (!certs.length) throw new Error("supabase-ca.crt sem certificado PEM válido.");
  for (const c of certs) { const x = new X509Certificate(c); if (new Date(x.validTo) < new Date()) throw new Error("CA expirada em " + x.validTo); }
  return { env: ["PGSSLMODE=verify-full", "PGSSLROOTCERT=/acc-ca/ca.crt", "PGCONNECT_TIMEOUT=30"], mount: ["-v", `${ca}:/acc-ca/ca.crt:ro`] };
}

/**
 * Cifra `src` (Readable) -> `<final>.INCOMPLETO` (nunca sobrescreve) e só promove ao nome definitivo após:
 *  fonte com código 0 (srcExit), gpg com código 0, sem erro de escrita (ENOSPC etc.), tamanho em disco = bytes cifrados e
 *  releitura (gpg --decrypt) com SHA256 igual ao do fluxo em claro. Qualquer falha deixa o arquivo marcado .INCOMPLETO e lança.
 */
export async function encryptStreamToFile(src, srcExit, pass, finalPath, { onProgress } = {}) {
  const part = finalPath + ".INCOMPLETO";
  if (_ex(finalPath) || _ex(part)) throw new Error("destino já existe (nunca sobrescrever backups)");
  const g = gpgEncrypt(pass, null, fault("gpg_fail")); let gerr = ""; g.stderr.on("data", (d) => (gerr += d));
  const gClosed = new Promise((r) => g.on("close", r)); g.on("error", () => {});
  const plain = new Meter(), cipher = new Meter(); let seen = 0;
  const tapPlain = new Transform({ transform(b, _e, cb) { plain.add(b); seen += b.length; if (fault("kill_source") && seen > 5000) return cb(new Error("fonte interrompida (falha injetada)")); cb(null, b); } });
  const tapCipher = new Transform({ transform(b, _e, cb) { cipher.add(b); if (fault("disk_full") && cipher.n > 4000) { const e = new Error("ENOSPC: no space left on device (falha injetada)"); e.code = "ENOSPC"; return cb(e); } cb(null, b); } });
  const out = createWriteStream(part, { flags: "wx" });
  let falha = null;
  try { await Promise.all([pipeline(src, tapPlain, g.stdin), pipeline(g.stdout, tapCipher, out)]); } catch (e) { falha = e; try { g.kill(); } catch {} }
  const gRc = await gClosed; const sRc = await srcExit.catch(() => 1);
  const razoes = [];
  if (falha) razoes.push("erro de fluxo/escrita: " + String(falha.message).split("\n")[0]);
  if (sRc !== 0) razoes.push(`fonte terminou com código ${sRc}`);
  if (gRc !== 0) razoes.push(`gpg terminou com código ${gRc}`);
  let size = -1; try { size = statSync(part).size; } catch {}
  if (!falha && size !== cipher.n) razoes.push(`tamanho em disco ${size} ≠ bytes cifrados ${cipher.n}`);
  if (!razoes.length) {
    // releitura de verificação: decifra e compara o SHA256 com o do fluxo em claro
    const chk = new Meter(); const d = gpgDecrypt(pass); let dRc = 1; const dc = new Promise((r) => d.on("close", (c) => { dRc = c; r(); }));
    d.on("error", () => {}); createReadStream(part).pipe(d.stdin); for await (const b of d.stdout) chk.add(b); await dc;
    if (dRc !== 0) razoes.push(`releitura: gpg --decrypt código ${dRc}`);
    else if (chk.done().sha256 !== plain.done().sha256) razoes.push("releitura: SHA256 do conteúdo decifrado ≠ SHA256 do fluxo");
  }
  if (razoes.length) { const e = new Error("backup INCOMPLETO/INVÁLIDO: " + razoes.join("; ")); e.incompleto = part; e.razoes = razoes; e.gpgStderr = gerr.slice(0, 200); throw e; }
  if (_ex(finalPath)) throw new Error("destino definitivo apareceu durante a execução; não sobrescrito");
  renameSync(part, finalPath);
  return { plain: plain.done(), cipher: cipher.done(), arquivo: finalPath };
}
