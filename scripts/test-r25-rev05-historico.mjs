// R25 REV.05 / A55+A67 — preservação do histórico: manifesto dos arquivos históricos, anexo REV.04 idêntico ao original, protocolo append-only/backup/atômico/recuperação.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { safeReplace, appendOnly, verifyManifest, sha256, listBackups } from "./lib/append-only-archive.mjs";
let ok = 0, fail = 0; const check = (n, f) => { try { f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", e.message); fail++; } };
const hist = new URL("../docs/homologacao/historico/", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
check("manifesto dos arquivos históricos confere (nenhuma divergência)", () => assert.deepEqual(verifyManifest(hist, "MANIFESTO_HISTORICO_SHA256.txt"), []));
check("anexo REV.04 do MASTER REV.05 é idêntico (sem linhas em branco) ao MASTER REV.04 original arquivado", () => {
  const norm = (s) => s.replace(/\r/g, "").split("\n").filter((l) => l.trim() !== "");
  const r5 = norm(readFileSync(join(hist, "MASTER_R25_REV05_ORIGINAL.md"), "utf8"));
  const i = r5.findIndex((l) => l.startsWith("# ACC — AXION CONTRACT INTELLIGENCE — MASTER R25 REV.04"));
  assert.ok(i > 0); const end = r5.findIndex((l) => l.startsWith("# FIM DO DOCUMENTO"));
  assert.deepEqual(r5.slice(i, end), norm(readFileSync(join(hist, "MASTER_R25_REV04_ORIGINAL.md"), "utf8")));
});
check("ACC_NEXT_ACTION R22 REV.01 recuperado é o texto integral (sem marcador de truncamento)", () => { const t = readFileSync(join(hist, "ACC_NEXT_ACTION_R22_REV01_ORIGINAL_RECUPERADO.md"), "utf8"); assert.ok(t.includes("OBS-R21-01..07") && t.includes("@axion.com.br") && !t.includes("[truncado]")); });
const tmp = mkdtempSync(join(tmpdir(), "acc-hist-"));
check("safeReplace: arquiva versão anterior com hash antes de substituir; conteúdo novo íntegro", () => {
  const f = join(tmp, "A.md"); writeFileSync(f, "v1"); const r = safeReplace(f, "v2");
  assert.equal(readFileSync(f, "utf8"), "v2"); assert.equal(sha256(readFileSync(r.backup)), sha256("v1")); assert.equal(r.prevHash, sha256("v1"));
});
check("safeReplace: histórico acumula (v1→v2→v3 gera 2 backups, nada perdido)", () => {
  const f = join(tmp, "B.md"); writeFileSync(f, "v1"); const a = safeReplace(f, "v2", { now: () => new Date("2026-12-14T10:00:00Z") }); const b = safeReplace(f, "v3", { now: () => new Date("2026-12-14T10:00:01Z") });
  assert.equal(readFileSync(a.backup, "utf8"), "v1"); assert.equal(readFileSync(b.backup, "utf8"), "v2"); assert.equal(listBackups(join(tmp, "arquivo")).filter((x) => x.startsWith("B.md")).length, 2);
});
check("recuperação: o conteúdo de qualquer versão anterior é restaurável pelo hash do backup", () => {
  const f = join(tmp, "C.md"); writeFileSync(f, "original"); const r = safeReplace(f, "novo"); assert.match(r.backup, new RegExp(r.prevHash.slice(0, 12))); safeReplace(f, readFileSync(r.backup)); assert.equal(readFileSync(f, "utf8"), "original");
});
check("append-only: acrescenta sem alterar o prefixo; hash muda; sem perda", () => { const f = join(tmp, "D.md"); writeFileSync(f, "linha1\n"); const h = appendOnly(f, "linha2\n"); assert.equal(readFileSync(f, "utf8"), "linha1\nlinha2\n"); assert.equal(h, sha256("linha1\nlinha2\n")); });
check("falha injetada: backup corrompido pré-existente aborta a substituição sem tocar o arquivo", () => {
  const f = join(tmp, "E.md"); writeFileSync(f, "x"); const now = () => new Date("2026-12-14T11:00:00Z"); safeReplace(f, "y", { now }); writeFileSync(f, "x");
  const bak = join(tmp, "arquivo", readdirSync(join(tmp, "arquivo")).find((n) => n.startsWith("E.md") && n.endsWith(".bak"))); writeFileSync(bak, "CORROMPIDO");
  assert.throws(() => safeReplace(f, "z", { now }), /backup existente/); assert.equal(readFileSync(f, "utf8"), "x");
});
check("manifesto detecta adulteração e ausência", () => {
  const d = mkdtempSync(join(tmpdir(), "acc-man-")); writeFileSync(join(d, "a.md"), "a"); writeFileSync(join(d, "M.txt"), `${sha256("a")} *a.md\n${sha256("b")} *b.md\n`);
  assert.deepEqual(verifyManifest(d, "M.txt"), ["ausente: b.md"]); writeFileSync(join(d, "a.md"), "adulterado"); assert.ok(verifyManifest(d, "M.txt").includes("hash divergente: a.md"));
});
console.log(`\nR25 REV.05 histórico: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
