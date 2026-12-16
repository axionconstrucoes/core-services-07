// R25 REV.04 / A37 — homologação ponta a ponta SINTÉTICA dos seis pilares: cenários de contrato (original, aditivo, prazo/valor alterado, apólice incompatível/vencida,
// renovação, ausência de documentação, informações contraditórias, dados insuficientes) -> nível por pilar -> nível global -> alerta SIMULADO. Nada é enviado. Dados 100% fictícios.
import { register } from "node:module";
import assert from "node:assert/strict";
register("./ts-module-resolver.mjs", import.meta.url);
const P = await import("../apps/web/lib/pilares/official");
const A = await import("../apps/web/lib/insurance-ui/obligation-assessment");
let ok = 0, fail = 0; const check = (n, f) => { try { f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", e.message); fail++; } };
const TODAY = "2026-12-14";
const pol = (o = {}) => ({ id: "p1", project_id: "SINTETICO", modality: "RC_GERAL", policy_number: "SINT-1", insurer_name: "Seguradora Sintética", broker_name: null, contract_document_id: null, contract_number: null, source_document_id: "doc-sint", source_ref: null, status: "VIGENTE", coverage_start: "2026-03-01", coverage_end: "2027-06-30", max_amount: 1000, currency: "BRL", notes: null, version_no: 1, row_version: 1, created_at: "2026-01-01", updated_at: "2026-01-01", ...o });
const req = (o = {}) => ({ id: "r1", modality: "RC_GERAL", clauseRef: "Cl. 12.1 (SINTÉTICA)", sourceRef: "contrato-sintetico.pdf", requiredAmount: 1000, requiredParams: { term: true, amount: true, coverages: [], beneficiary: null, endorsements: [] }, presentationDue: "2026-04-01", contractDate: "2026-03-01", contractEnd: "2027-06-30", ...o });
const V = (...ids) => Object.fromEntries(ids.map((i) => [i, { validatedAt: "2026-12-01", validatedBy: "u", isCurrent: true }]));
const seg = (o) => A.assessProjectInsurance({ today: TODAY, requirements: [req()], policies: [pol()], validations: V("p1"), ...o });
const cov = (known, src = true, ext = true) => ({ hasSource: src, extractionComplete: ext, knownLevel: known });
const roll = (segLevel, rest = {}) => { const s = P.summarizePillars({ PRAZO: cov("NORMAL"), CUSTO: cov("NORMAL"), SEGURANCA: cov("NORMAL"), QUALIDADE: cov("NORMAL"), SEGUROS: cov(segLevel), PROCEDIMENTOS_ENTREGA: cov("NORMAL"), ...rest }); return { s, g: P.globalLevel(s) }; };

check("contrato original com apólice válida e validada => SEGUROS NORMAL, global NORMAL", () => { const r = seg(); assert.equal(r.pillarLevel, "NORMAL"); assert.equal(roll(r.pillarLevel).g, "NORMAL"); assert.equal(r.alerts.length, 0); });
check("aditivo que prorroga o término: apólice cobre o presente => NORMAL (lacuna FUTURA distante não é violação); ao entrar na janela de aviso => ATENCAO/VENCIMENTO_PROXIMO + alerta simulado; vencida a cobertura => CRITICO", () => {
  const ad = [req({ contractEnd: "2027-12-31" })];
  assert.equal(seg({ requirements: ad }).pillarLevel, "NORMAL");
  const near = seg({ today: "2027-06-10", requirements: ad, validations: { p1: { validatedAt: "2027-06-01", validatedBy: "u", isCurrent: true } } });
  assert.equal(near.pillarLevel, "ATENCAO"); assert.equal(near.items[0].finding, "VENCIMENTO_PROXIMO"); assert.ok(near.alerts[0].simulated);
  const after = seg({ today: "2027-08-01", requirements: ad, validations: { p1: { validatedAt: "2027-07-20", validatedBy: "u", isCurrent: true } } });
  assert.equal(after.pillarLevel, "CRITICO"); assert.equal(after.items[0].finding, "LACUNA_DE_COBERTURA"); assert.equal(roll(after.pillarLevel).g, "CRITICO");
});
check("aditivo que eleva o valor exigido: valor segurado insuficiente => CRITICO", () => { assert.equal(seg({ requirements: [req({ requiredAmount: 5000 })] }).pillarLevel, "CRITICO"); });
check("apólice VENCIDA (status) => nunca NORMAL; estado documental VENCIDO", () => { const r = seg({ policies: [pol({ status: "VENCIDA" })] }); assert.notEqual(r.pillarLevel, "NORMAL"); assert.equal(r.items[0].documentState, "VENCIDO"); });
check("renovação: segunda apólice adequada e validada cobre o período seguinte => NORMAL; sem validação => INDETERMINADO (nunca NORMAL)", () => {
  const a = pol({ id: "p1", coverage_end: "2026-12-31" }), b = pol({ id: "p2", coverage_start: "2027-01-01", coverage_end: "2027-06-30" });
  assert.equal(seg({ policies: [a, b], validations: V("p1", "p2") }).pillarLevel, "NORMAL");
  assert.equal(seg({ policies: [a, b], validations: V("p1") }).pillarLevel, "INDETERMINADO");
});
check("ausência de documentação (apólice não carregada) com prazo vencido => ALTO_RISCO, sem afirmar inexistência; global ALTO_RISCO", () => {
  const r = seg({ policies: [], validations: {} }); assert.equal(r.pillarLevel, "ALTO_RISCO"); assert.match(r.items[0].reason, /Não afirma inexistência/); assert.equal(roll(r.pillarLevel).g, "ALTO_RISCO"); assert.equal(r.alerts[0].severity, "ALTO");
});
check("ausência de documentação com prazo de apresentação ainda a vencer => não é violação (não ALTO_RISCO/CRITICO)", () => {
  const r = seg({ policies: [], validations: {}, requirements: [req({ presentationDue: "2027-01-31" })] }); assert.ok(!["ALTO_RISCO", "CRITICO"].includes(r.pillarLevel));
});
check("informações contraditórias (valor da apólice diverge do exigido e do declarado): incompatibilidade comprovada prevalece sobre 'validada'", () => {
  const r = seg({ policies: [pol({ max_amount: 10 })] }); assert.equal(r.pillarLevel, "CRITICO"); assert.equal(r.items[0].documentState, "INCOMPATIBILIDADE_COMPROVADA");
});
check("alteração material da apólice invalida a validação: volta a INDETERMINADO (não confia em validação antiga)", () => {
  assert.equal(seg({ validations: { p1: { validatedAt: "2026-12-01", validatedBy: "u", isCurrent: false } } }).pillarLevel, "INDETERMINADO");
});
check("dados insuficientes em QUALQUER pilar nunca viram NORMAL (sem fonte / extração incompleta / não avaliado)", () => {
  for (const c of [cov(null), cov("NORMAL", false), cov("NORMAL", true, false)]) assert.equal(P.levelForCoverage(c), "INDETERMINADO");
  assert.equal(P.globalLevel(P.summarizePillars({})), "INDETERMINADO");
});
check("risco elevado em um pilar prevalece sobre indeterminados e normais; global = pior conhecido", () => {
  const { s, g } = roll("NORMAL", { PRAZO: cov("ALTO_RISCO"), QUALIDADE: cov(null, false, false) }); assert.equal(g, "ALTO_RISCO"); assert.equal(s.find((x) => x.pillar === "QUALIDADE").level, "INDETERMINADO");
});
check("conclusão física não é conclusão contratual: pilar de entrega sem evidência não fica NORMAL", () => { assert.equal(P.levelForCoverage(cov(null, true, true)), "INDETERMINADO"); });
check("ciclo ponta a ponta sintético: fonte -> exigência confirmada -> apólice validada -> NORMAL; mudança material -> reavaliação -> INDETERMINADO -> revalidação -> NORMAL", () => {
  assert.equal(seg().pillarLevel, "NORMAL");
  assert.equal(seg({ validations: { p1: { validatedAt: "2026-12-01", validatedBy: "u", isCurrent: false } } }).pillarLevel, "INDETERMINADO");
  assert.equal(seg({ validations: V("p1") }).pillarLevel, "NORMAL");
});
check("todos os alertas de seguros são SIMULADOS (nenhum envio real) e têm fundamento contratual (cláusula)", () => {
  for (const o of [{ policies: [], validations: {} }, { policies: [pol({ max_amount: 1 })] }, { today: "2027-08-01", requirements: [req({ contractEnd: "2027-12-31" })], validations: { p1: { validatedAt: "2027-07-20", validatedBy: "u", isCurrent: true } } }]) for (const a of seg(o).alerts) { assert.equal(a.simulated, true); assert.ok(a.clauseRef); }
});
console.log(`\nR25 A37 seis pilares (cenários sintéticos): ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
