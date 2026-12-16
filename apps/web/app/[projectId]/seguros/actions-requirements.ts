"use server";

// R25 REV.04 / A28 — Server Actions do cadastro de EXIGÊNCIAS contratuais de seguro e da VALIDAÇÃO humana de apólices. Sessão do usuário (RLS) + RPCs SECURITY DEFINER
// (insurance_requirement_save/confirm/revoke, insurance_policy_validate/_revoke); o banco é a autoridade e repete todas as checagens. Nada é enviado; nada usa service-role.
import { revalidatePath } from "next/cache";
import { createSupabaseServerClient } from "@axion/db/server";

const MODALITIES = ["SEGURO_GARANTIA_EXECUTANTE", "ADIANTAMENTO_PAGAMENTO", "RETENCAO_PAGAMENTOS", "POS_ENTREGA", "RISCOS_ENGENHARIA", "RC_GERAL", "RC_CRUZADA", "RC_PROFISSIONAL", "MAQUINAS_EQUIPAMENTOS"];
const text = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const required = (f: FormData, k: string) => { const v = text(f, k); if (!v) throw new Error(`Campo obrigatório ausente: ${k}`); return v; };
const nullable = (f: FormData, k: string) => text(f, k) || null;
const date = (f: FormData, k: string) => { const v = nullable(f, k); if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error(`Data inválida em ${k} (use AAAA-MM-DD)`); return v; };
const list = (f: FormData, k: string) => text(f, k).split(/[;\n]/).map((x) => x.trim()).filter(Boolean);
async function rpc(name: string, args: Record<string, unknown>, projectId: string) {
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc(name, args);
  if (error) throw new Error(error.message);
  revalidatePath(`/${projectId}/seguros`);
}

export async function saveInsuranceRequirementAction(formData: FormData): Promise<void> {
  const projectId = required(formData, "projectId");
  const modality = required(formData, "modality");
  if (!MODALITIES.includes(modality)) throw new Error("Modalidade inválida.");
  const months = nullable(formData, "post_delivery_months");
  const amount = nullable(formData, "required_amount");
  await rpc("insurance_requirement_save", {
    p_project_id: projectId, p_modality: modality, p_clause_ref: required(formData, "clause_ref"), p_source_document_id: nullable(formData, "source_document_id"), p_source_ref: nullable(formData, "source_ref"),
    p_required_amount: amount === null ? null : Number(amount),
    p_required_params: { term: true, amount: amount !== null, coverages: list(formData, "coverages"), beneficiary: nullable(formData, "beneficiary"), endorsements: list(formData, "endorsements") },
    p_presentation_due: date(formData, "presentation_due"), p_contract_date: date(formData, "contract_date"), p_explicit_start: date(formData, "explicit_start"), p_explicit_end: date(formData, "explicit_end"),
    p_contract_end: date(formData, "contract_end"), p_post_delivery_months: months === null ? null : Number(months), p_delivery_date: date(formData, "delivery_date"),
  }, projectId);
}
export async function confirmInsuranceRequirementAction(formData: FormData): Promise<void> { await rpc("insurance_requirement_confirm", { p_id: required(formData, "requirementId") }, required(formData, "projectId")); }
export async function revokeInsuranceRequirementAction(formData: FormData): Promise<void> { await rpc("insurance_requirement_revoke", { p_id: required(formData, "requirementId"), p_reason: required(formData, "reason") }, required(formData, "projectId")); }
export async function validateInsurancePolicyAction(formData: FormData): Promise<void> { await rpc("insurance_policy_validate", { p_policy_id: required(formData, "policyId"), p_note: text(formData, "note") }, required(formData, "projectId")); }
export async function revokeInsurancePolicyValidationAction(formData: FormData): Promise<void> { await rpc("insurance_policy_validation_revoke", { p_validation_id: required(formData, "validationId") }, required(formData, "projectId")); }
