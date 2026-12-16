// R24 / A27 — métricas de entrada, processamento, recuperação e saldo da fila de anexos; reconciliação de categorias e de duplicidades.
// Puro (sem I/O). Não conclui cobertura: só mede a fila do BANCO (a origem Gmail/Drive é outra reconciliação).
export interface AttachmentLite { id: string; name: string | null; mime: string | null; sizeBytes: number | null; createdAt: string; status: string }
export type QueueCategory = "cronograma" | "semanal" | "contratual" | "seguro" | "imagem" | "outro";
// Mesma ordem/regex do classificador da A22 (scripts/lib/a22-selection.mjs), acrescida de `seguro` e `imagem` (por MIME). Primeira regra vence => categorias EXCLUSIVAS.
const RULES: [QueueCategory, RegExp][] = [
  ["cronograma", /cronograma|\.mpp$|master ?plan|linha ?base|schedule/i],
  ["semanal", /relat[oó]rio ?semanal|\bw[0-9]{2}\b|weekly|curva ?s|histograma|\.(xlsx|xlsm|xls)$/i],
  ["contratual", /contrat|aditiv|proposta|\bAXN\b/i],
  ["seguro", /ap[oó]lice|seguro|endosso|garantia/i],
];
export function categoryOf(a: Pick<AttachmentLite, "name" | "mime">): QueueCategory {
  if ((a.mime ?? "").toLowerCase().startsWith("image/")) return "imagem";
  for (const [k, re] of RULES) if (re.test(a.name ?? "")) return k;
  return "outro";
}
/** Categoria por NOME (sem MIME) indica potencial sobreposição: um arquivo cujo nome casa com mais de uma regra. */
export function overlappingCategories(name: string | null): QueueCategory[] { return RULES.filter(([, re]) => re.test(name ?? "")).map(([k]) => k); }

export interface CategoryReconciliation { total: number; byCategory: Record<QueueCategory, number>; sum: number; residual: number; exclusive: true; overlappingByName: number }
export function reconcileCategories(rows: AttachmentLite[]): CategoryReconciliation {
  const byCategory: Record<QueueCategory, number> = { cronograma: 0, semanal: 0, contratual: 0, seguro: 0, imagem: 0, outro: 0 };
  let overlapping = 0;
  for (const r of rows) { byCategory[categoryOf(r)]++; if (!(r.mime ?? "").toLowerCase().startsWith("image/") && overlappingCategories(r.name).length > 1) overlapping++; }
  const sum = Object.values(byCategory).reduce((a, b) => a + b, 0);
  return { total: rows.length, byCategory, sum, residual: rows.length - sum, exclusive: true, overlappingByName: overlapping };
}

export interface DuplicateReport { groups: number; redundantCopies: number; uniqueApprox: number }
/** Duplicidade APROXIMADA por (nome minúsculo + tamanho). Sem hash de conteúdo não prova identidade; não elimina nada (vínculos preservados). */
export function duplicateReport(rows: AttachmentLite[]): DuplicateReport {
  const m = new Map<string, number>();
  for (const r of rows) { const k = `${(r.name ?? "").toLowerCase()}|${r.sizeBytes ?? ""}`; m.set(k, (m.get(k) ?? 0) + 1); }
  let groups = 0, redundant = 0; for (const c of m.values()) if (c > 1) { groups++; redundant += c - 1; }
  return { groups, redundantCopies: redundant, uniqueApprox: rows.length - redundant };
}

export interface QueueFlow { weekStart: string; entered: number; processed: number }
export interface QueueTrend { entered: number; processed: number; backlog: number; netPerWeek: number; growing: boolean; weeksToDrain: number | null; lastEntryWeek: string | null; staticQueue: boolean }
/** Saldo = entradas − processados. `growing` só se, nas últimas `window` semanas COM atividade, entrou mais do que foi processado. Fila estática (sem entradas recentes) NÃO cresce. */
export function queueTrend(flow: QueueFlow[], backlogNow: number, todayWeekStart: string, window = 4): QueueTrend {
  const sorted = [...flow].sort((a, b) => a.weekStart.localeCompare(b.weekStart));
  const entered = sorted.reduce((a, f) => a + f.entered, 0), processed = sorted.reduce((a, f) => a + f.processed, 0);
  const recent = sorted.filter((f) => f.weekStart <= todayWeekStart).slice(-window);
  const net = recent.length ? recent.reduce((a, f) => a + (f.entered - f.processed), 0) / recent.length : 0;
  const lastEntry = [...sorted].reverse().find((f) => f.entered > 0)?.weekStart ?? null;
  const staticQueue = !recent.some((f) => f.entered > 0);
  const procRate = recent.length ? recent.reduce((a, f) => a + f.processed, 0) / recent.length : 0;
  return { entered, processed, backlog: backlogNow, netPerWeek: Math.round(net * 100) / 100, growing: !staticQueue && net > 0, weeksToDrain: procRate > 0 ? Math.ceil(backlogNow / procRate) : null, lastEntryWeek: lastEntry, staticQueue };
}
