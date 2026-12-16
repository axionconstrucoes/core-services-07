// R24 / A27 — reconciliação da fila (R20: 420 × R23: 573), categorias exclusivas, duplicidade e tendência. Fixture = contagens exatas medidas em 13/12/2026 (somente leitura).
import { register } from "node:module";
import assert from "node:assert/strict";
register("./ts-module-resolver.mjs", import.meta.url);
const Q = await import("../apps/web/lib/coverage/queue-metrics");
const { categorize, A22_CATEGORIES } = await import("./lib/a22-selection.mjs");
let ok = 0, fail = 0; const check = (n, f) => { try { f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", e.message); fail++; } };
const mk = (n, name, mime = "application/pdf", size = 1, at = "2026-11-10") => Array.from({ length: n }, (_, i) => ({ id: `${name}-${i}-${Math.random()}`, name: `${name}${i}`, mime, sizeBytes: size + i, createdAt: at, status: "PENDING" }));
const fixture = [...mk(303, "foto", "image/jpeg"), ...mk(72, "cronograma-", "application/pdf"), ...mk(116, "plan", "application/vnd.ms-excel").map((r) => ({ ...r, name: r.name + ".xlsx" })), ...mk(44, "contrato-", "application/pdf"), ...mk(38, "ata-reuniao-", "application/pdf")];
check("573 = 303 imagens + 72 cronogramas + 116 semanais + 44 contratuais + 38 outros (residual 0; exclusivas)", () => {
  const r = Q.reconcileCategories(fixture); assert.equal(r.total, 573); assert.equal(r.sum, 573); assert.equal(r.residual, 0);
  assert.deepEqual(r.byCategory, { cronograma: 72, semanal: 116, contratual: 44, seguro: 0, imagem: 303, outro: 38 });
});
check("o classificador TS concorda com o da A22 em todas as categorias de nome", () => {
  for (const n of ["Cronograma_v3.pdf", "plano.mpp", "Relatório Semanal W42.xlsx", "curva S.xls", "Contrato assinado.pdf", "Proposta AXN CP501.pdf", "ata.pdf"]) {
    const t = Q.categoryOf({ name: n, mime: "application/pdf" }), a = categorize(n); assert.equal(t === "seguro" ? "outro" : t, a === "semanal" || a === "cronograma" || a === "contratual" ? a : "outro", n);
  }
  assert.ok(Object.keys(A22_CATEGORIES).includes("cronograma"));
});
check("sobreposição por nome é detectada (ex.: 'cronograma semanal.xlsx') e a primeira regra vence", () => {
  assert.deepEqual(Q.overlappingCategories("Cronograma semanal.xlsx"), ["cronograma", "semanal"]); assert.equal(Q.categoryOf({ name: "Cronograma semanal.xlsx", mime: "application/vnd.ms-excel" }), "cronograma");
  const r = Q.reconcileCategories([{ id: "1", name: "Cronograma semanal.xlsx", mime: "x", sizeBytes: 1, createdAt: "", status: "PENDING" }]); assert.equal(r.overlappingByName, 1); assert.equal(r.sum, 1);
});
check("duplicidade aproximada nome+tamanho: 573 linhas com 384 cópias redundantes => ≈189 únicos", () => {
  const rows = [...mk(189, "u")]; const dup = []; for (let i = 0; i < 384; i++) dup.push({ ...rows[i % 189], id: `d${i}` });
  const d = Q.duplicateReport([...rows, ...dup]); assert.equal(d.redundantCopies, 384); assert.equal(d.uniqueApprox, 189); assert.equal(d.groups, 189);
});
check("fila ESTÁTICA (sem entradas nas últimas semanas) não é 'crescendo' — caso real: última entrada na semana de 09/11", () => {
  const flow = [{ weekStart: "2026-09-21", entered: 108, processed: 0 }, { weekStart: "2026-09-28", entered: 291, processed: 0 }, { weekStart: "2026-10-05", entered: 2, processed: 0 }, { weekStart: "2026-10-12", entered: 5, processed: 0 }, { weekStart: "2026-10-19", entered: 10, processed: 0 }, { weekStart: "2026-11-09", entered: 157, processed: 0 }, { weekStart: "2026-11-16", entered: 0, processed: 0 }, { weekStart: "2026-11-23", entered: 0, processed: 0 }, { weekStart: "2026-11-30", entered: 0, processed: 0 }, { weekStart: "2026-12-07", entered: 0, processed: 0 }];
  const t = Q.queueTrend(flow, 573, "2026-12-07"); assert.equal(t.entered, 573); assert.equal(t.processed, 0); assert.equal(t.staticQueue, true); assert.equal(t.growing, false); assert.equal(t.lastEntryWeek, "2026-11-09"); assert.equal(t.weeksToDrain, null);
});
check("fila que cresce mais rápido do que processa => growing; com vazão positiva calcula semanas para drenar", () => {
  const t = Q.queueTrend([{ weekStart: "2026-11-16", entered: 50, processed: 10 }, { weekStart: "2026-11-23", entered: 60, processed: 10 }], 100, "2026-11-23"); assert.equal(t.growing, true); assert.equal(t.weeksToDrain, 10);
  const u = Q.queueTrend([{ weekStart: "2026-11-16", entered: 5, processed: 40 }], 100, "2026-11-16"); assert.equal(u.growing, false); assert.equal(u.weeksToDrain, 3);
});
console.log(`\nR24 cobertura/fila: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
