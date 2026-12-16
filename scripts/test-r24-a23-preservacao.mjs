// R24 / A23 — preservação das revisões humanas no reprocessamento, abas ocultas, idempotência. Sem rede, sem gravação.
import { register } from "node:module";
import assert from "node:assert/strict";
register("./ts-module-resolver.mjs", import.meta.url);
const M = await import("../apps/web/lib/schedule/weekly-report/preserve-reviews");
let ok = 0, fail = 0; const check = (n, f) => { try { f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", e.message); fail++; } };
const AT = "2026-12-13T00:00:00Z";
const ex = [{ key: "avanco", value: 40, reviewedBy: "u1", reviewedAt: "2026-12-01" }, { key: "prazo", value: "01/03" }, { key: "manual", value: "x", reviewedBy: "u2" }];
check("decisão humana NÃO é sobrescrita; o valor novo vira sugestão; histórico preservado nos demais", () => {
  const r = M.mergeReprocessed(ex, [{ key: "avanco", value: 55 }, { key: "prazo", value: "15/03" }], AT);
  const a = r.items.find((i) => i.key === "avanco"); assert.equal(a.value, 40); assert.equal(a.reviewedBy, "u1"); assert.equal(a.suggestion, 55); assert.equal(r.suggestionsRaised, 1);
  const p = r.items.find((i) => i.key === "prazo"); assert.equal(p.value, "15/03"); assert.deepEqual(p.history, [{ value: "01/03", at: AT }]);
});
check("itens ausentes na nova extração não são apagados (incluindo revisão humana)", () => {
  const r = M.mergeReprocessed(ex, [{ key: "avanco", value: 40 }], AT); assert.deepEqual(r.removedKeys.sort(), ["manual", "prazo"]); assert.ok(r.items.some((i) => i.key === "manual" && i.reviewedBy === "u2"));
});
check("idempotência: reprocessar o mesmo conteúdo duas vezes não altera nada nem acrescenta histórico", () => {
  const f = [{ key: "avanco", value: 40 }, { key: "prazo", value: "01/03" }, { key: "manual", value: "x" }]; const a = M.mergeReprocessed(ex, f, AT); const b = M.mergeReprocessed(a.items, f, AT);
  assert.deepEqual(b.items, a.items); assert.equal(b.updated, 0); assert.equal(b.suggestionsRaised, 0);
});
check("itens novos são adicionados; não toca em entrada original (imutável)", () => {
  const before = JSON.stringify(ex); const r = M.mergeReprocessed(ex, [{ key: "novo", value: 1 }], AT); assert.equal(r.added, 1); assert.equal(JSON.stringify(ex), before);
});
check("cobertura por aba conta ocultas; aba pendente impede 'completa'; sem abas não é completa", () => {
  const c = M.sheetCoverage([{ name: "Resumo", hidden: false, processed: true, rows: 10 }, { name: "Base", hidden: true, processed: true, rows: 300 }, { name: "Fin", hidden: false, processed: false, rows: 5 }]);
  assert.equal(c.total, 3); assert.equal(c.hidden, 1); assert.deepEqual(c.pending, ["Fin"]); assert.equal(c.complete, false);
  assert.equal(M.sheetCoverage([]).complete, false); assert.equal(M.sheetCoverage([{ name: "A", hidden: true, processed: true, rows: 1 }]).complete, true);
});
console.log(`\nR24 A23: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
