// R24 / A26 — fonte ÚNICA dos SEIS pilares oficiais do ACC. Puro (sem I/O). Os tipos locais (e-mail, qualidade, painel) derivam daqui.
// Compatibilidade histórica: registros antigos usam só os 4 pilares LEGADOS; continuam válidos e NÃO são reclassificados.
// Dados insuficientes NUNCA viram NORMAL (ver `levelForCoverage`).
export const OFFICIAL_PILLARS = ["PRAZO", "CUSTO", "SEGURANCA", "QUALIDADE", "SEGUROS", "PROCEDIMENTOS_ENTREGA"] as const;
export type OfficialPillar = (typeof OFFICIAL_PILLARS)[number];
export const LEGACY_PILLARS = ["PRAZO", "CUSTO", "SEGURANCA", "QUALIDADE"] as const;
export type LegacyPillar = (typeof LEGACY_PILLARS)[number];

export const OFFICIAL_PILLAR_LABEL: Record<OfficialPillar, string> = {
  PRAZO: "Prazo", CUSTO: "Custo", SEGURANCA: "Segurança", QUALIDADE: "Qualidade", SEGUROS: "Seguros", PROCEDIMENTOS_ENTREGA: "Procedimentos de Entrega",
};

export function isOfficialPillar(v: unknown): v is OfficialPillar { return typeof v === "string" && (OFFICIAL_PILLARS as readonly string[]).includes(v); }
export function isLegacyPillar(v: unknown): v is LegacyPillar { return typeof v === "string" && (LEGACY_PILLARS as readonly string[]).includes(v); }

/** Aliases aceitos na entrada (grafias/identificadores antigos). `JURIDICO_SEGUROS` (painel legado) => SEGUROS; JURIDICO é ÁREA, não pilar => null. */
const ALIASES: Record<string, OfficialPillar> = {
  SEGURANÇA: "SEGURANCA", ENTREGA: "PROCEDIMENTOS_ENTREGA", PROCEDIMENTOS_DE_ENTREGA: "PROCEDIMENTOS_ENTREGA", "PROCEDIMENTOS DE ENTREGA": "PROCEDIMENTOS_ENTREGA",
  DOCUMENTACAO_ENTREGA_FINAL: "PROCEDIMENTOS_ENTREGA", JURIDICO_SEGUROS: "SEGUROS",
};
export function normalizePillar(v: unknown): OfficialPillar | null {
  if (typeof v !== "string") return null;
  const k = v.trim().toUpperCase().replace(/\s+/g, " ");
  if (isOfficialPillar(k)) return k;
  return ALIASES[k] ?? ALIASES[k.replace(/ /g, "_")] ?? null;
}

export type PillarLevel = "NORMAL" | "ATENCAO" | "ALTO_RISCO" | "CRITICO" | "INDETERMINADO";
export interface PillarCoverage { /** há fonte documental processada para o pilar */ hasSource: boolean; /** extração do contrato para o pilar concluída */ extractionComplete: boolean; /** risco conhecido (null = não avaliado) */ knownLevel: Exclude<PillarLevel, "INDETERMINADO"> | null }
/** Criticidade separada de cobertura: sem fonte/extração/avaliação o resultado é INDETERMINADO — nunca NORMAL. Risco conhecido elevado prevalece sempre. */
export function levelForCoverage(c: PillarCoverage): PillarLevel {
  if (c.knownLevel && c.knownLevel !== "NORMAL") return c.knownLevel;
  if (!c.hasSource || !c.extractionComplete || c.knownLevel === null) return "INDETERMINADO";
  return "NORMAL";
}
export interface PillarSummary { pillar: OfficialPillar; level: PillarLevel; coverage: "COMPLETA" | "PARCIAL" | "SEM_FONTE" }
/** Painel com SEMPRE os seis pilares, mesmo sem dados. */
export function summarizePillars(input: Partial<Record<OfficialPillar, PillarCoverage>>): PillarSummary[] {
  return OFFICIAL_PILLARS.map((pillar) => {
    const c = input[pillar] ?? { hasSource: false, extractionComplete: false, knownLevel: null };
    return { pillar, level: levelForCoverage(c), coverage: !c.hasSource ? "SEM_FONTE" : c.extractionComplete ? "COMPLETA" : "PARCIAL" };
  });
}
/** Nível global = pior nível conhecido; se algum pilar é INDETERMINADO e nenhum é elevado, o global é INDETERMINADO (não NORMAL). */
export function globalLevel(items: PillarSummary[]): PillarLevel {
  const order: PillarLevel[] = ["CRITICO", "ALTO_RISCO", "ATENCAO", "INDETERMINADO", "NORMAL"];
  for (const l of order) if (items.some((i) => i.level === l)) return l;
  return "INDETERMINADO";
}
