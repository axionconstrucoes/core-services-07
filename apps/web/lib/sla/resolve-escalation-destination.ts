import type { SlaAreaResponsibles, SlaEscalationLevel } from "./types";

export interface ResolvedEscalationDestination {
  level: SlaEscalationLevel;
  userId: string | null;
  /**
   * true quando não há nível superior VÁLIDO (REV.07.2): o destino seria o próprio responsável (escalonamento circular)
   * ou não existe ninguém cadastrado. O nível é registrado, mas NÃO há destinatário/e-mail — o caso segue pendente até a resolução.
   */
  limitReached?: boolean;
  /** true quando o destino coincide com quem já foi notificado no nível anterior (Gestor = Diretoria): sem e-mail equivalente duplicado. */
  sameRecipientAsPreviousLevel?: boolean;
}

export interface ResolveEscalationOptions {
  /** Responsável efetivo da ação (default: responsável direto da área). Nunca é destino do próprio escalonamento. */
  actionResponsibleUserId?: string | null;
  /** Nível atual da ação antes do escalonamento — evita repetir o e-mail quando Gestor e Diretoria são a mesma pessoa. */
  currentLevel?: SlaEscalationLevel;
  /**
   * Alternativa B (REV.07.3; recomendada para ratificação; padrão = false = alternativa A, comportamento aprovado do piloto):
   * quando Gestor e Diretoria são a mesma pessoa e o Gestor já foi notificado, NÃO envia a segunda mensagem equivalente.
   * O escalonamento e a auditoria continuam; agravamento real (prazo contratual perdido, nova evidência) continua notificando.
   */
  suppressEquivalentRecipient?: boolean;
  /** Motivo do escalonamento (distingue agravamento real de mera passagem de prazo). */
  reason?: string | null;
}

/**
 * Resolve o nível efetivo antes de gravar/enviar um escalonamento.
 * Cadeia única de três níveis: RESPONSAVEL -> ESCALAO_1 -> DIRETORIA.
 * ESCALAO_2 permanece aceito apenas em registros antigos (leitura):
 * nunca é destino de um novo escalonamento — quando ainda aparece como
 * nível recomendado/atual, o destino é a DIRETORIA (Nível 3), com o
 * mesmo resultado no caminho automático e no manual.
 *
 * REV.07.2: nunca escala o caso para o próprio responsável (circularidade) e nunca duplica o e-mail quando Gestor = Diretoria.
 */
export function resolveEscalationDestination(
  recommendedLevel: SlaEscalationLevel,
  responsibles: SlaAreaResponsibles | undefined,
  options: ResolveEscalationOptions = {}
): ResolvedEscalationDestination {
  const owner = options.actionResponsibleUserId ?? responsibles?.responsibleDirectUserId ?? null;
  // Piloto de um único humano (N1 = N2 = N3 configurados EXPLICITAMENTE para a mesma pessoa; fixture aprovada de test-pilot-delivery-override):
  // o auto-escalonamento é a configuração desejada e continua permitido. Sem nível superior configurado (ou Diretoria = responsável sem Gestor),
  // o destino seria o próprio responsável: escalonamento circular, bloqueado.
  const singleHumanPilot = Boolean(owner) && responsibles?.escalation1UserId === owner && responsibles?.boardUserId === owner;
  const valid = (userId: string | null | undefined): userId is string => Boolean(userId) && (userId !== owner || singleHumanPilot);

  if (recommendedLevel === "ESCALAO_1") {
    if (valid(responsibles?.escalation1UserId)) {
      return { level: "ESCALAO_1", userId: responsibles!.escalation1UserId! };
    }
    // Sem gestor intermediário válido: próximo nível válido (Diretoria).
    if (valid(responsibles?.boardUserId)) {
      return { level: "DIRETORIA", userId: responsibles!.boardUserId! };
    }
    // Sem nível superior válido (responsável = Diretoria, ou área sem gestor/diretoria): registra o limite, sem destinatário.
    return { level: "DIRETORIA", userId: null, limitReached: true };
  }

  if (recommendedLevel === "ESCALAO_2" || recommendedLevel === "DIRETORIA") {
    // escalation_2_user_id (legado) é ignorado: novos fluxos nunca criam ESCALAO_2.
    const board = responsibles?.boardUserId ?? null;
    if (!valid(board)) return { level: "DIRETORIA", userId: null, limitReached: true };
    // Gestor = Diretoria (mesma pessoa). Alternativa A (padrão, aprovada no piloto): uma mensagem por etapa, rótulos distintos
    // (test-pilot-level-overrides, caso 6). Alternativa B (opt-in): suprime a segunda mensagem equivalente.
    const sameAsLevel2 = options.currentLevel === "ESCALAO_1" && responsibles?.escalation1UserId === board;
    const realWorsening = options.reason === "CONTRACTUAL_DEADLINE_MISSED" || options.reason === "NEW_EVIDENCE_INCREASED_RISK";
    if (options.suppressEquivalentRecipient && sameAsLevel2 && !realWorsening) {
      return { level: "DIRETORIA", userId: null, sameRecipientAsPreviousLevel: true };
    }
    return { level: "DIRETORIA", userId: board };
  }

  return { level: recommendedLevel, userId: responsibles?.responsibleDirectUserId ?? null };
}
