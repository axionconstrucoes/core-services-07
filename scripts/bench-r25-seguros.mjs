// R25 REV.04 / A40 — medição local (sem rede, sem infra de produção) do custo de avaliar seguros com apólices secundárias e derivação de parâmetros.
import { register } from "node:module";
register("./ts-module-resolver.mjs", import.meta.url);
const A = await import("../apps/web/lib/insurance-ui/obligation-assessment");
const mk = (n) => {
  const policies = [], clauses = [], parties = [], endorsements = [], validations = {}, requirements = [];
  for (let i = 0; i < n; i++) {
    const id = `p${i}`; policies.push({ id, project_id: "S", modality: "RC_GERAL", policy_number: String(i), insurer_name: "S", source_document_id: "d", source_ref: null, status: "VIGENTE", coverage_start: `2026-${String(1 + (i % 9)).padStart(2, "0")}-01`, coverage_end: "2027-12-31", max_amount: 1000 + i, currency: "BRL" });
    for (let c = 0; c < 5; c++) clauses.push({ policy_id: id, kind: "COBERTURA", title: `Cobertura ${c}` });
    parties.push({ policy_id: id, party_role: "BENEFICIARIO", party_name: "WEG", active: true }); endorsements.push({ policy_id: id, requested_text: "E", coverage_effective: true });
    validations[id] = { validatedAt: "2026-12-01", validatedBy: "u", isCurrent: true };
  }
  for (let r = 0; r < 20; r++) requirements.push({ id: `r${r}`, modality: "RC_GERAL", clauseRef: `Cl ${r}`, sourceRef: "s", requiredAmount: 1000, requiredParams: { term: true, amount: true, coverages: ["COBERTURA 1"], beneficiary: "WEG", endorsements: [] }, presentationDue: "2026-04-01", contractDate: "2026-03-01", contractEnd: "2027-06-30" });
  return { policies, clauses, parties, endorsements, validations, requirements };
};
for (const n of [10, 100, 500]) {
  const d = mk(n); const t0 = performance.now();
  const params = Object.fromEntries(d.policies.map((p) => [p.id, A.derivePolicyParams(p.id, d)])); const t1 = performance.now();
  const r = A.assessProjectInsurance({ today: "2026-12-14", requirements: d.requirements, policies: d.policies, validations: d.validations, policyParams: params }); const t2 = performance.now();
  console.log(`apólices=${n} exigências=20 | derivar parâmetros ${(t1 - t0).toFixed(1)} ms | avaliar ${(t2 - t1).toFixed(1)} ms | nível ${r.pillarLevel}`);
}
