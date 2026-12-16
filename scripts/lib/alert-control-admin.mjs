// Procedimento ADMINISTRATIVO da janela operacional dinâmica (R09). Fonte única das regras: apps/web/lib/email/alert-send-control.ts
// (buildOpenEntry / buildCloseEntry / evaluateControl) — nada é reimplementado aqui.
//
// Segurança:
//  - Padrão = SIMULAÇÃO: mostra o registro que seria gravado e NÃO grava nada, nem abre conexão.
//  - Gravar exige TRÊS coisas explícitas: --apply, ACC_CONTROL_APPLY_CONFIRM com o texto exato da operação (inclui o projeto) e credenciais
//    server-side no ambiente (nunca em argumento de linha de comando, nunca impressas).
//  - Fechar (desarmar) é sempre permitido sem a confirmação textual adicional além de --apply: fechar nunca amplia o envio.
//  - Depois de gravar, LÊ DE VOLTA e confirma com evaluateControl que o estado efetivo é o esperado (abertura => allow; fechamento => CLOSED).
//  - Abrir só é aceito se o Kill Switch estiver coerente com a etapa (a checagem é do pré-voo; aqui não se altera variável alguma).
import { register } from "node:module";
import { randomUUID } from "node:crypto";

register("../ts-module-resolver.mjs", import.meta.url);
const C = await import("../../apps/web/lib/email/alert-send-control");

export const OPEN_CONFIRM_PREFIX = "ABRIR-JANELA:";
export const CLOSE_CONFIRM_PREFIX = "FECHAR-JANELA:";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function expectedConfirmation(op, projectId) {
  return `${op === "open" ? OPEN_CONFIRM_PREFIX : CLOSE_CONFIRM_PREFIX}${projectId}`;
}

/** Valida os argumentos e monta o registro. Lança com mensagem objetiva. Nunca grava. */
export function planControl({ op, projectId, actor, reason, minutes, sources, types, now = new Date(), newId = randomUUID }) {
  if (op !== "open" && op !== "close") throw new Error("operação deve ser open ou close");
  if (!UUID.test(projectId ?? "")) throw new Error("projectId deve ser um UUID");
  if (op === "open") {
    const min = Number(minutes);
    if (!Number.isFinite(min) || min <= 0 || min > C.CONTROL_MAX_WINDOW_MS / 60000) throw new Error(`minutos deve estar entre 1 e ${C.CONTROL_MAX_WINDOW_MS / 60000}`);
    // Escopo é OBRIGATÓRIO na abertura: janela sem fonte/tipo explícitos não é aceita por este procedimento.
    if (!sources?.length || !types?.length) throw new Error("abertura exige --sources e --types explícitos (nunca janela aberta para tudo)");
    return C.buildOpenEntry({ projectId, actor: actor ?? "", reason: reason ?? "", now, durationMs: min * 60000, newId, sources, types });
  }
  return C.buildCloseEntry({ projectId, actor: actor ?? "", reason: reason ?? "", now, newId });
}

/** Aplica o plano. `client` é um cliente com .from(tabela).insert/select compatível com Supabase (injetável em testes). */
export async function applyControl({ client, entry, op, confirm, now = new Date() }) {
  if (confirm !== expectedConfirmation(op, entry.projectId)) throw new Error(`confirmação textual ausente ou incorreta (esperado: ${expectedConfirmation(op, entry.projectId)})`);
  const { error } = await client.from("audit_log_entries").insert({
    project_id: entry.projectId, actor_type: "SYSTEM", actor_user_id: null, actor_label: null,
    action: entry.action, entity_type: C.CONTROL_ENTITY_TYPE, entity_id: entry.entityId, detail: JSON.stringify(entry.detail),
  });
  if (error) throw new Error("falha ao gravar o registro de controle (nada foi assumido como aplicado)");
  // Leitura de volta pelo MESMO caminho do governador: o resultado efetivo é o que vale, não a gravação.
  const since = new Date(now.getTime() - C.CONTROL_LOOKBACK_MS).toISOString();
  const { data, error: e2 } = await client.from("audit_log_entries").select("action, entity_id, occurred_at, detail")
    .eq("entity_type", C.CONTROL_ENTITY_TYPE).eq("action", C.CONTROL_ACTION).eq("project_id", entry.projectId).gte("occurred_at", since)
    .order("occurred_at", { ascending: false }).limit(C.CONTROL_ROW_CAP + 1);
  if (e2 || !data) throw new Error("gravado, mas a leitura de verificação falhou: tratar a janela como INCERTA e fechar manualmente");
  const rows = data.map((r) => ({ entityId: r.entity_id, occurredAt: new Date(r.occurred_at).toISOString(), detail: r.detail }));
  const scope = { source: entry.detail.sources?.[0] ?? "RISCO", type: entry.detail.types?.[0] ?? "RISK_PILOT_SINGLE" };
  const decision = C.evaluateControl(rows, new Date(), scope);
  const ok = op === "open" ? decision.allow === true : decision.allow === false && decision.code === "CLOSED";
  return { written: true, verified: ok, effective: decision, entityId: entry.entityId };
}
