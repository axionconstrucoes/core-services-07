// R25 REV.06 / A76 (AUD-R25-51) — resolve o RESPONSÁVEL de uma exigência de seguro sem inventar ninguém.
// Fontes aceitas, nesta ordem, todas decisões humanas já gravadas:
//   1) required_params.responsible_user_id  — pessoa nomeada na confirmação da exigência;
//   2) required_params.responsible_area     — área cujo responsável direto está em sla_area_responsibles do MESMO projeto.
// A pessoa precisa ser membro ATIVO do projeto (isolamento: nome de outro projeto nunca aparece). Sem fonte ⇒ null ("não definido").
// Módulo puro (sem I/O): o carregamento fica em load-requirements.ts.

export type ResponsibleBasis = "USUARIO_CONFIRMADO" | "AREA_SLA" | "NAO_DEFINIDO" | "USUARIO_FORA_DO_PROJETO" | "AREA_SEM_RESPONSAVEL";
export interface ResponsibleParams { responsible_user_id?: unknown; responsible_area?: unknown }
export interface ResponsibleSources {
  /** userId -> nome, SOMENTE membros ativos do projeto da exigência. */
  activeMemberNames: Record<string, string>;
  /** área -> userId do responsável direto cadastrado para o projeto (ou null). */
  areaResponsibleUserId: Record<string, string | null | undefined>;
}
export interface ResolvedResponsible { responsible: string | null; basis: ResponsibleBasis }

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

export function resolveRequirementResponsible(params: ResponsibleParams | null | undefined, src: ResponsibleSources): ResolvedResponsible {
  const userId = str(params?.responsible_user_id);
  const area = str(params?.responsible_area);
  if (userId) {
    const name = src.activeMemberNames[userId];
    return name ? { responsible: name, basis: "USUARIO_CONFIRMADO" } : { responsible: null, basis: "USUARIO_FORA_DO_PROJETO" };
  }
  if (area) {
    const uid = src.areaResponsibleUserId[area];
    const name = uid ? src.activeMemberNames[uid] : undefined;
    return name ? { responsible: `${name} (responsável da área ${area})`, basis: "AREA_SLA" } : { responsible: null, basis: "AREA_SEM_RESPONSAVEL" };
  }
  return { responsible: null, basis: "NAO_DEFINIDO" };
}

/** Ids de usuário e áreas citados nas exigências (para consultar só o necessário). */
export function collectResponsibleRefs(all: Array<ResponsibleParams | null | undefined>): { userIds: string[]; areas: string[] } {
  const users = new Set<string>(), areas = new Set<string>();
  for (const p of all) { const u = str(p?.responsible_user_id), a = str(p?.responsible_area); if (u) users.add(u); if (a) areas.add(a); }
  return { userIds: [...users], areas: [...areas] };
}
