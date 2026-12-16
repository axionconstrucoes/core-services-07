// R18 — plano de recuperação dos anexos PENDING (puro): prioridade, deduplicação, lotes, checkpoint e retomada. Sem banco/rede/e-mail.
import assert from "node:assert/strict";
import { register } from "node:module";
register("./ts-module-resolver.mjs", import.meta.url);
const R = await import("../apps/web/lib/recovery/attachment-recovery-plan.ts");
let ok = 0, bad = 0;
const check = (n, f) => { try { f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "\n    ", e.message); bad++; } };
const mk = (id, name, o = {}) => ({ id, fileName: name, mimeType: null, sizeBytes: 1000, receivedAt: `2026-0${(+id.slice(1) % 9) + 1}-01T00:00:00Z`, sha256: null, gmailAttachmentId: null, ...o });
check("categorias por prioridade: contrato > seguro > entrega > cronograma > relatório semanal > outros", () => {
  const items = [mk("a1", "foto.jpg"), mk("a2", "Relatório Semanal W37.xlsx"), mk("a3", "cronograma.mpp"), mk("a4", "Apólice RC.pdf"), mk("a5", "Contrato Assinado.pdf"), mk("a6", "Databook.pdf")];
  const p = R.planRecovery(items, { batchSize: 10, maxBatchBytes: 1e9, concurrency: 2 });
  assert.deepEqual(p.batches[0].ids, ["a5", "a4", "a6", "a3", "a2", "a1"]);
  assert.equal(p.byCategory.CONTRATUAL, 1); assert.equal(p.byCategory.OUTRO, 1);
});
check("deduplicação por sha256 e por id de anexo do Gmail; o mais antigo é mantido; nada é descartado em silêncio", () => {
  const items = [mk("a1", "x.pdf", { sha256: "h1", receivedAt: "2026-01-01T00:00:00Z" }), mk("a2", "x2.pdf", { sha256: "h1", receivedAt: "2026-02-01T00:00:00Z" }), mk("a3", "y.pdf", { gmailAttachmentId: "g1", receivedAt: "2026-01-02T00:00:00Z" }), mk("a4", "y2.pdf", { gmailAttachmentId: "g1", receivedAt: "2026-03-01T00:00:00Z" })];
  const p = R.planRecovery(items, { batchSize: 10, maxBatchBytes: 1e9, concurrency: 1 });
  assert.equal(p.unique, 2); assert.equal(p.total, 4); assert.deepEqual(p.duplicates.map((d) => [d.id, d.duplicateOf, d.reason]), [["a2", "a1", "SHA256"], ["a4", "a3", "GMAIL_ATTACHMENT_ID"]]);
  assert.equal(p.batches.flatMap((b) => b.ids).length + p.duplicates.length, p.total);
});
check("lotes respeitam quantidade e bytes; concorrência limitada é devolvida; checkpoint = último id de cada lote", () => {
  const items = Array.from({ length: 7 }, (_, i) => mk(`b${i}`, `doc${i}.pdf`, { sizeBytes: 400, receivedAt: `2026-01-0${i + 1}T00:00:00Z` }));
  const p = R.planRecovery(items, { batchSize: 3, maxBatchBytes: 1000, concurrency: 2 });
  for (const b of p.batches) { assert.ok(b.ids.length <= 3); assert.ok(b.bytes <= 1000 || b.ids.length === 1); }
  assert.equal(p.batches.flatMap((b) => b.ids).length, 7); assert.equal(p.concurrency, 2);
  assert.deepEqual(p.checkpointAfter, p.batches.map((b) => b.ids.at(-1)));
});
check("retomada: continua DEPOIS do checkpoint, sem reprocessar e sem perder itens", () => {
  const items = Array.from({ length: 6 }, (_, i) => mk(`c${i}`, `d${i}.pdf`, { receivedAt: `2026-01-0${i + 1}T00:00:00Z` }));
  const full = R.planRecovery(items, { batchSize: 2, maxBatchBytes: 1e9, concurrency: 1 });
  const rest = R.planRecovery(items, { batchSize: 2, maxBatchBytes: 1e9, concurrency: 1, resumeAfterId: full.checkpointAfter[0] });
  assert.deepEqual(rest.batches.flatMap((b) => b.ids), full.batches.flatMap((b) => b.ids).slice(2)); assert.equal(rest.resumedFrom, full.checkpointAfter[0]);
});
check("limites inválidos são recusados", () => { assert.throws(() => R.planRecovery([], { batchSize: 0, maxBatchBytes: 1, concurrency: 1 })); });
console.log(`\nRESULTADO: ${ok} passaram, ${bad} falharam`); process.exit(bad ? 1 : 0);
