// R25 REV.05 / A53 — separação entre conformidade presente, risco futuro (janela de atenção), criticidade atual, insuficiência e descumprimento.
// Cenário-chave: aditivo que PRORROGA o término contratual e cria lacuna FUTURA na cobertura. Requisitos escritos a partir do contrato, não do código existente.
import { register } from "node:module";
import assert from "node:assert/strict";
register("./ts-module-resolver.mjs", import.meta.url);
const A = await import("../apps/web/lib/insurance-ui/obligation-assessment");
let ok = 0, fail = 0;
const check = async (n, f) => { try { await f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", e.message); fail++; } };
const pol = (o = {}) => ({ id: "p1", project_id: "prj", modality: "RC_GERAL", policy_number: "1", insurer_name: "Seg Sintética", broker_name: null, contract_document_id: null, contract_number: null, source_document_id: "doc1", source_ref: null, status: "VIGENTE", coverage_start: "2026-03-01", coverage_end: "2027-03-01", max_amount: 5000, ...o });
const req = (o = {}) => ({ id: "r1", modality: "RC_GERAL", clauseRef: "Cl. 12.1", sourceRef: "contrato p.9", requiredAmount: 1000, requiredParams: { term: true, amount: true, coverages: [], beneficiary: null, endorsements: [] }, presentationDue: "2026-04-01", contractDate: "2026-03-01", contractEnd: "2027-03-01", responsible: "Fulano (Contratos)", ...o });
const V = { p1: { validatedAt: "2026-12-01", validatedBy: "u", isCurrent: true } };
const run = (today, requirement, policy = pol()) => A.assessProjectInsurance({ today, requirements: [requirement], policies: [policy], validations: V });

await check("sem aditivo: cobertura até o término exigido ⇒ NORMAL, conformidade COMPROVADA, sem risco futuro", () => {
  const r = run("2026-12-14", req()); const it = r.items[0];
  assert.equal(r.pillarLevel, "NORMAL"); assert.equal(it.presentCompliance, "COMPROVADA"); assert.equal(it.futureRisk, null); assert.equal(r.futureRisks.length, 0);
});
await check("ADITIVO prorroga o término (contrato→2027-09-30) e a apólice termina antes: hoje NORMAL/COMPROVADA, mas RISCO FUTURO visível com data, fonte, responsável, ação, reavaliação e escalonamento", () => {
  const r = run("2026-12-14", req({ contractEnd: "2027-09-30", sourceRef: "Aditivo 01 p.3" })); const it = r.items[0]; const f = it.futureRisk;
  assert.equal(r.pillarLevel, "NORMAL", "não é descumprimento hoje"); assert.equal(it.presentCompliance, "COMPROVADA"); assert.ok(f, "risco futuro ausente");
  assert.equal(f.coverageEndsOn, "2027-03-01"); assert.equal(f.requiredEndsOn, "2027-09-30"); assert.equal(f.gapDays, 213); assert.equal(f.windowOpen, false);
  assert.equal(f.windowOpensOn, "2027-01-30"); assert.equal(f.reassessOn, "2027-01-30"); assert.equal(f.responsible, "Fulano (Contratos)");
  assert.match(f.source, /Cl\. 12\.1/); assert.match(f.source, /Aditivo 01/); assert.match(f.preventiveAction, /2027-03-01\.\.2027-09-30/); assert.match(f.escalation, /escalar/);
  assert.match(r.note, /Risco futuro \(não é descumprimento hoje\)/); assert.equal(r.futureRisks.length, 1);
  assert.equal(r.alerts.length, 0, "sem alerta crítico antes da janela");
});
await check("dentro da janela de atenção (30 dias) ⇒ ATENCAO (VENCIMENTO_PROXIMO) com janela aberta e reavaliação em 7 dias", () => {
  const r = run("2027-02-10", req({ contractEnd: "2027-09-30" })); const f = r.items[0].futureRisk;
  assert.equal(r.pillarLevel, "ATENCAO"); assert.equal(r.items[0].finding, "VENCIMENTO_PROXIMO"); assert.equal(r.items[0].presentCompliance, "COMPROVADA");
  assert.equal(f.windowOpen, true); assert.equal(f.reassessOn, "2027-02-17"); assert.equal(f.escalateOn, "2027-02-22"); assert.ok(r.alerts.some((x) => x.severity === "MEDIO" || x.severity === "ALTO" || x.severity === "CRITICO" || x.severity === "INFORMATIVO"));
});
await check("após a cobertura acabar sem renovação ⇒ lacuna COMPROVADA: CRITICO, DESCUMPRIDA e sem 'risco futuro' (já é presente)", () => {
  const r = run("2027-03-15", req({ contractEnd: "2027-09-30" })); const it = r.items[0];
  assert.equal(r.pillarLevel, "CRITICO"); assert.equal(it.finding, "LACUNA_DE_COBERTURA"); assert.equal(it.presentCompliance, "DESCUMPRIDA"); assert.equal(it.futureRisk, null);
});
await check("apólice sucessora validada cobrindo o restante ⇒ risco futuro desaparece e fica NORMAL", () => {
  const r = A.assessProjectInsurance({ today: "2026-12-14", requirements: [req({ contractEnd: "2027-09-30" })], policies: [pol(), pol({ id: "p2", coverage_start: "2027-03-02", coverage_end: "2027-09-30" })], validations: { ...V, p2: { validatedAt: "2026-12-01", validatedBy: "u", isCurrent: true } } });
  assert.equal(r.pillarLevel, "NORMAL"); assert.equal(r.items[0].futureRisk, null);
});
await check("NORMAL presente exige evidência: sem apólice nunca é COMPROVADA nem NORMAL (ausência ≠ conformidade), e vencida só gera ALTO_RISCO/NAO_COMPROVADA (não prova violação)", () => {
  const none = A.assessProjectInsurance({ today: "2026-12-14", requirements: [req({ presentationDue: "2027-02-01" })], policies: [], validations: {} });
  assert.notEqual(none.pillarLevel, "NORMAL"); assert.equal(none.items[0].presentCompliance, "NAO_COMPROVADA"); assert.equal(none.items[0].futureRisk, null);
  const overdue = A.assessProjectInsurance({ today: "2026-12-14", requirements: [req()], policies: [], validations: {} });
  assert.equal(overdue.pillarLevel, "ALTO_RISCO"); assert.equal(overdue.items[0].presentCompliance, "NAO_COMPROVADA");
});
await check("apólice anexada e NÃO validada com risco futuro: INDETERMINADA/NAO_COMPROVADA (insuficiência), nunca NORMAL; risco futuro continua informado", () => {
  const r = A.assessProjectInsurance({ today: "2026-12-14", requirements: [req({ contractEnd: "2027-09-30" })], policies: [pol()], validations: {} });
  assert.equal(r.pillarLevel, "INDETERMINADO"); assert.equal(r.items[0].presentCompliance, "NAO_COMPROVADA"); assert.ok(r.items[0].futureRisk);
});
await check("irregularidade comprovada (valor inferior) ⇒ DESCUMPRIDA/CRITICO, independentemente de qualquer risco futuro", () => {
  const r = run("2026-12-14", req({ contractEnd: "2027-09-30" }), pol({ max_amount: 10 }));
  assert.equal(r.pillarLevel, "CRITICO"); assert.equal(r.items[0].presentCompliance, "DESCUMPRIDA");
});
await check("sem responsável cadastrado o ACC NÃO inventa responsável (null)", () => {
  const r = run("2026-12-14", req({ contractEnd: "2027-09-30", responsible: undefined })); assert.equal(r.items[0].futureRisk.responsible, null);
});
console.log(`\nR25 REV.05 A53 futureRisk: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
