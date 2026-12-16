// FIXTURE estática (R25 REV.04 / A28): monta o componente REAL RequirementsManager com dados SINTÉTICOS (rotulados); Server Actions substituídas por stub.
import { createRoot } from "react-dom/client";
import { RequirementsManager } from "@/components/insurance/requirements-manager";

const scene = (location.hash || "#admin").slice(1);
const requirements = scene === "vazio" ? [] : [
  { id: "r1", modality: "RC_GERAL", clause_ref: "Cl. 12.1 (SINTÉTICA)", source_ref: "contrato-sintetico.pdf", required_amount: 1000, presentation_due: "2026-04-01", status: "RASCUNHO" },
  { id: "r2", modality: "RC_CRUZADA", clause_ref: "Cl. 12.2 (SINTÉTICA)", source_ref: "contrato-sintetico.pdf", required_amount: null, presentation_due: "2026-04-01", status: "CONFIRMADA" },
];
const items = scene === "vazio" ? [] : [{ requirementId: "r2", modality: "RC_CRUZADA", clauseRef: "Cl. 12.2", level: "CRITICO", finding: "AUSENCIA_DE_COMPROVACAO", reason: "Apresentação vencida e apólice não comprovada. Não afirma inexistência de cobertura.", policyId: null, term: {}, documentState: "NAO_RECEBIDO", pillarContribution: "ALTO_RISCO" }];
const policies = scene === "vazio" ? [] : [
  { id: "p1", modality: "RC_GERAL", policy_number: "SINT-1", insurer_name: "Seguradora Sintética", status: "VIGENTE", coverage_start: "2026-03-01", coverage_end: "2027-06-30" },
  { id: "p2", modality: "RC_GERAL", policy_number: "SINT-2", insurer_name: "Seguradora Sintética", status: "VIGENTE", coverage_start: "2027-07-01", coverage_end: "2027-12-31" },
];
const validations = scene === "vazio" ? [] : [{ policy_id: "p1", validation_id: "v1", is_current: true, validated_at: "2026-12-01T00:00:00Z" }, { policy_id: "p2", validation_id: "v2", is_current: false, validated_at: "2026-12-01T00:00:00Z" }];
const caps = scene === "leitura" ? { canManage: false, canAdmin: false } : scene === "gerente" ? { canManage: true, canAdmin: false } : { canManage: true, canAdmin: true };
createRoot(document.getElementById("root")!).render(<div style={{ padding: 16, maxWidth: 1100, margin: "0 auto" }}><RequirementsManager projectId="p-sintetico" requirements={requirements} policies={policies} validations={validations} items={items as never} {...caps} /></div>);
setTimeout(() => { (window as unknown as { __ready: boolean }).__ready = true; }, 150);
