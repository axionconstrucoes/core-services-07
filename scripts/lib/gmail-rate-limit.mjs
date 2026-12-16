// Estado operacional e circuit breaker POR CAIXA do Gmail (incidente de 01/12/2026: HTTP 429 rateLimitExceeded em
// todas as execuções do Gmail Inbound Sync desde 04:31 UTC).
//
// Fatos que motivam este módulo:
//   - O Google responde 429 com "User-rate limit exceeded.  Retry after <ISO>" e cada nova chamada feita antes desse
//     horário RENOVA o bloqueio. O pg_cron dispara a cada 15 min, o gaxios repetia o 429 três vezes e o worker de
//     anexos continuava chamando a API para as ~30 mensagens seguintes — o bloqueio nunca expirava.
//
// Persistência (entre execuções distintas do GitHub Actions, sem migration): audit_log_entries, append-only, gravado
// SÓ nas transições de estado (falha que abre/agrava o circuito e recuperação). Execuções normais não gravam nada.
//   - GMAIL_RATE_LIMIT_BACKOFF  falha que abre o circuito (detalhe JSON com o estado completo, ver recordMailboxFailure)
//   - GMAIL_MAILBOX_RECOVERED   primeiro sucesso comprovado depois de uma falha (fecha o circuito)
// entity_type GMAIL_MAILBOX, entity_id = caixa; "*" = limite compartilhado do projeto Google (vale para todas as caixas).
//
// Nunca registra token, credencial, conteúdo de e-mail ou corpo de resposta: só horários, código HTTP, motivo
// (reason), operação e contagem.

export const RATE_LIMIT_ACTION = "GMAIL_RATE_LIMIT_BACKOFF";
export const RECOVERED_ACTION = "GMAIL_MAILBOX_RECOVERED";
export const RATE_LIMIT_ENTITY_TYPE = "GMAIL_MAILBOX";
export const SHARED_SCOPE = "*";

// Espera mínima quando o Google não informa horário (o observado em 01/12 foi de 15 min).
export const DEFAULT_BACKOFF_MS = 15 * 60 * 1000;
// Margem depois do horário informado, para não chegar exatamente no limite e renovar o bloqueio.
export const SAFETY_MARGIN_MS = 2 * 60 * 1000;
// Teto do backoff exponencial calculado (falhas consecutivas) e teto absoluto de qualquer espera.
export const MAX_EXPONENTIAL_BACKOFF_MS = 6 * 60 * 60 * 1000;
export const MAX_BACKOFF_MS = 24 * 60 * 60 * 1000;
// Jitter: até +20% sobre o backoff calculado, para execuções concorrentes não voltarem juntas.
export const JITTER_RATIO = 0.2;

// gaxios (googleapis) repetia 429 automaticamente, sem respeitar o horário do corpo da resposta. Mantém a retentativa
// só para indisponibilidade de servidor (408 e 5xx); 429 passa a ser tratado aqui.
export const GMAIL_RETRY_CONFIG = Object.freeze({
  retry: 3,
  statusCodesToRetry: [
    [408, 408],
    [500, 599],
  ],
});

import { randomUUID } from "node:crypto";
import { GMAIL_RECOVERY_POLICY_VERSION, RECONNECT_REQUEST_ACTION, authProbeDelayMs, decideGmailRecovery, pickCanonicalRequest } from "./gmail-incident-policy.mjs";

export const MAILBOX_STATES = Object.freeze({
  OPERACIONAL: "OPERACIONAL",
  LIMITADO_TEMPORARIAMENTE: "LIMITADO_TEMPORARIAMENTE",
  AGUARDANDO_RETRY: "AGUARDANDO_RETRY",
  EM_RECUPERACAO: "EM_RECUPERACAO",
  FALHA_AUTENTICACAO: "FALHA_AUTENTICACAO",
  FALHA_OPERACIONAL: "FALHA_OPERACIONAL",
});

// Mensagens ESTÁVEIS por tipo de incidente: a supervisão (system-health) agrupa pela impressão digital do texto, então
// o mesmo incidente gera UMA notificação, não uma a cada tentativa. Horários e contagens ficam no `detail`.
export const DASHBOARD_MESSAGES = Object.freeze({
  RATE_LIMIT: "GMAIL TEMPORARIAMENTE LIMITADO PELO GOOGLE — RETOMADA AUTOMÁTICA PROGRAMADA.",
  SHARED_QUOTA: "GMAIL LIMITADO PELO GOOGLE PARA TODO O PROJETO (COTA COMPARTILHADA) — RETOMADA AUTOMÁTICA PROGRAMADA.",
  AUTH: "GMAIL — FALHA DE AUTENTICAÇÃO. A CAIXA PRECISA SER REAUTORIZADA PELO TITULAR.",
  PERMISSION: "GMAIL — PERMISSÃO NEGADA PELO GOOGLE PARA ESTA CAIXA.",
  SERVER: "GMAIL — INDISPONIBILIDADE TEMPORÁRIA DO GOOGLE — NOVA TENTATIVA AUTOMÁTICA PROGRAMADA.",
  TIMEOUT: "GMAIL — TEMPO ESGOTADO NA COMUNICAÇÃO COM O GOOGLE — NOVA TENTATIVA AUTOMÁTICA PROGRAMADA.",
  OTHER: "GMAIL — FALHA OPERACIONAL NA SINCRONIZAÇÃO.",
});

function statusOf(error) {
  if (!error || typeof error !== "object") return null;
  if (Number.isInteger(error.status)) return error.status;
  if (Number.isInteger(error.response?.status)) return error.response.status;
  if (Number.isInteger(error.code)) return error.code;
  if (typeof error.code === "string" && /^\d{3}$/.test(error.code)) return Number(error.code);
  return null;
}

function reasonsOf(error) {
  const lists = [error?.errors, error?.response?.data?.error?.errors, error?.error?.errors];
  const reasons = [];
  for (const list of lists) {
    if (Array.isArray(list)) for (const item of list) if (item?.reason) reasons.push(String(item.reason));
  }
  // OAuth (refresh token): { error: "invalid_grant" } no corpo da resposta do endpoint de token.
  const oauth = error?.response?.data?.error;
  if (typeof oauth === "string") reasons.push(oauth);
  return [...new Set(reasons)];
}

const PER_USER_RATE_REASONS = /^(rateLimitExceeded|userRateLimitExceeded)$/;
const SHARED_QUOTA_REASONS = /^(dailyLimitExceeded|quotaExceeded|concurrentLimitExceeded)$/;
const NETWORK_TIMEOUT_CODES = /^(ETIMEDOUT|ECONNRESET|ECONNABORTED|ESOCKETTIMEDOUT|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT)$/;

/**
 * Classifica o erro do Gmail. Distingue cota da caixa, cota compartilhada do projeto Google, autenticação (401 /
 * invalid_grant), permissão (403 sem motivo de cota), servidor (5xx) e tempo esgotado.
 */
export function classifyGmailError(error) {
  const status = statusOf(error);
  const reasons = reasonsOf(error);
  const code = typeof error?.code === "string" ? error.code : "";
  if (reasons.some((r) => SHARED_QUOTA_REASONS.test(r)) && (status === 403 || status === 429)) return "SHARED_QUOTA";
  if (status === 429) return "RATE_LIMIT";
  if (status === 403 && reasons.some((r) => PER_USER_RATE_REASONS.test(r))) return "RATE_LIMIT";
  if (
    status === 401 ||
    reasons.includes("invalid_grant") ||
    reasons.includes("unauthorized_client") ||
    /^(invalid_grant|unauthorized_client)/.test(String(error?.message ?? ""))
  ) {
    return "AUTH";
  }
  if (status === 403) return "PERMISSION";
  if (status !== null && status >= 500 && status <= 599) return "SERVER";
  if (status === 408 || NETWORK_TIMEOUT_CODES.test(code) || error?.name === "AbortError" || error?.name === "TimeoutError") {
    return "TIMEOUT";
  }
  return "OTHER";
}

/** 429, ou 403 com motivo de cota. Nunca trata 403 de permissão como cota. */
export function isGmailRateLimitError(error) {
  const kind = classifyGmailError(error);
  return kind === "RATE_LIMIT" || kind === "SHARED_QUOTA";
}

function headerValue(error, name) {
  const headers = error?.response?.headers;
  if (!headers) return null;
  if (typeof headers.get === "function") return headers.get(name);
  return headers[name] ?? headers[name.toLowerCase()] ?? null;
}

/** Horário indicado pelo Google: "Retry after <ISO>" no texto → cabeçalho Retry-After (segundos ou data HTTP). */
export function googleRetryAfter(error, now = new Date()) {
  const texts = [
    error?.message,
    error?.response?.data?.error?.message,
    ...(Array.isArray(error?.errors) ? error.errors.map((item) => item?.message) : []),
  ].filter(Boolean);
  for (const text of texts) {
    const match = /Retry after\s+(\d{4}-\d{2}-\d{2}T[0-9:.]+Z)/i.exec(String(text));
    if (match && Number.isFinite(Date.parse(match[1]))) return new Date(Date.parse(match[1]));
  }
  const header = headerValue(error, "retry-after");
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds)) return new Date(now.getTime() + seconds * 1000);
    if (Number.isFinite(Date.parse(header))) return new Date(Date.parse(header));
  }
  return null;
}

/** Backoff exponencial limitado: 15 min, 30 min, 1 h, 2 h, 4 h, 6 h (teto), com jitter de até +20%. */
export function exponentialBackoffMs(consecutiveFailures, random = Math.random) {
  const n = Math.max(1, consecutiveFailures);
  const base = Math.min(MAX_EXPONENTIAL_BACKOFF_MS, DEFAULT_BACKOFF_MS * 2 ** (n - 1));
  return Math.round(base * (1 + JITTER_RATIO * Math.min(1, Math.max(0, random()))));
}

/**
 * Próxima tentativa permitida = o MAIOR entre (horário do Google + margem) e (agora + backoff exponencial com jitter).
 * O teto interno de 24 h limita SÓ o backoff calculado: o horário mínimo determinado pelo Google NUNCA é antecipado,
 * mesmo quando passa do teto (tentar antes renovaria o bloqueio).
 */
export function computeNextAttempt(error, { now = new Date(), consecutiveFailures = 1, random = Math.random } = {}) {
  const nowMs = now.getTime();
  const google = googleRetryAfter(error, now);
  const fromGoogle = google ? Math.max(google.getTime(), nowMs) + SAFETY_MARGIN_MS : 0;
  const fromBackoff = nowMs + exponentialBackoffMs(consecutiveFailures, random);
  const cappedBackoff = Math.min(fromBackoff, nowMs + MAX_BACKOFF_MS);
  return {
    nextAttemptAt: new Date(Math.max(fromGoogle, cappedBackoff)),
    googleRetryAfter: google,
  };
}

/** Compatibilidade: horário de liberação para a primeira falha (mantido para chamadas existentes). */
export function computeRetryAfter(error, now = new Date()) {
  return computeNextAttempt(error, { now, consecutiveFailures: 1, random: () => 0 }).nextAttemptAt;
}

function parseDetail(detail) {
  try {
    const parsed = JSON.parse(detail);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Estado ATUAL da caixa, sem nenhuma chamada ao Google. Considera também o limite compartilhado ("*").
 * Retorna { state, blocked, nextAttemptAt, consecutiveFailures, lastFailureAt, lastFailureKind, lastHttpStatus,
 *           lastReason, lastRecoveredAt, scope }.
 */
export async function readMailboxState({ supabase, projectId, mailbox, now = new Date() }) {
  const { data, error } = await supabase
    .from("audit_log_entries")
    .select("action,entity_id,detail,created_at")
    .eq("project_id", projectId)
    .eq("entity_type", RATE_LIMIT_ENTITY_TYPE)
    .in("entity_id", [mailbox, SHARED_SCOPE])
    .in("action", [RATE_LIMIT_ACTION, RECOVERED_ACTION])
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw new Error(`Falha ao ler o estado da caixa Gmail: ${error.message}`);

  const rows = data ?? [];
  const lastRecovered = rows.find((row) => row.action === RECOVERED_ACTION && row.entity_id === mailbox);
  const failures = rows.filter(
    (row) => row.action === RATE_LIMIT_ACTION && (!lastRecovered || row.created_at > lastRecovered.created_at)
  );
  const latest = failures[0];
  const base = {
    consecutiveFailures: failures.length,
    lastRecoveredAt: lastRecovered?.created_at ?? null,
    lastFailureAt: latest?.created_at ?? null,
  };
  if (!latest) {
    return { ...base, state: MAILBOX_STATES.OPERACIONAL, blocked: false, nextAttemptAt: null, scope: mailbox };
  }

  const detail = parseDetail(latest.detail) ?? {};
  const raw = detail.nextAttemptAt ?? detail.retryAfter;
  const nextAttemptAt = raw && Number.isFinite(Date.parse(raw)) ? new Date(raw) : null;
  // Detalhe ilegível não bloqueia (a próxima recusa grava um registro novo). O horário gravado é respeitado
  // integralmente — inclusive quando o Google exigiu espera acima do teto interno.
  const blocked = Boolean(nextAttemptAt) && nextAttemptAt.getTime() > now.getTime();
  const kind = detail.kind ?? "RATE_LIMIT";
  let state;
  if (kind === "AUTH") state = MAILBOX_STATES.FALHA_AUTENTICACAO;
  else if (kind === "PERMISSION" || kind === "OTHER") state = MAILBOX_STATES.FALHA_OPERACIONAL;
  else if (blocked) state = failures.length > 1 ? MAILBOX_STATES.AGUARDANDO_RETRY : MAILBOX_STATES.LIMITADO_TEMPORARIAMENTE;
  else state = MAILBOX_STATES.EM_RECUPERACAO;
  return {
    ...base,
    state,
    blocked,
    nextAttemptAt,
    lastFailureKind: kind,
    lastHttpStatus: detail.httpStatus ?? null,
    lastReason: Array.isArray(detail.reasons) ? detail.reasons.join(",") : null,
    credentialFingerprint: typeof detail.credentialFingerprint === "string" ? detail.credentialFingerprint : null,
    scope: latest.entity_id,
  };
}

/** Compatibilidade com a primeira versão: { blocked, retryAfter, recordedAt }. */
export async function readRateLimitGate({ supabase, projectId, mailbox, now = new Date() }) {
  const state = await readMailboxState({ supabase, projectId, mailbox, now });
  return { ...state, retryAfter: state.nextAttemptAt, recordedAt: state.lastFailureAt };
}

export function formatBrasilia(date) {
  if (!date) return "—";
  const parts = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("day")}/${get("month")}/${get("year")} — ${get("hour")}:${get("minute")}`;
}

/** Atualiza o cartão EMAIL do painel de integrações com o estado real (mensagem estável + detalhe com horários). */
export async function updateIntegrationCard({ supabase, projectId, status, message, detail, now = new Date() }) {
  const { error } = await supabase
    .from("project_integrations")
    .update({
      status,
      last_connection_error: message,
      last_connection_check_at: now.toISOString(),
      detail,
      updated_at: now.toISOString(),
    })
    .eq("project_id", projectId)
    .eq("source_type", "EMAIL");
  if (error) throw new Error(`Falha ao atualizar o painel de integrações: ${error.message}`);
}

/**
 * Registra a falha (abre ou agrava o circuito), calcula a próxima tentativa e atualiza o painel.
 * Cota compartilhada do projeto Google grava no escopo "*" (vale para todas as caixas); as demais, só nesta caixa.
 */
export async function recordMailboxFailure({
  supabase, projectId, mailbox, error, operation, now = new Date(), random = Math.random, previous = null, credentialFingerprint = null,
}) {
  const kind = classifyGmailError(error);
  const prior = previous ?? (await readMailboxState({ supabase, projectId, mailbox, now }));
  const consecutiveFailures = (prior?.consecutiveFailures ?? 0) + 1;
  const computed = computeNextAttempt(error, { now, consecutiveFailures, random });
  const google = computed.googleRetryAfter;
  // Política R07: credencial revogada (AUTH) não se recupera sozinha — isola a caixa e sonda de forma espaçada e limitada
  // (6 h, 12 h, 24 h), em vez de a cada 15 min; o pedido de reconexão é registrado uma única vez por incidente.
  const recovery = decideGmailRecovery({
    kind,
    consecutiveFailures,
    priorKind: prior?.consecutiveFailures > 0 ? (prior.lastFailureKind ?? null) : null,
    // Reconexão que NÃO resolveu: a credencial mudou desde a falha anterior e o Gmail recusou de novo => novo pedido (uma vez).
    credentialChanged: Boolean(credentialFingerprint && prior?.credentialFingerprint && credentialFingerprint !== prior.credentialFingerprint),
  });
  const nextAttemptAt =
    kind === "AUTH"
      ? new Date(now.getTime() + authProbeDelayMs(consecutiveFailures, random))
      : computed.nextAttemptAt;
  const state =
    kind === "AUTH" ? MAILBOX_STATES.FALHA_AUTENTICACAO
      : kind === "PERMISSION" || kind === "OTHER" ? MAILBOX_STATES.FALHA_OPERACIONAL
        : consecutiveFailures > 1 ? MAILBOX_STATES.AGUARDANDO_RETRY
          : MAILBOX_STATES.LIMITADO_TEMPORARIAMENTE;
  const detail = {
    state,
    kind,
    httpStatus: statusOf(error),
    reasons: reasonsOf(error),
    operation,
    lastAttemptAt: now.toISOString(),
    googleRetryAfter: google ? google.toISOString() : null,
    nextAttemptAt: nextAttemptAt.toISOString(),
    // Compatibilidade com leitores da primeira versão.
    retryAfter: nextAttemptAt.toISOString(),
    consecutiveFailures,
    policyVersion: GMAIL_RECOVERY_POLICY_VERSION,
    credentialFingerprint: credentialFingerprint ?? null,
    reconnectRequested: recovery.requestReconnect || (kind === "AUTH" && prior?.lastFailureKind === "AUTH"),
    note: "Nenhuma chamada ao Google ate nextAttemptAt. Cursores, mensagens, anexos e autorizacoes preservados.",
  };
  const { error: insertError } = await supabase.from("audit_log_entries").insert({
    project_id: projectId,
    actor_type: "SYSTEM",
    actor_user_id: null,
    actor_label: null,
    action: RATE_LIMIT_ACTION,
    entity_type: RATE_LIMIT_ENTITY_TYPE,
    entity_id: kind === "SHARED_QUOTA" ? SHARED_SCOPE : mailbox,
    detail: JSON.stringify(detail),
  });
  if (insertError) throw new Error(`Falha ao registrar o estado da caixa Gmail: ${insertError.message}`);
  let reconnectCanonical = false;
  if (recovery.requestReconnect) {
    // Event Ledger: UMA solicitação de reconexão por incidente (as sondas seguintes só atualizam o estado da caixa).
    // Execuções CONCORRENTES podem inserir mais de uma: o pedido canônico é o mais antigo (append-only: nada é apagado) e só quem
    // inseriu o canônico notifica.
    const requestId = randomUUID();
    const { error: requestError } = await supabase.from("audit_log_entries").insert({
      project_id: projectId,
      actor_type: "SYSTEM",
      actor_user_id: null,
      actor_label: null,
      action: RECONNECT_REQUEST_ACTION,
      entity_type: RATE_LIMIT_ENTITY_TYPE,
      entity_id: mailbox,
      detail: JSON.stringify({ requestId, credentialFingerprint: credentialFingerprint ?? null, kind, policyVersion: GMAIL_RECOVERY_POLICY_VERSION, reason: recovery.reason, nextProbeAt: nextAttemptAt.toISOString(), note: "A caixa precisa ser reautorizada pelo titular. Sem retentativa automática antes de nextProbeAt (exceto após reconexão detectada)." }),
    });
    if (requestError) throw new Error(`Falha ao registrar a solicitação de reconexão: ${requestError.message}`);
    reconnectCanonical = true;
    try {
      const since = prior?.lastRecoveredAt ?? "1970-01-01T00:00:00.000Z";
      const { data: reqRows, error: readError } = await supabase.from("audit_log_entries")
        .select("detail,created_at").eq("project_id", projectId).eq("entity_type", RATE_LIMIT_ENTITY_TYPE).eq("entity_id", mailbox)
        .eq("action", RECONNECT_REQUEST_ACTION).gte("created_at", since).order("created_at", { ascending: true }).limit(50);
      if (!readError && Array.isArray(reqRows)) {
        // A disputa é entre pedidos da MESMA credencial: uma credencial nova (reconexão que falhou) abre uma nova disputa.
        const canonical = pickCanonicalRequest(reqRows
          .map((r) => ({ d: parseDetail(r.detail), createdAt: r.created_at }))
          .filter((r) => (r.d?.credentialFingerprint ?? null) === (credentialFingerprint ?? null))
          .map((r) => ({ requestId: r.d?.requestId, createdAt: r.createdAt })));
        // Sem o canônico legível, mantém true (notificar uma vez é melhor que nunca); com ele, só o dono notifica.
        if (canonical) reconnectCanonical = canonical.requestId === requestId;
      }
    } catch {
      // leitura best-effort
    }
  }

  const message = DASHBOARD_MESSAGES[kind] ?? DASHBOARD_MESSAGES.OTHER;
  try {
    await updateIntegrationCard({
      supabase,
      projectId,
      status: kind === "AUTH" || kind === "PERMISSION" || kind === "OTHER" ? "ERRO" : "ATENCAO",
      message,
      detail:
        `Caixa ${mailbox}: ${state}. Última tentativa ${formatBrasilia(now)}; próxima tentativa permitida ` +
        `${formatBrasilia(nextAttemptAt)} (Brasília). HTTP ${detail.httpStatus ?? "n/a"}` +
        `${detail.reasons.length ? ` (${detail.reasons.join(", ")})` : ""}; ${consecutiveFailures} falha(s) consecutiva(s).`,
      now,
    });
  } catch (cardError) {
    console.error(`::warning::${cardError.message}`);
  }
  return { ...detail, nextAttemptAt, reconnectCanonical };
}

/** Compatibilidade: grava a falha e devolve só o horário da próxima tentativa. */
export async function recordRateLimitGate(args) {
  const result = await recordMailboxFailure(args);
  return result.nextAttemptAt;
}

/** Primeiro sucesso comprovado depois de falha: fecha o circuito (append-only). Sem falha anterior, não grava nada. */
export async function recordMailboxRecovery({ supabase, projectId, mailbox, previous, now = new Date(), detail = "" }) {
  if (!previous || previous.state === MAILBOX_STATES.OPERACIONAL) return false;
  const { error } = await supabase.from("audit_log_entries").insert({
    project_id: projectId,
    actor_type: "SYSTEM",
    actor_user_id: null,
    actor_label: null,
    action: RECOVERED_ACTION,
    entity_type: RATE_LIMIT_ENTITY_TYPE,
    entity_id: mailbox,
    detail: JSON.stringify({
      state: MAILBOX_STATES.OPERACIONAL,
      recoveredAt: now.toISOString(),
      previousState: previous.state,
      consecutiveFailuresBeforeRecovery: previous.consecutiveFailures,
      lastFailureAt: previous.lastFailureAt,
      note: detail || "Sincronizacao concluida com sucesso apos falha; frequencia normal restabelecida.",
    }),
  });
  if (error) throw new Error(`Falha ao registrar a recuperação da caixa Gmail: ${error.message}`);
  return true;
}

export function formatBlockedMessage(gate, mailbox) {
  const when = gate.nextAttemptAt ?? gate.retryAfter;
  return (
    `::notice::Gmail em espera para ${mailbox} (${gate.state ?? "LIMITADO_TEMPORARIAMENTE"}, ` +
    `${gate.consecutiveFailures ?? 1} falha(s) consecutiva(s)): nenhuma chamada ao Google ate ` +
    `${when.toISOString()} (${formatBrasilia(when)} Brasília). Execucao encerrada sem erro (pausa esperada, ja registrada).`
  );
}
