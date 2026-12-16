// Reconciliação de linhas da outbox em FAILED/UNCERTAIN com a pasta Enviados do Gmail (R07).
//
// REGRA CRÍTICA: este módulo NUNCA decide reenviar. `resend` é sempre false.
//  - Encontrada em Enviados  => prova de envio: RESOLVED_SENT (registrar evidência; nada é reenviado).
//  - NÃO encontrada          => INCONCLUSIVE: a ausência em Enviados não prova que não foi enviada (atraso de indexação,
//                               Message-ID diferente, mensagem movida/removida). A linha continua UNCERTAIN; só um humano
//                               pode decidir, e a decisão é registrada fora daqui.
//  - Erro ao consultar       => RETRY_LATER (limitado) e, esgotado, ESCALATE (uma única vez).
// Puro e injetável: `searchSent` e o relógio vêm de fora; nenhuma chamada de rede acontece neste arquivo.

export const RECONCILIATION_POLICY = Object.freeze({
  version: "2026-12-12.1",
  settleMs: 5 * 60 * 1000, // espera mínima após a tentativa antes de consultar Enviados
  maxLookupAttempts: 3,
  escalateAfterMs: 24 * 60 * 60 * 1000, // inconclusiva por mais que isso => um pedido de decisão humana
});

/** Message-ID determinístico do envio da outbox (ver correlationId = id da linha em run-risk-alert-cycle). */
export function deriveMessageIdHeader(outboxId, senderDomain) {
  if (!outboxId || !senderDomain) return null;
  return `<${outboxId}@${senderDomain}>`;
}

/** Consulta do Gmail: `rfc822msgid:` aceita o id sem os sinais < >. */
export function buildSentSearchQuery(messageIdHeader) {
  if (!messageIdHeader) return null;
  return `rfc822msgid:${String(messageIdHeader).replace(/^<|>$/g, "")} in:sent`;
}

/**
 * @param {{id:string,status:string,failureClass:string|null,lastAttemptAt:string|null,lookupAttempts?:number,escalated?:boolean}} row
 * @param {{senderDomain:string, now:Date, searchSent:(query:string)=>Promise<{found:boolean, providerMessageId?:string|null}>}} ctx
 */
export async function reconcileUncertain(row, ctx, policy = RECONCILIATION_POLICY) {
  const base = { rowId: row.id, resend: false, policyVersion: policy.version };
  if (row.status !== "FAILED" || row.failureClass !== "UNCERTAIN") {
    return { ...base, outcome: "NOT_APPLICABLE", record: false, notify: "NONE" };
  }
  const last = row.lastAttemptAt ? Date.parse(row.lastAttemptAt) : NaN;
  if (Number.isFinite(last) && ctx.now.getTime() - last < policy.settleMs) {
    return { ...base, outcome: "TOO_EARLY", record: false, notify: "NONE" };
  }
  const header = deriveMessageIdHeader(row.id, ctx.senderDomain);
  const query = buildSentSearchQuery(header);
  if (!query) return { ...base, outcome: "INCONCLUSIVE", reason: "NO_MESSAGE_ID", record: true, notify: row.escalated ? "NONE" : "ONCE" };

  let found;
  try {
    found = await ctx.searchSent(query);
  } catch {
    const attempts = (row.lookupAttempts ?? 0) + 1;
    const exhausted = attempts >= policy.maxLookupAttempts;
    return {
      ...base,
      outcome: exhausted ? "ESCALATE" : "RETRY_LATER",
      lookupAttempts: attempts,
      record: exhausted,
      notify: exhausted && !row.escalated ? "ONCE" : "NONE",
    };
  }
  if (found?.found) {
    return { ...base, outcome: "RESOLVED_SENT", providerMessageId: found.providerMessageId ?? null, record: true, notify: "NONE" };
  }
  const age = Number.isFinite(last) ? ctx.now.getTime() - last : 0;
  const escalate = age >= policy.escalateAfterMs && !row.escalated;
  return { ...base, outcome: "INCONCLUSIVE", reason: "NOT_FOUND_IN_SENT_DOES_NOT_PROVE_UNSENT", record: escalate, notify: escalate ? "ONCE" : "NONE" };
}

// ---------------------------------------------------------------------------------------------------------------------------
// Registro estruturado da DECISÃO sobre uma linha UNCERTAIN (R08-E). Event Ledger (audit_log_entries): nenhuma migration e a linha
// da outbox NÃO é alterada — UNCERTAIN continua terminal e jamais reenviada. A decisão só documenta e orienta o próximo passo:
//   CONFIRMED_SENT      => envio confirmado: BLOQUEIA novo envio do mesmo evento (nada a fazer; evidência = id do provedor/Enviados)
//   NOT_SENT_PROVEN     => não envio comprovado por evidência FORTE: apenas aguarda NOVA autorização expressa (novo ato, nova linha)
//   INDETERMINATE       => resultado indeterminado: permanece BLOQUEADO
// A AUSÊNCIA em Enviados, isoladamente, NUNCA sustenta NOT_SENT_PROVEN.
export const UNCERTAIN_DECISION_ACTION = "OUTBOX_UNCERTAIN_RESOLUTION";
export const UNCERTAIN_RESULTS = Object.freeze(["CONFIRMED_SENT", "NOT_SENT_PROVEN", "INDETERMINATE"]);
// Evidências que, sozinhas, provam o ENVIO.
const PROOF_OF_SENT = new Set(["PROVIDER_MESSAGE_ID", "FOUND_IN_SENT", "RECIPIENT_CONFIRMED_RECEIPT"]);
// Evidências fortes de NÃO envio (a ausência em Enviados não está aqui de propósito).
const PROOF_OF_NOT_SENT = new Set(["PROVIDER_REJECTED_BEFORE_ACCEPT", "PROVIDER_AUDIT_LOG_NO_SEND", "SENDER_ACCOUNT_ACTIVITY_NO_SEND"]);

export function buildUncertainDecision(input) {
  const need = (v, n) => { if (typeof v !== "string" || !v.trim()) throw new Error(`${n} obrigatório`); return v.trim(); };
  const result = input.result;
  if (!UNCERTAIN_RESULTS.includes(result)) throw new Error(`resultado inválido: ${result}`);
  const evidence = Array.isArray(input.evidence) ? input.evidence.filter((e) => e && typeof e.kind === "string") : [];
  const kinds = new Set(evidence.map((e) => e.kind));
  if (result === "CONFIRMED_SENT" && ![...kinds].some((k) => PROOF_OF_SENT.has(k))) throw new Error("CONFIRMED_SENT exige prova de envio (id do provedor, mensagem em Enviados ou confirmação do destinatário)");
  if (result === "NOT_SENT_PROVEN") {
    if (![...kinds].some((k) => PROOF_OF_NOT_SENT.has(k))) throw new Error("NOT_SENT_PROVEN exige evidência forte de não envio; a ausência em Enviados, isoladamente, NÃO comprova");
    if ([...kinds].some((k) => PROOF_OF_SENT.has(k))) throw new Error("evidências contraditórias: há prova de envio");
  }
  return {
    action: UNCERTAIN_DECISION_ACTION,
    projectId: need(input.projectId, "projectId"),
    entityId: need(input.outboxId, "outboxId"),
    detail: {
      outboxId: input.outboxId,
      alertId: input.alertId ?? null,
      correlationId: input.correlationId ?? input.outboxId,
      idempotencyKey: input.idempotencyKey ?? null,
      providerMessageId: input.providerMessageId ?? null,
      result,
      evidence: evidence.map((e) => ({ kind: e.kind, note: typeof e.note === "string" ? e.note.slice(0, 500) : null })),
      decidedAt: (input.now ?? new Date()).toISOString(),
      decidedBy: need(input.decidedBy, "responsável"),
      justification: need(input.justification, "justificativa"),
      // O que a decisão autoriza — e o que NUNCA autoriza.
      effect: result === "CONFIRMED_SENT" ? "BLOCK_NEW_SEND" : result === "NOT_SENT_PROVEN" ? "AWAIT_NEW_EXPLICIT_AUTHORIZATION" : "KEEP_BLOCKED",
      autoResend: false,
    },
  };
}
