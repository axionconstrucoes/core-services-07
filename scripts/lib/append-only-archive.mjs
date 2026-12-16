// R25 REV.05 / A55 — protocolo de histórico append-only: backup com hash ANTES de substituir, escrita atômica (tmp+rename), verificação pós-escrita.
// Nunca sobrescreve sem arquivar a versão anterior; nunca apaga. Sem dependências externas.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, appendFileSync, readdirSync } from "node:fs";
import { dirname, join, basename } from "node:path";

export const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** Substitui `file` por `content` com segurança. Retorna { backup, hash, prevHash }. Lança se a verificação falhar (e mantém o backup). */
export function safeReplace(file, content, { archiveDir, now = () => new Date() } = {}) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
  let backup = null, prevHash = null;
  if (existsSync(file)) {
    const prev = readFileSync(file); prevHash = sha256(prev);
    const dir = archiveDir ?? join(dirname(file), "arquivo"); mkdirSync(dir, { recursive: true });
    const stamp = now().toISOString().replace(/[:.]/g, "-");
    backup = join(dir, `${basename(file)}.${stamp}.${prevHash.slice(0, 12)}.bak`);
    if (existsSync(backup)) { if (sha256(readFileSync(backup)) !== prevHash) throw new Error("backup existente com conteúdo diferente: abortado"); }
    else writeFileSync(backup, prev, { flag: "wx" });
    if (sha256(readFileSync(backup)) !== prevHash) throw new Error("backup não verificado: substituição abortada");
  }
  const tmp = `${file}.tmp-${process.pid}`; writeFileSync(tmp, buf); renameSync(tmp, file);
  const hash = sha256(readFileSync(file));
  if (hash !== sha256(buf)) throw new Error("verificação pós-escrita falhou");
  if (archiveDir || backup) appendFileSync(join(dirname(backup ?? file), "HISTORICO_APPEND_ONLY.log"), `${now().toISOString()}\t${basename(file)}\t${prevHash ?? "-"}\t${hash}\n`);
  return { backup, hash, prevHash };
}

/** Acrescenta ao final (nunca reescreve o que já existe). */
export function appendOnly(file, text) {
  const before = existsSync(file) ? readFileSync(file) : Buffer.alloc(0);
  appendFileSync(file, text);
  const after = readFileSync(file);
  if (!after.subarray(0, before.length).equals(before)) throw new Error("append-only violado: prefixo alterado");
  return sha256(after);
}

/** Verifica um manifesto `sha256sum` (linhas "<hash> *<arquivo>") em `dir`. Retorna lista de divergências. */
export function verifyManifest(dir, manifestName) {
  const bad = [];
  for (const line of readFileSync(join(dir, manifestName), "utf8").split(/\r?\n/).filter(Boolean)) {
    const m = /^([0-9a-f]{64}) [* ](.+)$/.exec(line); if (!m) { bad.push(`linha inválida: ${line}`); continue; }
    const p = join(dir, m[2]); if (!existsSync(p)) { bad.push(`ausente: ${m[2]}`); continue; }
    if (sha256(readFileSync(p)) !== m[1]) bad.push(`hash divergente: ${m[2]}`);
  }
  return bad;
}
export const listBackups = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".bak")) : []);
