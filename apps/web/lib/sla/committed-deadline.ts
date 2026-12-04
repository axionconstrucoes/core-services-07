// REV.07.2 — Prazo comprometido (PROPOSTA de homologação; não ativada em produção). Puro, sem I/O, `now` injetado.
// O responsável que responde EM ANDAMENTO informa o prazo para resolver. CRÍTICO/ALTO exigem data e hora; MÉDIO/BAIXO exigem data.
// O prazo validado é gravado em `completeDueAt` da ação: o motor existente (computeEscalation) já o acompanha (NOT_COMPLETED) e
// aplica os mesmos intervalos da matriz a partir do vencimento. Prorrogações exigem justificativa e têm limite (sem prorrogar
// indefinidamente para evitar o escalonamento).

import { addTimeUnits, AXION_DEFAULT_BUSINESS_HOURS_CONFIG, type SlaBusinessHoursConfig } from "./time-units";

export type CommittedRiskLevel = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";

export const COMMITTED_DEADLINE_REQUIRES_TIME: Record<CommittedRiskLevel, boolean> = { CRITICAL: true, HIGH: true, MEDIUM: false, LOW: false };

/** PROPOSTA (a ratificar): prorrogações permitidas sem aprovação da Diretoria. */
export const PROPOSED_MAX_EXTENSIONS: Record<CommittedRiskLevel, number> = { CRITICAL: 1, HIGH: 1, MEDIUM: 2, LOW: 2 };
export const MIN_JUSTIFICATION_LENGTH = 15;

// America/Sao_Paulo sem horário de verão desde 2019 (UTC-3 fixo). Para outro fuso, usar `businessHoursConfig`.
const BRT_OFFSET = "-03:00";

export type CommittedDeadlineInput = { dateTime?: string | null; date?: string | null };
export type CommittedDeadlineResult = { ok: true; dueAt: string; note?: string } | { ok: false; error: string };

function isBusinessDay(d: Date): boolean {
  const day = new Date(d.getTime() - 3 * 3600_000).getUTCDay();
  return day !== 0 && day !== 6;
}

/**
 * Valida o prazo informado. Somente data (MÉDIO/BAIXO): horário de referência = FIM do expediente do dia informado
 * (proposta; se o dia não for útil, avança ao próximo dia útil). Sempre posterior a `now`.
 */
export function validateCommittedDeadline(
  riskLevel: CommittedRiskLevel,
  input: CommittedDeadlineInput,
  now: string,
  config: SlaBusinessHoursConfig = AXION_DEFAULT_BUSINESS_HOURS_CONFIG
): CommittedDeadlineResult {
  const nowMs = new Date(now).getTime();
  if (COMMITTED_DEADLINE_REQUIRES_TIME[riskLevel]) {
    if (!input.dateTime) return { ok: false, error: "CRÍTICO e ALTO exigem data e hora do prazo comprometido." };
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(input.dateTime)) return { ok: false, error: "Data e hora em formato inválido." };
    const t = new Date(/[zZ]|[+-]\d{2}:\d{2}$/.test(input.dateTime) ? input.dateTime : `${input.dateTime}${BRT_OFFSET}`);
    if (Number.isNaN(t.getTime())) return { ok: false, error: "Data e hora inválidas." };
    if (t.getTime() <= nowMs) return { ok: false, error: "O prazo comprometido deve ser futuro." };
    return { ok: true, dueAt: t.toISOString() };
  }
  if (!input.date) return { ok: false, error: "MÉDIO e BAIXO exigem a data do prazo comprometido." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) return { ok: false, error: "Data em formato inválido." };
  const endHour = String(config.businessDayEndHour ?? 18).padStart(2, "0");
  let due = new Date(`${input.date}T${endHour}:00:00${BRT_OFFSET}`);
  if (Number.isNaN(due.getTime())) return { ok: false, error: "Data inválida." };
  let note: string | undefined;
  while (!isBusinessDay(due)) {
    due = new Date(due.getTime() + 24 * 3600_000);
    note = "Data não útil: prazo movido para o fim do expediente do próximo dia útil.";
  }
  if (due.getTime() <= nowMs) return { ok: false, error: "O prazo comprometido deve ser futuro." };
  return { ok: true, dueAt: due.toISOString(), note };
}

export interface ExtensionRequest {
  riskLevel: CommittedRiskLevel;
  previousDueAt: string;
  newDue: CommittedDeadlineInput;
  justification: string | null | undefined;
  extensionsSoFar: number;
  directorApproved?: boolean;
  now: string;
}
export type ExtensionResult = { ok: true; newDueAt: string; extensionNumber: number; audit: { previousDueAt: string; newDueAt: string; justification: string } } | { ok: false; error: string };

export function evaluateExtension(req: ExtensionRequest, config?: SlaBusinessHoursConfig): ExtensionResult {
  const justification = (req.justification ?? "").trim();
  if (justification.length < MIN_JUSTIFICATION_LENGTH) return { ok: false, error: "Prorrogação exige justificativa (mínimo de 15 caracteres)." };
  // Vencido sem prorrogação prévia: não é possível "prorrogar retroativamente" para evitar escalonamento já devido.
  if (new Date(req.previousDueAt).getTime() <= new Date(req.now).getTime()) return { ok: false, error: "Prazo já vencido: prorrogação retroativa não evita o escalonamento." };
  if (req.extensionsSoFar >= PROPOSED_MAX_EXTENSIONS[req.riskLevel] && !req.directorApproved) {
    return { ok: false, error: "Limite de prorrogações atingido: exige aprovação da Diretoria." };
  }
  const v = validateCommittedDeadline(req.riskLevel, req.newDue, req.now, config);
  if (!v.ok) return v;
  if (new Date(v.dueAt).getTime() <= new Date(req.previousDueAt).getTime()) return { ok: false, error: "O novo prazo deve ser posterior ao prazo anterior." };
  return { ok: true, newDueAt: v.dueAt, extensionNumber: req.extensionsSoFar + 1, audit: { previousDueAt: req.previousDueAt, newDueAt: v.dueAt, justification } };
}

/** Atraso introduzido pela periodicidade do job: primeiro ciclo elegível após o vencimento formal. */
export function firstEligibleJobRun(formalDueAt: string, jobPeriodMinutes: number, jobPhaseMinute = 0): string {
  const due = new Date(formalDueAt).getTime();
  const period = jobPeriodMinutes * 60_000;
  const phase = jobPhaseMinute * 60_000;
  const k = Math.floor((due - phase) / period) + 1;
  return new Date(phase + k * period).toISOString();
}

export { addTimeUnits };
