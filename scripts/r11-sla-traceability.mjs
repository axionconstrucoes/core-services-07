// R11 — Matriz de rastreabilidade SLA: cada check()/checkAsync() do teste → linha → tipo → resultado no log → evidência.
// Determinístico, somente leitura. Uso: node scripts/r11-sla-traceability.mjs <log-redigido> <saida.json>
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
const [logPath, outPath] = process.argv.slice(2);
if (!logPath || !outPath) { console.error("uso: <log> <saida.json>"); process.exit(2); }
const testPath = "scripts/test-sla-escalation.mjs";
const src = readFileSync(testPath, "utf8").split(/\r?\n/);
const log = readFileSync(logPath, "utf8").split(/\r?\n/);
const okLines = new Map(), failLines = new Map();
log.forEach((l, i) => { const m = /^(OK|FALHOU|FAIL)\s+(.*)$/.exec(l); if (m) (m[1] === "OK" ? okLines : failLines).set(m[2].trim(), i + 1); });
const decl = [];
src.forEach((l, i) => {
  // nome na mesma linha (aspas ", ' ou `) ou na linha seguinte (chamada multilinha)
  const head = /^\s*(?:await\s+)?(check|checkAsync)\(\s*(.*)$/.exec(l);
  if (!head) return;
  let rest = head[2];
  for (let k = i + 1; !rest && k < Math.min(src.length, i + 12); k++) { const t = src[k].trim(); if (t && !t.startsWith("//")) rest = t; }
  const m = /^(["'`])(.*?)\1\s*,/.exec(rest);
  if (m) decl.push({ line: i + 1, kind: head[1] === "check" ? "SINCRONO" : "BANCO_REAL", name: m[2] });
});
let section = "";
const secAt = []; src.forEach((l, i) => { const m = /^\/\/ -{5,}\s*(.*?)\s*-*$/.exec(l); if (m) secAt.push([i + 1, m[1]]); });
const rows = decl.map((d, idx) => {
  const end = (decl[idx + 1]?.line ?? src.length) - 1;
  const asserts = src.slice(d.line - 1, end).join("\n").match(/\bassert\w*(\.\w+)?\(/g)?.length ?? 0;
  const sec = [...secAt].reverse().find(([ln]) => ln <= d.line)?.[1] ?? "";
  const hit = okLines.get(d.name) ?? [...okLines].find(([k]) => k.startsWith(d.name.slice(0, 60)))?.[1];
  const bad = failLines.get(d.name);
  return { id: `SLA-${String(idx + 1).padStart(2, "0")}`, arquivo: testPath, linha: d.line, secao: sec, tipo: d.kind, caso: d.name, assert_calls_estatico: asserts,
    resultado: bad ? "FAIL" : hit ? "PASS" : "NOT_RUN", evidencia: hit ? `${logPath}:${hit}` : null };
});
const tally = rows.reduce((a, r) => ((a[r.resultado] = (a[r.resultado] ?? 0) + 1), a), {});
const out = { gerado_em: new Date().toISOString(), commit_teste: process.env.R11_COMMIT ?? null, teste_sha256: createHash("sha256").update(readFileSync(testPath)).digest("hex"),
  log: logPath, log_sha256: createHash("sha256").update(readFileSync(logPath)).digest("hex"), total: rows.length, por_resultado: tally,
  por_tipo: rows.reduce((a, r) => ((a[r.tipo] = (a[r.tipo] ?? 0) + 1), a), {}), nota_21: "A contagem '21' do MASTER/R06–R10 não é enumerada em nenhum documento; não há mapeamento ID original→caso. Esta matriz cobre 100% das verificações do arquivo.", rows };
writeFileSync(outPath, JSON.stringify(out, null, 2) + "\n");
console.log(JSON.stringify({ total: out.total, ...tally, por_tipo: out.por_tipo }));
process.exit(tally.PASS === rows.length ? 0 : 1);
