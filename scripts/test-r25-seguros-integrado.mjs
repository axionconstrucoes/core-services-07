// R25 / AUD-R24 — seguros INTEGRADOS: múltiplas apólices da mesma modalidade, estados de carga das exigências (vazio ≠ falha), isolamento por projeto,
// validação não presumida. Cliente de mentira (sem rede). A migration correspondente é testada em test-r25-insurance-requirements-pglite.mjs.
import { register } from "node:module";
import assert from "node:assert/strict";
register("./ts-module-resolver.mjs", import.meta.url);
const A = await import("../apps/web/lib/insurance-ui/obligation-assessment");
const L = await import("../apps/web/lib/insurance-ui/load-requirements");
let ok = 0, fail = 0;
const check = async (n, f) => { try { await f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", e.message); fail++; } };
const TODAY = "2026-12-13";
const pol = (o = {}) => ({ id: "p1", project_id: "prj", modality: "RC_GERAL", policy_number: "1", insurer_name: "X", broker_name: null, contract_document_id: null, contract_number: null, source_document_id: "doc1", source_ref: null, status: "VIGENTE", coverage_start: "2026-03-01", coverage_end: "2027-06-30", max_amount: 1000, currency: "BRL", notes: null, version_no: 1, row_version: 1, created_at: "", updated_at: "", ...o });
const req = (o = {}) => ({ id: "r1", modality: "RC_GERAL", clauseRef: "Cl. 12.1", sourceRef: "contrato p.9", requiredAmount: 1000, requiredParams: { term: true, amount: true, coverages: [], beneficiary: null, endorsements: [] }, presentationDue: "2026-04-01", contractDate: "2026-03-01", contractEnd: "2027-06-30", ...o });
const V = { p1: { validatedAt: "2026-12-01", validatedBy: "u" }, p2: { validatedAt: "2026-12-01", validatedBy: "u" } };

await check("duas apólices consecutivas da mesma modalidade cobrem o período todo (renovação por outra apólice) => NORMAL", () => {
  const a = pol({ id: "p1", coverage_start: "2026-03-01", coverage_end: "2026-12-31" }), b = pol({ id: "p2", coverage_start: "2027-01-01", coverage_end: "2027-06-30" });
  const r = A.assessProjectInsurance({ today: TODAY, requirements: [req()], policies: [a, b], validations: V });
  assert.equal(r.pillarLevel, "NORMAL");
});
await check("lacuna entre duas apólices é detectada (não NORMAL)", () => {
  const a = pol({ id: "p1", coverage_start: "2026-03-01", coverage_end: "2026-11-30" }), b = pol({ id: "p2", coverage_start: "2027-02-01", coverage_end: "2027-06-30" });
  assert.notEqual(A.assessProjectInsurance({ today: TODAY, requirements: [req()], policies: [a, b], validations: V }).pillarLevel, "NORMAL");
});
await check("apólice CANCELADA ou RASCUNHO nunca cobre período", () => {
  const a = pol({ id: "p1", coverage_start: "2026-03-01", coverage_end: "2026-12-31" });
  for (const st of ["CANCELADA", "RASCUNHO"]) assert.deepEqual(A.otherCoveragePeriods([a, pol({ id: "p2", status: st, coverage_start: "2027-01-01", coverage_end: "2027-06-30" })], a, "RC_GERAL"), []);
});
await check("apólice de OUTRA modalidade ou sem evidência não entra na cobertura", () => {
  const a = pol();
  assert.deepEqual(A.otherCoveragePeriods([a, pol({ id: "p2", modality: "RC_CRUZADA" }), pol({ id: "p3", source_document_id: null, source_ref: null })], a, "RC_GERAL"), []);
});
await check("duas exigências (RC_GERAL ok, RC_CRUZADA sem apólice vencida) => pilar ALTO_RISCO (ausência de comprovação vencida) e um alerta simulado", () => {
  const r = A.assessProjectInsurance({ today: TODAY, requirements: [req(), req({ id: "r2", modality: "RC_CRUZADA", clauseRef: "Cl. 12.2" })], policies: [pol()], validations: V });
  assert.equal(r.pillarLevel, "ALTO_RISCO"); assert.equal(r.alerts.length, 1); assert.equal(r.alerts[0].modality, "RC_CRUZADA");
});
await check("estado da carga explica o INDETERMINADO (módulo indisponível / sem exigências / erro) sem inventar checklist", () => {
  for (const [st, m] of [["INDISPONIVEL", "migration pendente"], ["SEM_EXIGENCIAS_CONFIRMADAS", "Nenhuma"], ["ERRO", "Falha"]]) {
    const r = A.assessProjectInsurance({ today: TODAY, requirements: [], policies: [pol()], loadStatus: st, loadMessage: m });
    assert.equal(r.pillarLevel, "INDETERMINADO"); assert.equal(r.note, m); assert.equal(r.alerts.length, 0);
  }
});

const fakeClient = (tables, errors = {}) => ({ rpc: async (name) => (name === "insurance_policy_validations_status" ? { data: tables.__vstatus ?? [], error: errors.__rpc ?? null } : { data: null, error: null }), from(t) {
  const q = { _f: [], select() { return q; }, eq(c, v) { q._f.push((r) => r[c] === v); return q; }, is(c, v) { q._f.push((r) => (v === null ? r[c] == null : r[c] === v)); return q; },
    then(res) { if (errors[t]) return res({ data: null, error: errors[t] }); return res({ data: (tables[t] ?? []).filter((r) => q._f.every((f) => f(r))), error: null }); } };
  return q;
} });
const rrow = (o = {}) => ({ id: "r1", project_id: "prj", modality: "RC_GERAL", clause_ref: "Cl. 1", source_ref: "c.pdf", source_document_id: null, required_amount: "1000.00", required_params: null, presentation_due: "2026-04-01", contract_date: "2026-03-01", explicit_start: null, explicit_end: null, contract_end: "2027-06-30", post_delivery_months: null, delivery_date: null, status: "CONFIRMADA", ...o });
await check("carga: só exigências CONFIRMADAS do projeto; rascunho e de outro projeto não entram", async () => {
  const c = fakeClient({ insurance_requirements: [rrow(), rrow({ id: "r2", status: "RASCUNHO" }), rrow({ id: "r3", project_id: "outro" })], insurance_policy_validations: [] });
  const r = await L.loadInsuranceRequirements(c, "prj"); assert.equal(r.status, "OK"); assert.deepEqual(r.requirements.map((x) => x.id), ["r1"]); assert.equal(r.requirements[0].requiredAmount, 1000);
});
await check("carga: lista vazia => SEM_EXIGENCIAS_CONFIRMADAS (não 'OK')", async () => assert.equal((await L.loadInsuranceRequirements(fakeClient({}), "prj")).status, "SEM_EXIGENCIAS_CONFIRMADAS"));
await check("carga: erro de consulta NÃO vira vazio silencioso (ERRO); módulo ausente => INDISPONIVEL", async () => {
  assert.equal((await L.loadInsuranceRequirements(fakeClient({}, { insurance_requirements: { message: "boom", code: "XX000" } }), "prj")).status, "ERRO");
  const u = await L.loadInsuranceRequirements(fakeClient({}, { insurance_requirements: { message: 'relation "public.insurance_requirements" does not exist', code: "42P01" } }), "prj");
  assert.equal(u.status, "INDISPONIVEL");
});
await check("carga: validação vem do status por hash (is_current); parâmetros reais derivados do cadastro; outro projeto descartado", async () => {
  const vs = (o) => ({ policy_id: "p1", validation_id: "v1", validated_by: "u2", validated_at: "2026-12-05T00:00:00Z", stored_hash: "a", current_hash: "a", is_current: true, ...o });
  const c = fakeClient({ insurance_requirements: [rrow()], __vstatus: [vs(), vs({ policy_id: "p2", is_current: false, validated_by: "u3" })],
    insurance_policies: [{ id: "p1", project_id: "prj" }, { id: "p2", project_id: "prj" }, { id: "p9", project_id: "outro" }],
    insurance_policy_clauses: [{ policy_id: "p1", kind: "COBERTURA", title: "Danos", project_id: "prj" }, { policy_id: "p9", kind: "COBERTURA", title: "X", project_id: "outro" }],
    insurance_policy_parties: [{ policy_id: "p1", party_role: "BENEFICIARIO", party_name: "WEG", active: true, project_id: "prj" }], insurance_endorsements: [] });
  const r = await L.loadInsuranceRequirements(c, "prj");
  assert.deepEqual(r.validations, { p1: { validatedAt: "2026-12-05", validatedBy: "u2", isCurrent: true }, p2: { validatedAt: "2026-12-05", validatedBy: "u3", isCurrent: false } });
  assert.deepEqual(r.policyParams.p1, { coverages: ["DANOS"], beneficiary: "WEG", endorsements: null }); assert.deepEqual(r.policyParams.p2, { coverages: null, beneficiary: null, endorsements: null });
  assert.equal(r.policyParams.p9, undefined); assert.equal(r.droppedForeign, 0); // a consulta já filtra por projeto; mineOnly é a segunda barreira
});
console.log(`\nR25 seguros integrado: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
