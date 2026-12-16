// Integração OPERACIONAL da reconciliação de linhas UNCERTAIN (R09). Usa as funções puras de uncertain-reconciliation.mjs.
//
// REGRAS INEGOCIÁVEIS (todas testadas):
//  - NUNCA envia nem reenvia: este módulo não recebe provedor de envio, só um buscador de LEITURA em Enviados.
//  - Mensagem encontrada só conta se a IDENTIDADE confere (Message-ID exato, destinatário e rótulo SENT). Divergência => inconclusivo.
//  - Ausência em Enviados NUNCA prova não-envio: o resultado é INCONCLUSIVO e a linha segue bloqueada.
//  - Sondagem limitada (espera mínima, máximo de consultas, 1 escalonamento) e decisão IDEMPOTENTE (append-only; nada é apagado).
//  - A linha da outbox NÃO é alterada: o estado operacional é DERIVADO do Event Ledger (audit_log_entries), sem migration.
import { randomUUID } from "node:crypto";
import {
  RECONCILIATION_POLICY, UNCERTAIN_DECISION_ACTION, buildUncertainDecision, deriveMessageIdHeader, reconcileUncertain,
} from "./uncertain-reconciliation.mjs";

export const UNCERTAIN_POLL_ACTION = "OUTBOX_UNCERTAIN_POLL";
export const UNCERTAIN_ESCALATION_ACTION = "OUTBOX_UNCERTAIN_ESCALATED";
export const UNCERTAIN_ENTITY_TYPE = "RISK_ALERT_OUTBOX";
export const OPERATIONAL_STATES = Object.freeze({
  PENDING_RECONCILIATION: "PENDING_RECONCILIATION",
  RECONCILED_SENT: "RECONCILED_SENT",
  RECONCILED_NOT_SENT: "RECONCILED_NOT_SENT",
  INDETERMINATE_BLOCKED: "INDETERMINATE_BLOCKED",
});

const norm = (v) => String(v ?? "").trim().toLowerCase();
const stripAngle = (v) => norm(v).replace(/^</, "").replace(/>$/, "");
function header(headers, name) {
  const h = (headers ?? []).find((x) => norm(x?.name) === norm(name));
  return h?.value ?? null;
}

/** A mensagem devolvida pelo provedor é MESMO a da linha? Message-ID exato + destinatário + rótulo SENT. */
export function validateMessageIdentity({ row, senderDomain, message }) {
  const expected = deriveMessageIdHeader(row.id, senderDomain);
  if (!expected) return { ok: false, reason: "NO_EXPECTED_MESSAGE_ID" };
  if (stripAngle(header(message?.headers, "Message-ID")) !== stripAngle(expected)) return { ok: false, reason: "MESSAGE_ID_MISMATCH" };
  if (!(message?.labelIds ?? []).includes("SENT")) return { ok: false, reason: "NOT_IN_SENT" };
  if (row.recipient) {
    const to = `${header(message?.headers, "To") ?? ""},${header(message?.headers, "Cc") ?? ""}`.toLowerCase();
    if (!to.includes(norm(row.recipient))) return { ok: false, reason: "RECIPIENT_MISMATCH" };
  }
  return { ok: true, reason: "IDENTITY_CONFIRMED" };
}

/**
 * Adaptador de LEITURA sobre o cliente googleapis (injetado). Só chama messages.list e messages.get (metadados): nunca send.
 * Devolve a forma que reconcileUncertain espera, já com a identidade validada.
 */
export function createSentSearcher({ gmail, row, senderDomain }) {
  return async function searchSent(query) {
    const list = await gmail.users.messages.list({ userId: "me", q: query, maxResults: 3 });
    const ids = list?.data?.messages ?? [];
    for (const m of ids) {
      const got = await gmail.users.messages.get({ userId: "me", id: m.id, format: "metadata", metadataHeaders: ["Message-ID", "To", "Cc", "From", "Subject"] });
      const message = { id: m.id, labelIds: got?.data?.labelIds ?? [], headers: got?.data?.payload?.headers ?? [] };
      const verdict = validateMessageIdentity({ row, senderDomain, message });
      if (verdict.ok) return { found: true, providerMessageId: m.id, identity: verdict.reason };
    }
    return { found: false };
  };
}

async function readEvents(supabase, projectId, outboxId) {
  const { data, error } = await supabase.from("audit_log_entries")
    .select("action,entity_id,detail,created_at").eq("project_id", projectId).eq("entity_id", outboxId)
    .in("action", [UNCERTAIN_POLL_ACTION, UNCERTAIN_DECISION_ACTION, UNCERTAIN_ESCALATION_ACTION])
    .order("created_at", { ascending: true }).limit(200);
  if (error || !data) throw new Error("falha ao ler o Event Ledger da reconciliação");
  return data.map((r) => ({ action: r.action, createdAt: r.created_at, detail: typeof r.detail === "string" ? safeParse(r.detail) : r.detail }));
}
function safeParse(s) { try { return JSON.parse(s); } catch { return null; } }

/** Estado operacional DERIVADO do ledger (a linha da outbox permanece UNCERTAIN e jamais é reenviada). */
export function deriveOperationalState(events) {
  const decision = (events ?? []).filter((e) => e.action === UNCERTAIN_DECISION_ACTION).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))[0];
  if (!decision) return { state: OPERATIONAL_STATES.PENDING_RECONCILIATION, blocksAutoResend: true, decision: null };
  const r = decision.detail?.result;
  const state = r === "CONFIRMED_SENT" ? OPERATIONAL_STATES.RECONCILED_SENT : r === "NOT_SENT_PROVEN" ? OPERATIONAL_STATES.RECONCILED_NOT_SENT : OPERATIONAL_STATES.INDETERMINATE_BLOCKED;
  // Nunca há reenvio automático: mesmo "não enviado comprovado" só aguarda uma NOVA autorização expressa.
  return { state, blocksAutoResend: true, decision: decision.detail };
}

/**
 * Grava a decisão uma única vez por linha (idempotente). Primeira decisão vence; a mesma repetida é no-op; uma divergente NÃO
 * sobrescreve (append-only) e é reportada como CONFLICT para revisão humana. Disputa concorrente: o registro mais antigo é o canônico.
 */
export async function recordDecisionIdempotent({ supabase, entry: input }) {
  // decisionId identifica ESTA tentativa de gravação (várias execuções simultâneas disputam; vence a mais antiga).
  const entry = { ...input, detail: { ...input.detail, decisionId: input.detail.decisionId ?? randomUUID() } };
  const before = await readEvents(supabase, entry.projectId, entry.entityId);
  const existing = before.find((e) => e.action === UNCERTAIN_DECISION_ACTION);
  if (existing) return { status: existing.detail?.result === entry.detail.result ? "NOOP" : "CONFLICT", canonical: existing.detail };
  const { error } = await supabase.from("audit_log_entries").insert({
    project_id: entry.projectId, actor_type: "SYSTEM", actor_user_id: null, actor_label: null,
    action: entry.action, entity_type: UNCERTAIN_ENTITY_TYPE, entity_id: entry.entityId, detail: JSON.stringify(entry.detail),
  });
  if (error) throw new Error("falha ao registrar a decisão no Event Ledger");
  const after = await readEvents(supabase, entry.projectId, entry.entityId);
  const canonical = after.filter((e) => e.action === UNCERTAIN_DECISION_ACTION)[0];
  const mine = canonical?.detail?.decisionId === entry.detail.decisionId;
  return { status: mine ? "RECORDED" : "RACE_LOST", canonical: canonical?.detail ?? null };
}

async function insertEvent(supabase, projectId, action, outboxId, detail) {
  const { error } = await supabase.from("audit_log_entries").insert({
    project_id: projectId, actor_type: "SYSTEM", actor_user_id: null, actor_label: null,
    action, entity_type: UNCERTAIN_ENTITY_TYPE, entity_id: outboxId, detail: JSON.stringify(detail),
  });
  if (error) throw new Error("falha ao registrar evento da reconciliação");
}

/**
 * Executa um ciclo de reconciliação sobre linhas UNCERTAIN. `getSearcher(row)` devolve o buscador de LEITURA (ver createSentSearcher).
 * @returns {Promise<Array<{rowId:string, result:string, resend:false, state?:string}>>}
 */
export async function runUncertainReconciliation({ supabase, projectId, rows, senderDomain, getSearcher, now = new Date(), policy = RECONCILIATION_POLICY }) {
  const results = [];
  for (const row of rows) {
    const events = await readEvents(supabase, projectId, row.id);
    const op = deriveOperationalState(events);
    if (op.state !== OPERATIONAL_STATES.PENDING_RECONCILIATION) { results.push({ rowId: row.id, result: "ALREADY_DECIDED", resend: false, state: op.state }); continue; }
    const polls = events.filter((e) => e.action === UNCERTAIN_POLL_ACTION);
    const lastPoll = polls.at(-1);
    // Limite de sondagem: não consulta de novo antes do intervalo de assentamento e respeita o máximo de erros de consulta.
    if (lastPoll && now.getTime() - Date.parse(lastPoll.createdAt) < policy.settleMs) { results.push({ rowId: row.id, result: "POLL_THROTTLED", resend: false, state: op.state }); continue; }
    const lookupAttempts = polls.filter((e) => e.detail?.outcome === "RETRY_LATER" || e.detail?.outcome === "ESCALATE").length;
    const escalated = events.some((e) => e.action === UNCERTAIN_ESCALATION_ACTION);
    const outcome = await reconcileUncertain({ ...row, lookupAttempts, escalated }, { senderDomain, now, searchSent: getSearcher(row) }, policy);
    if (outcome.outcome === "RESOLVED_SENT") {
      const entry = buildUncertainDecision({
        projectId, outboxId: row.id, alertId: row.alertId, correlationId: row.id, idempotencyKey: row.idempotencyKey, providerMessageId: outcome.providerMessageId,
        result: "CONFIRMED_SENT", evidence: [{ kind: "FOUND_IN_SENT", note: "Message-ID e destinatário conferem" }, { kind: "PROVIDER_MESSAGE_ID" }],
        decidedBy: "reconciliador-automatico", justification: "Mensagem idêntica localizada em Enviados por Message-ID; envio confirmado, novo envio bloqueado.", now,
      });
      const rec = await recordDecisionIdempotent({ supabase, entry });
      results.push({ rowId: row.id, result: "RESOLVED_SENT", resend: false, ledger: rec.status, state: OPERATIONAL_STATES.RECONCILED_SENT });
      continue;
    }
    if (outcome.outcome === "TOO_EARLY" || outcome.outcome === "NOT_APPLICABLE") { results.push({ rowId: row.id, result: outcome.outcome, resend: false, state: op.state }); continue; }
    await insertEvent(supabase, projectId, UNCERTAIN_POLL_ACTION, row.id, { outcome: outcome.outcome, reason: outcome.reason ?? null, at: now.toISOString(), policyVersion: policy.version });
    if (outcome.notify === "ONCE" && !escalated) {
      await insertEvent(supabase, projectId, UNCERTAIN_ESCALATION_ACTION, row.id, { reason: outcome.outcome, at: now.toISOString(), note: "Decisão humana necessária: nunca reenviar sem evidência." });
    }
    results.push({ rowId: row.id, result: outcome.outcome, resend: false, notified: outcome.notify === "ONCE" && !escalated, state: OPERATIONAL_STATES.PENDING_RECONCILIATION });
  }
  return results;
}
