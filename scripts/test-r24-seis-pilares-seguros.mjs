// R24 / A25 + A26 — seis pilares (fonte única), seguros integrados (apólice real -> avaliação -> pilar -> alerta simulado) e cenário sintético ponta a ponta. Sem rede.
import { register } from "node:module";
import assert from "node:assert/strict";
register("./ts-module-resolver.mjs", import.meta.url);
const P = await import("../apps/web/lib/pilares/official");
const A = await import("../apps/web/lib/insurance-ui/obligation-assessment");
const D = await import("../apps/web/lib/delivery/delivery-offset");
let ok = 0, fail = 0; const check = (n, f) => { try { f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", e.message); fail++; } };
const TODAY = "2026-12-13";
const pol = (o = {}) => ({ id: "p1", project_id: "prj", modality: "RC_GERAL", policy_number: "1", insurer_name: "X", broker_name: null, contract_document_id: null, contract_number: null, source_document_id: "doc1", source_ref: null, status: "VIGENTE", coverage_start: "2026-03-01", coverage_end: "2027-06-30", max_amount: 1000, currency: "BRL", notes: null, version_no: 1, row_version: 1, created_at: "2026-03-01", updated_at: "2026-03-01", ...o });
const req = (o = {}) => ({ id: "r1", modality: "RC_GERAL", clauseRef: "Cl. 12.1", sourceRef: "contrato.pdf p.9", requiredAmount: 1000, requiredParams: { term: true, amount: true, coverages: [], beneficiary: null, endorsements: [] }, presentationDue: "2026-04-01", contractDate: "2026-03-01", contractEnd: "2027-06-30", ...o });
const V = { p1: { validatedAt: "2026-12-01", validatedBy: "u1" } };
const run = (o) => A.assessProjectInsurance({ today: TODAY, requirements: [req()], policies: [pol()], validations: V, ...o });

check("seis pilares oficiais, na ordem, com rótulo; legado = 4 e continua válido", () => {
  assert.deepEqual(P.OFFICIAL_PILLARS, ["PRAZO", "CUSTO", "SEGURANCA", "QUALIDADE", "SEGUROS", "PROCEDIMENTOS_ENTREGA"]);
  assert.equal(P.LEGACY_PILLARS.length, 4); assert.ok(P.LEGACY_PILLARS.every(P.isOfficialPillar)); assert.equal(P.OFFICIAL_PILLAR_LABEL.PROCEDIMENTOS_ENTREGA, "Procedimentos de Entrega");
});
check("normalizePillar: aliases/legado/painel antigo; JURIDICO é ÁREA (null); lixo => null", () => {
  assert.equal(P.normalizePillar("segurança"), "SEGURANCA"); assert.equal(P.normalizePillar("Procedimentos de Entrega"), "PROCEDIMENTOS_ENTREGA"); assert.equal(P.normalizePillar("JURIDICO_SEGUROS"), "SEGUROS");
  assert.equal(P.normalizePillar("JURIDICO"), null); assert.equal(P.normalizePillar(7), null); assert.equal(P.normalizePillar("XYZ"), null);
});
check("dados insuficientes NUNCA são NORMAL; risco conhecido prevalece; painel sempre com seis pilares", () => {
  assert.equal(P.levelForCoverage({ hasSource: false, extractionComplete: false, knownLevel: null }), "INDETERMINADO");
  assert.equal(P.levelForCoverage({ hasSource: true, extractionComplete: false, knownLevel: "NORMAL" }), "INDETERMINADO");
  assert.equal(P.levelForCoverage({ hasSource: false, extractionComplete: false, knownLevel: "CRITICO" }), "CRITICO");
  assert.equal(P.levelForCoverage({ hasSource: true, extractionComplete: true, knownLevel: "NORMAL" }), "NORMAL");
  const s = P.summarizePillars({}); assert.equal(s.length, 6); assert.ok(s.every((x) => x.level === "INDETERMINADO" && x.coverage === "SEM_FONTE")); assert.equal(P.globalLevel(s), "INDETERMINADO");
});
check("seguros: sem exigência extraída do contrato => pilar INDETERMINADO, sem checklist genérico, sem alertas", () => {
  const r = A.assessProjectInsurance({ today: TODAY, requirements: [], policies: [pol()] });
  assert.equal(r.pillarLevel, "INDETERMINADO"); assert.equal(r.items.length, 0); assert.equal(r.alerts.length, 0); assert.equal(r.contractExtracted, false);
});
check("seguros: apólice vigente, anexada, validada e completa => NORMAL", () => assert.equal(run().pillarLevel, "NORMAL"));
check("seguros: apólice anexada mas NÃO validada => INDETERMINADO (não NORMAL)", () => assert.equal(run({ validations: {} }).pillarLevel, "INDETERMINADO"));
check("seguros: apólice ausente com apresentação vencida => ALTO_RISCO (ausência de comprovação ≠ irregularidade comprovada) + alerta simulado ALTO; ausência ≠ inexistência", () => {
  const r = run({ policies: [] }); assert.equal(r.pillarLevel, "ALTO_RISCO"); assert.equal(r.alerts[0].severity, "ALTO"); assert.equal(r.alerts[0].simulated, true); assert.match(r.items[0].reason, /não está comprovada|Não afirma/);
});
check("seguros: evidência insuficiente (sem documento/fonte) => não NORMAL", () => assert.notEqual(run({ policies: [pol({ source_document_id: null, source_ref: null })] }).pillarLevel, "NORMAL"));
check("seguros: valor segurado insuficiente => CRITICO", () => assert.equal(run({ policies: [pol({ max_amount: 10 })] }).pillarLevel, "CRITICO"));
check("seguros: início tardio da cobertura (vigência exigida começa na data do contrato) => lacuna/ não NORMAL", () => assert.notEqual(run({ policies: [pol({ coverage_start: "2026-08-01" })] }).pillarLevel, "NORMAL"));
check("seguros: início expresso no contrato prevalece sobre a data do contrato", () => assert.equal(run({ requirements: [req({ explicitStart: "2026-08-01" })], policies: [pol({ coverage_start: "2026-08-01" })] }).items[0].term.startBasis, "EXPRESSA_NO_CONTRATO"));
check("seguros: expiração antecipada (vencida) => CRITICO", () => assert.equal(run({ policies: [pol({ status: "VENCIDA", coverage_end: "2026-09-30" })] }).pillarLevel, "CRITICO"));
check("seguros: cancelamento => CRITICO", () => assert.equal(run({ policies: [pol({ status: "CANCELADA" })] }).pillarLevel, "CRITICO"));
check("seguros: renovação cobrindo o período (extraPeriods) elimina a lacuna", () => {
  const cut = run({ policies: [pol({ coverage_end: "2026-12-31" })], extraPeriods: { p1: [{ start: "2027-01-01", end: "2027-06-30" }] } });
  assert.equal(cut.pillarLevel, "NORMAL");
});
check("seguros: endosso exigido e não comprovado => irregularidade (não NORMAL)", () => assert.notEqual(run({ requirements: [req({ requiredParams: { term: true, amount: true, coverages: [], beneficiary: null, endorsements: ["E1"] } })] }).pillarLevel, "NORMAL"));
check("seguros: obrigação posterior à entrega estende o término exigido (pós-entrega)", () => {
  const r = run({ requirements: [req({ postDeliveryMonths: 60, deliveryDate: "2027-06-30" })] }); assert.equal(r.items[0].term.endBasis, "POS_ENTREGA"); assert.equal(r.items[0].term.end, "2032-06-30");
});
check("seguros: escolha da apólice prefere VIGENTE; rascunho nunca vence uma vigente", () => assert.equal(A.pickPolicy([pol({ id: "a", status: "RASCUNHO", coverage_end: "2030-01-01" }), pol({ id: "b" })], "RC_GERAL").id, "b"));
check("ponta a ponta sintético: seis pilares -> criticidade global; fonte->pilar->alerta; nenhum envio", () => {
  const seg = run({ policies: [] }); // ALTO_RISCO (ausência de comprovação vencida)
  const entrega = D.evaluateProcedureAlert({ today: TODAY, applicability: { basis: "EXIGIDO" }, operationalDeadline: "2026-12-10", contractualDeadline: null, status: "PENDENTE", hasEvidence: false });
  assert.notEqual(entrega.level, "NENHUM");
  const s = P.summarizePillars({
    PRAZO: { hasSource: true, extractionComplete: true, knownLevel: "ALTO_RISCO" }, CUSTO: { hasSource: true, extractionComplete: false, knownLevel: "NORMAL" },
    SEGURANCA: { hasSource: true, extractionComplete: true, knownLevel: "ATENCAO" }, QUALIDADE: { hasSource: false, extractionComplete: false, knownLevel: null },
    SEGUROS: { hasSource: true, extractionComplete: true, knownLevel: seg.pillarLevel },
    PROCEDIMENTOS_ENTREGA: { hasSource: true, extractionComplete: true, knownLevel: entrega.severity === "CRITICO" ? "CRITICO" : entrega.severity === "ALTO_RISCO" ? "ALTO_RISCO" : "ATENCAO" },
  });
  assert.equal(s.length, 6); assert.equal(s.find((x) => x.pillar === "CUSTO").level, "INDETERMINADO"); assert.equal(s.find((x) => x.pillar === "QUALIDADE").level, "INDETERMINADO");
  assert.equal(s.find((x) => x.pillar === "SEGUROS").level, "ALTO_RISCO"); assert.equal(P.globalLevel(s), "CRITICO");
  assert.ok(seg.alerts.every((a) => a.simulated === true));
});
console.log(`\nR24 seis pilares + seguros: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
