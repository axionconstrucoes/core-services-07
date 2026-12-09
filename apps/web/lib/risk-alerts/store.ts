// Portas do motor de alertas de risco — interfaces puras. Implementação
// real em supabase-store.ts (worker, service role); implementações em
// memória nos testes (scripts/test-pilot-risk-alerts.mjs).

import type { PilotLevelOverride } from "./pilot-level-overrides";
import type { OutboxHistoryRow, ReissueApproval } from "./communication-ledger";
import type { SlaArea, SlaAreaResponsibles, SlaMatrixRule, SlaProjectSettings } from "@/lib/sla/types";
import type { SendFailureClass } from "@/lib/email/outbound-delivery";

import type { ActiveForward, AlertCaseSnapshot, AlertTransition, TransitionOutboxEntry } from "./alert-state-machine";
import type { ForecastEventInput } from "./forecast";
import type { CorrelationIndex, InboundHeaders } from "./replies/reply-pipeline";
import type {
  AlertActionType,
  ExpertId,
  LinkedSlaActionState,
  PlannedAuditEvent,
  PlannedEscalation,
  PlannedOutboxEntry,
  PlannedSlaActionCreate,
  RecipientProfile,
  ReplyClassification,
  ReplyCorrelationMethod,
  ReplyMessageStatus,
  RiskAlertProjectConfig,
  RiskCaseInput,
  RiskCaseRecord,
} from "./types";

export interface RiskAlertProjectSnapshot {
  projectId: string;
  projectName: string;
  config: RiskAlertProjectConfig | null;
  matrixRules: SlaMatrixRule[];
  areaResponsibles: SlaAreaResponsibles[];
  /** Áreas informativas do projeto (registro humano auditado): sem alertas/SLA/escalonamento e fora da prontidão. */
  informativeAreas?: SlaArea[];
  /** Exceções temporárias do piloto por nível (registro humano auditado; a Matriz não muda). */
  pilotLevelOverrides?: PilotLevelOverride[];
  /** Casos com comunicação suspensa (registro humano auditado): sem alerta/escalonamento/reemissão e sem envio pela outbox. */
  suspendedCaseIds?: string[];
  settings: SlaProjectSettings | null;
  cases: RiskCaseInput[];
  existingCases: RiskCaseRecord[];
  /** Casos de TESTE do piloto (fora de existingCases/ciclo): visíveis só ao envio único armado. */
  testCases?: RiskCaseRecord[];
  linkedActions: Map<string, LinkedSlaActionState>;
  recipients: Map<string, RecipientProfile>;
  existingIdempotencyKeys: Set<string>;
  /** Histórico completo da outbox dos casos do ciclo (inclui SUPPRESSED) — livro-razão de comunicação. */
  outboxHistory?: OutboxHistoryRow[];
  /** Decisões humanas auditadas de reemissão por caso. */
  reissueApprovals?: Map<string, ReissueApproval>;
  /** Casos com RISK_ALERT_REISSUE_DECISION_REQUIRED já registrado. */
  reissueDecisionRecordedCaseIds?: Set<string>;
  previousDigestSentAt: string | null;
  /** Mailbox remetente configurada (Google Workspace) — null = não configurado. */
  senderMailbox: string | null;
  /** Caixa inbound OFICIAL monitorada (GOOGLE_GMAIL_INBOUND_MAILBOX) — base do Reply-To; null = sem resposta por e-mail => bloqueio. */
  replyMailbox: string | null;
}

export interface PersistedOutboxEntry {
  id: string;
  entry: PlannedOutboxEntry;
  caseId: string | null;
}

/** Entrada PENDING de outra origem/ciclo (manual, ação humana, retry) — conteúdo reconstruído do caso. */
export interface PendingOutboxRow {
  id: string;
  caseId: string | null;
  slaActionId: string | null;
  notificationType: string;
  escalationLevel: string | null;
  riskLevel: string;
  recipientUserId: string;
  idempotencyKey: string;
  payloadSummary: Record<string, unknown>;
  origin: string;
  attemptCount: number;
}

/** Estado de uma linha da outbox já existente, para decidir se o envio único pode RETENTAR a mesma linha (bloqueio pré-rede). */
export interface OutboxRetryInfo {
  id: string;
  idempotencyKey: string;
  projectId: string;
  caseId: string | null;
  recipientUserId: string;
  status: string;
  providerMessageId: string | null;
  sentAt: string | null;
  emailId: string | null;
  lastError: string | null;
  attemptCount: number;
  /** Evidências estruturadas da linha (governorBlocks). */
  payloadSummary?: Record<string, unknown>;
}

export interface OutboundMessageRecord {
  projectId: string;
  caseId: string | null;
  conversationId: string | null;
  outboxId: string;
  provider: string;
  providerMessageId: string;
  providerThreadId: string | null;
  messageIdHeader: string;
  inReplyTo: string | null;
  references: string[];
  replyTokenHash: string | null;
  recipients: string[];
  subject: string;
  sentAt: string;
}

export interface InboundMessageRow {
  id: string;
  projectId: string;
  providerMessageId: string;
  headers: InboundHeaders;
  bodyOriginal: string;
  receivedAt: string;
}

export interface PendingExpertConsultation {
  eventId: string;
  caseId: string;
  projectId: string;
  expertId: ExpertId;
  question: string;
  askedByUserId: string | null;
  createdAt: string;
}

export interface RiskAlertStore {
  listEnabledProjectIds(): Promise<string[]>;
  loadProjectSnapshot(projectId: string): Promise<RiskAlertProjectSnapshot>;
  upsertCases(projectId: string, upserts: Array<{ caseKey: string; existingId: string | null; input: RiskCaseInput; change: string; policyStatus: string; policyMissing: string[]; previousRiskLevel: string | null; now: string }>): Promise<Map<string, string>>;
  createSlaActions(projectId: string, creates: PlannedSlaActionCreate[], caseIds: Map<string, string>): Promise<Map<string, string>>;
  applyEscalations(projectId: string, escalations: PlannedEscalation[]): Promise<{ applied: number; skipped: number }>;
  enqueue(projectId: string, entries: PlannedOutboxEntry[], caseIds: Map<string, string>, slaActionIds: Map<string, string>): Promise<PersistedOutboxEntry[]>;
  /** Somente leitura. Opcional: sem ele o envio único nunca retenta (fail closed). */
  loadOutboxRetryInfo?(projectId: string, idempotencyKeys: string[]): Promise<OutboxRetryInfo[]>;
  /** PENDING com tentativas restantes que NÃO foram planejadas neste ciclo (manual, ação, retry órfão). */
  listPendingRows(projectId: string): Promise<PendingOutboxRow[]>;
  loadCaseRecord(caseId: string): Promise<RiskCaseRecord | null>;
  markSent(id: string, result: { recipientEmail: string; provider: string; providerMessageId: string; emailId: string | null; sentAt: string; messageIdHeader: string; conversationId: string | null }): Promise<void>;
  /**
   * Reivindica a linha da outbox ANTES de enviar: concedido só quando status = PENDING, há tentativas restantes e a
   * linha NÃO está reivindicada (claimed_at nulo). Conta a tentativa. Devolve false quando outro ciclo já a
   * reivindicou/enviou — nesse caso NÃO enviar. Reivindicação com mais de CLAIM_LEASE_MS (relógio = nowIso) e sem
   * desfecho vira FAILED/UNCERTAIN, sem reenvio automático.
   */
  claimOutbox(id: string, nowIso: string): Promise<boolean>;
  /**
   * attemptAlreadyClaimed: a tentativa já foi contada por claimOutbox (não contar de novo).
   * failureClass: PERMANENT/UNCERTAIN encerram a linha (FAILED) na hora; RETRYABLE (padrão) volta a PENDING até MAX_SEND_ATTEMPTS.
   * Nunca altera uma linha já SENT (aceita pelo provedor).
   */
  markFailed(id: string, sanitizedError: string, options?: { attemptAlreadyClaimed?: boolean; failureClass?: SendFailureClass; governorBlockReason?: string; governorBlockAdmissionId?: string }): Promise<void>;
  markSkipped(id: string, reason: string): Promise<void>;
  markDigestWindow(caseIds: string[], window: string): Promise<void>;
  recordEmail(projectId: string, input: { from: string; to: string; subject: string; sentAt: string; snippet: string }): Promise<string | null>;
  audit(projectId: string, events: PlannedAuditEvent[]): Promise<void>;
  /** Última linha de prontidão (READY/NOT_READY) do projeto — para auditar só na mudança de estado. Opcional: ausente => grava sempre. */
  latestReadinessAudit?(projectId: string): Promise<{ action: string; detail: string | null } | null>;
  /** Contador best-effort de condição repetida (acc_repeated_conditions). Nunca lança. */
  recordRepeatedCondition?(projectId: string, conditionKey: string, detail: string | null, nowIso: string): Promise<void>;

  // ---- conversa / mensagens ----
  ensureConversation(projectId: string, caseId: string): Promise<{ id: string; rootMessageIdHeader: string | null; providerThreadId: string | null; replyTokenHash: string | null }>;
  setConversationRoot(conversationId: string, rootMessageIdHeader: string, providerThreadId: string | null): Promise<void>;
  recordOutboundMessage(record: OutboundMessageRecord): Promise<void>;
  loadCorrelationIndex(projectId: string): Promise<CorrelationIndex & { seenMessageIds: Set<string> }>;
  listInboundToProcess(projectId: string): Promise<InboundMessageRow[]>;
  /** Prazos e escalonamentos da ação SLA — para auditar recebimento × processamento de respostas. Opcional. */
  loadReplyTimingContext?(slaActionId: string): Promise<import("./replies/reply-timing").ReplyTimingContext | null>;
  updateInboundMessage(id: string, patch: { caseId?: string | null; conversationId?: string | null; senderUserId?: string | null; bodyClean?: string; quotedText?: string; signatureText?: string; classification?: ReplyClassification | null; confidence?: number | null; correlationMethod?: ReplyCorrelationMethod; requiresHumanReview?: boolean; expertId?: string | null; expertRouting?: Record<string, unknown> | null; status: ReplyMessageStatus; statusReason?: string | null }): Promise<void>;

  // ---- ações / estados ----
  loadCaseSnapshotForAction(caseId: string): Promise<{ snapshot: AlertCaseSnapshot; record: RiskCaseRecord; alertRecipientUserIds: string[] } | null>;
  applyTransition(caseId: string, transition: AlertTransition, actorUserId: string | null, options?: { actionLinkTokenHash?: string | null }): Promise<{ state: string; escalationId: string | null }>;
  listActiveForwards(projectId: string): Promise<Array<ActiveForward & { caseId: string }>>;
  listPendingExpertConsultations(projectId: string): Promise<PendingExpertConsultation[]>;
  recordExpertAnswer(input: { projectId: string; caseId: string; eventId: string; expertId: ExpertId; answerText: string; confidence: number; requiresHumanReview: boolean; askedByUserId: string | null }): Promise<void>;
  createActionLinks(projectId: string, caseId: string, recipientUserId: string, links: Array<{ action: AlertActionType; tokenHash: string; expiresAt: string }>): Promise<void>;

  // ---- previsão de término (opcionais: sem eles nada muda — e-mails sem a linha de previsão) ----
  /** Eventos com previsão ou "em andamento" do alerta, com o momento de origem (recebimento do e-mail). */
  loadCaseForecastEvents?(caseId: string): Promise<ForecastEventInput[]>;
  /**
   * MÉDIO/BAIXO: registra a resposta "em andamento" com (ou sem) a data, como evento REPLY_RECEIVED,
   * sem mudar estado, nível ou prazos. Idempotente pela mensagem.
   */
  /** Confirmação ao autor de uma resposta (caminhos sem RPC: MÉDIO/BAIXO e fora de ordem). Idempotente pela chave. */
  enqueueReplyConfirmation?(projectId: string, caseId: string, entry: TransitionOutboxEntry): Promise<void>;
  recordForecastReply?(input: { projectId: string; caseId: string; actorUserId: string; fromState: string; messageId: string; forecastAt: string | null; text: string }): Promise<void>;
}
