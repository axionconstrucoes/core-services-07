// CONCEITO BASE — modelo puro (testável sem React). Separa PROCESSAMENTO de CRITICIDADE; cor nunca é o único indicador.
/** Logotipo institucional existente. PENDENTE: versão branca oficial (não existe no repositório; não redesenhar nem derivar por filtro). */
export const LOGO_SRC = "/branding/acc-logo-invertido.png";
export type ConceitoPillarId = "PRAZO" | "CUSTO" | "SEGURANCA" | "QUALIDADE" | "SEGUROS" | "PROCEDIMENTOS";
export type ConceitoCriticality = "NORMAL" | "ATENCAO" | "ALTO_RISCO" | "CRITICO" | "DADOS_INSUFICIENTES";

export const CONCEITO_PILLARS: { id: ConceitoPillarId; label: string; hover: string }[] = [
  { id: "PRAZO", label: "PRAZO", hover: "Monitora cronogramas, marcos contratuais, avanço físico e tendências de atraso, antecipando potenciais violações de prazo." },
  { id: "CUSTO", label: "CUSTO", hover: "Monitora valores contratuais, medições, pagamentos, aditivos e projeções de desvios financeiros." },
  { id: "SEGURANCA", label: "SEGURANÇA", hover: "Monitora obrigações de segurança do trabalho, ocorrências, condições inseguras e ações preventivas e corretivas." },
  { id: "QUALIDADE", label: "QUALIDADE", hover: "Monitora especificações contratuais, inspeções, ensaios, não conformidades e ações corretivas." },
  { id: "SEGUROS", label: "SEGUROS", hover: "Verifica a existência, validade, vigência e conformidade dos seguros exigidos contratualmente." },
  { id: "PROCEDIMENTOS", label: "PROCEDIMENTOS DE ENTREGA", hover: "Monitora documentos, aprovações e procedimentos exigidos para a entrega contratual, considerando as respectivas antecedências em dias corridos." },
];

/** Severidade existente do modelo de Pilares (LOW/MEDIUM/HIGH/CRITICAL/SEM_DADOS) -> criticidade visual. */
export function toConceitoCriticality(sev: string | null | undefined): ConceitoCriticality {
  switch (sev) { case "LOW": return "NORMAL"; case "MEDIUM": return "ATENCAO"; case "HIGH": return "ALTO_RISCO"; case "CRITICAL": return "CRITICO"; default: return "DADOS_INSUFICIENTES"; }
}
export const CRIT_VISUAL: Record<ConceitoCriticality, { label: string; fill: string; text: string; glyph: string }> = {
  NORMAL: { label: "NORMAL", fill: "#22c55e", text: "text-green-300", glyph: "✓" },
  ATENCAO: { label: "ATENÇÃO", fill: "#eab308", text: "text-yellow-300", glyph: "!" },
  ALTO_RISCO: { label: "ALTO RISCO", fill: "#f97316", text: "text-orange-300", glyph: "▲" },
  CRITICO: { label: "CRÍTICO", fill: "#ef4444", text: "text-red-300", glyph: "✕" },
  DADOS_INSUFICIENTES: { label: "DADOS INSUFICIENTES", fill: "#9ca3af", text: "text-gray-300", glyph: "?" },
};
/** Estado REAL de processamento (nunca simulado). NAO_COMPROVADO = a leitura necessária falhou/está ausente: NÃO equivale a OCIOSO. */
export type ProcessState = "PROCESSANDO" | "CONCLUIDO" | "AGUARDANDO" | "OCIOSO" | "FALHA" | "NAO_COMPROVADO";
export interface ConceitoPillarState { id: ConceitoPillarId; criticality: ConceitoCriticality; process: ProcessState; /** 0..100 somente se mensurável; senão null => indicador indeterminado */ progress: number | null; /** detalhe textual opcional (ex.: "420 documentos aguardando") */ detail?: string | null; href: string }
export type BarMode = "PARADA" | "INDETERMINADA" | "DETERMINADA" | "CONCLUIDA" | "FALHA" | "AGUARDANDO" | "NAO_COMPROVADO";
/** Barra: anima SÓ com processamento comprovado em execução; percentual só se mensurável e válido; demais estados são estáticos. */
export function barState(s: Pick<ConceitoPillarState, "process" | "progress">): { mode: BarMode; pct: number | null } {
  switch (s.process) {
    case "FALHA": return { mode: "FALHA", pct: null };
    case "CONCLUIDO": return { mode: "CONCLUIDA", pct: null };
    case "AGUARDANDO": return { mode: "AGUARDANDO", pct: null };
    case "NAO_COMPROVADO": return { mode: "NAO_COMPROVADO", pct: null };
    case "OCIOSO": return { mode: "PARADA", pct: null };
    default:
      if (s.progress === null || !Number.isFinite(s.progress)) return { mode: "INDETERMINADA", pct: null };
      return { mode: "DETERMINADA", pct: Math.max(0, Math.min(100, Math.round(s.progress))) };
  }
}
export const PROCESS_TEXT: Record<BarMode, string> = { PARADA: "Ocioso", INDETERMINADA: "Processando…", DETERMINADA: "Processando", CONCLUIDA: "Processamento concluído", FALHA: "FALHA no processamento", AGUARDANDO: "Aguardando processamento", NAO_COMPROVADO: "Estado não comprovado" };
export function ariaLabelFor(label: string, s: ConceitoPillarState): string {
  const b = barState(s);
  const proc = b.mode === "INDETERMINADA" ? "; processando" : b.mode === "DETERMINADA" ? `; processando ${b.pct}%` : `; ${PROCESS_TEXT[b.mode].toLowerCase()}`;
  return `${label}: criticidade ${CRIT_VISUAL[s.criticality].label}${proc}`;
}

// ---- Derivação do estado de processamento a partir de fatos REAIS (puro; testável). null = leitura não realizada/falhou.
export interface ProcessFacts {
  /** algum job/worker relevante em execução AGORA (heartbeat: iniciado, não finalizado, dentro de max_run) */
  jobRunning: boolean | null;
  /** algum job relevante com última conclusão = falha */
  jobFailed: boolean | null;
  attachmentsFailed: number | null;
  attachmentsPending: number | null;
  /** status das abas do último relatório semanal por categoria (null = sem dado) */
  sheets: { category: string; status: string }[] | null;
}
const PIPELINE: Partial<Record<ConceitoPillarId, string[]>> = { PRAZO: ["LINHA_BASE", "CURVA_S"], CUSTO: ["FINANCEIRO"], SEGURANCA: ["SSMA"] };
/** Jobs (acc_scheduler_heartbeats.job) que alimentam cada pilar. */
export const PILLAR_JOBS: Partial<Record<ConceitoPillarId, string[]>> = { PRAZO: ["weekly-all", "mpp-worker", "document-worker"], CUSTO: ["weekly-all", "document-worker"], SEGURANCA: ["weekly-all", "ssma-drive", "document-worker"] };
export function deriveProcess(id: ConceitoPillarId, f: ProcessFacts): { process: ProcessState; detail: string | null } {
  const cats = PIPELINE[id];
  if (!cats) return { process: "OCIOSO", detail: "sem processamento assíncrono para este pilar" };
  const mine = (f.sheets ?? []).filter((x) => cats.includes(x.category));
  // 1) falha COMPROVADA (leitura bem-sucedida) prevalece
  if ((f.attachmentsFailed ?? 0) > 0 || mine.some((x) => x.status === "FAILED") || f.jobFailed === true)
    return { process: "FALHA", detail: (f.attachmentsFailed ?? 0) > 0 ? `${f.attachmentsFailed} documento(s) com falha` : f.jobFailed ? "última execução do worker falhou" : "falha na extração" };
  // 2) PROCESSANDO só com execução comprovada pelo estado do worker (anexo PENDING ou atividade recente NÃO provam execução)
  if (f.jobRunning === true) return { process: "PROCESSANDO", detail: null };
  // 3) leitura necessária ausente => não comprovado (nunca OCIOSO por erro de leitura)
  if (f.jobRunning === null || f.attachmentsPending === null || f.attachmentsFailed === null || f.jobFailed === null) return { process: "NAO_COMPROVADO", detail: "leitura do estado de processamento indisponível" };
  const pending = f.attachmentsPending;
  if (pending > 0) return { process: "AGUARDANDO", detail: `${pending} documento(s) aguardando processamento` };
  if (mine.length > 0 && mine.every((x) => x.status === "EXTRACTED" || x.status === "HUMAN_VALIDATED")) return { process: "CONCLUIDO", detail: null };
  return { process: "OCIOSO", detail: null };
}
