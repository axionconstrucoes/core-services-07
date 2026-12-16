// R18 (A22/A23, PREPARAÇÃO) — plano determinístico de recuperação dos anexos PENDING: prioridade, deduplicação, lotes controlados,
// checkpoints e retomada. PURO: não acessa banco, rede, e-mail nem APIs pagas; a execução real depende de autorização específica (A22/A23).
export interface PendingAttachment {
  id: string;
  fileName: string;
  mimeType: string | null;
  sizeBytes: number | null;
  receivedAt: string; // ISO
  sha256: string | null;
  gmailAttachmentId: string | null;
}
export type RecoveryCategory = "CONTRATUAL" | "CRONOGRAMA" | "RELATORIO_SEMANAL" | "SEGURO" | "ENTREGA" | "OUTRO";
const RULES: Array<[RecoveryCategory, RegExp]> = [
  ["CONTRATUAL", /contrat|aditiv|proposta|termo de|minuta|anexo (i|ii|iii|iv|v|\d)/i],
  ["SEGURO", /seguro|ap[oó]lice|garantia|endosso|fian[cç]a/i],
  ["ENTREGA", /as[ -]?built|databook|data ?book|comissionamento|termo de (entrega|recebimento)|manual de opera/i],
  ["RELATORIO_SEMANAL", /relat[oó]rio ?semanal|\bw\d{2}\b|weekly|curva ?s|histograma/i],
  ["CRONOGRAMA", /cronograma|\.mpp$|master ?plan|linha ?base|schedule/i],
];
export const PRIORITY: Record<RecoveryCategory, number> = { CONTRATUAL: 1, SEGURO: 2, ENTREGA: 3, CRONOGRAMA: 4, RELATORIO_SEMANAL: 5, OUTRO: 9 };
export function categorize(a: Pick<PendingAttachment, "fileName">): RecoveryCategory {
  for (const [c, re] of RULES) if (re.test(a.fileName)) return c;
  return "OUTRO";
}
export interface RecoveryOptions { batchSize: number; maxBatchBytes: number; concurrency: number; resumeAfterId?: string | null }
export interface RecoveryBatch { index: number; ids: string[]; bytes: number; categories: Record<string, number> }
export interface RecoveryPlan {
  total: number;
  unique: number;
  duplicates: Array<{ id: string; duplicateOf: string; reason: "SHA256" | "GMAIL_ATTACHMENT_ID" }>;
  byCategory: Record<RecoveryCategory, number>;
  batches: RecoveryBatch[];
  concurrency: number;
  /** Checkpoint após cada lote: o último id concluído; a retomada continua depois dele, sem reprocessar. */
  checkpointAfter: string[];
  resumedFrom: string | null;
}
export function planRecovery(items: PendingAttachment[], opt: RecoveryOptions): RecoveryPlan {
  if (!(opt.batchSize >= 1) || !(opt.maxBatchBytes >= 1) || !(opt.concurrency >= 1)) throw new Error("Limites de lote/concorrência devem ser >= 1.");
  const seenHash = new Map<string, string>(), seenGmail = new Map<string, string>();
  const duplicates: RecoveryPlan["duplicates"] = [];
  const unique: PendingAttachment[] = [];
  // ordem estável de entrada (mais antigo primeiro) para que a deduplicação e a retomada sejam determinísticas
  const sorted = [...items].sort((a, b) => a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id));
  for (const a of sorted) {
    const h = a.sha256 && seenHash.get(a.sha256);
    const g = !h && a.gmailAttachmentId ? seenGmail.get(a.gmailAttachmentId) : undefined;
    if (h) { duplicates.push({ id: a.id, duplicateOf: h, reason: "SHA256" }); continue; }
    if (g) { duplicates.push({ id: a.id, duplicateOf: g, reason: "GMAIL_ATTACHMENT_ID" }); continue; }
    if (a.sha256) seenHash.set(a.sha256, a.id);
    if (a.gmailAttachmentId) seenGmail.set(a.gmailAttachmentId, a.id);
    unique.push(a);
  }
  const ordered = unique.map((a) => ({ a, c: categorize(a) })).sort((x, y) => PRIORITY[x.c] - PRIORITY[y.c] || x.a.receivedAt.localeCompare(y.a.receivedAt) || x.a.id.localeCompare(y.a.id));
  const startIdx = opt.resumeAfterId ? ordered.findIndex((o) => o.a.id === opt.resumeAfterId) + 1 : 0;
  const pending = ordered.slice(Math.max(0, startIdx));
  const byCategory = { CONTRATUAL: 0, SEGURO: 0, ENTREGA: 0, CRONOGRAMA: 0, RELATORIO_SEMANAL: 0, OUTRO: 0 } as Record<RecoveryCategory, number>;
  for (const o of ordered) byCategory[o.c] += 1;
  const batches: RecoveryBatch[] = [];
  let cur: RecoveryBatch | null = null;
  for (const { a, c } of pending) {
    const size = a.sizeBytes ?? 0;
    if (!cur || cur.ids.length >= opt.batchSize || (cur.ids.length > 0 && cur.bytes + size > opt.maxBatchBytes)) { cur = { index: batches.length, ids: [], bytes: 0, categories: {} }; batches.push(cur); }
    cur.ids.push(a.id); cur.bytes += size; cur.categories[c] = (cur.categories[c] ?? 0) + 1;
  }
  return { total: items.length, unique: unique.length, duplicates, byCategory, batches, concurrency: opt.concurrency, checkpointAfter: batches.map((b) => b.ids[b.ids.length - 1]), resumedFrom: opt.resumeAfterId ?? null };
}
