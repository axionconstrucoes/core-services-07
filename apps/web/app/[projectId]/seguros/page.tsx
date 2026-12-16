import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { createSupabaseServerClient } from "@axion/db/server";
import { PageHeader } from "@/components/layout/page-header";
import { SegurosWorkspace } from "@/components/insurance/seguros-workspace";
import { FeatureInfo } from "@/components/shared/feature-info";
import { getCurrentProjectPermission } from "@/lib/contract-review";
import { getProject } from "@/lib/data";
import { loadInsuranceWorkspace } from "@/lib/insurance-ui/data";
import { loadPersistedSupport } from "@/lib/insurance-ui/persistence-data";
import { insuranceCapabilities } from "@/lib/insurance-ui/permissions";
import { assessProjectInsurance } from "@/lib/insurance-ui/obligation-assessment";
import { loadInsuranceRequirements } from "@/lib/insurance-ui/load-requirements";
import { RequirementsManager, type RequirementRow, type PolicyBrief, type ValidationBrief } from "@/components/insurance/requirements-manager";
import { ObligationAssessmentPanel } from "@/components/insurance/obligation-assessment-panel";

export const metadata: Metadata = { title: "Seguros" };

export default async function SegurosPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const [project, permission] = await Promise.all([getProject(projectId), getCurrentProjectPermission(projectId)]);
  if (!project) notFound();
  // Sem membership ativa: fail-closed (a RLS também devolveria zero linhas).
  if (!permission) notFound();
  const now = new Date();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const supabase = await createSupabaseServerClient();
  const [load, persisted] = await Promise.all([loadInsuranceWorkspace(supabase, projectId, today), loadPersistedSupport(supabase, projectId)]);
  const { data: authData } = await supabase.auth.getUser();
  // R25/A25: exigências CONFIRMADAS do contrato (tabela aditiva). Sem exigências/ módulo ausente/ falha => pilar INDETERMINADO com a causa, nunca NORMAL.
  const reqs = await loadInsuranceRequirements(supabase, projectId);
  const assessment = assessProjectInsurance({ today, requirements: reqs.requirements, policies: load.data.policies, validations: reqs.validations, policyParams: reqs.policyParams, loadStatus: reqs.status, loadMessage: reqs.message });
  const [allReqs, vstat] = await Promise.all([
    supabase.from("insurance_requirements").select("id, modality, clause_ref, source_ref, required_amount, presentation_due, status").eq("project_id", projectId).order("created_at"),
    supabase.rpc("insurance_policy_validations_status", { p_project_id: projectId }),
  ]);
  const requirementRows = (allReqs.error ? [] : (allReqs.data ?? [])) as RequirementRow[];
  const validationRows = (vstat.error ? [] : (vstat.data ?? [])) as ValidationBrief[];
  const policyBriefs: PolicyBrief[] = load.data.policies.map((x) => ({ id: x.id, modality: x.modality, policy_number: x.policy_number, insurer_name: x.insurer_name, status: x.status, coverage_start: x.coverage_start, coverage_end: x.coverage_end }));
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Seguros, fianças e sinistros"
        description="Apólices, fianças e garantias, endossos, adiantamentos, sinistros, dossiês e minutas. Tudo com fonte rastreável; nada é enviado por este sistema."
        actions={<FeatureInfo helpId="seguros.pagina.visao-geral" />}
      />
      <ObligationAssessmentPanel assessment={assessment} />
      <RequirementsManager projectId={projectId} requirements={requirementRows} policies={policyBriefs} validations={validationRows} items={assessment.items} canManage={permission === "ADMINISTRADOR" || permission === "GERENTE" || permission === "GESTOR"} canAdmin={permission === "ADMINISTRADOR"} />
      <SegurosWorkspace projectId={projectId} load={load} caps={insuranceCapabilities(permission)} today={today} nowIso={now.toISOString()} persisted={persisted} currentUserId={authData.user?.id ?? null} />
    </div>
  );
}
