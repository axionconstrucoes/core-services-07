// R25 — leitura (SELECT sob RLS) que alimenta a criticidade de SEGUROS e PROCEDIMENTOS DE ENTREGA no CONCEITO BASE.
// Falha de leitura NUNCA vira NORMAL: o nível fica INDETERMINADO com a causa.
import "server-only";
import { createSupabaseServerClient } from "@axion/db/server";
import { loadInsuranceWorkspace } from "@/lib/insurance-ui/data";
import { loadInsuranceRequirements } from "@/lib/insurance-ui/load-requirements";
import { assessProjectInsurance } from "@/lib/insurance-ui/obligation-assessment";
import { getDeliveryOverview } from "@/lib/delivery/delivery-data";
import { assessDeliveryPillar, worstLevel, legacySeverityToLevel } from "./insurance-delivery-levels";
import type { PillarLevel } from "./official";

export interface ConceitoLevels { seguros: { level: PillarLevel; note: string }; entrega: { level: PillarLevel; note: string } }

export async function getConceitoLevels(projectId: string, today: string, legacyInsuranceSeverity: string | null | undefined): Promise<ConceitoLevels> {
  let seguros: ConceitoLevels["seguros"] = { level: "INDETERMINADO", note: "Leitura dos seguros indisponível; não é normalidade." };
  try {
    const supabase = await createSupabaseServerClient();
    const [load, reqs] = await Promise.all([loadInsuranceWorkspace(supabase, projectId, today), loadInsuranceRequirements(supabase, projectId)]);
    const a = assessProjectInsurance({ today, requirements: reqs.requirements, policies: load.data.policies, validations: reqs.validations, policyParams: reqs.policyParams, loadStatus: reqs.status, loadMessage: reqs.message });
    // O painel legado (instrumentos/endossos/sinistros) continua contando: o pior nível prevalece; sem exigência confirmada o resultado é INDETERMINADO.
    seguros = { level: worstLevel([a.pillarLevel, legacySeverityToLevel(legacyInsuranceSeverity)]), note: a.note ?? "" };
  } catch {
    // mantém INDETERMINADO
  }
  let entrega: ConceitoLevels["entrega"] = { level: "INDETERMINADO", note: "Leitura dos procedimentos de entrega indisponível; não é normalidade." };
  try {
    const ov = await getDeliveryOverview(projectId);
    if (ov && ov.available) { const r = assessDeliveryPillar(ov.items, today); entrega = { level: r.level, note: r.note }; }
    else entrega = { level: "INDETERMINADO", note: "Módulo de procedimentos de entrega indisponível neste ambiente." };
  } catch {
    // mantém INDETERMINADO
  }
  return { seguros, entrega };
}
