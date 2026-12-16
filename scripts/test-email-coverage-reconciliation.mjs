// R16 AUD-R15-04 — reconciliação ORIGEM→ELEGÍVEIS→COLETADOS→PROCESSADOS→ANEXOS→PENDÊNCIAS. Sintético, sem rede.
import { register } from "node:module";
import assert from "node:assert/strict";
register("./ts-module-resolver.mjs", import.meta.url);
const R = await import("../apps/web/lib/email/coverage-reconciliation");
let ok = 0, fail = 0; const check = (n, f) => { try { f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", e.message); fail++; } };
const P = (o) => ({ participantId: "a", modality: "OAUTH_PESSOAL", periodStart: "2026-01-01", periodEnd: "2026-12-13", origin: { listed: 100, eligible: 3, at: "2026-12-13" }, collectedIds: ["m1", "m2", "m3"], processedIds: ["m1", "m2", "m3"], attachments: { expected: 2, stored: 2, processed: 2 }, pendingIds: [], failedIds: [], lastSyncAt: "2026-12-13", ...o });
check("sem contagem da origem => COBERTURA_NAO_COMPROVADA (contagem do ACC não comprova)", () => assert.equal(R.reconcileEmailCoverage([P({ origin: null })]).rows[0].state, "COBERTURA_NAO_COMPROVADA"));
check("origem = coletados = processados, anexos ok, sem pendência => COMPROVADA (lacuna 0)", () => { const r = R.reconcileEmailCoverage([P({})]); assert.deepEqual([r.rows[0].state, r.rows[0].lacuna, r.globalProven], ["COBERTURA_COMPROVADA", 0, true]); });
check("lacuna origem>coletados => PARCIAL com lacuna objetiva", () => { const r = R.reconcileEmailCoverage([P({ origin: { listed: 100, eligible: 5, at: "x" } })]).rows[0]; assert.deepEqual([r.state, r.lacuna], ["COBERTURA_PARCIAL", 2]); });
check("pendência, falha, anexo não processado ou mensagem não processada => PARCIAL", () => { for (const o of [{ pendingIds: ["m9"] }, { failedIds: ["m8"] }, { attachments: { expected: 2, stored: 2, processed: 1 } }, { processedIds: ["m1"] }]) assert.equal(R.reconcileEmailCoverage([P(o)]).rows[0].state, "COBERTURA_PARCIAL", JSON.stringify(o)); });
check("deduplica mensagens entre caixas (mesmo id) e dentro da caixa; global distinto", () => { const r = R.reconcileEmailCoverage([P({ participantId: "a" }), P({ participantId: "b", collectedIds: ["m3", "m3", "m4"], processedIds: ["m3", "m4"], origin: { listed: 9, eligible: 2, at: "x" } })]); assert.equal(r.rows[1].coletados, 2); assert.equal(r.rows[1].duplicadosEntreCaixas, 1); assert.equal(r.globalDistinct, 4); });
check("CRM indireto ≠ caixa pessoal; sem acesso não comprova; global só comprovado se TODOS comprovados", () => {
  const r = R.reconcileEmailCoverage([P({}), P({ participantId: "c", modality: "CRM_INDIRETO", origin: null }), P({ participantId: "d", modality: "SEM_ACESSO", origin: null })]);
  assert.deepEqual(r.rows.map((x) => x.state), ["COBERTURA_COMPROVADA", "INDIRETA_SOMENTE", "SEM_ACESSO_AUTORIZADO"]); assert.equal(r.globalProven, false); assert.match(r.rows[1].limitation, /≠ acesso à caixa pessoal/);
  assert.equal(R.reconcileEmailCoverage([]).globalProven, false);
});
console.log(`\nEmail coverage: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
