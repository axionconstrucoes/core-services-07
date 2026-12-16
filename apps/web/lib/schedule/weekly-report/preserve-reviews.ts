// R24 / A23 — reprocessar uma planilha semanal NUNCA sobrescreve decisão humana. Puro (sem I/O).
// Linha com `reviewedBy` é mantida como está; o valor novo vira `suggestion` (para revisão), e o histórico guarda a versão anterior.
export interface ExtractedItem { key: string; value: string | number | null; reviewedBy?: string | null; reviewedAt?: string | null; suggestion?: string | number | null; history?: { value: string | number | null; at: string }[] }
export interface MergeResult { items: ExtractedItem[]; preserved: number; updated: number; added: number; suggestionsRaised: number; removedKeys: string[] }
export function mergeReprocessed(existing: ExtractedItem[], fresh: ExtractedItem[], at: string): MergeResult {
  const cur = new Map(existing.map((e) => [e.key, e])); const out: ExtractedItem[] = []; let preserved = 0, updated = 0, added = 0, sug = 0;
  for (const f of fresh) {
    const e = cur.get(f.key); cur.delete(f.key);
    if (!e) { out.push({ key: f.key, value: f.value }); added++; continue; }
    if (e.reviewedBy) { // decisão humana: intocável
      const differs = e.value !== f.value; if (differs) sug++;
      out.push({ ...e, suggestion: differs ? f.value : (e.suggestion ?? null) }); preserved++; continue;
    }
    if (e.value !== f.value) { out.push({ ...e, value: f.value, history: [...(e.history ?? []), { value: e.value, at }] }); updated++; } else out.push(e);
  }
  // Itens que sumiram da nova extração NÃO são apagados (podem ser revisão humana ou falha de extração): ficam preservados.
  const removed = [...cur.keys()]; for (const e of cur.values()) out.push(e);
  return { items: out, preserved, updated, added, suggestionsRaised: sug, removedKeys: removed };
}
export interface SheetInfo { name: string; hidden: boolean; processed: boolean; rows: number }
/** Cobertura por aba: TODAS as abas (inclusive ocultas) entram; aba não processada é pendência, nunca "ok". Macros não são executadas. */
export function sheetCoverage(sheets: SheetInfo[]): { total: number; hidden: number; processed: number; pending: string[]; complete: boolean } {
  const pending = sheets.filter((s) => !s.processed).map((s) => s.name);
  return { total: sheets.length, hidden: sheets.filter((s) => s.hidden).length, processed: sheets.filter((s) => s.processed).length, pending, complete: pending.length === 0 && sheets.length > 0 };
}
