// R15/R16 — Cobertura POR ABA de um workbook semanal (inclui abas ocultas). Cada aba recebe uma disposição explícita e rastreável.
// "Integral" só é verdadeiro quando TODA aba tem disposição final: PROCESSADA, ANALISADA_CONTRATUALMENTE ou NAO_APLICAVEL_JUSTIFICADA.
// Identificar/indexar/extrair NÃO equivale a processar integralmente. Macros nunca executadas; fórmulas = valor armazenado (read-workbook.ts).
import type { ExtractedSheet, WorkbookSheetIndexEntry } from "./types";

export type SheetDisposition = "INDEXADA" | "EXTRAIDA" | "PARCIALMENTE_PROCESSADA" | "PROCESSADA" | "ANALISADA_CONTRATUALMENTE" | "NAO_APLICAVEL_JUSTIFICADA" | "FALHA";
export interface SheetCoverageRow { index: number; name: string; hidden: boolean; rowCount: number; category: string | null; status: string | null; disposition: SheetDisposition; note: string; limitations: string[] }
export interface SheetCoverageOptions {
  /** abas (por nome) já confrontadas com obrigações contratuais */
  contractAnalyzed?: ReadonlySet<string>;
  /** abas dispensadas com justificativa registrada (nome -> justificativa) */
  notApplicable?: ReadonlyMap<string, string>;
  /** limitações do workbook (fórmulas sem valor armazenado, links externos, macros não executadas...) */
  workbookLimitations?: readonly string[];
}
const FINAL: ReadonlySet<SheetDisposition> = new Set(["PROCESSADA", "ANALISADA_CONTRATUALMENTE", "NAO_APLICAVEL_JUSTIFICADA"]);

export function buildSheetCoverage(sheetIndex: readonly WorkbookSheetIndexEntry[], sheets: readonly ExtractedSheet[], opt: SheetCoverageOptions = {}): { rows: SheetCoverageRow[]; integral: boolean; counts: Record<SheetDisposition, number> } {
  const byName = new Map<string, ExtractedSheet>();
  for (const s of sheets) if (s.originalSheetName) byName.set(s.originalSheetName, s);
  const lim = [...(opt.workbookLimitations ?? [])];
  const rows = sheetIndex.map<SheetCoverageRow>((e) => {
    const base = { index: e.index, name: e.name, hidden: e.hidden, rowCount: e.rowCount, limitations: lim };
    const why = opt.notApplicable?.get(e.name);
    if (why && why.trim()) return { ...base, category: null, status: null, disposition: "NAO_APLICAVEL_JUSTIFICADA", note: `Não aplicável: ${why.trim()}` };
    const s = byName.get(e.name);
    if (!s) return { ...base, category: null, status: null, disposition: "INDEXADA", note: e.hidden ? "Aba OCULTA indexada; sem categoria reconhecida e sem processamento." : "Aba visível indexada; fora das categorias esperadas, sem processamento." };
    const row = (d: SheetDisposition, note: string): SheetCoverageRow => ({ ...base, category: s.category, status: s.status, disposition: d, note });
    if (s.status === "FAILED") return row("FALHA", "Falha na extração.");
    if (s.status === "HUMAN_MAPPED") return row("PARCIALMENTE_PROCESSADA", "Mapeada por humano; aguardando validação.");
    if (s.status === "PENDING_HUMAN_REVIEW" || s.status === "AMBIGUOUS_SHEET" || s.status === "MISSING_SHEET") return row("PARCIALMENTE_PROCESSADA", `Situação ${s.status}.`);
    if (s.status === "EXTRACTED" || s.status === "HUMAN_VALIDATED") {
      if (opt.contractAnalyzed?.has(e.name)) return row("ANALISADA_CONTRATUALMENTE", "Confrontada com obrigações contratuais.");
      // EXTRAIDA = dados lidos, sem métricas/classificação; PROCESSADA = extraída e analisada (métricas ou classificação de risco)
      return s.metrics || s.riskClassification ? row("PROCESSADA", "Extraída e analisada (métricas/risco).") : row("EXTRAIDA", "Dados extraídos; sem análise de métricas.");
    }
    return row("INDEXADA", `Situação ${s.status}.`);
  });
  const counts = { INDEXADA: 0, EXTRAIDA: 0, PARCIALMENTE_PROCESSADA: 0, PROCESSADA: 0, ANALISADA_CONTRATUALMENTE: 0, NAO_APLICAVEL_JUSTIFICADA: 0, FALHA: 0 } as Record<SheetDisposition, number>;
  for (const r of rows) counts[r.disposition] += 1;
  return { rows, integral: rows.length > 0 && rows.every((r) => FINAL.has(r.disposition)), counts };
}
