// R15/R16 — SEGUROS CONTRATUAIS: só os seguros/garantias EXIGIDOS pelo contrato (sem checklist genérico). Regras puras e determinísticas.
//  - vigência exigida inicia na data do contrato, salvo disposição expressa; término respeita duração contratual e obrigações pós-entrega;
//  - NORMAL só quando TODOS os parâmetros efetivamente exigidos foram comprovados E validados (apólice anexada ≠ validada) e a validação está atual;
//  - dado essencial faltante => INDETERMINADA (ou crítico se a apresentação venceu); lacuna de cobertura comprovada => CRÍTICA (histórica/atual/futura);
//  - ausência de comprovação ≠ irregularidade comprovada.
import { addDays, daysBetween, parseDay } from "../delivery/delivery-items";

const fmt = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** AUD-R15-10: soma de meses sem overflow. Dia inexistente no mês-alvo (ex.: 31/01 + 1 mês) é AMBÍGUO: exige convenção expressa. */
export type MonthConvention = "ULTIMO_DIA_DO_MES" | "PRIMEIRO_DIA_DO_MES_SEGUINTE";
export function addMonthsStrict(day: string, months: number, convention?: MonthConvention | null): { date: string | null; ambiguous: boolean } {
  const d = new Date(parseDay(day)); const y = d.getUTCFullYear(), m = d.getUTCMonth(), dd = d.getUTCDate();
  const total = m + months; const ty = y + Math.floor(total / 12), tm = ((total % 12) + 12) % 12;
  const last = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  if (dd <= last) return { date: fmt(Date.UTC(ty, tm, dd)), ambiguous: false };
  if (!convention) return { date: null, ambiguous: true };
  return { date: convention === "ULTIMO_DIA_DO_MES" ? fmt(Date.UTC(ty, tm, last)) : fmt(Date.UTC(ty, tm, last) + 86400000), ambiguous: true };
}

export interface RequiredPolicyTerm { start: string | null; startBasis: "DATA_DO_CONTRATO" | "EXPRESSA_NO_CONTRATO" | "INDETERMINADA"; end: string | null; endBasis: "DURACAO_CONTRATUAL" | "POS_ENTREGA" | "EXPRESSA_NO_CONTRATO" | "INDETERMINADA" | "CONVENCAO_DE_MESES_AMBIGUA" }

export function requiredPolicyTerm(i: { contractDate: string | null; explicitStart?: string | null; explicitEnd?: string | null; contractEnd?: string | null; postDeliveryMonths?: number | null; deliveryDate?: string | null; monthConvention?: MonthConvention | null }): RequiredPolicyTerm {
  const start = i.explicitStart ? { v: i.explicitStart, b: "EXPRESSA_NO_CONTRATO" as const } : i.contractDate ? { v: i.contractDate, b: "DATA_DO_CONTRATO" as const } : { v: null, b: "INDETERMINADA" as const };
  let end: string | null = null; let endBasis: RequiredPolicyTerm["endBasis"] = "INDETERMINADA";
  if (i.explicitEnd) { end = i.explicitEnd; endBasis = "EXPRESSA_NO_CONTRATO"; }
  else if (i.postDeliveryMonths && i.postDeliveryMonths > 0 && i.deliveryDate) {
    const r = addMonthsStrict(i.deliveryDate, i.postDeliveryMonths, i.monthConvention);
    if (r.date) { end = r.date; endBasis = "POS_ENTREGA"; } else endBasis = "CONVENCAO_DE_MESES_AMBIGUA";
  } else if (i.contractEnd) { end = i.contractEnd; endBasis = "DURACAO_CONTRATUAL"; }
  return { start: start.v, startBasis: start.b, end, endBasis };
}

export type InsuranceLevel = "NAO_APLICAVEL" | "NORMAL" | "ATENCAO" | "CRITICO" | "INDETERMINADA";
export type InsuranceFinding = "NENHUM" | "AUSENCIA_DE_COMPROVACAO" | "IRREGULARIDADE_COMPROVADA" | "LACUNA_DE_COBERTURA" | "VENCIMENTO_PROXIMO" | "APRESENTACAO_A_VENCER" | "DADOS_ESSENCIAIS_INSUFICIENTES" | "VALIDACAO_DESATUALIZADA";
export type GapTemporal = "HISTORICA" | "ATUAL" | "FUTURA";

/** Quais parâmetros o CONTRATO efetivamente exige para esta apólice (só estes são avaliados). */
export interface RequiredParams { term: boolean; amount: boolean; coverages: string[]; beneficiary: string | null; endorsements: string[] }
export interface PolicyEvidence {
  status: "VIGENTE" | "VENCIDA" | "CANCELADA" | "OUTRA";
  /** períodos de cobertura efetiva comprovados (apólice + renovações) */
  periods: { start: string; end: string }[];
  insured: number | null;
  coverages: string[] | null;
  beneficiary: string | null;
  endorsements: string[] | null;
  evidenceAttached: boolean;
  /** apólice ANEXADA ≠ VALIDADA: validação humana/documental registrada */
  validatedAt: string | null;
  validatedBy: string | null;
}
export interface InsuranceInput {
  today: string;
  required: boolean;
  extractionComplete: boolean;
  presentationDue: string | null;
  requiredParams: RequiredParams;
  requiredAmount: number | null;
  policy: PolicyEvidence | null;
  requiredTerm: RequiredPolicyTerm;
  warnDays?: number;
  /** validade máxima da validação (dias) antes de exigir nova conferência */
  validationMaxAgeDays?: number;
}
export interface CoverageGap { start: string; end: string; days: number; temporal: GapTemporal }

/** Lacunas dentro do período exigido (de requiredTerm.start até o menor entre hoje/término) + risco futuro. */
export function coverageGaps(today: string, term: RequiredPolicyTerm, periods: { start: string; end: string }[]): CoverageGap[] {
  if (!term.start) return [];
  const t = parseDay(today);
  const reqEnd = term.end ? Math.min(parseDay(term.end), t) : t;
  const sorted = [...periods].filter((p) => p.start <= p.end).sort((a, b) => a.start.localeCompare(b.start));
  const gaps: CoverageGap[] = [];
  let cursor = parseDay(term.start);
  for (const p of sorted) {
    const ps = parseDay(p.start), pe = parseDay(p.end);
    if (ps > cursor && cursor <= reqEnd) gaps.push(mk(cursor, Math.min(ps - 86400000, reqEnd)));
    cursor = Math.max(cursor, pe + 86400000);
  }
  if (cursor <= reqEnd) gaps.push(mk(cursor, reqEnd));
  return gaps.filter((g) => g.days > 0);
  function mk(a: number, b: number): CoverageGap { return { start: fmt(a), end: fmt(b), days: Math.round((b - a) / 86400000) + 1, temporal: b >= t ? "ATUAL" : "HISTORICA" }; }
}

export function evaluateInsurance(i: InsuranceInput): { level: InsuranceLevel; finding: InsuranceFinding; reason: string; gaps: CoverageGap[]; futureRisk: boolean } {
  const none = { gaps: [] as CoverageGap[], futureRisk: false };
  if (!i.required) return i.extractionComplete ? { level: "NAO_APLICAVEL", finding: "NENHUM", reason: "Não exigido pelo contrato.", ...none } : { level: "INDETERMINADA", finding: "DADOS_ESSENCIAIS_INSUFICIENTES", reason: "Extração contratual incompleta: aplicabilidade não determinada.", ...none };
  const warn = i.warnDays ?? 30; const p = i.policy; const rp = i.requiredParams; const rs = i.requiredTerm;
  const overdue = !!i.presentationDue && daysBetween(i.presentationDue, i.today) > 0;
  if (!p || !p.evidenceAttached) {
    if (overdue) return { level: "CRITICO", finding: "AUSENCIA_DE_COMPROVACAO", reason: `Seguro obrigatório sem comprovação com a apresentação vencida (${i.presentationDue}). Não afirma inexistência da apólice: apenas que não está comprovada no ACC.`, ...none };
    if (i.presentationDue && daysBetween(i.today, i.presentationDue) <= warn) return { level: "ATENCAO", finding: "APRESENTACAO_A_VENCER", reason: `Apresentação em ${daysBetween(i.today, i.presentationDue)} dia(s).`, ...none };
    return { level: "INDETERMINADA", finding: "AUSENCIA_DE_COMPROVACAO", reason: "Sem apólice comprovada e sem data de apresentação definida.", ...none };
  }
  // Irregularidades COMPROVADAS
  if (p.status === "VENCIDA" || p.status === "CANCELADA") return { level: "CRITICO", finding: "IRREGULARIDADE_COMPROVADA", reason: `Apólice ${p.status.toLowerCase()}.`, ...none };
  if (rp.amount && p.insured !== null && i.requiredAmount !== null && p.insured < i.requiredAmount) return { level: "CRITICO", finding: "IRREGULARIDADE_COMPROVADA", reason: `Valor segurado (${p.insured}) inferior ao exigido (${i.requiredAmount}).`, ...none };
  if (rp.coverages.length && p.coverages) { const miss = rp.coverages.filter((c) => !p.coverages!.includes(c)); if (miss.length) return { level: "CRITICO", finding: "IRREGULARIDADE_COMPROVADA", reason: `Cobertura(s) obrigatória(s) ausente(s): ${miss.join(", ")}.`, ...none }; }
  if (rp.beneficiary && p.beneficiary && p.beneficiary !== rp.beneficiary) return { level: "CRITICO", finding: "IRREGULARIDADE_COMPROVADA", reason: `Beneficiário (${p.beneficiary}) diferente do exigido (${rp.beneficiary}).`, ...none };
  if (rp.endorsements.length && p.endorsements) { const miss = rp.endorsements.filter((e) => !p.endorsements!.includes(e)); if (miss.length) return { level: "CRITICO", finding: "IRREGULARIDADE_COMPROVADA", reason: `Endosso(s) exigido(s) ausente(s): ${miss.join(", ")}.`, ...none }; }
  // Vigência: lacuna comprovada (AUD-R15-03)
  let gaps: CoverageGap[] = [];
  if (rp.term) {
    if (!rs.start || !p.periods.length) return { level: "INDETERMINADA", finding: "DADOS_ESSENCIAIS_INSUFICIENTES", reason: "Vigência exigida ou efetiva não informada.", ...none };
    gaps = coverageGaps(i.today, rs, p.periods);
    if (gaps.length) { const g = gaps[0]; return { level: "CRITICO", finding: "LACUNA_DE_COBERTURA", reason: `Cobertura obrigatória inexistente em ${g.start}..${g.end} (${g.temporal.toLowerCase()}${gaps.length > 1 ? `; +${gaps.length - 1} lacuna(s)` : ""}).`, gaps, futureRisk: false }; }
  }
  // Dados essenciais ausentes (parâmetros exigidos sem informação) => nunca NORMAL
  const missing: string[] = [];
  if (rp.amount && (p.insured === null || i.requiredAmount === null)) missing.push("valor");
  if (rp.coverages.length && !p.coverages) missing.push("coberturas");
  if (rp.beneficiary && !p.beneficiary) missing.push("beneficiário");
  if (rp.endorsements.length && !p.endorsements) missing.push("endossos");
  if (rp.term && rs.endBasis === "CONVENCAO_DE_MESES_AMBIGUA") missing.push("término exigido (convenção de meses ambígua)");
  if (missing.length) return overdue ? { level: "CRITICO", finding: "AUSENCIA_DE_COMPROVACAO", reason: `Apresentação vencida e dados essenciais sem comprovação: ${missing.join(", ")}.`, ...none } : { level: "INDETERMINADA", finding: "DADOS_ESSENCIAIS_INSUFICIENTES", reason: `Dados essenciais ausentes: ${missing.join(", ")}.`, ...none };
  // Vigência: risco futuro
  let futureRisk = false;
  if (rp.term && rs.end && p.periods.length) {
    const lastEnd = p.periods.map((x) => x.end).sort().at(-1)!;
    if (parseDay(lastEnd) < parseDay(rs.end)) {
      futureRisk = true; const left = daysBetween(i.today, lastEnd);
      if (left <= warn) return { level: "ATENCAO", finding: "VENCIMENTO_PROXIMO", reason: `Apólice vence em ${left} dia(s), antes do término exigido (${rs.end}): renovar/endossar.`, gaps, futureRisk };
    }
  }
  // Apólice anexada ≠ validada; validação precisa estar atual
  if (!p.validatedAt || !p.validatedBy) return { level: "INDETERMINADA", finding: "DADOS_ESSENCIAIS_INSUFICIENTES", reason: "Apólice anexada, mas ainda NÃO validada (conferência humana/documental pendente).", gaps, futureRisk };
  if (daysBetween(p.validatedAt, i.today) > (i.validationMaxAgeDays ?? 90)) return { level: "INDETERMINADA", finding: "VALIDACAO_DESATUALIZADA", reason: `Última validação em ${p.validatedAt}: revalidar.`, gaps, futureRisk };
  return { level: "NORMAL", finding: "NENHUM", reason: "Todos os parâmetros exigidos comprovados e validados dentro da vigência de validação.", gaps, futureRisk };
}
export { addDays };
