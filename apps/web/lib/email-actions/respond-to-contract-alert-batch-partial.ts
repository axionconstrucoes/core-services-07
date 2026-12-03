import "server-only";

import { createSupabaseServerClient } from "@axion/db/server";

import { buildConsolidatedConfirmation, mapPartialRpcResult, type PartialBatchDecision, type PartialRpcResult } from "./contract-alert-batch-partial";

// REV.07.5 — resposta PARCIAL do lote, caso a caso (alternativa à resposta atômica; o fluxo atômico NÃO é alterado).
// Único ponto que chama a RPC submit_contract_alert_batch_response_partial com a SESSÃO do usuário (auth.uid() = quem responde):
// a RPC valida permissão, estado, prazo e encaminhamento POR CASO e devolve o resultado individual. Esta função só traduz o JSON da
// RPC para o contrato de PartialBatchDecision (mesmo usado pela confirmação consolidada). Nunca declara sucesso integral com rejeição/pendência.

export interface PartialRespondInput {
  batchId: string;
  responses: Array<{ eventId: string; action: string; assignedUserId?: string | null; plan?: string | null; committedDueAt?: string | null; committedInputKind?: "DATETIME" | "DATE" | null }>;
  titles?: Record<string, string>;
}

export type PartialRespondOutcome =
  | { ok: true; decision: PartialBatchDecision; batchClosed: boolean; pending: number; confirmation: { subject: string; text: string } }
  | { ok: false; status: 401 | 403 | 409 | 422 | 500; error: string };

export async function respondToContractAlertBatchPartial(input: PartialRespondInput): Promise<PartialRespondOutcome> {
  if (!Array.isArray(input.responses) || input.responses.length === 0) return { ok: false, status: 422, error: "Nenhuma resposta informada." };
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("submit_contract_alert_batch_response_partial", { p_batch_id: input.batchId, p_responses: input.responses });
  if (error) {
    const msg = error.message ?? "";
    if (/Sessão expirada/.test(msg)) return { ok: false, status: 401, error: "Sessão expirada." };
    if (/permissão/.test(msg)) return { ok: false, status: 403, error: "Sem permissão para responder este lote." };
    if (/já foi respondido|não encontrado|não está disponível/.test(msg)) return { ok: false, status: 409, error: msg };
    return { ok: false, status: 500, error: "Falha ao processar as respostas do lote." };
  }
  const mapped = mapPartialRpcResult((data ?? {}) as PartialRpcResult);
  return { ok: true, ...mapped, confirmation: buildConsolidatedConfirmation(mapped.decision, input.titles ?? {}) };
}
