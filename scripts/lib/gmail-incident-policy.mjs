// Política de recuperação VERSIONADA do Gmail (R07). Pura: sem I/O, sem relógio global, sem aleatoriedade implícita.
// Reutiliza o que já existe (circuit breaker por caixa, backoff exponencial com jitter, retry 408/5xx, system-health,
// Event Ledger em audit_log_entries) e só acrescenta o que faltava:
//   - credencial revogada (AUTH): isolar a caixa, UMA solicitação de reconexão por incidente, sondas espaçadas e limitadas
//     (antes: nova sondagem a cada 15 min indefinidamente, sem registro de solicitação de reconexão);
//   - escalonamento único por falha persistente (sem notificar de novo enquanto o incidente seguir aberto);
//   - sucesso silencioso (recuperação não gera notificação).
// Regra crítica: nada aqui reenvia mensagem de resultado desconhecido.

export const GMAIL_RECOVERY_POLICY_VERSION = "2026-12-12.1";
export const RECONNECT_REQUEST_ACTION = "GMAIL_RECONNECT_REQUESTED";

const HOUR = 60 * 60 * 1000;

export const GMAIL_RECOVERY_POLICY = Object.freeze({
  version: GMAIL_RECOVERY_POLICY_VERSION,
  // AUTH: o token só volta a valer depois que o titular reautoriza a caixa; sondar rápido não ajuda e gera ruído.
  auth: Object.freeze({ firstProbeMs: 6 * HOUR, maxProbeMs: 24 * HOUR, jitterRatio: 0.1 }),
  // Falhas consecutivas (qualquer causa) a partir das quais a falha é "persistente" e pede intervenção única.
  persistentFailureThreshold: 6,
  // Teto de sondas por execução e por caixa (limite de tentativas/concorrência/custo): uma chamada de sonda por execução.
  maxProbesPerRun: 1,
});

/** Intervalo até a próxima sonda de uma caixa com credencial revogada: 6 h, 12 h, 24 h (teto), com jitter de até +10%. */
export function authProbeDelayMs(consecutiveFailures, random = Math.random, policy = GMAIL_RECOVERY_POLICY) {
  const n = Math.max(1, consecutiveFailures);
  const base = Math.min(policy.auth.maxProbeMs, policy.auth.firstProbeMs * 2 ** (n - 1));
  const jitter = Math.min(1, Math.max(0, random()));
  return Math.round(base * (1 + policy.auth.jitterRatio * jitter));
}

/**
 * Decide o tratamento de uma falha já classificada (`classifyGmailError`).
 * @param {{kind:string, consecutiveFailures:number, priorKind?:string|null, escalated?:boolean}} input
 *  - `priorKind`: tipo da falha anterior do MESMO incidente (null = incidente novo).
 *  - `escalated`: já houve pedido de intervenção neste incidente.
 * @returns {{isolate:boolean, requestReconnect:boolean, escalate:boolean, notify:"NONE"|"ONCE", reason:string}}
 */
export function decideGmailRecovery({ kind, consecutiveFailures, priorKind = null, escalated = false, credentialChanged = false }, policy = GMAIL_RECOVERY_POLICY) {
  const newIncident = priorKind === null || consecutiveFailures <= 1;
  if (kind === "AUTH") {
    // Isola a caixa e pede reconexão UMA vez por incidente (as sondas seguintes não repetem o pedido).
    const first = newIncident || priorKind !== "AUTH" || credentialChanged;
    return {
      isolate: true,
      requestReconnect: first,
      escalate: first,
      notify: first ? "ONCE" : "NONE",
      reason: first ? (credentialChanged ? "AUTH_RECONNECT_FAILED" : "AUTH_REVOKED_FIRST") : "AUTH_REVOKED_DEDUP",
    };
  }
  if (kind === "PERMISSION" || kind === "OTHER") {
    const first = !escalated;
    return { isolate: true, requestReconnect: false, escalate: first, notify: first ? "ONCE" : "NONE", reason: first ? "OPERATIONAL_FIRST" : "OPERATIONAL_DEDUP" };
  }
  // RATE_LIMIT / SHARED_QUOTA / SERVER / TIMEOUT: recuperação automática (backoff); só vira pedido humano se persistir.
  const persistent = consecutiveFailures >= policy.persistentFailureThreshold;
  const escalate = persistent && !escalated;
  return { isolate: false, requestReconnect: false, escalate, notify: escalate ? "ONCE" : "NONE", reason: persistent ? (escalated ? "PERSISTENT_DEDUP" : "PERSISTENT_FIRST") : "AUTO_RECOVERING_SILENT" };
}

// ---------------------------------------------------------------------------------------------------------------------------
// R09 — recuperação imediata após reconexão OAuth, validação objetiva, deduplicação e janela de retomada. Tudo puro e sem rede.
import { createHash } from "node:crypto";

/**
 * Impressão digital NÃO reversível de uma credencial (primeiros 16 hex do SHA-256). Serve só para detectar que o titular reautorizou
 * (a credencial MUDOU). O segredo nunca é gravado, impresso nem devolvido. null/vazio => null (sem credencial por refresh token).
 */
export function credentialFingerprint(secret) {
  if (typeof secret !== "string" || secret.length === 0) return null;
  return `sha256:${createHash("sha256").update(secret, "utf8").digest("hex").slice(0, 16)}`;
}

/**
 * Pode sondar o Gmail AGORA? Respeita Retry-After/backoff de cota (nunca antecipa), mas uma caixa isolada por credencial revogada
 * (AUTH) é liberada IMEDIATAMENTE para UMA sonda quando a credencial mudou (reconexão OAuth) ou o operador forçou a sonda.
 * Reconexão não é contornada: sem credencial nova, o isolamento permanece até nextAttemptAt.
 * @returns {{proceed:boolean, reason:"NOT_BLOCKED"|"CREDENTIAL_CHANGED"|"OPERATOR_FORCED"|"BLOCKED_BACKOFF"|"BLOCKED_AUTH_NO_NEW_CREDENTIAL"}}
 */
export function decideProbe({ state, currentFingerprint = null, forceProbe = false }) {
  if (!state?.blocked) return { proceed: true, reason: "NOT_BLOCKED" };
  if (state.lastFailureKind !== "AUTH") return { proceed: false, reason: "BLOCKED_BACKOFF" };
  if (forceProbe) return { proceed: true, reason: "OPERATOR_FORCED" };
  const recorded = state.credentialFingerprint ?? null;
  if (currentFingerprint && recorded && currentFingerprint !== recorded) return { proceed: true, reason: "CREDENTIAL_CHANGED" };
  return { proceed: false, reason: "BLOCKED_AUTH_NO_NEW_CREDENTIAL" };
}

/**
 * Validação OBJETIVA de recuperação: o perfil devolvido pelo Gmail precisa ser o da caixa esperada (token de outra conta não "recupera"
 * a caixa) e a listagem de uma mensagem precisa ter funcionado. Nada de "não deu erro" como prova.
 */
export function validateRecovery({ expectedMailbox, profile, listOk }) {
  const got = String(profile?.emailAddress ?? "").trim().toLowerCase();
  const want = String(expectedMailbox ?? "").trim().toLowerCase();
  if (!got) return { ok: false, reason: "PROFILE_MISSING" };
  if (got !== want) return { ok: false, reason: "MAILBOX_MISMATCH" };
  if (listOk !== true) return { ok: false, reason: "LIST_FAILED" };
  return { ok: true, reason: "VALIDATED" };
}

/**
 * Deduplicação de incidentes concorrentes: várias execuções simultâneas podem inserir pedidos de reconexão. O pedido CANÔNICO é o
 * primeiro (mais antigo; empate por requestId); só quem inseriu o canônico notifica. Registros são append-only (nada é apagado).
 */
export function pickCanonicalRequest(rows) {
  const list = (rows ?? []).filter((r) => r && typeof r.requestId === "string" && Number.isFinite(Date.parse(r.createdAt)));
  list.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || (a.requestId < b.requestId ? -1 : a.requestId > b.requestId ? 1 : 0));
  return list[0] ?? null;
}

export const RESUME_POLICY = Object.freeze({ overlapMs: 10 * 60 * 1000, maxLookbackMs: 30 * 24 * 60 * 60 * 1000, expectedIntervalMs: 60 * 60 * 1000 });

/**
 * Janela de retomada após uma interrupção: parte do cursor (que NÃO avança em erro) menos a sobreposição, limitada a maxLookback.
 * `gap` = tempo desde o cursor; `exceedsLookback` => parte do período ficaria sem leitura => exige intervenção humana UMA vez.
 * R10: função CONSULTIVA, NÃO usada por scripts/gmail-inbound-sync.mjs — o sync lê SEMPRE desde o cursor (padrão/delegação) ou em fatias
 * de ACC_GMAIL_MAX_WINDOW_DAYS (PER_MAILBOX), sem teto de 30 dias, portanto sem omissão (ver test-r10-credencial-e-modos-gmail.mjs).
 */
export function resolveResumeWindow({ cursor, now, policy = RESUME_POLICY }) {
  const c = cursor instanceof Date ? cursor.getTime() : Date.parse(cursor);
  const n = now.getTime();
  if (!Number.isFinite(c) || c > n) return { ok: false, reason: "CURSOR_INVALID" };
  const gapMs = n - c;
  const wanted = c - policy.overlapMs;
  const floor = n - policy.maxLookbackMs;
  const exceedsLookback = wanted < floor;
  return { ok: true, start: new Date(Math.max(wanted, floor)), end: now, gapMs, gapDetected: gapMs > 2 * policy.expectedIntervalMs, exceedsLookback, requiresHuman: exceedsLookback };
}
