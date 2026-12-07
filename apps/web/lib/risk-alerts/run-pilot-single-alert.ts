// Execução MANUAL, ÚNICA e restrita de um alerta imediato do piloto WEG. Server-only.
//
// Existe porque o caminho normal (runRiskAlertCycle) só roda para projetos com risk_alerts_enabled=true, ou seja, ligaria a
// geração recorrente. Aqui NADA disso muda: risk_alerts_enabled continua false (nunca é gravado), nenhum plano de ciclo é
// calculado, nenhum caso é criado/alterado, não há consolidado, escalonamento, encaminhamento, Expert nem fila pendente.
//
// Reaproveita sem desvio: a mesma outbox (idempotência), o mesmo sendPlanned/deliver (composição, links de ação, Reply-To,
// assinatura), o mesmo getEmailProvider() e as MESMAS guardas do piloto do provider (guarda global → perfil do projeto →
// perfil do projeto → MIME → conferência do MIME final). O roteamento (entrega direta ao colaborador + Cc institucional) é decidido pelo perfil do projeto.
//
// Salvaguardas (todas fail-closed):
//   - exige perfil de entrega do piloto ATIVO e VÁLIDO para ESTE projeto (resolveProjectPilotParticipants): entrega direta ao próprio
//     colaborador (Reynaldo, Jaime ou Carlos Evandro) com cópia obrigatória em crm@axion.com.br;
//   - o caso precisa existir no projeto, estar ABERTO e ser HIGH/CRITICAL; o id do caso é informado explicitamente;
//   - destinatários lógicos = membros da allowlist do piloto com vínculo ativo (evaluateRecipient) — nunca outros;
//   - teto: 1 caso e no máximo MAX_PILOT_SINGLE_RECIPIENTS e-mails;
//   - idempotência por chave fixa `${caseId}:PILOT_SINGLE:${userId}`: se a chave já existe NÃO reenvia — única exceção,
//     estreita: a MESMA linha bloqueada antes de qualquer chamada de rede (isPreNetworkRetryable) pode ser retentada;
//   - dryRun: nenhuma escrita e nenhum envio.

import "server-only";

import { createSupabaseAdminClient } from "@axion/db/admin";

import { getAppBaseUrl } from "@/lib/app-base-url";
import { loadAccLogoInlineImage, loadAccLogoInvertedInlineImage } from "@/lib/email/branding/load-acc-logo-inline-image";
import type { EmailProvider } from "@/lib/email/email-provider";
import { getEmailProvider } from "@/lib/email/get-email-provider";
import { resolveEmailProviderName } from "@/lib/email/gmail-auth";
import { isPilotParticipantAddress, resolveProjectPilotParticipants, resolveProjectPilotProfile } from "@/lib/email/project-pilot-profile";
import { isWeeklyReportsEnabled } from "@/lib/feature-flags/weekly-reports";
import { slaEscalationLevelLabels } from "@/lib/labels";
import { resolveMatrixPolicy } from "@/lib/sla/resolve-matrix-policy";
import type { SlaArea, SlaRiskLevel } from "@/lib/sla/types";

import { blockerToSuppressionReason, evaluatePilotReadiness, isSeverityMapComplete } from "./pilot-readiness";
import { evaluateRecipient } from "./plan-risk-alerts";
import { isProvenGovernorBlockHistory } from "@/lib/email/outbound-delivery";
import { isPilotTestCase } from "./pilot-test-case";
import { auditStateReadDeferrals, sendPendingRow, sendPlanned, type SendContext } from "./run-risk-alert-cycle";
import { extractGmailSendDiagnosticText } from "@/lib/email/gmail-send-error";
import type { OutboxRetryInfo, RiskAlertStore } from "./store";
import { createSupabaseRiskAlertStore } from "./supabase-store";
import type { ImmediateAlertContent, PlannedOutboxEntry } from "./types";
import { DEFAULT_PROJECT_TIMEZONE, MAX_SEND_ATTEMPTS } from "./types";

export const MAX_PILOT_SINGLE_RECIPIENTS = 3;
export const PILOT_SINGLE_CASE_ENV = "ACC_PILOT_SINGLE_ALERT_CASE_ID";
/** Armamento do DESTINATÁRIO (user_id) da execução real. Independente do armamento do caso: ambos são variáveis do servidor. */
export const PILOT_SINGLE_RECIPIENT_ENV = "ACC_PILOT_SINGLE_ALERT_RECIPIENT_ID";

export type PilotSingleRequestDecision =
  | { ok: true; caseId: string; recipientUserId: string | null; dryRun: boolean; stage: "alert" | "confirmation" }
  | { ok: false; status: 400 | 403; error: string };

/**
 * Autoriza (no SERVIDOR) uma requisição do envio único. null => a requisição não é do envio único (ciclo normal).
 * Execução REAL exige: id do caso IDÊNTICO ao armado em PILOT_SINGLE_CASE_ENV e, quando um destinatário é selecionado, user_id
 * IDÊNTICO ao armado em PILOT_SINGLE_RECIPIENT_ENV. Armar exige acesso de administração ao ambiente do servidor; o dry-run não exige
 * armamento e nunca escreve nem envia. Valores ausentes/divergentes => 403 (fail closed).
 */
export function authorizePilotSingleRequest(params: URLSearchParams, env: Record<string, string | undefined> = process.env): PilotSingleRequestDecision | null {
  const caseParam = params.get("pilotSingleCase");
  if (caseParam === null) return null;
  // Estágio desconhecido nunca cai no envio do alerta (erro de digitação não envia nada).
  const stageParam = params.get("pilotSingleStage");
  if (stageParam !== null && stageParam !== "confirmation") return { ok: false, status: 400, error: "Estágio do envio único inválido." };
  const stage = stageParam === "confirmation" ? "confirmation" : "alert";
  const dryRun = params.get("dryRun") === "1";
  const recipient = (params.get("pilotSingleRecipient") ?? "").trim().toLowerCase() || null;
  if (!dryRun) {
    const armedCase = (env[PILOT_SINGLE_CASE_ENV] ?? "").trim().toLowerCase();
    if (!armedCase || armedCase !== caseParam.trim().toLowerCase()) return { ok: false, status: 403, error: "Execução única não armada para este caso." };
    if (recipient !== null) {
      const armedRecipient = (env[PILOT_SINGLE_RECIPIENT_ENV] ?? "").trim().toLowerCase();
      if (!armedRecipient || armedRecipient !== recipient) return { ok: false, status: 403, error: "Execução única não armada para este destinatário." };
    }
  }
  return { ok: true, caseId: caseParam, recipientUserId: recipient, dryRun, stage };
}

export type PilotSingleAlertStatus = "BLOCKED" | "DRY_RUN" | "EXECUTED" | "ALREADY_SENT";

export interface PilotSingleAlertRecipientResult {
  userId: string;
  name: string | null;
  eligibility: "PENDING" | "SUPPRESSED";
  suppressionReason: string | null;
  idempotencyKey: string;
  outcome: "WOULD_SEND" | "WOULD_RETRY" | "SENT" | "FAILED" | "SKIPPED" | "JA_EXISTE" | "NAO_ELEGIVEL";
  /** true quando a MESMA linha da outbox (bloqueada antes de qualquer chamada de rede) foi retentada. */
  retry: boolean;
  /** Diagnóstico seguro (allowlist) da falha do provedor, quando outcome=FAILED. Nunca contém erro bruto, tokens ou MIME. */
  failureDiagnostic?: string | null;
}

/**
 * Marcador gravado em last_error quando o envio foi bloqueado ANTES de qualquer chamada de rede (guardas do provider). Só uma
 * linha com este marcador — e sem nenhum indício de entrega — pode ser retentada pelo envio único.
 */
export const PILOT_SINGLE_PRE_NETWORK_MARKER = "antes de qualquer chamada de rede";

/**
 * Reentrada ESTREITA e fail-closed: a chave já existe, mas a linha comprovadamente nunca chegou à rede.
 * Exige mesmo projeto/caso/destinatário, status PENDING com tentativas restantes, nenhum indício de entrega
 * (provider_message_id, sent_at, email_id nulos) e o marcador de bloqueio pré-rede em last_error.
 * FAILED (tentativas esgotadas), SENT, SUPPRESSED/SKIPPED ou qualquer dúvida => não retenta (JA_EXISTE).
 */
export function isPreNetworkRetryable(
  row: OutboxRetryInfo | undefined,
  expected: { projectId: string; caseId: string; recipientUserId: string; idempotencyKey: string }
): boolean {
  if (!row) return false;
  if (row.idempotencyKey !== expected.idempotencyKey) return false;
  if (row.projectId !== expected.projectId || row.caseId !== expected.caseId || row.recipientUserId !== expected.recipientUserId) return false;
  if (row.status !== "PENDING" || row.attemptCount >= MAX_SEND_ATTEMPTS) return false;
  if (row.providerMessageId || row.sentAt || row.emailId) return false;
  if (typeof row.lastError === "string" && row.lastError.includes(PILOT_SINGLE_PRE_NETWORK_MARKER)) return true;
  // Barrada pelo governador DEPOIS da reivindicação: só com evidência estruturada em TODAS as tentativas já gastas.
  if (isProvenGovernorBlockHistory(row.payloadSummary, row.attemptCount)) return true;
  // ADIADA PELO GOVERNADOR (kill switch, limite hora/dia): o portão de capacidade roda ANTES da reivindicação, então a linha fica
  // PENDING sem last_error. A reivindicação (lease) é o único passo que incrementa attempt_count, e ela precede o envio: attempt_count = 0
  // + sem erro + sem indício de entrega prova que a linha NUNCA foi reivindicada e, portanto, nunca chegou à rede. Reentrada só ocorre
  // dentro do envio único armado (caso+destinatário) e passa de novo pelo governador; não cria linha nova nem altera idempotency_key.
  return row.attemptCount === 0 && (row.lastError === null || row.lastError === undefined || row.lastError === "");
}

export interface PilotSingleAlertResult {
  status: PilotSingleAlertStatus;
  blockedReason: string | null;
  readinessBlockers: string[];
  projectId: string | null;
  caseId: string;
  riskAlertsEnabledInDatabase: boolean | null;
  deliveryGroup: string[] | null;
  recipients: PilotSingleAlertRecipientResult[];
  sent: number;
  failed: number;
  skipped: number;
  /** Linhas pré-rede retentadas (dry-run: que SERIAM retentadas). */
  retried: number;
}

export interface RunPilotSingleAlertOptions {
  caseId: string;
  /**
   * Seleção EXPLÍCITA de UM destinatário lógico (user_id da allowlist do piloto). Só ele é planejado/enviado; as demais linhas da
   * outbox (inclusive PENDING) não são lidas para envio, enfileiradas nem modificadas. No modo destino exclusivo (uma única caixa
   * real) a execução REAL exige esta seleção — assim o primeiro teste nunca gera várias mensagens para a mesma caixa.
   */
  recipientUserId?: string | null;
  dryRun?: boolean;
  now?: Date;
  store?: RiskAlertStore;
  provider?: EmailProvider;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function blocked(caseId: string, reason: string, extra: Partial<PilotSingleAlertResult> = {}): PilotSingleAlertResult {
  return { status: "BLOCKED", blockedReason: reason, readinessBlockers: [], projectId: null, caseId, riskAlertsEnabledInDatabase: null, deliveryGroup: null, recipients: [], sent: 0, failed: 0, skipped: 0, retried: 0, ...extra };
}

export async function runPilotSingleAlert(options: RunPilotSingleAlertOptions): Promise<PilotSingleAlertResult> {
  const caseId = options.caseId.trim().toLowerCase();
  const dryRun = options.dryRun ?? false;
  if (!UUID.test(caseId)) return blocked(caseId, "CASE_ID_INVALID");
  if (!isWeeklyReportsEnabled()) return blocked(caseId, "FEATURE_DISABLED");

  // O projeto vem EXCLUSIVAMENTE do perfil do piloto (nunca de parâmetro): só a WEG, só com o grupo ativo e válido.
  const profile = resolveProjectPilotProfile();
  if (!profile.configured || !profile.valid) return blocked(caseId, "PILOT_PROFILE_INVALID");
  const projectId = profile.projectId;
  const group = resolveProjectPilotParticipants(projectId);
  if (!group) return blocked(caseId, "PILOT_DELIVERY_NOT_ACTIVE", { projectId });

  const store = options.store ?? createSupabaseRiskAlertStore(createSupabaseAdminClient());
  const snapshot = await store.loadProjectSnapshot(projectId);
  const config = snapshot.config;
  if (!config || !config.enabled) return blocked(caseId, "PROJECT_CONFIG_MISSING_OR_DISABLED", { projectId, deliveryGroup: group });
  const base = { projectId, deliveryGroup: group, riskAlertsEnabledInDatabase: Boolean(config.riskAlertsEnabled) };

  const record = [...snapshot.existingCases, ...(snapshot.testCases ?? [])].find((c) => c.id === caseId) ?? null;
  if (!record) return blocked(caseId, "CASE_NOT_IN_PROJECT", base);
  if (record.status !== "OPEN") return blocked(caseId, "CASE_NOT_OPEN", base);
  if (record.riskLevel !== "HIGH" && record.riskLevel !== "CRITICAL") return blocked(caseId, "CASE_NOT_HIGH_OR_CRITICAL", base);

  const timeZone = snapshot.settings?.timezone ?? DEFAULT_PROJECT_TIMEZONE;
  const policyFor = (area: SlaArea, riskLevel: SlaRiskLevel) =>
    resolveMatrixPolicy({ rules: snapshot.matrixRules, responsibles: snapshot.areaResponsibles, settings: snapshot.settings, area, riskLevel });
  const policy = policyFor(record.area, record.riskLevel);

  // Prontidão REAL (mesmo critério do ciclo), avaliada só para este caso; a única diferença é que a flag risk_alerts_enabled
  // do BANCO não é exigida (ela permanece como está e não é gravada).
  const providerName = resolveEmailProviderName();
  const providerConfigured = providerName === "gmail" || Boolean(options.provider);
  const readiness = evaluatePilotReadiness({
    featureEnabled: true,
    config: { ...config, riskAlertsEnabled: true },
    providerConfigured,
    explicitRuleLevels: Array.from(new Set(snapshot.matrixRules.filter((r) => r.active).map((r) => r.riskLevel))),
    matrixStatuses: [{ area: record.area, status: policy.status, missing: policy.missing }],
    allowlistValid: Boolean(config.pilotRecipientAllowlistUserIds?.length),
    projectConfirmed: Boolean(config.pilotProjectConfirmedAt),
    workspaceConfigured: Boolean(snapshot.senderMailbox) || Boolean(options.provider),
    severityMapConfigured: isSeverityMapComplete(config.severityMap ?? null),
    replyMailboxConfigured: Boolean(snapshot.replyMailbox),
    replyMailbox: snapshot.replyMailbox,
    deliveryOverrideEmail: null,
    projectPilotProfileInvalid: false,
  });
  if (!readiness.ready) {
    return blocked(caseId, `READINESS:${blockerToSuppressionReason(readiness.blockers[0])}`, { ...base, readinessBlockers: readiness.blockers });
  }

  // Sem duplicatas (mesma pessoa listada duas vezes não pode gerar duas mensagens para a mesma chave de idempotência).
  const seenAllowlist = new Set<string>();
  const fullAllowlist = (config.pilotRecipientAllowlistUserIds ?? [])
    .filter((id) => {
      const key = id.toLowerCase();
      if (seenAllowlist.has(key)) return false; // mantém a PRIMEIRA ocorrência
      seenAllowlist.add(key);
      return true;
    })
    .slice(0, MAX_PILOT_SINGLE_RECIPIENTS);
  const requestedRecipient = options.recipientUserId?.trim().toLowerCase() || null;
  if (requestedRecipient !== null && !UUID.test(requestedRecipient)) return blocked(caseId, "RECIPIENT_ID_INVALID", base);
  // Entrega direta: sem seleção, cada pessoa da allowlist (no máximo 3 participantes) recebe SUA mensagem na PRÓPRIA caixa. O workflow
  // manual exige recipient_user_id em mode=send; a seleção explícita continua sendo o caminho recomendado (uma mensagem por vez).
  if (!dryRun && group.length === 1 && requestedRecipient === null) return blocked(caseId, "RECIPIENT_SELECTION_REQUIRED", base);
  if (requestedRecipient !== null && !fullAllowlist.some((id) => id.toLowerCase() === requestedRecipient)) {
    return blocked(caseId, "RECIPIENT_NOT_IN_ALLOWLIST", base);
  }
  const allowlist = requestedRecipient === null ? fullAllowlist : fullAllowlist.filter((id) => id.toLowerCase() === requestedRecipient);
  const nowIso = (options.now ?? new Date()).toISOString();
  const linked = record.slaActionId ? snapshot.linkedActions.get(record.slaActionId) : undefined;
  const content: ImmediateAlertContent = {
    kind: "IMMEDIATE",
    caseTitle: record.title,
    reference: record.reference,
    riskLevel: record.riskLevel,
    area: record.area,
    summary: record.summary,
    impact: record.impact,
    recommendation: record.recommendation,
    originPath: record.originPath || "documentos?tab=registro-email",
    // Sem ação SLA vinculada ao e-mail de teste: os botões/links são os do CASO (máquina de estados com allowlist).
    slaActionId: null,
    levelLabel: slaEscalationLevelLabels.RESPONSAVEL,
    previousLevelLabel: null,
    responsibleName: snapshot.recipients.get(record.currentResponsibleUserId ?? "")?.name ?? null,
    deadlineLabel: "Prazo para assumir",
    deadlineAt: linked?.assumeDueAt ?? null,
    requiresAcknowledgment: policy.requiresAcknowledgmentConfirmation,
    requiresJustification: policy.requiresDelayJustification,
    escalationReason: "Teste controlado do piloto WEG: destinatário lógico = participante autorizado do piloto (não o responsável da Matriz).",
    changed: false,
  };

  const recipients: PilotSingleAlertRecipientResult[] = [];
  const entries: PlannedOutboxEntry[] = [];
  // Estado das chaves que JÁ existem (somente leitura): base da reentrada estreita pré-rede.
  // ATENÇÃO: no Supabase real, existingIdempotencyKeys NÃO contém linhas PENDING (o ciclo normal as retenta por desenho). Se o
  // gate dependesse só dele, uma linha PENDING (inclusive após resposta incerta do Gmail) pareceria "nova" e o enqueue a devolveria
  // para reenvio sem passar por isPreNetworkRetryable. Por isso o estado da outbox é lido para TODAS as chaves candidatas.
  const candidateKeys = allowlist.map((userId) => `${caseId}:PILOT_SINGLE:${userId}`);
  const retryInfo = new Map<string, OutboxRetryInfo>();
  if (store.loadOutboxRetryInfo) {
    for (const info of await store.loadOutboxRetryInfo(projectId, candidateKeys)) retryInfo.set(info.idempotencyKey, info);
  }
  let retried = 0;
  for (const userId of allowlist) {
    const recipient = evaluateRecipient(userId, config, snapshot.recipients);
    const idempotencyKey = `${caseId}:PILOT_SINGLE:${userId}`;
    const row: PilotSingleAlertRecipientResult = { userId, name: recipient.name, eligibility: recipient.status, suppressionReason: recipient.suppressionReason, idempotencyKey, outcome: "NAO_ELEGIVEL", retry: false };
    recipients.push(row);
    if (recipient.status !== "PENDING") continue;
    // O endereço do destinatário lógico precisa ser um dos participantes autorizados do piloto (o provider também bloqueia; aqui é antes da outbox).
    if (!isPilotParticipantAddress(recipient.email)) continue;
    if (snapshot.existingIdempotencyKeys.has(idempotencyKey) || retryInfo.has(idempotencyKey)) {
      if (!isPreNetworkRetryable(retryInfo.get(idempotencyKey), { projectId, caseId, recipientUserId: userId, idempotencyKey })) {
        row.outcome = "JA_EXISTE";
        continue;
      }
      // Mesma linha, mesma chave: enqueue não cria outra (upsert ignora duplicata) e devolve a linha PENDING existente.
      row.retry = true;
      retried += 1;
    }
    row.outcome = row.retry ? "WOULD_RETRY" : "WOULD_SEND";
    entries.push({
      idempotencyKey,
      notificationType: "IMMEDIATE",
      escalationLevel: "RESPONSAVEL",
      riskLevel: record.riskLevel,
      caseKey: caseId,
      slaActionId: null,
      recipient,
      scheduledFor: nowIso,
      digestWindow: null,
      matrixRuleSnapshot: {},
      payloadSummary: { title: record.title, reference: record.reference, area: record.area, pilotControlledTest: true },
      content,
    });
  }

  const result: PilotSingleAlertResult = { status: "DRY_RUN", blockedReason: null, readinessBlockers: [], ...base, caseId, recipients, sent: 0, failed: 0, skipped: 0, retried };
  if (dryRun) return result;
  // Seleção explícita: a execução REAL exige EXATAMENTE uma mensagem elegível (nova ou pré-rede retentável). Zero ou mais de uma =>
  // bloqueio explícito, sem escrita e sem envio (nunca "ALREADY_SENT" genérico).
  if (requestedRecipient !== null && entries.length !== 1) {
    const outcome = recipients[0]?.outcome;
    const reason =
      entries.length > 1
        ? "RECIPIENT_AMBIGUOUS"
        : outcome === "NAO_ELEGIVEL"
          ? "RECIPIENT_NOT_ELIGIBLE"
          : outcome === "JA_EXISTE"
            ? "RECIPIENT_ALREADY_PROCESSED_NOT_RETRYABLE"
            : "RECIPIENT_NO_ELIGIBLE_MESSAGE";
    return { ...result, status: "BLOCKED", blockedReason: reason };
  }
  if (entries.length === 0) return { ...result, status: "ALREADY_SENT" };

  // ---- execução real: só aqui há escrita (outbox + auditoria + envio). risk_alerts_enabled NÃO é tocado. ----
  const provider = options.provider ?? getEmailProvider();
  const persisted = await store.enqueue(projectId, entries, new Map([[caseId, caseId]]), new Map());
  await store.audit(projectId, [
    {
      action: "RISK_ALERT_PILOT_SINGLE_RUN",
      entityType: "RISK_ALERT_CASE",
      entityId: caseId,
      detail: `Execução manual única do piloto: ${entries.length} destinatário(s) lógico(s) da allowlist (${retried} retentativa(s) de linha bloqueada antes de qualquer chamada de rede), entrega direta ao próprio colaborador autorizado com cópia institucional (crm@axion.com.br), sem Bcc. risk_alerts_enabled não alterado.`,
    },
  ]);
  const ctx: SendContext = {
    store,
    provider,
    projectId,
    projectName: snapshot.projectName,
    baseUrl: getAppBaseUrl(),
    timeZone,
    nowIso,
    inlineLogo: loadAccLogoInlineImage(),
    inlineLogoInverted: loadAccLogoInvertedInlineImage(),
    caseIds: new Map([[caseId, caseId]]),
    snapshot,
    policyFor,
    deliveredKeys: new Set(),
    readinessBlockers: [],
    // Execução ÚNICA armada: só estas chaves (PILOT_SINGLE) de caso de teste podem sair por aqui.
    pilotSingleArmedKeys: new Set(persisted.map((item) => item.entry.idempotencyKey)),
  };
  for (const item of persisted) {
    const outcome = await sendPlanned(item.id, item.caseId, item.entry, ctx);
    const row = recipients.find((r) => r.idempotencyKey === item.entry.idempotencyKey);
    if (row) row.outcome = outcome;
    if (outcome === "SENT") result.sent += 1;
    else if (outcome === "FAILED") result.failed += 1;
    else result.skipped += 1;
  }
  await auditStateReadDeferrals(ctx);
  // Diagnóstico útil e SEGURO para o workflow: só o trecho normalizado (allowlist) gravado em last_error. Leitura apenas; não altera a outbox.
  if (result.failed > 0 && store.loadOutboxRetryInfo) {
    const failedRows = recipients.filter((r) => r.outcome === "FAILED");
    const infos = await store.loadOutboxRetryInfo(projectId, failedRows.map((r) => r.idempotencyKey));
    for (const row of failedRows) {
      row.failureDiagnostic = extractGmailSendDiagnosticText(infos.find((info) => info.idempotencyKey === row.idempotencyKey)?.lastError);
    }
  }
  return { ...result, status: "EXECUTED" };
}

export interface PilotSingleConfirmationResult {
  status: "BLOCKED" | "DRY_RUN" | "EXECUTED" | "NOTHING_PENDING";
  blockedReason: string | null;
  caseId: string;
  /** Confirmações pendentes do caso para o destinatário armado (cada execução envia no máximo UMA, a mais antiga). */
  pending: number;
  sent: number;
  failed: number;
  skipped: number;
}

/**
 * Entrega a CONFIRMAÇÃO de uma resposta por e-mail de um caso de TESTE do piloto. O ciclo normal barra toda mensagem de caso de
 * teste (isPilotTestCaseSendBlocked), então sem este estágio a confirmação nunca sairia. Mesmo armamento do envio único (caso +
 * destinatário) e mesmo governador. Não planeja, não escalona e não cria linha: só entrega uma linha ACTION_CONFIRMATION que a
 * própria resposta gravou e que nunca
 * chegou ao provedor (attempt_count = 0, ou todas as tentativas barradas pelo governador com evidência estruturada). Aceita caso já ENCERRADO (confirmação de RESOLVIDO).
 */
export async function runPilotSingleConfirmation(options: RunPilotSingleAlertOptions): Promise<PilotSingleConfirmationResult> {
  const caseId = options.caseId.trim().toLowerCase();
  const none = { blockedReason: null, caseId, pending: 0, sent: 0, failed: 0, skipped: 0 };
  const block = (blockedReason: string): PilotSingleConfirmationResult => ({ ...none, status: "BLOCKED", blockedReason });
  const recipientUserId = options.recipientUserId?.trim().toLowerCase() || null;
  if (!UUID.test(caseId)) return block("CASE_ID_INVALID");
  if (!recipientUserId) return block("RECIPIENT_SELECTION_REQUIRED");
  if (!UUID.test(recipientUserId)) return block("RECIPIENT_ID_INVALID");
  if (!isWeeklyReportsEnabled()) return block("FEATURE_DISABLED");

  const profile = resolveProjectPilotProfile();
  if (!profile.configured || !profile.valid) return block("PILOT_PROFILE_INVALID");
  const projectId = profile.projectId;
  if (!resolveProjectPilotParticipants(projectId)) return block("PILOT_DELIVERY_NOT_ACTIVE");

  const store = options.store ?? createSupabaseRiskAlertStore(createSupabaseAdminClient());
  const snapshot = await store.loadProjectSnapshot(projectId);
  const config = snapshot.config;
  if (!config || !config.enabled) return block("PROJECT_CONFIG_MISSING_OR_DISABLED");
  const record = [...snapshot.existingCases, ...(snapshot.testCases ?? [])].find((c) => c.id === caseId) ?? null;
  if (!record) return block("CASE_NOT_IN_PROJECT");
  if (!isPilotTestCase(record)) return block("CASE_NOT_PILOT_TEST");
  if (!(config.pilotRecipientAllowlistUserIds ?? []).some((id) => id.toLowerCase() === recipientUserId)) return block("RECIPIENT_NOT_IN_ALLOWLIST");
  const userId = (config.pilotRecipientAllowlistUserIds ?? []).find((id) => id.toLowerCase() === recipientUserId)!;
  const recipient = evaluateRecipient(userId, config, snapshot.recipients);
  if (recipient.status !== "PENDING" || !isPilotParticipantAddress(recipient.email)) return block("RECIPIENT_NOT_ELIGIBLE");
  if (!snapshot.replyMailbox) return block("REPLY_MAILBOX_NOT_CONFIGURED");

  const rows = (await store.listPendingRows(projectId)).filter(
    (row) =>
      row.caseId === caseId &&
      row.recipientUserId.toLowerCase() === recipientUserId &&
      row.notificationType === "ACTION_CONFIRMATION" &&
      row.payloadSummary.replyConfirmation === true &&
      row.idempotencyKey.startsWith(`${caseId}:REPLY_CONFIRMATION:`) &&
      (row.attemptCount === 0 || isProvenGovernorBlockHistory(row.payloadSummary, row.attemptCount))
  );
  const found = { ...none, pending: rows.length };
  if (rows.length === 0) return { ...found, status: "NOTHING_PENDING" };
  if (options.dryRun) return { ...found, status: "DRY_RUN" };

  const row = rows[0];
  const timeZone = snapshot.settings?.timezone ?? DEFAULT_PROJECT_TIMEZONE;
  await store.audit(projectId, [
    { action: "RISK_ALERT_PILOT_SINGLE_RUN", entityType: "RISK_ALERT_CASE", entityId: caseId, detail: `Execução manual única do piloto: entrega de UMA confirmação de resposta por e-mail (${row.idempotencyKey}); ${rows.length} pendente(s). risk_alerts_enabled não alterado.` },
  ]);
  const ctx: SendContext = {
    store,
    provider: options.provider ?? getEmailProvider(),
    projectId,
    projectName: snapshot.projectName,
    baseUrl: getAppBaseUrl(),
    timeZone,
    nowIso: (options.now ?? new Date()).toISOString(),
    inlineLogo: loadAccLogoInlineImage(),
    inlineLogoInverted: loadAccLogoInvertedInlineImage(),
    caseIds: new Map([[caseId, caseId]]),
    snapshot,
    policyFor: (area, riskLevel) => resolveMatrixPolicy({ rules: snapshot.matrixRules, responsibles: snapshot.areaResponsibles, settings: snapshot.settings, area, riskLevel }),
    deliveredKeys: new Set(),
    readinessBlockers: [],
    pilotSingleArmedKeys: new Set([row.idempotencyKey]),
  };
  const outcome = await sendPendingRow(row, ctx);
  await auditStateReadDeferrals(ctx);
  return { ...found, status: "EXECUTED", sent: outcome === "SENT" ? 1 : 0, failed: outcome === "FAILED" ? 1 : 0, skipped: outcome === "SKIPPED" ? 1 : 0 };
}
