// R25 REV.04 / A28-A29 — múltiplas apólices: cada apólice que comprova cobertura satisfaz INDIVIDUALMENTE o exigido; parâmetros reais (cobertura/beneficiário/endosso) vindos do
// cadastro; validação invalidada por alteração material; estados documentais; ausência de comprovação ≠ irregularidade (ALTO_RISCO). Sintético, sem rede.
import { register } from "node:module";
import assert from "node:assert/strict";
register("./ts-module-resolver.mjs", import.meta.url);
const A = await import("../apps/web/lib/insurance-ui/obligation-assessment");
let ok = 0, fail = 0;
const check = async (n, f) => { try { await f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", e.message); fail++; } };
const TODAY = "2026-12-13";
const pol = (o = {}) => ({ id: "p1", project_id: "prj", modality: "RC_GERAL", policy_number: "1", insurer_name: "Seg Sintética", broker_name: null, contract_document_id: null, contract_number: null, source_document_id: "doc1", source_ref: null, status: "VIGENTE", coverage_start: "2026-03-01", coverage_end: "2026-12-31", max_amount: 1000, currency: "BRL", notes: null, version_no: 1, row_version: 1, created_at: "2026-01-01", updated_at: "2026-01-01", ...o });
const req = (o = {}) => ({ id: "r1", modality: "RC_GERAL", clauseRef: "Cl. 12.1", sourceRef: "contrato p.9", requiredAmount: 1000, requiredParams: { term: true, amount: true, coverages: [], beneficiary: null, endorsements: [] }, presentationDue: "2026-04-01", contractDate: "2026-03-01", contractEnd: "2027-06-30", ...o });
const V = (...ids) => Object.fromEntries(ids.map((id) => [id, { validatedAt: "2026-12-01", validatedBy: "u", isCurrent: true }]));
const a = (o) => pol({ id: "p1", coverage_start: "2026-03-01", coverage_end: "2026-12-31", ...o });
const b = (o) => pol({ id: "p2", coverage_start: "2027-01-01", coverage_end: "2027-06-30", ...o });

await check("apólice secundária ADEQUADA (valor ok + validada) fecha a lacuna temporal => NORMAL", () => {
  assert.equal(A.assessProjectInsurance({ today: TODAY, requirements: [req()], policies: [a(), b()], validations: V("p1", "p2") }).pillarLevel, "NORMAL");
});
await check("apólice secundária com VALOR INFERIOR (incompatibilidade comprovada) NÃO fecha a lacuna: continua CRITICO (lacuna comprovada), nunca NORMAL", () => {
  const r = A.assessProjectInsurance({ today: TODAY, requirements: [req()], policies: [a(), b({ max_amount: 10 })], validations: V("p1", "p2") });
  assert.equal(r.pillarLevel, "CRITICO"); assert.notEqual(r.pillarLevel, "NORMAL"); assert.ok(["LACUNA_DE_COBERTURA", "IRREGULARIDADE_COMPROVADA"].includes(r.items[0].finding));
  // secundária (anterior) inadequada e principal (posterior, adequada): a lacuna do início continua comprovada
  const r2 = A.assessProjectInsurance({ today: TODAY, requirements: [req()], policies: [a({ max_amount: 10 }), b()], validations: V("p1", "p2") });
  assert.equal(r2.pillarLevel, "CRITICO"); assert.equal(r2.items[0].finding, "LACUNA_DE_COBERTURA");
});
await check("apólice secundária NÃO VALIDADA: a lacuna vira INDETERMINADA (não prova, não desprova) e nunca NORMAL", () => {
  const r = A.assessProjectInsurance({ today: TODAY, requirements: [req()], policies: [a(), b()], validations: V("p2") });
  assert.equal(r.pillarLevel, "INDETERMINADO"); assert.match(r.items[0].reason, /secundária ainda NÃO validada/); assert.notEqual(r.pillarLevel, "NORMAL");
});
await check("validação da secundária INVALIDADA por alteração material (isCurrent=false) volta a INDETERMINADA", () => {
  const v = { ...V("p1", "p2"), p2: { validatedAt: "2026-12-01", validatedBy: "u", isCurrent: false } };
  assert.equal(A.assessProjectInsurance({ today: TODAY, requirements: [req()], policies: [a(), b()], validations: v }).pillarLevel, "INDETERMINADO");
});
await check("cobertura exigida: secundária sem a cobertura comprovada é INADEQUADA; com parâmetros desconhecidos é INCERTA; completa é ADEQUADA", () => {
  const rq = req({ requiredParams: { term: true, amount: true, coverages: ["Danos Materiais"], beneficiary: "WEG S.A.", endorsements: [] } });
  const full = { coverages: ["DANOS MATERIAIS", "RC"], beneficiary: "WEG S.A.", endorsements: null };
  assert.equal(A.classifySecondary(b(), rq, V("p2").p2, full), "ADEQUADA");
  assert.equal(A.classifySecondary(b(), rq, V("p2").p2, { ...full, coverages: ["RC"] }), "INADEQUADA");
  assert.equal(A.classifySecondary(b(), rq, V("p2").p2, { ...full, beneficiary: "OUTRA EMPRESA" }), "INADEQUADA");
  assert.equal(A.classifySecondary(b(), rq, V("p2").p2, { coverages: null, beneficiary: null, endorsements: null }), "INCERTA");
  assert.equal(A.classifySecondary(b(), rq, null, full), "INCERTA");
});
await check("parâmetros REAIS: derivados do cadastro (cobertura/beneficiário/endosso efetivo); sem registro => null (não informado), nunca lista vazia 'ok'", () => {
  const src = { clauses: [{ policy_id: "p1", kind: "COBERTURA", title: " danos materiais " }, { policy_id: "p1", kind: "EXCLUSAO", title: "x" }], parties: [{ policy_id: "p1", party_role: "BENEFICIARIO", party_name: "WEG S.A.", active: true }, { policy_id: "p1", party_role: "BENEFICIARIO", party_name: "Antiga", active: false }], endorsements: [{ policy_id: "p1", requested_text: "Inclusão do local", coverage_effective: true }, { policy_id: "p1", requested_text: "pendente", coverage_effective: false }] };
  assert.deepEqual(A.derivePolicyParams("p1", src), { coverages: ["DANOS MATERIAIS"], beneficiary: "WEG S.A.", endorsements: ["INCLUSÃO DO LOCAL"] });
  assert.deepEqual(A.derivePolicyParams("p2", src), { coverages: null, beneficiary: null, endorsements: null });
});
await check("a apólice principal usa os parâmetros reais: cobertura exigida ausente => CRITICO comprovado; desconhecida => INDETERMINADA", () => {
  const rq = req({ presentationDue: "2099-01-01", requiredParams: { term: true, amount: true, coverages: ["danos materiais"], beneficiary: null, endorsements: [] } });
  const base = { today: TODAY, requirements: [rq], policies: [a({ coverage_end: "2027-06-30" })], validations: V("p1") };
  assert.equal(A.assessProjectInsurance({ ...base, policyParams: { p1: { coverages: ["RC"], beneficiary: null, endorsements: null } } }).pillarLevel, "CRITICO");
  assert.equal(A.assessProjectInsurance({ ...base, policyParams: { p1: { coverages: null, beneficiary: null, endorsements: null } } }).pillarLevel, "INDETERMINADO");
  assert.equal(A.assessProjectInsurance({ ...base, policyParams: { p1: { coverages: ["DANOS MATERIAIS"], beneficiary: null, endorsements: null } } }).pillarLevel, "NORMAL");
});
await check("validação invalidada (conteúdo mudou) NÃO vale: INDETERMINADA com a causa explicada", () => {
  const r = A.assessProjectInsurance({ today: TODAY, requirements: [req()], policies: [a({ coverage_end: "2027-06-30" })], validations: { p1: { validatedAt: "2026-12-01", validatedBy: "u", isCurrent: false } } });
  assert.equal(r.pillarLevel, "INDETERMINADO"); assert.match(r.items[0].reason, /alterada depois da última validação/); assert.equal(r.items[0].documentState, "AGUARDANDO_REVISAO");
});
await check("estados documentais: não recebido / aguardando revisão / validado / vencido / cancelado / substituído / incompatibilidade comprovada", () => {
  const st = (policies, validations) => A.assessProjectInsurance({ today: TODAY, requirements: [req({ presentationDue: "2099-01-01" })], policies, validations }).items[0].documentState;
  assert.equal(st([], {}), "NAO_RECEBIDO");
  assert.equal(st([a({ coverage_end: "2027-06-30" })], {}), "AGUARDANDO_REVISAO");
  assert.equal(st([a({ coverage_end: "2027-06-30" })], V("p1")), "VALIDADO");
  assert.equal(st([a({ status: "VENCIDA" })], V("p1")), "VENCIDO");
  assert.equal(st([a({ status: "CANCELADA" })], V("p1")), "CANCELADO");
  assert.equal(st([a({ status: "SUBSTITUIDA" })], V("p1")), "SUBSTITUIDO");
  assert.equal(st([a({ max_amount: 5, coverage_end: "2027-06-30" })], V("p1")), "INCOMPATIBILIDADE_COMPROVADA");
});
await check("ausência de comprovação com apresentação vencida => ALTO_RISCO + alerta ALTO (não afirma inexistência); sem data de apresentação => INDETERMINADO", () => {
  const r = A.assessProjectInsurance({ today: TODAY, requirements: [req()], policies: [], validations: {} });
  assert.equal(r.pillarLevel, "ALTO_RISCO"); assert.equal(r.alerts[0].severity, "ALTO"); assert.match(r.items[0].reason, /Não afirma inexistência/);
  assert.equal(A.assessProjectInsurance({ today: TODAY, requirements: [req({ presentationDue: null })], policies: [], validations: {} }).pillarLevel, "INDETERMINADO");
});
await check("vigência exigida inicia na data do contrato (regra aprovada), salvo disposição expressa", () => {
  const r = A.assessProjectInsurance({ today: TODAY, requirements: [req()], policies: [a({ coverage_start: "2026-05-01", coverage_end: "2027-06-30" })], validations: V("p1") });
  assert.equal(r.items[0].term.startBasis, "DATA_DO_CONTRATO"); assert.equal(r.pillarLevel, "CRITICO"); assert.equal(r.items[0].finding, "LACUNA_DE_COBERTURA");
});
console.log(`\nR25 seguros múltiplas apólices: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
