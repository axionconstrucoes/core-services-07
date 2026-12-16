// A71 (R25 REV.06) — regras puras da listagem do acervo da Timeline:
// paginação, contagem por categoria e modo "listar sem palavra-chave".
// Sem I/O: testável em Node e compartilhável entre servidor e cliente.

export const ARCHIVE_PAGE_SIZE = 25;

export interface PageSlice<T> {
  items: T[];
  page: number; // 1-based, já saneada
  pageSize: number;
  total: number;
  totalPages: number;
}

export function paginate<T>(items: readonly T[], page: number, pageSize: number = ARCHIVE_PAGE_SIZE): PageSlice<T> {
  const size = Number.isFinite(pageSize) && pageSize > 0 ? Math.floor(pageSize) : ARCHIVE_PAGE_SIZE;
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / size));
  const wanted = Number.isFinite(page) ? Math.floor(page) : 1;
  const safe = Math.min(Math.max(1, wanted), totalPages);
  const start = (safe - 1) * size;
  return { items: items.slice(start, start + size), page: safe, pageSize: size, total, totalPages };
}

export function countByKind<T extends { kind: string }>(hits: readonly T[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const hit of hits) out[hit.kind] = (out[hit.kind] ?? 0) + 1;
  return out;
}

/** Modo listagem: sem palavra-chave, só com `listAll`. Nunca lista o texto integral extraído (volume e ruído). */
export function isListingMode(query: string, listAll: boolean): boolean {
  return listAll && query.trim().length === 0;
}
