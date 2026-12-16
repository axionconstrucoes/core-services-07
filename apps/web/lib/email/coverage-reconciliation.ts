// R16 — Reconciliação de cobertura de e-mails: ORIGEM AUTORIZADA → ELEGÍVEIS → COLETADOS → PROCESSADOS → ANEXOS → PENDÊNCIAS.
// Puro. Contagem do ACC sozinha NÃO comprova cobertura da origem. Deduplica mensagens entre caixas (mesmo id de mensagem/thread) e
// separa modalidades (caixa própria autorizada × contribuição indireta pelo CRM, que NÃO é acesso à caixa pessoal).
export type Modality = "OAUTH_PESSOAL" | "DOMAIN_DELEGATION" | "CRM_INDIRETO" | "SEM_ACESSO";
export type CoverageState = "COBERTURA_COMPROVADA" | "COBERTURA_PARCIAL" | "COBERTURA_NAO_COMPROVADA" | "SEM_ACESSO_AUTORIZADO" | "INDIRETA_SOMENTE";

export interface OriginCount { /** total na origem no período, informado pela API do provedor (não pelo ACC) */ listed: number; /** quantos pertencem ao projeto/pertinência após filtros */ eligible: number; at: string }
export interface ParticipantInput {
  participantId: string; modality: Modality; periodStart: string; periodEnd: string;
  origin: OriginCount | null;
  /** mensagens coletadas no ACC por esta caixa: ids do provedor (para deduplicar) */
  collectedIds: string[];
  processedIds: string[];
  attachments: { expected: number; stored: number; processed: number };
  pendingIds: string[]; failedIds: string[];
  lastSyncAt: string | null;
}
export interface ParticipantRow {
  participantId: string; modality: Modality; state: CoverageState; origemElegiveis: number | null; coletados: number; processados: number; duplicadosEntreCaixas: number;
  anexos: ParticipantInput["attachments"]; pendencias: number; falhas: number; lacuna: number | null; limitation: string;
}

export function reconcileEmailCoverage(inputs: readonly ParticipantInput[]): { rows: ParticipantRow[]; globalDistinct: number; globalProven: boolean } {
  const owner = new Map<string, string>(); // id de mensagem -> primeira caixa que coletou
  const rows = inputs.map<ParticipantRow>((p) => {
    let dup = 0; const own = new Set<string>();
    for (const id of p.collectedIds) { if (own.has(id)) continue; own.add(id); if (owner.has(id) && owner.get(id) !== p.participantId) dup += 1; else owner.set(id, p.participantId); }
    const coletados = own.size; const processados = new Set(p.processedIds.filter((x) => own.has(x))).size;
    const base = { participantId: p.participantId, modality: p.modality, coletados, processados, duplicadosEntreCaixas: dup, anexos: p.attachments, pendencias: new Set(p.pendingIds).size, falhas: new Set(p.failedIds).size };
    if (p.modality === "SEM_ACESSO") return { ...base, state: "SEM_ACESSO_AUTORIZADO", origemElegiveis: null, lacuna: null, limitation: "Sem acesso autorizado à caixa; não há como comprovar cobertura." };
    if (p.modality === "CRM_INDIRETO") return { ...base, state: "INDIRETA_SOMENTE", origemElegiveis: null, lacuna: null, limitation: "Contribuição indireta pelo CRM ≠ acesso à caixa pessoal; mensagens não trocadas via CRM podem não existir no ACC." };
    if (!p.origin) return { ...base, state: "COBERTURA_NAO_COMPROVADA", origemElegiveis: null, lacuna: null, limitation: "Sem contagem da origem: a contagem do ACC não comprova cobertura." };
    const lacuna = Math.max(0, p.origin.eligible - coletados);
    const full = lacuna === 0 && processados === coletados && base.pendencias === 0 && base.falhas === 0 && p.attachments.stored >= p.attachments.expected && p.attachments.processed >= p.attachments.expected;
    return { ...base, state: full ? "COBERTURA_COMPROVADA" : "COBERTURA_PARCIAL", origemElegiveis: p.origin.eligible, lacuna, limitation: full ? "Reconciliada na data da contagem de origem; novas mensagens exigem nova reconciliação." : "Há lacuna, pendência, falha ou anexo não processado." };
  });
  const globalProven = rows.length > 0 && rows.every((r) => r.state === "COBERTURA_COMPROVADA");
  return { rows, globalDistinct: owner.size, globalProven };
}
