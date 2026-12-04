// REV.07.4 — processamento PARCIAL do lote: cada caso é decidido de forma independente (um inválido não derruba os demais).
// Puro, sem I/O: decide o resultado de CADA caso; a persistência atômica POR CASO (RPC) é a etapa seguinte (ainda não implementada).
// Não substitui decideContractAlertBatchRespondOutcome (comportamento atômico aprovado); é a alternativa para ratificação.

import { validateCommittedDeadline, type CommittedRiskLevel } from "@/lib/sla/committed-deadline";

export type PartialAction = "RESOLVIDO" | "EM_ANDAMENTO" | "ENVIADO_PARA" | "ESPECIALISTA";

export interface PartialBatchItem {
  eventId: string;
  title: string;
  riskLevel: CommittedRiskLevel;
  /** Estado atual no banco (recarregado pelo endpoint). */
  currentStatus: "PENDING" | "IN_PROGRESS" | "ESCALATED" | "COMPLETED" | "CANCELLED";
  /** Usuário que responde tem permissão sobre ESTE caso. */
  responderAuthorized: boolean;
}

export interface PartialResponse {
  eventId: string;
  action: PartialAction;
  plan?: string | null;
  committedDate?: string | null; // MÉDIO/BAIXO
  committedDateTime?: string | null; // CRÍTICO/ALTO
  assignedUserId?: string | null;
  note?: string | null;
}

export type CaseOutcome =
  | { eventId: string; result: "PROCESSED"; action: PartialAction; newStatus: string; committedDueAt?: string; detail: string }
  | { eventId: string; result: "CONSULTED"; detail: string }
  | { eventId: string; result: "REJECTED"; reason: string }
  | { eventId: string; result: "ALREADY_RESOLVED"; detail: string }
  | { eventId: string; result: "DUPLICATE_IGNORED"; detail: string }
  | { eventId: string; result: "NO_RESPONSE"; detail: string };

export interface PartialBatchDecision {
  outcomes: CaseOutcome[];
  counts: Record<CaseOutcome["result"], number>;
  /** true só quando TODOS os casos foram processados/consultados sem rejeição e sem casos pendentes. */
  fullSuccess: boolean;
}

export function decideContractAlertBatchPartial(input: {
  batchStatus: "SENT" | "RESPONDED" | "PENDING" | "FAILED";
  items: readonly PartialBatchItem[];
  responses: readonly PartialResponse[];
  activeProjectMemberUserIds: ReadonlySet<string>;
  responderUserId: string;
  now: string;
}): PartialBatchDecision {
  const known = new Map(input.items.map((i) => [i.eventId, i]));
  const outcomes: CaseOutcome[] = [];
  const answered = new Set<string>();
  const seen = new Map<string, PartialResponse>();

  for (const r of input.responses) {
    const item = known.get(r.eventId);
    if (!item) { outcomes.push({ eventId: r.eventId, result: "REJECTED", reason: "Evento não pertence a esta mensagem." }); continue; }
    const prior = seen.get(r.eventId);
    if (prior) {
      outcomes.push(JSON.stringify(prior) === JSON.stringify(r)
        ? { eventId: r.eventId, result: "DUPLICATE_IGNORED", detail: "Resposta idêntica repetida: ignorada (idempotência)." }
        : { eventId: r.eventId, result: "REJECTED", reason: "Respostas conflitantes para o mesmo caso: nenhuma foi aplicada a esta repetição." });
      continue;
    }
    seen.set(r.eventId, r);
    answered.add(r.eventId);
    if (input.batchStatus !== "SENT" && input.batchStatus !== "RESPONDED") { outcomes.push({ eventId: r.eventId, result: "REJECTED", reason: "Lote indisponível para resposta." }); continue; }
    if (item.currentStatus === "COMPLETED" || item.currentStatus === "CANCELLED") { outcomes.push({ eventId: r.eventId, result: "ALREADY_RESOLVED", detail: "Caso já encerrado: nenhuma alteração." }); continue; }
    if (!item.responderAuthorized) { outcomes.push({ eventId: r.eventId, result: "REJECTED", reason: "Remetente sem autorização para este caso." }); continue; }

    if (r.action === "RESOLVIDO") { outcomes.push({ eventId: r.eventId, result: "PROCESSED", action: r.action, newStatus: "COMPLETED", detail: "Caso resolvido; acompanhamento encerrado." }); continue; }
    if (r.action === "ESPECIALISTA") { outcomes.push({ eventId: r.eventId, result: "CONSULTED", detail: "Consulta ao especialista registrada: NÃO equivale a assumir nem a resolver; prazos e escalonamento seguem." }); continue; }
    if (r.action === "ENVIADO_PARA") {
      if (!r.assignedUserId || !input.activeProjectMemberUserIds.has(r.assignedUserId)) { outcomes.push({ eventId: r.eventId, result: "REJECTED", reason: "Encaminhamento exige colaborador ATIVO do mesmo projeto." }); continue; }
      if (r.assignedUserId === input.responderUserId) { outcomes.push({ eventId: r.eventId, result: "REJECTED", reason: "Encaminhamento para si mesmo não é permitido." }); continue; }
      outcomes.push({ eventId: r.eventId, result: "PROCESSED", action: r.action, newStatus: item.currentStatus, detail: "Caso transferido; prazo original preservado." }); continue;
    }
    // EM_ANDAMENTO: exige providência suficiente e prazo comprometido válido por criticidade
    if (length(r.plan) < 15) { outcomes.push({ eventId: r.eventId, result: "REJECTED", reason: "EM ANDAMENTO exige providência suficiente (mín. 15 caracteres)." }); continue; }
    const v = validateCommittedDeadline(item.riskLevel, { dateTime: r.committedDateTime ?? null, date: r.committedDate ?? null }, input.now);
    if (!v.ok) { outcomes.push({ eventId: r.eventId, result: "REJECTED", reason: v.error }); continue; }
    outcomes.push({ eventId: r.eventId, result: "PROCESSED", action: r.action, newStatus: "IN_PROGRESS", committedDueAt: v.dueAt, detail: "Compromisso registrado; cobrança inicial encerrada e prazo comprometido monitorado." });
  }
  for (const item of input.items) {
    if (!answered.has(item.eventId)) outcomes.push({ eventId: item.eventId, result: "NO_RESPONSE", detail: item.currentStatus === "COMPLETED" ? "Caso já encerrado." : "Sem resposta: segue sujeito ao prazo inicial e ao escalonamento." });
  }
  const counts = { PROCESSED: 0, CONSULTED: 0, REJECTED: 0, ALREADY_RESOLVED: 0, DUPLICATE_IGNORED: 0, NO_RESPONSE: 0 } as Record<CaseOutcome["result"], number>;
  for (const o of outcomes) counts[o.result] += 1;
  const fullSuccess = counts.REJECTED === 0 && counts.NO_RESPONSE === 0 && input.items.length > 0;
  return { outcomes, counts, fullSuccess };
}

function length(v: string | null | undefined): number { return (v ?? "").trim().length; }

/** Confirmação CONSOLIDADA: nunca declara sucesso integral quando houve rejeição ou caso sem resposta. */
export function buildConsolidatedConfirmation(decision: PartialBatchDecision, titles: Record<string, string>): { subject: string; text: string } {
  const t = (id: string) => titles[id] ?? id;
  const lines: string[] = [];
  const by = (r: CaseOutcome["result"]) => decision.outcomes.filter((o) => o.result === r);
  const sec = (title: string, rows: string[]) => { if (rows.length) lines.push(`${title} (${rows.length}):`, ...rows.map((x) => `  - ${x}`), ""); };
  sec("Processados", by("PROCESSED").map((o) => { const p = o as Extract<CaseOutcome, { result: "PROCESSED" }>; return `${t(o.eventId)} — ${p.action} → ${p.newStatus}${p.committedDueAt ? ` (prazo comprometido ${p.committedDueAt})` : ""}`; }));
  sec("Consultas a especialista", by("CONSULTED").map((o) => `${t(o.eventId)} — ${(o as { detail: string }).detail}`));
  sec("Rejeitados", by("REJECTED").map((o) => `${t(o.eventId)} — ${(o as { reason: string }).reason}`));
  sec("Já resolvidos anteriormente", by("ALREADY_RESOLVED").map((o) => t(o.eventId)));
  sec("Respostas repetidas ignoradas", by("DUPLICATE_IGNORED").map((o) => t(o.eventId)));
  sec("Sem resposta (providência necessária)", by("NO_RESPONSE").map((o) => t(o.eventId)));
  const head = decision.fullSuccess ? "Todas as ações foram processadas." : "PROCESSAMENTO PARCIAL — há casos rejeitados ou sem resposta. Os casos válidos foram processados individualmente.";
  return { subject: decision.fullSuccess ? "Confirmação das ações no ACC" : "Confirmação PARCIAL das ações no ACC", text: [head, "", ...lines].join("\n").trim() };
}

export interface PartialRpcResult { results?: Array<{ eventId: string; result: CaseOutcome["result"]; action?: string; reason?: string; committedDueAt?: string | null }>; batchClosed?: boolean; pending?: number; fullSuccess?: boolean }

export function mapPartialRpcResult(rpc: PartialRpcResult): { decision: PartialBatchDecision; batchClosed: boolean; pending: number } {
  const outcomes: CaseOutcome[] = (rpc.results ?? []).map((o): CaseOutcome => {
    switch (o.result) {
      case "PROCESSED": return { eventId: o.eventId, result: "PROCESSED", action: (o.action ?? "RESOLVIDO") as never, newStatus: o.action === "RESOLVIDO" ? "COMPLETED" : o.action === "EM_ANDAMENTO" ? "IN_PROGRESS" : "TRANSFERRED", committedDueAt: o.committedDueAt ?? undefined, detail: o.reason ?? "Processado." };
      case "CONSULTED": return { eventId: o.eventId, result: "CONSULTED", detail: o.reason ?? "Consulta registrada." };
      case "DUPLICATE_IGNORED": return { eventId: o.eventId, result: "DUPLICATE_IGNORED", detail: o.reason ?? "Resposta repetida ignorada." };
      default: return { eventId: o.eventId, result: "REJECTED", reason: o.reason ?? "Rejeitado." };
    }
  });
  const counts = { PROCESSED: 0, CONSULTED: 0, REJECTED: 0, ALREADY_RESOLVED: 0, DUPLICATE_IGNORED: 0, NO_RESPONSE: 0 } as PartialBatchDecision["counts"];
  for (const o of outcomes) counts[o.result] += 1;
  const pending = rpc.pending ?? 0;
  counts.NO_RESPONSE = pending;
  // Sucesso integral SÓ quando não houve rejeição e não restou caso pendente (nunca confia em um "ok" genérico).
  const fullSuccess = counts.REJECTED === 0 && pending === 0 && outcomes.length > 0;
  return { decision: { outcomes, counts, fullSuccess }, batchClosed: Boolean(rpc.batchClosed), pending };
}

