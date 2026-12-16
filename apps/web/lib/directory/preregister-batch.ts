// R25 / A16 — PREPARAÇÃO em LOTE a partir da seleção por checkbox (AUD-R25-04: nada é concedido nem ativado). Núcleo puro: recebe a função de RPC por injeção (a ação de servidor passa
// `supabase.rpc("directory_stage_preregistration", …)`, que só REGISTRA a proposta (sem convite, sem vínculo); a confirmação é individual (directory_confirm_staged)). Regras: papel/área escolhidos EXPLICITAMENTE pelo administrador, iguais para o lote; ADMINISTRADOR
// não é permitido em lote (exige fluxo individual); máx. 50 por lote; domínio, suspensos, conflitos de identidade e perfis existentes são recusados antes
// de qualquer chamada; cada falha é isolada (um erro não interrompe nem desfaz os demais); nenhum acesso é concedido por este caminho.
import { planPreRegistration, type DirectoryRow } from "./reconcile";

export const MAX_BATCH = 50;
export const BATCH_ALLOWED_PERMISSIONS = ["COLABORADOR", "GERENTE"] as const;
/** Mesmas áreas aceitas por preRegisterProjectMemberAction (app/[projectId]/usuarios/actions.ts). */
export const BATCH_ALLOWED_AREAS = ["DIRETORIA", "ADMINISTRATIVO", "COMERCIAL", "FINANCEIRO", "ENGENHARIA", "ORÇAMENTO", "JURÍDICO", "PLANEJAMENTO", "COMPRAS", "SSMA/ESG"] as const;
export type RpcPreRegister = (args: { p_project_id: string; p_email: string; p_name: string; p_job_title: string | null; p_area: string; p_permission: string }) => PromiseLike<{ error: { message: string } | null }>;
export interface BatchInput { projectId: string; rows: DirectoryRow[]; selectedEmails: string[]; permission: string; area: string; rpc: RpcPreRegister }
export interface BatchItemResult { email: string; outcome: "PREPARADO" | "IGNORADO" | "FALHOU"; reason: string | null }
export interface BatchResult { ok: boolean; error: string | null; items: BatchItemResult[]; staged: number; grantsAccess: false }

export async function runPreRegistrationBatch(i: BatchInput): Promise<BatchResult> {
  const fail = (error: string): BatchResult => ({ ok: false, error, items: [], staged: 0, grantsAccess: false });
  const selected = [...new Set(i.selectedEmails.map((e) => e.trim().toLowerCase()).filter(Boolean))];
  if (selected.length === 0) return fail("Nenhum colaborador selecionado.");
  if (selected.length > MAX_BATCH) return fail(`Seleção acima do limite de ${MAX_BATCH} por lote (${selected.length}). Nada foi pré-cadastrado.`);
  if (!(BATCH_ALLOWED_PERMISSIONS as readonly string[]).includes(i.permission)) return fail(`Papel não permitido em lote (${i.permission || "vazio"}). ADMINISTRADOR exige o fluxo individual; escolha COLABORADOR ou GERENTE.`);
  if (!(BATCH_ALLOWED_AREAS as readonly string[]).includes(i.area)) return fail(`Área inválida (${i.area || "vazia"}).`);
  const plan = planPreRegistration(i.rows, selected);
  const items: BatchItemResult[] = plan.skipped.map((s) => ({ email: s.email, outcome: "IGNORADO", reason: s.reason }));
  const known = new Set(i.rows.map((r) => r.email)); for (const e of selected) if (!known.has(e)) items.push({ email: e, outcome: "IGNORADO", reason: "não consta no diretório carregado" });
  let done = 0;
  for (const r of plan.toPreRegister) {
    try {
      const { error } = await i.rpc({ p_project_id: i.projectId, p_email: r.email, p_name: r.name || r.email, p_job_title: r.title ?? null, p_area: i.area, p_permission: i.permission });
      if (error) items.push({ email: r.email, outcome: "FALHOU", reason: error.message }); else { items.push({ email: r.email, outcome: "PREPARADO", reason: null }); done++; }
    } catch (e) { items.push({ email: r.email, outcome: "FALHOU", reason: e instanceof Error ? e.message : "erro inesperado" }); }
  }
  return { ok: true, error: null, items, staged: done, grantsAccess: false };
}
