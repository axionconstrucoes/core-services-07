// R25 / A25 — carrega as exigências de seguro CONFIRMADAS do contrato e as validações humanas de apólices. Somente SELECT sob RLS, sempre por project_id.
// Falha NUNCA vira lista vazia silenciosa: devolve `status` explícito. Módulo ausente (migration pendente) => "INDISPONIVEL" (o pilar fica INDETERMINADO com a causa).
import { isModuleUnavailable } from "./errors";
import type { InsuranceClientLike } from "./data";
import { collectResponsibleRefs, resolveRequirementResponsible } from "./requirement-responsible";
import { derivePolicyParams, type InsuranceRequirement, type PolicyParams, type PolicyValidation } from "./obligation-assessment";

export type RequirementsLoadStatus = "OK" | "SEM_EXIGENCIAS_CONFIRMADAS" | "INDISPONIVEL" | "ERRO";
export interface RequirementsLoad { status: RequirementsLoadStatus; requirements: InsuranceRequirement[]; validations: Record<string, PolicyValidation>; policyParams: Record<string, PolicyParams>; droppedForeign: number; message: string }

interface ReqRow {
  id: string; project_id: string; modality: InsuranceRequirement["modality"]; clause_ref: string; source_ref: string | null; source_document_id: string | null; required_amount: number | string | null;
  required_params: InsuranceRequirement["requiredParams"] | null; presentation_due: string | null; contract_date: string | null; explicit_start: string | null; explicit_end: string | null;
  contract_end: string | null; post_delivery_months: number | null; delivery_date: string | null; status: string;
}
interface ValRow { policy_id: string; validated_by: string; validated_at: string; is_current: boolean }

const DEFAULT_PARAMS = { term: true, amount: true, coverages: [] as string[], beneficiary: null as string | null, endorsements: [] as string[] };

export async function loadInsuranceRequirements(client: InsuranceClientLike, projectId: string): Promise<RequirementsLoad> {
  const empty = (status: RequirementsLoadStatus, message: string): RequirementsLoad => ({ status, requirements: [], validations: {}, policyParams: {}, droppedForeign: 0, message });
  try {
    // A29: a validação vem da RPC que compara o hash do conteúdo aprovado com o conteúdo ATUAL (is_current=false => alteração material posterior).
    const [r, v, parties, clauses, endorsements, policies] = await Promise.all([
      client.from("insurance_requirements").select("*").eq("project_id", projectId).eq("status", "CONFIRMADA"),
      client.rpc("insurance_policy_validations_status", { p_project_id: projectId }),
      client.from("insurance_policy_parties").select("policy_id, party_role, party_name, active, project_id").eq("project_id", projectId),
      client.from("insurance_policy_clauses").select("policy_id, kind, title, project_id").eq("project_id", projectId),
      client.from("insurance_endorsements").select("policy_id, requested_text, coverage_effective, project_id").eq("project_id", projectId),
      client.from("insurance_policies").select("id, project_id").eq("project_id", projectId),
    ]);
    for (const res of [r, v, parties, clauses, endorsements, policies]) {
      if (res.error) return isModuleUnavailable(res.error) ? empty("INDISPONIVEL", "Módulo de exigências contratuais ainda não disponível neste banco (migration pendente). Pilar SEGUROS permanece indeterminado.") : empty("ERRO", "Falha ao carregar exigências de seguro; a ausência de dados não foi interpretada como ausência de exigência.");
    }
    let dropped = 0;
    const reqRows = ((r.data ?? []) as ReqRow[]).filter((x) => { const mine = x.project_id === projectId; if (!mine) dropped++; return mine; });
    const valRows = (v.data ?? []) as ValRow[];
    const requirements: InsuranceRequirement[] = reqRows.map((x) => ({
      id: x.id, modality: x.modality, clauseRef: x.clause_ref, sourceRef: x.source_ref ?? (x.source_document_id ? `documento:${x.source_document_id}` : ""),
      requiredAmount: x.required_amount === null || x.required_amount === "" ? null : Number(x.required_amount), requiredParams: { ...DEFAULT_PARAMS, ...(x.required_params ?? {}) },
      presentationDue: x.presentation_due, contractDate: x.contract_date, explicitStart: x.explicit_start, explicitEnd: x.explicit_end, contractEnd: x.contract_end,
      postDeliveryMonths: x.post_delivery_months, deliveryDate: x.delivery_date,
    }));
    // A76/AUD-R25-51: responsável efetivo (decisão humana gravada em required_params), sempre restrito a membros ATIVOS do mesmo projeto.
    const refs = collectResponsibleRefs(reqRows.map((x) => x.required_params as Record<string, unknown> | null));
    if (refs.userIds.length > 0 || refs.areas.length > 0) {
      try {
        const [mem, ar] = await Promise.all([
          client.from("project_memberships").select("user_id, status, profiles(name)").eq("project_id", projectId).eq("status", "ACTIVE"),
          refs.areas.length ? client.from("sla_area_responsibles").select("area, responsible_direct_user_id, project_id").eq("project_id", projectId) : Promise.resolve({ data: [], error: null }),
        ]);
        if (!mem.error && !ar.error) {
          const activeMemberNames: Record<string, string> = {};
          for (const m of (mem.data ?? []) as Array<{ user_id: string; profiles: { name: string } | { name: string }[] | null }>) { const pr = Array.isArray(m.profiles) ? m.profiles[0] : m.profiles; if (pr?.name) activeMemberNames[m.user_id] = pr.name; }
          const areaResponsibleUserId: Record<string, string | null> = {};
          for (const a of (ar.data ?? []) as Array<{ area: string; responsible_direct_user_id: string | null; project_id: string }>) if (a.project_id === projectId) areaResponsibleUserId[a.area] = a.responsible_direct_user_id;
          requirements.forEach((rq, i) => { rq.responsible = resolveRequirementResponsible(reqRows[i].required_params as Record<string, unknown> | null, { activeMemberNames, areaResponsibleUserId }).responsible; });
        }
      } catch { /* sem responsável: permanece "não definido" — nunca inventado */ }
    }
    // Validação mais recente por apólice.
    const validations: Record<string, PolicyValidation> = {};
    for (const x of [...valRows].sort((a, b) => a.validated_at.localeCompare(b.validated_at))) validations[x.policy_id] = { validatedAt: x.validated_at.slice(0, 10), validatedBy: x.validated_by, isCurrent: x.is_current };
    const mineOnly = <T extends { project_id?: string }>(rows: unknown): T[] => ((rows ?? []) as T[]).filter((x) => { const mine = x.project_id === undefined || x.project_id === projectId; if (!mine) dropped++; return mine; });
    const src = { parties: mineOnly<{ policy_id: string; party_role: string; party_name: string | null; active: boolean; project_id?: string }>(parties.data), clauses: mineOnly<{ policy_id: string; kind: string; title: string; project_id?: string }>(clauses.data), endorsements: mineOnly<{ policy_id: string; requested_text: string; coverage_effective: boolean; project_id?: string }>(endorsements.data) };
    const policyParams: Record<string, PolicyParams> = {};
    for (const pol of mineOnly<{ id: string; project_id?: string }>(policies.data)) policyParams[pol.id] = derivePolicyParams(pol.id, src);
    return requirements.length === 0
      ? { ...empty("SEM_EXIGENCIAS_CONFIRMADAS", "Nenhuma exigência de seguro CONFIRMADA a partir do contrato. O ACC não presume seguros exigidos."), validations, policyParams, droppedForeign: dropped }
      : { status: "OK", requirements, validations, policyParams, droppedForeign: dropped, message: `${requirements.length} exigência(s) contratual(is) confirmada(s).` };
  } catch {
    return empty("ERRO", "Falha ao carregar exigências de seguro; a ausência de dados não foi interpretada como ausência de exigência.");
  }
}
