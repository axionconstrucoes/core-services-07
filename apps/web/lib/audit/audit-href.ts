// Função PURA (sem "use client"): usada tanto pela página de servidor quanto pela barra de filtros (cliente).
// Uma função exportada de um módulo "use client" NÃO pode ser chamada no servidor (erro de produção em 04/12/2026).

export type AuditFilterState = {
  tipo: string;
  de: string;
  ate: string;
  responsavel: string;
  q: string;
};

/** Monta a URL da Auditoria; os filtros ficam na URL (persistem ao atualizar e no histórico do navegador). */
export function auditHref(projectId: string, state: AuditFilterState, page = 1): string {
  const params = new URLSearchParams();
  if (state.tipo && state.tipo !== "TODOS") params.set("tipo", state.tipo);
  if (state.de) params.set("de", state.de);
  if (state.ate) params.set("ate", state.ate);
  if (state.responsavel) params.set("responsavel", state.responsavel);
  if (state.q) params.set("q", state.q);
  if (page > 1) params.set("pagina", String(page));
  const query = params.toString();
  return `/${projectId}/auditoria${query ? `?${query}` : ""}`;
}
