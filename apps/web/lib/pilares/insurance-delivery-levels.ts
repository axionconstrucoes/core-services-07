// R25 — nível (criticidade) dos pilares SEGUROS e PROCEDIMENTOS_ENTREGA para o CONCEITO BASE. Funções PURAS (sem I/O).
// Regras: criticidade ≠ cobertura; dado insuficiente nunca vira NORMAL; só entram procedimentos com aplicabilidade CONFIRMADA por pessoa
// (não se presume que todos os 14 itens padrão sejam exigidos pela WEG); sem antecedência configurada o item é INDETERMINADO (vazio ≠ zero).
import { evaluateProcedureAlert, type Severity } from "../delivery/delivery-offset";
import type { DeliveryItem } from "../delivery/delivery-items";
import type { PillarLevel } from "./official";
import type { ConceitoCriticality } from "@/components/conceito-base/conceito-base-model";

const RANK: Record<PillarLevel, number> = { CRITICO: 4, ALTO_RISCO: 3, ATENCAO: 2, INDETERMINADO: 1, NORMAL: 0 };
/** Pior nível conhecido; um nível elevado prevalece sobre INDETERMINADO e este sobre NORMAL. */
export function worstLevel(levels: PillarLevel[]): PillarLevel {
  if (levels.length === 0) return "INDETERMINADO";
  return levels.reduce((a, b) => (RANK[b] > RANK[a] ? b : a));
}

const SEV_TO_LEVEL: Record<Severity, PillarLevel> = { NORMAL: "NORMAL", ATENCAO: "ATENCAO", ALTO_RISCO: "ALTO_RISCO", CRITICO: "CRITICO", INDETERMINADA: "INDETERMINADO" };

export interface DeliveryPillarAssessment {
  level: PillarLevel;
  /** Itens que o contrato exige (confirmados) e foram avaliados. */
  confirmed: number;
  /** Itens ainda "a confirmar" (aplicabilidade não confirmada): fora do cálculo. */
  toConfirm: number;
  /** Itens confirmados sem antecedência configurada. */
  withoutLeadDays: number;
  note: string;
}

export function assessDeliveryPillar(items: DeliveryItem[], today: string): DeliveryPillarAssessment {
  const applicable = items.filter((i) => i.status !== "NAO_APLICAVEL");
  const confirmed = applicable.filter((i) => i.applicabilityConfirmed);
  const toConfirm = applicable.length - confirmed.length;
  if (confirmed.length === 0) {
    return { level: "INDETERMINADO", confirmed: 0, toConfirm, withoutLeadDays: 0, note: toConfirm > 0 ? `${toConfirm} procedimento(s) a confirmar; nenhum confirmado como exigido pelo contrato. O ACC não presume exigência.` : "Nenhum procedimento de entrega cadastrado/confirmado para o projeto." };
  }
  let withoutLeadDays = 0;
  const levels: PillarLevel[] = confirmed.map((i) => {
    if (i.leadDays === null || i.leadDays === undefined) { withoutLeadDays += 1; return "INDETERMINADO"; }
    const r = evaluateProcedureAlert({
      today, applicability: { basis: "EXIGIDO" }, operationalDeadline: i.deadline, contractualDeadline: null,
      status: i.status === "NAO_APLICAVEL" ? "PENDENTE" : i.status, hasEvidence: !!i.evidence?.trim(),
    });
    return SEV_TO_LEVEL[r.severity];
  });
  const level = worstLevel(levels);
  const parts = [`${confirmed.length} exigido(s) avaliado(s)`];
  if (withoutLeadDays) parts.push(`${withoutLeadDays} sem antecedência configurada`);
  if (toConfirm) parts.push(`${toConfirm} a confirmar (fora do cálculo)`);
  return { level, confirmed: confirmed.length, toConfirm, withoutLeadDays, note: parts.join("; ") + "." };
}

export function levelToConceito(l: PillarLevel): ConceitoCriticality {
  switch (l) { case "NORMAL": return "NORMAL"; case "ATENCAO": return "ATENCAO"; case "ALTO_RISCO": return "ALTO_RISCO"; case "CRITICO": return "CRITICO"; default: return "DADOS_INSUFICIENTES"; }
}
/** Severidade do painel legado (LOW/MEDIUM/HIGH/CRITICAL/SEM_DADOS) -> nível. Ausente/SEM_DADOS => INDETERMINADO. */
export function legacySeverityToLevel(sev: string | null | undefined): PillarLevel {
  switch (sev) { case "LOW": return "NORMAL"; case "MEDIUM": return "ATENCAO"; case "HIGH": return "ALTO_RISCO"; case "CRITICAL": return "CRITICO"; default: return "INDETERMINADO"; }
}
