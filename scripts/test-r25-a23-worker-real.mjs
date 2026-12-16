// R25 / AUD-R24 — preservação de revisão humana no CAMINHO REAL do worker (processWorkbookGrids com leitura de .xlsx real): decisão mantida,
// sugestão pendente registrada quando a nova leitura difere, nenhuma sugestão quando igual, idempotência, abas ocultas na leitura. Sem rede/gravação.
import assert from "node:assert/strict";
import { createRequire, register } from "node:module";
register("./ts-module-resolver.mjs", import.meta.url);
const require = createRequire(import.meta.url); const ExcelJS = require("exceljs");
const { readWorkbookSafely } = await import("../apps/web/lib/schedule/weekly-report/read-workbook.ts");
const { processWorkbookGrids } = await import("../apps/web/lib/schedule/weekly-report/process-workbook.ts");
let ok = 0, fail = 0; const check = async (n, f) => { try { await f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", e.message); fail++; } };
const ctx = (humanDecisions = {}) => ({ fileName: "f.xlsx", workWeekLabel: "W40", thresholds: [], mppFacts: null, officialBaseline: null, previousDeviationPp: null, previousBaselineSheet: null, criticalActivityCount: null, humanDecisions });
async function book(realizado) {
  const wb = new ExcelJS.Workbook(); const s = wb.addWorksheet("Financeiro");
  s.addRow(["Período", "Previsto (R$)", "Realizado (R$)"]); s.addRow(["2026-09-04", 100000, 90000]); s.addRow(["2026-09-11", 100000, realizado]);
  const h = wb.addWorksheet("Base oculta"); h.addRow(["x", 1]); h.state = "hidden";
  return readWorkbookSafely({ buffer: Buffer.from(await wb.xlsx.writeBuffer()), fileName: "f.xlsx", mimeType: "application/vnd.ms-excel" });
}
const fin = (r) => r.sheets.find((x) => x.category === "FINANCEIRO");
const base = fin(processWorkbookGrids(await book(95000), ctx()));
const humanVal = { FINANCEIRO: { status: "HUMAN_VALIDATED", sheetName: base.originalSheetName, data: base.data, cutoffDate: base.cutoffDate } };

await check("base: leitura automática do arquivo sintético extrai o financeiro", () => { assert.equal(base.status, "EXTRACTED"); assert.ok(base.originalSheetName); });
await check("arquivo IGUAL ao validado: decisão mantida, nenhuma sugestão (idempotente em 2 execuções)", async () => {
  for (let i = 0; i < 2; i++) { const f = fin(processWorkbookGrids(await book(95000), ctx(humanVal))); assert.equal(f.status, "HUMAN_VALIDATED"); assert.ok(!f.alerts.some((a) => a.code === "REVIEW_SUGGESTION_PENDING")); assert.deepEqual(f.data, base.data); }
});
await check("arquivo REVISADO (valor diferente): validação humana MANTIDA + sugestão pendente registrada com as chaves divergentes", async () => {
  const f = fin(processWorkbookGrids(await book(70000), ctx(humanVal)));
  assert.equal(f.status, "HUMAN_VALIDATED"); assert.deepEqual(f.data, base.data); assert.equal(f.extractionMethod, "human-validated-values");
  const a = f.alerts.find((x) => x.code === "REVIEW_SUGGESTION_PENDING"); assert.ok(a, "sem sugestão"); assert.equal(a.severity, "WARNING"); assert.match(a.detail, /VALIDADO por humano/);
});
await check("sem decisão humana, o valor novo prevalece (comportamento anterior preservado)", async () => {
  const f = fin(processWorkbookGrids(await book(70000), ctx())); assert.equal(f.status, "EXTRACTED"); assert.notDeepEqual(f.data, base.data);
});
await check("aba oculta é lida e contada na segurança/índice (cobertura de todas as abas)", async () => {
  const r = await book(95000); assert.ok(r.sheetIndex.some((s) => s.name === "Base oculta")); assert.ok(r.grids.some((g) => g.name === "Base oculta"));
});
console.log(`\nR25 A23 worker real: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
