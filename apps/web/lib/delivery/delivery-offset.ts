// R15 — PROCEDIMENTOS DE ENTREGA: antecedência editável em DIAS CORRIDOS e data-limite operacional calculada.
// Puro e determinístico (UTC; sem fuso/horário de verão; inclui sábados, domingos e feriados). NÃO altera os SLAs de alerta (horas/dias úteis).
// Reutiliza os auxiliares de datas de delivery-items.ts. Regras do proprietário (R15 §23–27):
//  - antecedência: inteiro ≥ 0; "não configurada" (null/undefined/vazio) NÃO é zero;
//  - data-limite operacional = data de entrega de referência − antecedência (corridos);
//  - data contratual específica de um procedimento é preservada e monitorada à parte;
//  - data planejada posterior à contratual nunca elimina nem posterga obrigação contratual;
//  - procedimento não contratado não gera alerta; ausência de evidência ≠ violação comprovada.
import { addDays, daysBetween, parseDay } from "./delivery-items";

export type LeadDaysResult =
  | { kind: "CONFIGURADA"; days: number }
  | { kind: "NAO_CONFIGURADA" }
  | { kind: "INVALIDA"; reason: string };

/** Interpreta o campo numérico da tela. Vazio/null/undefined = NÃO configurada (nunca 0). */
export function parseLeadDays(input: unknown): LeadDaysResult {
  if (input === null || input === undefined) return { kind: "NAO_CONFIGURADA" };
  if (typeof input === "string") {
    const t = input.trim();
    if (t === "") return { kind: "NAO_CONFIGURADA" };
    if (!/^\d+$/.test(t)) return { kind: "INVALIDA", reason: "Use um número inteiro não negativo (ex.: 15)." };
    return parseLeadDays(Number(t));
  }
  if (typeof input !== "number" || !Number.isInteger(input) || input < 0 || !Number.isSafeInteger(input)) return { kind: "INVALIDA", reason: "Use um número inteiro não negativo (ex.: 15)." };
  if (input > 3650) return { kind: "INVALIDA", reason: "Antecedência acima de 3650 dias (10 anos) não é aceita." };
  return { kind: "CONFIGURADA", days: input };
}

export interface ReferenceDateInput {
  /** Data de entrega contratual (marco do contrato/aditivo vigente). */
  contractual: string | null;
  /** Data de entrega planejada na suíte (cronograma). */
  planned: string | null;
  /** Qual a configuração autorizada escolheu como base da antecedência. */
  basis: "CONTRATUAL" | "PLANEJADA";
}
export interface ReferenceDate { date: string | null; basis: "CONTRATUAL" | "PLANEJADA" | "NENHUMA"; warning: string | null }

/**
 * Data de entrega de referência. Nunca substitui em silêncio a contratual pela planejada:
 * uma planejada POSTERIOR à contratual não pode postergar a obrigação — usa a contratual e avisa.
 * Planejada ANTERIOR (mais exigente) é aceita quando escolhida.
 */
export function resolveReferenceDate(input: ReferenceDateInput): ReferenceDate {
  const { contractual, planned, basis } = input;
  if (basis === "CONTRATUAL" || !planned) {
    if (contractual) return { date: contractual, basis: "CONTRATUAL", warning: basis === "PLANEJADA" && !planned ? "Data planejada indisponível: usada a data contratual." : null };
    if (planned) return { date: planned, basis: "PLANEJADA", warning: "Sem data contratual: usada a planejada (NÃO é a data do contrato)." };
    return { date: null, basis: "NENHUMA", warning: "Sem data de entrega de referência." };
  }
  if (contractual && parseDay(planned) > parseDay(contractual)) {
    return { date: contractual, basis: "CONTRATUAL", warning: `Data planejada (${planned}) posterior à contratual (${contractual}): mantida a contratual; a planejada não posterga a obrigação.` };
  }
  return { date: planned, basis: "PLANEJADA", warning: contractual ? null : "Sem data contratual: usada a planejada (NÃO é a data do contrato)." };
}

export interface OperationalDeadline { status: "CALCULADA" | "NAO_CONFIGURADA" | "SEM_DATA_REFERENCIA" | "INVALIDA"; deadline: string | null; detail: string }

/** DATA-LIMITE OPERACIONAL = referência − antecedência (dias corridos). Zero = a própria data de entrega. */
export function computeOperationalDeadline(referenceDate: string | null, leadDays: unknown): OperationalDeadline {
  const lead = parseLeadDays(leadDays);
  if (lead.kind === "INVALIDA") return { status: "INVALIDA", deadline: null, detail: lead.reason };
  if (lead.kind === "NAO_CONFIGURADA") return { status: "NAO_CONFIGURADA", deadline: null, detail: "Antecedência não configurada (não equivale a zero)." };
  if (!referenceDate) return { status: "SEM_DATA_REFERENCIA", deadline: null, detail: "Sem data de entrega de referência." };
  return { status: "CALCULADA", deadline: addDays(referenceDate, -lead.days), detail: `${referenceDate} − ${lead.days} dia(s) corrido(s)` };
}

export interface DeadlineChange { at: string; author: string; reason: string; contractRef: string | null; field: "ENTREGA_REFERENCIA" | "ANTECEDENCIA" | "ADITIVO" | "MARCO"; previous: string | null; next: string | null }
/** Registro imutável de recálculo (o chamador anexa; nada é apagado). Devolve null se nada mudou. */
export function recordDeadlineChange(c: DeadlineChange & { previousDeadline: string | null; nextDeadline: string | null }): (DeadlineChange & { previousDeadline: string | null; nextDeadline: string | null }) | null {
  if (c.previous === c.next && c.previousDeadline === c.nextDeadline) return null;
  if (!c.author.trim() || !c.reason.trim()) throw new Error("Alteração de prazo exige autor e motivo.");
  return { ...c };
}

export type ProcedureAlert = "NENHUM" | "ATENCAO" | "CRITICO_PREVENTIVO" | "OBRIGACAO_VENCIDA_SEM_COMPROVACAO" | "VIOLACAO_CONTRATUAL_COMPROVADA" | "INDETERMINADO";
export type Severity = "NORMAL" | "ATENCAO" | "ALTO_RISCO" | "CRITICO" | "INDETERMINADA";

/** AUD-R15-09: aplicabilidade. Uma alteração manual para NÃO APLICÁVEL só vale com fundamento + autorização + validação. */
export interface Applicability {
  /** EXIGIDO = o contrato exige; NAO_EXIGIDO = verificado e não exigido; EXTRACAO_INCOMPLETA = contrato ainda não totalmente lido. */
  basis: "EXIGIDO" | "NAO_EXIGIDO" | "EXTRACAO_INCOMPLETA";
  /** Tentativa manual de marcar NÃO APLICÁVEL */
  manualNotApplicable?: { justification: string; contractRef: string | null; authorizedBy: string | null; validatedAt: string | null } | null;
}
export function resolveApplicability(a: Applicability): { effective: "EXIGIDO" | "NAO_APLICAVEL" | "NAO_DETERMINADA"; reason: string } {
  const m = a.manualNotApplicable;
  if (a.basis === "NAO_EXIGIDO") return { effective: "NAO_APLICAVEL", reason: "Verificado: não exigido pelo contrato." };
  if (a.basis === "EXTRACAO_INCOMPLETA") return { effective: "NAO_DETERMINADA", reason: "Extração contratual incompleta: não equivale a não exigido." };
  if (m) {
    const ok = m.justification.trim() && m.contractRef && m.authorizedBy && m.validatedAt;
    if (!ok) return { effective: "EXIGIDO", reason: "Alteração manual para NÃO APLICÁVEL sem fundamento, referência contratual, autorização e validação: ignorada; obrigação exigida continua monitorada." };
    return { effective: "NAO_APLICAVEL", reason: `Não aplicável por ${m.authorizedBy} (validado em ${m.validatedAt}; ref. ${m.contractRef}).` };
  }
  return { effective: "EXIGIDO", reason: "Exigido pelo contrato." };
}

export interface ProcedureAlertInput {
  today: string;
  applicability: Applicability;
  operationalDeadline: string | null;
  /** Data específica expressa no contrato para ESTE procedimento (independe da antecedência). */
  contractualDeadline: string | null;
  status: "PENDENTE" | "EM_ANDAMENTO" | "CONCLUIDO";
  hasEvidence: boolean;
  /** Evidência SUFICIENTE de que a obrigação foi efetivamente descumprida (ex.: recusa formal, notificação, aceite negativo). Só ela autoriza VIOLACAO_CONTRATUAL_COMPROVADA. */
  violationEvidence?: boolean;
  warnDays?: number;
}
/**
 * AUD-R15-01: três classes distintas.
 *  - CRITICO_PREVENTIVO: data-limite OPERACIONAL vencida sem comprovação (ainda não é descumprimento);
 *  - OBRIGACAO_VENCIDA_SEM_COMPROVACAO: data CONTRATUAL vencida sem comprovação no ACC (criticidade elevada, mas sem prova de violação);
 *  - VIOLACAO_CONTRATUAL_COMPROVADA: exige evidência suficiente (violationEvidence).
 */
export function evaluateProcedureAlert(i: ProcedureAlertInput): { level: ProcedureAlert; severity: Severity; reason: string } {
  const ap = resolveApplicability(i.applicability);
  if (ap.effective === "NAO_APLICAVEL") return { level: "NENHUM", severity: "NORMAL", reason: ap.reason };
  if (ap.effective === "NAO_DETERMINADA") return { level: "INDETERMINADO", severity: "INDETERMINADA", reason: ap.reason };
  if (i.status === "CONCLUIDO" && i.hasEvidence) return { level: "NENHUM", severity: "NORMAL", reason: "Concluído com evidência." };
  const proven = i.status === "CONCLUIDO" && !i.hasEvidence ? "Concluído SEM evidência: não comprovado." : "Sem comprovação.";
  if (i.violationEvidence) return { level: "VIOLACAO_CONTRATUAL_COMPROVADA", severity: "CRITICO", reason: `${proven} Evidência de descumprimento registrada.` };
  if (i.contractualDeadline && daysBetween(i.contractualDeadline, i.today) > 0) return { level: "OBRIGACAO_VENCIDA_SEM_COMPROVACAO", severity: "CRITICO", reason: `${proven} Data contratual (${i.contractualDeadline}) vencida; violação NÃO comprovada (ausência de evidência no ACC).` };
  if (!i.operationalDeadline && !i.contractualDeadline) return { level: "INDETERMINADO", severity: "INDETERMINADA", reason: "Sem data-limite configurada nem data contratual: não há como avaliar prazo." };
  if (i.operationalDeadline) {
    const left = daysBetween(i.today, i.operationalDeadline);
    if (left < 0) return { level: "CRITICO_PREVENTIVO", severity: "CRITICO", reason: `${proven} Data-limite operacional (${i.operationalDeadline}) vencida; NÃO é violação contratual.` };
    if (left <= (i.warnDays ?? 7)) return { level: "ATENCAO", severity: "ATENCAO", reason: `Data-limite operacional em ${left} dia(s).` };
  }
  return { level: "NENHUM", severity: "NORMAL", reason: "Dentro do prazo." };
}
