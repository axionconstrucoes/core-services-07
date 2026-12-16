// R24 / A25 — integra `insurance-obligation-rules` ao app: converte as apólices REAIS do projeto (PolicyRow) e as exigências extraídas do CONTRATO
// em avaliação por seguro, nível por pilar SEGUROS e alertas SIMULADOS (nada é enviado). Puro, sem I/O. Sem sistema paralelo: usa a mesma
// criticidade (NORMAL/ATENÇÃO/CRÍTICO/INDETERMINADA) e o mesmo contrato de alerta preventivo do restante do ACC.
import { evaluateInsurance, requiredPolicyTerm, type InsuranceInput, type InsuranceLevel, type PolicyEvidence, type RequiredParams, type RequiredPolicyTerm } from "../insurance/insurance-obligation-rules";
import type { PillarLevel } from "../pilares/official";
import type { PolicyRow } from "./types";
import { addDays, daysBetween, parseDay } from "../delivery/delivery-items";

/** Exigência de seguro EXTRAÍDA do contrato/aditivo (fundamento contratual obrigatório: sem `clauseRef` não existe exigência). */
export interface InsuranceRequirement {
  id: string;
  modality: PolicyRow["modality"];
  clauseRef: string;
  sourceRef: string;
  requiredAmount: number | null;
  requiredParams: RequiredParams;
  presentationDue: string | null;
  contractDate: string | null;
  explicitStart?: string | null;
  explicitEnd?: string | null;
  contractEnd?: string | null;
  postDeliveryMonths?: number | null;
  deliveryDate?: string | null;
  /** Responsável efetivo pela exigência (se cadastrado). Ausente ⇒ o ACC não inventa responsável. */
  responsible?: string | null;
}
/** `isCurrent=false`: a apólice mudou DEPOIS da validação (hash do conteúdo aprovado ≠ conteúdo atual) — a validação não vale mais. */
export interface PolicyValidation { validatedAt: string; validatedBy: string; isCurrent?: boolean }
/** Parâmetros da apólice vindos do cadastro real (partes/cláusulas/endossos). `null` = NÃO informado (nunca vira lista vazia nem 'ok'). */
export interface PolicyParams { coverages: string[] | null; beneficiary: string | null; endorsements: string[] | null }
export type DocumentState = "NAO_RECEBIDO" | "RECEBIDO" | "AGUARDANDO_REVISAO" | "VALIDADO" | "INCOMPATIBILIDADE_COMPROVADA" | "VENCIDO" | "CANCELADO" | "SUBSTITUIDO";
/** Conformidade NO PRESENTE (hoje): separada do risco futuro. COMPROVADA só com evidência validada e sem lacuna hoje; DESCUMPRIDA só com irregularidade/lacuna comprovada. */
export type PresentCompliance = "COMPROVADA" | "NAO_COMPROVADA" | "DESCUMPRIDA" | "NAO_APLICAVEL";
/** Risco FUTURO (R25 REV.05/A53): cobertura efetiva termina antes do término exigido. NÃO é descumprimento hoje; é prevenção com data, fonte, ação e reavaliação. */
export interface FutureRiskInfo {
  kind: "LACUNA_FUTURA"; requirementId: string; modality: string;
  coverageEndsOn: string; requiredEndsOn: string; daysUntilCoverageEnds: number; gapDays: number;
  attentionWindowDays: number; windowOpen: boolean; windowOpensOn: string;
  source: string; responsible: string | null; preventiveAction: string; reassessOn: string; escalateOn: string; escalation: string;
}
export interface InsuranceAssessmentItem { requirementId: string; modality: string; clauseRef: string; level: InsuranceLevel; finding: string; reason: string; policyId: string | null; term: RequiredPolicyTerm; documentState: DocumentState; pillarContribution: PillarLevel; presentCompliance: PresentCompliance; futureRisk: FutureRiskInfo | null }
export interface SimulatedInsuranceAlert { requirementId: string; modality: string; severity: "CRITICO" | "ALTO" | "MEDIO" | "INFORMATIVO"; title: string; reason: string; clauseRef: string; simulated: true }
export interface ProjectInsuranceAssessment { pillarLevel: PillarLevel; contractExtracted: boolean; items: InsuranceAssessmentItem[]; alerts: SimulatedInsuranceAlert[]; note: string; futureRisks: FutureRiskInfo[] }

const statusOf = (s: PolicyRow["status"]): PolicyEvidence["status"] => (s === "VIGENTE" || s === "VENCIDA" || s === "CANCELADA" ? s : "OUTRA");
const num = (v: number | string | null): number | null => { if (v === null || v === "") return null; const n = Number(v); return Number.isFinite(n) ? n : null; };

/** Apólice do projeto -> evidência. Validação humana NUNCA é presumida: sem registro explícito, `validatedAt` = null (=> INDETERMINADA, nunca NORMAL). */
export function toPolicyEvidence(p: PolicyRow, periods: { start: string; end: string }[], validation: PolicyValidation | null, params?: PolicyParams | null): PolicyEvidence {
  const live = validation && validation.isCurrent !== false ? validation : null; // validação invalidada por alteração material NÃO vale
  const own = p.coverage_start && p.coverage_end ? [{ start: p.coverage_start, end: p.coverage_end }] : [];
  return {
    status: statusOf(p.status), periods: [...own, ...periods], insured: num(p.max_amount), coverages: params?.coverages ?? null, beneficiary: params?.beneficiary ?? null, endorsements: params?.endorsements ?? null,
    evidenceAttached: !!p.source_document_id || !!(p.source_ref && p.source_ref.trim()), validatedAt: live?.validatedAt ?? null, validatedBy: live?.validatedBy ?? null,
  };
}

/** Melhor apólice candidata de uma modalidade: a VIGENTE de maior término; senão a de maior término; RASCUNHO/SUBSTITUIDA só se não houver outra. */
export function pickPolicy(policies: PolicyRow[], modality: string): PolicyRow | null {
  const same = policies.filter((p) => p.modality === modality);
  const rank = (p: PolicyRow) => (p.status === "VIGENTE" ? 3 : p.status === "VENCIDA" || p.status === "CANCELADA" ? 2 : 1);
  return [...same].sort((a, b) => rank(b) - rank(a) || (b.coverage_end ?? "").localeCompare(a.coverage_end ?? ""))[0] ?? null;
}

const SEV: Record<string, SimulatedInsuranceAlert["severity"] | undefined> = { CRITICO: "CRITICO", ATENCAO: "MEDIO", INDETERMINADA: "INFORMATIVO" };

const norm = (v: string) => v.trim().toUpperCase();
/** Normaliza parâmetros exigidos/informados para comparação (a cadeia do contrato e a do cadastro nem sempre vêm com a mesma caixa). */
export function normalizeRequiredParams(rp: RequiredParams): RequiredParams { return { ...rp, coverages: rp.coverages.map(norm), beneficiary: rp.beneficiary ? norm(rp.beneficiary) : null, endorsements: rp.endorsements.map(norm) }; }
function normalizeParams(p: PolicyParams | null | undefined): PolicyParams | null { return p ? { coverages: p.coverages ? p.coverages.map(norm) : null, beneficiary: p.beneficiary ? norm(p.beneficiary) : null, endorsements: p.endorsements ? p.endorsements.map(norm) : null } : null; }

/** Deriva os parâmetros REAIS da apólice a partir do cadastro (cláusulas de cobertura, partes beneficiárias ativas, endossos com cobertura efetiva). Sem registro => `null` (não informado). */
export function derivePolicyParams(policyId: string, src: { parties?: Array<{ policy_id: string; party_role: string; party_name: string | null; active: boolean }>; clauses?: Array<{ policy_id: string; kind: string; title: string }>; endorsements?: Array<{ policy_id: string; requested_text: string; coverage_effective: boolean }> }): PolicyParams {
  const cov = (src.clauses ?? []).filter((c) => c.policy_id === policyId && c.kind === "COBERTURA").map((c) => norm(c.title));
  const ben = (src.parties ?? []).filter((x) => x.policy_id === policyId && x.party_role === "BENEFICIARIO" && x.active && x.party_name).map((x) => norm(x.party_name as string));
  const end = (src.endorsements ?? []).filter((e) => e.policy_id === policyId && e.coverage_effective).map((e) => norm(e.requested_text));
  return { coverages: cov.length ? cov : null, beneficiary: ben.length ? ben[0] : null, endorsements: end.length ? end : null };
}

export type SecondaryClass = "ADEQUADA" | "INCERTA" | "INADEQUADA";
/** A15/A11 (AUD-R25-11/15): cada apólice usada para comprovar cobertura precisa satisfazer INDIVIDUALMENTE o que o contrato exige. ADEQUADA = validação vigente e todos os parâmetros exigidos
 *  comprovados; INADEQUADA = incompatibilidade COMPROVADA (valor/cobertura/beneficiário/endosso); INCERTA = falta validação ou dado (não prova nem desprova). */
export function classifySecondary(p: PolicyRow, r: Pick<InsuranceRequirement, "requiredAmount" | "requiredParams">, validation: PolicyValidation | null, params: PolicyParams | null | undefined): SecondaryClass {
  const rp = normalizeRequiredParams(r.requiredParams); const pp = normalizeParams(params); const insured = num(p.max_amount);
  if (rp.amount && r.requiredAmount !== null && insured !== null && insured < r.requiredAmount) return "INADEQUADA";
  if (rp.coverages.length && pp?.coverages && rp.coverages.some((c) => !pp.coverages!.includes(c))) return "INADEQUADA";
  if (rp.beneficiary && pp?.beneficiary && pp.beneficiary !== rp.beneficiary) return "INADEQUADA";
  if (rp.endorsements.length && pp?.endorsements && rp.endorsements.some((e) => !pp.endorsements!.includes(e))) return "INADEQUADA";
  const known = (!rp.amount || (insured !== null && r.requiredAmount !== null)) && (!rp.coverages.length || !!pp?.coverages) && (!rp.beneficiary || !!pp?.beneficiary) && (!rp.endorsements.length || !!pp?.endorsements);
  const valid = !!validation && validation.isCurrent !== false;
  return known && valid ? "ADEQUADA" : "INCERTA";
}

/** AUD-R24/R25: períodos de OUTRAS apólices da mesma modalidade (renovações/substituições), separados por adequação individual. Rascunho e cancelada nunca cobrem;
 *  é preciso evidência anexada. A apólice principal fica de fora (já conta o próprio período). Nada é somado: só se preenche lacuna TEMPORAL com apólice adequada. */
export function secondaryCoveragePeriods(policies: PolicyRow[], primary: PolicyRow | null, r: Pick<InsuranceRequirement, "modality" | "requiredAmount" | "requiredParams">, validations: Record<string, PolicyValidation> | undefined, params: Record<string, PolicyParams> | undefined): Record<SecondaryClass, { start: string; end: string }[]> {
  const out: Record<SecondaryClass, { start: string; end: string }[]> = { ADEQUADA: [], INCERTA: [], INADEQUADA: [] };
  for (const p of policies) {
    if (p.modality !== r.modality || p.id === primary?.id || p.status === "RASCUNHO" || p.status === "CANCELADA" || !(p.source_document_id || (p.source_ref && p.source_ref.trim())) || !p.coverage_start || !p.coverage_end) continue;
    out[classifySecondary(p, r, validations?.[p.id] ?? null, params?.[p.id])].push({ start: p.coverage_start, end: p.coverage_end });
  }
  return out;
}
/** Compatibilidade: períodos de apólices secundárias ADEQUADAS (comportamento anterior era incluir todas — o que deixava apólice inadequada fechar lacuna). */
export function otherCoveragePeriods(policies: PolicyRow[], primary: PolicyRow | null, modality: string): { start: string; end: string }[] {
  return secondaryCoveragePeriods(policies, primary, { modality: modality as PolicyRow["modality"], requiredAmount: null, requiredParams: { term: true, amount: false, coverages: [], beneficiary: null, endorsements: [] } }, undefined, undefined).INCERTA;
}


function presentComplianceOf(ev: { level: InsuranceLevel; finding: string }): PresentCompliance {
  if (ev.level === "NAO_APLICAVEL") return "NAO_APLICAVEL";
  if (ev.level === "CRITICO" && ev.finding !== "AUSENCIA_DE_COMPROVACAO") return "DESCUMPRIDA";
  if (ev.level === "NORMAL" || (ev.level === "ATENCAO" && ev.finding === "VENCIMENTO_PROXIMO")) return "COMPROVADA";
  return "NAO_COMPROVADA"; // INDETERMINADA, apresentação a vencer, ausência de comprovação (inclusive vencida): não prova violação nem conformidade
}

/** Deriva o risco futuro: só existe com evidência anexada, exigência de vigência e término efetivo ANTERIOR ao exigido, sem lacuna hoje. */
function futureRiskOf(r: InsuranceRequirement, term: RequiredPolicyTerm, periods: { start: string; end: string }[] | null, ev: { gaps: unknown[] }, today: string, warnDays: number): FutureRiskInfo | null {
  if (!periods?.length || !r.requiredParams.term || !term.end || ev.gaps.length) return null;
  const lastEnd = periods.map((x) => x.end).sort().at(-1)!;
  if (parseDay(lastEnd) >= parseDay(term.end)) return null;
  const until = daysBetween(today, lastEnd); const windowOpensOn = addDays(lastEnd, -warnDays); const windowOpen = until <= warnDays;
  const escalateOn = addDays(lastEnd, -Math.min(7, warnDays));
  return {
    kind: "LACUNA_FUTURA", requirementId: r.id, modality: r.modality, coverageEndsOn: lastEnd, requiredEndsOn: term.end, daysUntilCoverageEnds: until, gapDays: daysBetween(lastEnd, term.end),
    attentionWindowDays: warnDays, windowOpen, windowOpensOn, source: `${r.clauseRef || "cláusula não informada"} · ${r.sourceRef || "fonte não informada"}`, responsible: r.responsible ?? null,
    preventiveAction: `Renovar/endossar a apólice ou apresentar apólice sucessora cobrindo ${lastEnd}..${term.end} antes de ${lastEnd}.`,
    reassessOn: windowOpen ? addDays(today, 7) : windowOpensOn,
    escalateOn, escalation: `Se não houver renovação/endosso validado até ${escalateOn}, escalar ao administrador do projeto; a lacuna passa a ser comprovada em ${addDays(lastEnd, 1)} se nada mudar.`,
  };
}

function documentStateOf(pol: PolicyRow | null, ev: { level: InsuranceLevel; finding: string }, validation: PolicyValidation | null): DocumentState {
  if (!pol) return "NAO_RECEBIDO";
  if (pol.status === "CANCELADA") return "CANCELADO";
  if (pol.status === "SUBSTITUIDA") return "SUBSTITUIDO";
  if (pol.status === "VENCIDA") return "VENCIDO";
  if (ev.finding === "IRREGULARIDADE_COMPROVADA" || ev.finding === "LACUNA_DE_COBERTURA") return "INCOMPATIBILIDADE_COMPROVADA";
  if (!validation || validation.isCurrent === false) return pol.status === "RASCUNHO" ? "RECEBIDO" : "AGUARDANDO_REVISAO";
  return "VALIDADO";
}

export function assessProjectInsurance(i: {
  today: string; requirements: InsuranceRequirement[]; policies: PolicyRow[]; validations?: Record<string, PolicyValidation>; policyParams?: Record<string, PolicyParams>; extraPeriods?: Record<string, { start: string; end: string }[]>; warnDays?: number;
  /** Estado do carregamento das exigências (AUD-R24): falha/módulo ausente não é "sem exigência". */
  loadStatus?: "OK" | "SEM_EXIGENCIAS_CONFIRMADAS" | "INDISPONIVEL" | "ERRO"; loadMessage?: string;
}): ProjectInsuranceAssessment {
  // Sem exigências extraídas do contrato NÃO se inventa checklist genérico: pilar INDETERMINADO.
  if (i.requirements.length === 0) {
    const why = i.loadMessage ?? "Nenhuma exigência de seguro extraída do contrato/aditivos. O ACC não presume seguros exigidos; ausência de extração ≠ ausência de exigência.";
    return { pillarLevel: "INDETERMINADO", contractExtracted: false, items: [], alerts: [], note: why, futureRisks: [] };
  }
  const items: InsuranceAssessmentItem[] = []; const alerts: SimulatedInsuranceAlert[] = [];
  for (const r of i.requirements) {
    const term = requiredPolicyTerm({ contractDate: r.contractDate, explicitStart: r.explicitStart, explicitEnd: r.explicitEnd, contractEnd: r.contractEnd, postDeliveryMonths: r.postDeliveryMonths, deliveryDate: r.deliveryDate });
    const pol = r.clauseRef.trim() ? pickPolicy(i.policies, r.modality) : null;
    const rpN = normalizeRequiredParams(r.requiredParams);
    const sec = secondaryCoveragePeriods(i.policies, pol, r, i.validations, i.policyParams);
    const valid = pol ? i.validations?.[pol.id] ?? null : null;
    const evidence = pol ? toPolicyEvidence(pol, [...sec.ADEQUADA, ...(i.extraPeriods?.[pol.id] ?? [])], valid, normalizeParams(i.policyParams?.[pol.id])) : null;
    const input: InsuranceInput = {
      today: i.today, required: true, extractionComplete: !!r.clauseRef.trim(), presentationDue: r.presentationDue, requiredParams: rpN, requiredAmount: r.requiredAmount,
      policy: evidence, requiredTerm: term, warnDays: i.warnDays,
    };
    let ev = evaluateInsurance(input);
    // Lacuna que SÓ seria fechada por apólice secundária ainda não comprovada (sem validação/dado) é INDETERMINADA — não é lacuna comprovada nem NORMAL.
    if (ev.finding === "LACUNA_DE_COBERTURA" && pol && sec.INCERTA.length && r.requiredParams.term) {
      const without = ev.gaps.length;
      const withUncertain = evaluateInsurance({ ...input, policy: { ...(evidence as PolicyEvidence), periods: [...(evidence as PolicyEvidence).periods, ...sec.INCERTA] } });
      if (withUncertain.finding !== "LACUNA_DE_COBERTURA" || withUncertain.gaps.length < without) ev = { level: "INDETERMINADA", finding: "DADOS_ESSENCIAIS_INSUFICIENTES", reason: `Há lacuna de cobertura que só seria fechada por apólice secundária ainda NÃO validada/comprovada individualmente (${sec.INCERTA.length}); apólice secundária não comprovada não fecha lacuna nem torna o seguro NORMAL.`, gaps: ev.gaps, futureRisk: ev.futureRisk };
    }
    // Validação invalidada por alteração material: explica a causa.
    if (pol && valid && valid.isCurrent === false && ev.finding === "DADOS_ESSENCIAIS_INSUFICIENTES" && /NÃO validada/.test(ev.reason)) ev = { ...ev, reason: "A apólice foi alterada depois da última validação humana (conteúdo diferente do aprovado): nova revisão necessária." };
    // Pilar: ausência de comprovação com prazo vencido NÃO é irregularidade comprovada => ALTO_RISCO (CRITICO só com incompatibilidade/lacuna comprovada).
    const contribution: PillarLevel = ev.level === "CRITICO" ? (ev.finding === "AUSENCIA_DE_COMPROVACAO" ? "ALTO_RISCO" : "CRITICO") : ev.level === "ATENCAO" ? "ATENCAO" : ev.level === "INDETERMINADA" ? "INDETERMINADO" : "NORMAL";
    const fr = futureRiskOf(r, term, evidence?.periods ?? null, ev, i.today, i.warnDays ?? 30);
    items.push({ requirementId: r.id, modality: r.modality, clauseRef: r.clauseRef, level: ev.level, finding: ev.finding, reason: ev.reason, policyId: pol?.id ?? null, term, documentState: documentStateOf(pol, ev, valid), pillarContribution: contribution, presentCompliance: presentComplianceOf(ev), futureRisk: fr});
    const sev = ev.level === "CRITICO" ? (ev.finding === "AUSENCIA_DE_COMPROVACAO" ? "ALTO" : "CRITICO") : SEV[ev.level];
    if (sev) alerts.push({ requirementId: r.id, modality: r.modality, severity: sev, title: `Seguro ${r.modality}: ${ev.finding}`, reason: ev.reason, clauseRef: r.clauseRef, simulated: true });
  }
  // Nível do pilar: pior nível conhecido; INDETERMINADA sem risco conhecido => INDETERMINADO (nunca NORMAL).
  const lv = items.map((x) => x.pillarContribution);
  const pillarLevel: PillarLevel = lv.includes("CRITICO") ? "CRITICO" : lv.includes("ALTO_RISCO") ? "ALTO_RISCO" : lv.includes("ATENCAO") ? "ATENCAO" : lv.includes("INDETERMINADO") ? "INDETERMINADO" : "NORMAL";
  const futureRisks = items.flatMap((x) => (x.futureRisk ? [x.futureRisk] : []));
  const fnote = futureRisks.length ? ` Risco futuro (não é descumprimento hoje): ${futureRisks.map((f) => `${f.modality} termina em ${f.coverageEndsOn}, ${f.gapDays} dia(s) antes do término exigido (${f.requiredEndsOn})${f.windowOpen ? " — janela de atenção ABERTA" : ` — janela abre em ${f.windowOpensOn}`}`).join("; ")}.` : "";
  return { pillarLevel, contractExtracted: true, items, alerts, note: `Alertas simulados: nenhuma mensagem é enviada. Apólice anexada ≠ validada.${fnote}`, futureRisks };
}
