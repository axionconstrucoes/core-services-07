// Interruptor OPERACIONAL DINÂMICO dos envios (R08-C). Camada adicional ao Kill Switch por variável (que continua sendo a primeira
// verificação e não é alterado): permite ABRIR e FECHAR uma janela de envio por projeto SEM redeploy, com expiração automática.
//
// Princípios:
//  - Opt-in: só vale com ACC_ALERT_DYNAMIC_CONTROL=enforce. Sem a variável nada muda (comportamento anterior preservado).
//  - Falha fechada: sem registro, registro ilegível, janela expirada/fechada, ledger indisponível, timeout => BLOQUEIA.
//  - Sem cache: lido do ledger a cada admissão/consulta, imediatamente antes do envio.
//  - Janela com expiração (desarme automático): o limite efetivo é o MENOR entre `expiresAt` e (horário do BANCO do registro + 60 min),
//    então um registro forjado/antigo reapresentado (replay) nunca reabre nada e nenhuma janela passa de 60 min.
//  - Escopo opcional por fonte e tipo, somando-se às listas da configuração (nunca as amplia).
//  - Auditável: quem, quando, por quê e escopo ficam em audit_log_entries (append-only; nenhuma migration).
// Limite técnico: mensagem JÁ aceita pelo provedor não é cancelável. O interruptor impede NOVAS admissões; admissões em curso (ms entre
// a admissão e a chamada ao provedor) podem concluir.

export const CONTROL_ACTION = "ALERT_CONTROL";
export const CONTROL_ENTITY_TYPE = "ALERT_CONTROL";
export const CONTROL_MAX_WINDOW_MS = 60 * 60 * 1000;
/** Só registros recentes importam: uma janela nunca dura mais que CONTROL_MAX_WINDOW_MS. */
export const CONTROL_LOOKBACK_MS = 2 * CONTROL_MAX_WINDOW_MS;
export const CONTROL_CLOCK_SKEW_MS = 60 * 1000;
export const CONTROL_ROW_CAP = 200;
/** Versão do formato do registro. Registro de versão desconhecida (mais nova OU ausente) é ilegível para esta implementação => BLOQUEIA (coexistência segura entre deployments). */
export const CONTROL_POLICY_VERSION = 1;
/** openedAt declarado pelo operador precisa coincidir com o horário do BANCO (occurred_at); divergência maior = registro forjado ou reapresentado. */
export const CONTROL_OPENEDAT_TOLERANCE_MS = 5 * 60 * 1000;
/** Leitura do controle que não responde em 5 s conta como indisponível (fail-closed): nunca trava o worker nem libera o envio. */
export const CONTROL_READ_TIMEOUT_MS = 5000;

export interface ControlRow {
  entityId: string;
  /** Horário gravado pelo BANCO (occurred_at). */
  occurredAt: string;
  /** Conteúdo (JSON) do registro. */
  detail: unknown;
}

export type ControlBlockCode = "NO_CONTROL_RECORD" | "CLOSED" | "EXPIRED" | "NOT_YET_VALID" | "MALFORMED" | "OUT_OF_SCOPE" | "ROW_CAP_EXCEEDED" | "AMBIGUOUS" | "UNSUPPORTED_VERSION" | "STALE_AUTHORIZATION";
export type ControlDecision = { allow: true; effectiveExpiresAt: string } | { allow: false; code: ControlBlockCode };

interface ParsedDetail {
  state: "OPEN" | "CLOSED";
  version?: number;
  openedAt?: string;
  expiresAt?: string;
  actor?: string;
  reason?: string;
  sources?: string[];
  types?: string[];
}

const ms = (v: string | undefined): number => (v === undefined ? Number.NaN : Date.parse(v));

function parseDetail(detail: unknown): ParsedDetail | null {
  let d: unknown = detail;
  if (typeof d === "string") {
    try { d = JSON.parse(d); } catch { return null; }
  }
  if (!d || typeof d !== "object") return null;
  const o = d as Record<string, unknown>;
  if (o.state !== "OPEN" && o.state !== "CLOSED") return null;
  const list = (v: unknown): string[] | undefined => (Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : undefined);
  return {
    state: o.state,
    version: typeof o.policyVersion === "number" ? o.policyVersion : undefined,
    openedAt: typeof o.openedAt === "string" ? o.openedAt : undefined,
    expiresAt: typeof o.expiresAt === "string" ? o.expiresAt : undefined,
    actor: typeof o.actor === "string" ? o.actor : undefined,
    reason: typeof o.reason === "string" ? o.reason : undefined,
    sources: list(o.sources),
    types: list(o.types),
  };
}

/** Decisão pura sobre as linhas de controle do projeto. O registro mais recente (horário do banco, depois id) vence. */
export function evaluateControl(rows: readonly ControlRow[], now: Date, scope: { source: string; type: string }): ControlDecision {
  if (rows.length > CONTROL_ROW_CAP) return { allow: false, code: "ROW_CAP_EXCEEDED" };
  if (rows.length === 0) return { allow: false, code: "NO_CONTROL_RECORD" };
  const ordered = [...rows].sort((a, b) => ms(b.occurredAt) - ms(a.occurredAt) || (a.entityId < b.entityId ? 1 : a.entityId > b.entityId ? -1 : 0));
  const latest = ordered[0];
  // Empate de horário (mesmo instante do banco) entre registros de ESTADOS DIFERENTES ou ilegíveis: ambíguo => prevalece o bloqueio.
  const tied = ordered.filter((r) => ms(r.occurredAt) === ms(latest.occurredAt));
  if (tied.length > 1) {
    const states = new Set(tied.map((r) => parseDetail(r.detail)?.state ?? "MALFORMED"));
    if (states.size > 1 || states.has("MALFORMED")) return { allow: false, code: "AMBIGUOUS" };
  }
  const d = parseDetail(latest.detail);
  const recordedAt = ms(latest.occurredAt);
  if (!d || !Number.isFinite(recordedAt)) return { allow: false, code: "MALFORMED" };
  if (d.state === "CLOSED") return { allow: false, code: "CLOSED" };
  if (d.version !== CONTROL_POLICY_VERSION) return { allow: false, code: "UNSUPPORTED_VERSION" };
  if (!d.actor?.trim() || !d.reason?.trim()) return { allow: false, code: "MALFORMED" };
  const declared = ms(d.expiresAt);
  if (!Number.isFinite(declared)) return { allow: false, code: "MALFORMED" };
  const opened = ms(d.openedAt);
  if (!Number.isFinite(opened)) return { allow: false, code: "MALFORMED" };
  if (Math.abs(opened - recordedAt) > CONTROL_OPENEDAT_TOLERANCE_MS) return { allow: false, code: "STALE_AUTHORIZATION" };
  const effective = Math.min(declared, recordedAt + CONTROL_MAX_WINDOW_MS);
  if (recordedAt > now.getTime() + CONTROL_CLOCK_SKEW_MS) return { allow: false, code: "NOT_YET_VALID" };
  if (now.getTime() >= effective) return { allow: false, code: "EXPIRED" };
  if (d.sources && !d.sources.includes(scope.source)) return { allow: false, code: "OUT_OF_SCOPE" };
  if (d.types && !d.types.includes(scope.type)) return { allow: false, code: "OUT_OF_SCOPE" };
  return { allow: true, effectiveExpiresAt: new Date(effective).toISOString() };
}

export interface ControlEntry {
  action: typeof CONTROL_ACTION;
  projectId: string;
  entityId: string;
  detail: Record<string, unknown>;
}

/** Abre uma janela. Exige responsável e motivo; a duração é limitada a CONTROL_MAX_WINDOW_MS. Nada é enviado por abrir a janela. */
export function buildOpenEntry(input: { projectId: string; actor: string; reason: string; now: Date; durationMs: number; newId: () => string; sources?: string[]; types?: string[] }): ControlEntry {
  if (!input.projectId) throw new Error("projectId obrigatório");
  if (!input.actor.trim() || !input.reason.trim()) throw new Error("responsável e motivo são obrigatórios");
  if (!Number.isFinite(input.durationMs) || input.durationMs <= 0 || input.durationMs > CONTROL_MAX_WINDOW_MS) throw new Error(`duração deve estar entre 1 ms e ${CONTROL_MAX_WINDOW_MS} ms`);
  return {
    action: CONTROL_ACTION,
    projectId: input.projectId,
    entityId: input.newId(),
    detail: {
      state: "OPEN",
      policyVersion: CONTROL_POLICY_VERSION,
      actor: input.actor.trim(),
      reason: input.reason.trim(),
      openedAt: input.now.toISOString(),
      expiresAt: new Date(input.now.getTime() + input.durationMs).toISOString(),
      ...(input.sources ? { sources: input.sources } : {}),
      ...(input.types ? { types: input.types } : {}),
    },
  };
}

/** Fecha (desarma) a janela imediatamente. Idempotente: fechar duas vezes mantém fechado. */
export function buildCloseEntry(input: { projectId: string; actor: string; reason: string; now: Date; newId: () => string }): ControlEntry {
  if (!input.projectId) throw new Error("projectId obrigatório");
  if (!input.actor.trim() || !input.reason.trim()) throw new Error("responsável e motivo são obrigatórios");
  return { action: CONTROL_ACTION, projectId: input.projectId, entityId: input.newId(), detail: { state: "CLOSED", policyVersion: CONTROL_POLICY_VERSION, actor: input.actor.trim(), reason: input.reason.trim(), closedAt: input.now.toISOString() } };
}
