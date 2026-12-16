import "server-only";

import { createSupabaseServerClient } from "@axion/db/server";

import { getCurrentProjectPermission } from "@/lib/contract-review";

import type { DeliveryItem } from "./delivery-items";
import { DELIVERY_ITEM_COLUMNS, toDeliveryItem, type DeliveryItemRow } from "./delivery-mappers";

export interface DeliveryMember {
  userId: string;
  name: string;
}

export interface DeliveryOverview {
  /** false quando a migration ainda não foi aplicada neste ambiente. */
  available: boolean;
  projectName: string;
  /** Término previsto da obra (AAAA-MM-DD) ou null. */
  projectEndDay: string | null;
  /** Início da obra cadastrado (AAAA-MM-DD) ou null. */
  projectStartDay: string | null;
  /** Datas de início cadastradas e distintas (start_date x project_start_date): >1 = divergência. */
  startCandidates: string[];
  items: DeliveryItem[];
  members: DeliveryMember[];
  canEdit: boolean;
  /** false quando a coluna lead_days (migration 20261220100000) ainda não existe neste ambiente. */
  leadDaysAvailable: boolean;
  /** Referência da data de entrega (R18): contratual x planejamento; null = migration ausente neste ambiente. */
  reference: DeliveryReference | null;
}

export interface DeliveryReference {
  referenceDay: string | null;
  source: "CONTRATO" | "PLANEJAMENTO" | null;
  contractDay: string | null;
  contractBasis: string | null;
  /** Adiamento do planejamento ainda NÃO aplicado (aguarda confirmação com motivo). */
  pendingDay: string | null;
}

const MISSING_TABLE_CODES = new Set(["42P01", "PGRST205", "PGRST200"]);

export async function getDeliveryOverview(projectId: string): Promise<DeliveryOverview | null> {
  const supabase = await createSupabaseServerClient();

  const { data: project } = await supabase
    .from("projects")
    .select("id,name,start_date,project_start_date,baseline_end_date")
    .eq("id", projectId)
    .maybeSingle();
  if (!project) return null;

  const [{ data: itemRows, error: itemsError }, { data: memberRows }, permission] = await Promise.all([
    supabase.from("project_delivery_items").select(DELIVERY_ITEM_COLUMNS).eq("project_id", projectId).order("created_at", { ascending: true }),
    supabase.from("project_memberships").select("user_id,status").eq("project_id", projectId).eq("status", "ACTIVE"),
    getCurrentProjectPermission(projectId),
  ]);

  const base = {
    projectName: project.name as string,
    projectEndDay: project.baseline_end_date ? String(project.baseline_end_date).slice(0, 10) : null,
    projectStartDay: project.start_date ? String(project.start_date).slice(0, 10) : null,
    startCandidates: Array.from(
      new Set([project.start_date, project.project_start_date].filter(Boolean).map((d) => String(d).slice(0, 10)))
    ),
  };

  if (itemsError) {
    if (MISSING_TABLE_CODES.has(itemsError.code ?? "")) {
      return { available: false, ...base, items: [], members: [], canEdit: false, leadDaysAvailable: false, reference: null };
    }
    throw new Error("Falha ao carregar as providências da obra.");
  }

  const ids = (memberRows ?? []).map((m) => m.user_id as string);
  const { data: profiles } = ids.length ? await supabase.from("profiles").select("id,name").in("id", ids) : { data: [] };
  const members = (profiles ?? []).map((p) => ({ userId: p.id as string, name: (p.name as string) ?? "Colaborador" }));

  // Antecedência (R17): consulta separada e tolerante — ambiente sem a migration continua funcionando.
  const { data: leadRows, error: leadError } = await supabase.from("project_delivery_items").select("id,lead_days,lead_days_reason").eq("project_id", projectId);
  const leadAvailable = !leadError;
  const leadById = new Map((leadRows ?? []).map((r) => [r.id as string, r as { lead_days: number | null; lead_days_reason: string | null }]));

  const { data: refRow, error: refError } = await supabase.from("projects").select("contract_delivery_date,contract_delivery_basis,delivery_reference_date,delivery_reference_source,delivery_reference_pending_date").eq("id", projectId).maybeSingle();
  const day = (v: unknown) => (v ? String(v).slice(0, 10) : null);
  const reference: DeliveryReference | null = refError || !refRow ? null : { referenceDay: day(refRow.delivery_reference_date), source: (refRow.delivery_reference_source as DeliveryReference["source"]) ?? null, contractDay: day(refRow.contract_delivery_date), contractBasis: (refRow.contract_delivery_basis as string | null) ?? null, pendingDay: day(refRow.delivery_reference_pending_date) };

  return {
    available: true,
    ...base,
    reference,
    leadDaysAvailable: leadAvailable,
    items: ((itemRows ?? []) as unknown as DeliveryItemRow[]).map((row) => toDeliveryItem({ ...row, lead_days: leadById.get(row.id)?.lead_days ?? null, lead_days_reason: leadById.get(row.id)?.lead_days_reason ?? null })),
    members,
    canEdit: permission === "ADMINISTRADOR" || permission === "GESTOR" || permission === "GERENTE",
  };
}
