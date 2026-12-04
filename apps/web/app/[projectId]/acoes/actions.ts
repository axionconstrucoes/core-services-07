"use server";

import { revalidatePath } from "next/cache";

import { createSupabaseAdminClient } from "@axion/db/admin";
import { createSupabaseServerClient } from "@axion/db/server";

import { getAppBaseUrl } from "@/lib/app-base-url";
import { getCurrentProjectPermission } from "@/lib/contract-review";
import { isWeeklyReportsEnabled } from "@/lib/feature-flags/weekly-reports";
import { issueEmailAlertActionButtons } from "@/lib/email-actions/issue-tokens";
import { EmailSendError } from "@/lib/email/email-provider";
import { sendSlaEscalationEmail } from "@/lib/email/send-sla-escalation-email";
import { runManualEscalationHook } from "@/lib/whatsapp/hooks";
import { notifyDirectorateWhatsappSafely } from "@/lib/whatsapp/notify-directorate-server";
import { getProject } from "@/lib/data";
import { computeEscalation } from "@/lib/sla/compute-escalation";
import { computeSlaDeadlines } from "@/lib/sla/compute-deadlines";
import { pickDeterministicMatrixRule, resolveBusinessHoursConfig, resolveMatrixRule } from "@/lib/sla/resolve-matrix-rule";
import {
  parseSlaResponsibleSelection,
  type SlaResponsibleSelection,
} from "@/lib/sla/responsible-selection";
import { resolveEscalationDestination } from "@/lib/sla/resolve-escalation-destination";
import { formatSlaMatrixRuleAuditDetail, validateSlaMatrixRuleValues } from "@/lib/sla/validate-matrix-rule";
import { formatDurationBetween } from "@/lib/sla/format-duration";
import { slaAreaLabels } from "@/lib/labels";
import { buildSlaActionUrl } from "@/lib/sla/build-action-url";
import {
  getSlaActions,
  getSlaAreaResponsibles,
  getSlaMatrixRules,
  getSlaProjectSettings,
} from "@/lib/sla/sla-actions-data";
import { isPilotTestCase } from "@/lib/risk-alerts/pilot-test-case";
import type { SlaArea, SlaEscalationLevel, SlaMatrixRule, SlaRiskLevel } from "@/lib/sla/types";
import type {
  AssumeSlaActionState,
  CompleteSlaActionState,
  ConfigureSlaMatrixState,
  ConfigureSlaProjectSettingsState,
  ConfigureSlaResponsiblesState,
  CreateSlaActionState,
  ProcessSlaEscalationsState,
  ReassignSlaActionState,
  StartSlaActionState,
} from "./actions-state";

// Este módulo é "use server" — só pode exportar funções async (Server
// Actions). Tipos e estados iniciais vivem em ./actions-state.ts.

function optionalField(formData: FormData, name: string): string | null {
  const value = String(formData.get(name) ?? "").trim();
  return value || null;
}

function requiredField(formData: FormData, name: string): string {
  const value = optionalField(formData, name);
  if (!value) throw new Error(`Campo obrigatório ausente: ${name}`);
  return value;
}

const RISK_LEVEL_TO_ALERT_SEVERITY: Record<SlaRiskLevel, "BAIXA" | "MEDIA" | "ALTA" | "CRITICA"> = {
  LOW: "BAIXA",
  MEDIUM: "MEDIA",
  HIGH: "ALTA",
  CRITICAL: "CRITICA",
};

const ESCALATION_LEVEL_LABELS: Record<SlaEscalationLevel, string> = {
  RESPONSAVEL: "Nível 1 · Responsável",
  ESCALAO_1: "Nível 2 · Gerência",
  ESCALAO_2: "Nível 2 · Gerência",
  DIRETORIA: "Nível 3 · Diretoria",
};

// ---------------- Criar ação ----------------

// A ação nasce sujeita à matriz: os três prazos do Relógio B são
// calculados aqui, uma única vez, a partir da regra resolvida
// (projeto > default) — nunca recalculados "para trás" se a matriz mudar
// depois (ver migration, colunas assume_due_at/respond_due_at/complete_due_at).
export async function createSlaActionAction(
  _prevState: CreateSlaActionState,
  formData: FormData
): Promise<CreateSlaActionState> {
  const supabase = await createSupabaseServerClient();

  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) {
    return { error: "Sessão expirada. Faça login novamente.", success: false };
  }

  try {
    const projectId = requiredField(formData, "projectId");
    const title = requiredField(formData, "title");
    const description = optionalField(formData, "description") ?? "";
    const riskLevel = requiredField(formData, "riskLevel") as SlaRiskLevel;
    const area = requiredField(formData, "area") as SlaArea;
    const contractualDeadlineRaw = optionalField(formData, "contractualDeadline");
    const origin = (optionalField(formData, "origin") ?? "MANUAL") as
      | "MANUAL"
      | "EXPERT_RECOMMENDATION"
      | "ESG_OBLIGATION"
      | "EVENT"
      | "ACTION_REQUEST"
      | "OTHER";
    const originExpertId = origin === "EXPERT_RECOMMENDATION" ? optionalField(formData, "originExpertId") : null;
    const relatedEventId = optionalField(formData, "relatedEventId");
    const relatedDocumentVersionId = optionalField(formData, "relatedDocumentVersionId");
    const relatedEsgObligationSubmissionId = optionalField(formData, "relatedEsgObligationSubmissionId");
    const relatedActionRequestId = optionalField(formData, "relatedActionRequestId");

    const [matrixRules, areaResponsibles, projectSettings] = await Promise.all([
      getSlaMatrixRules(projectId),
      getSlaAreaResponsibles(projectId),
      getSlaProjectSettings(projectId),
    ]);

    const rule = resolveMatrixRule(matrixRules, riskLevel, area);
    const businessHoursConfig = resolveBusinessHoursConfig(projectSettings, projectId);
    const createdAt = new Date().toISOString();
    const deadlines = computeSlaDeadlines(createdAt, rule, businessHoursConfig);

    const responsibleUserId =
      areaResponsibles.find((r) => r.area === area)?.responsibleDirectUserId ?? null;

    const { error } = await supabase.from("sla_actions").insert({
      project_id: projectId,
      origin,
      origin_expert_id: originExpertId,
      title,
      description,
      risk_level: riskLevel,
      area,
      responsible_user_id: responsibleUserId,
      contractual_deadline: contractualDeadlineRaw,
      assume_due_at: deadlines.assumeDueAt,
      respond_due_at: deadlines.respondDueAt,
      complete_due_at: deadlines.completeDueAt,
      related_event_id: relatedEventId,
      related_document_version_id: relatedDocumentVersionId,
      related_esg_obligation_submission_id: relatedEsgObligationSubmissionId,
      related_action_request_id: relatedActionRequestId,
      created_by_type: "USER",
      created_by_user_id: authData.user.id,
    });

    if (error) {
      return { error: error.message, success: false };
    }

    revalidatePath(`/${projectId}/acoes`);
    return { error: null, success: true };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Falha ao criar ação.", success: false };
  }
}

// ---------------- Operações da ação: assumir / iniciar / concluir / encaminhar ----------------
//
// Gravação por RPC (migration 20261120100000): o banco autoriza ADMINISTRADOR e o RESPONSÁVEL atual (perfil diferente
// de LEITURA), recusa os demais com erro explícito e devolve a linha gravada. Sucesso só é confirmado quando a linha
// voltou com o estado esperado — nunca por ausência de erro (um UPDATE que casa 0 linhas não dá erro).

const SLA_OPERATION_ERRORS: Array<[RegExp, string]> = [
  [/AUTH_REQUIRED/, "Sessão expirada. Faça login novamente."],
  [/PROJECT_ACCESS_DENIED/, "Você não é membro ativo desta obra."],
  [/ACTION_ACCESS_DENIED/, "Somente o responsável atual pela ação ou um ADMINISTRADOR da obra pode registrar esta operação."],
  [/ACTION_NOT_FOUND/, "Ação não encontrada."],
  [/ACTION_CLOSED/, "Esta ação já está concluída ou cancelada."],
  [/RISK_CASE_LINKED/, "Esta ação pertence a um alerta de risco: registre a operação pela página do alerta, que exige as evidências e mantém o caso e a ação sincronizados."],
  [/ACTION_ALREADY_ACKNOWLEDGED/, "Esta ação já foi assumida."],
  [/ACTION_NOT_ACKNOWLEDGED/, "Assuma a ação antes de registrar que está estudando a solução."],
  [/COMPLETION_NOTE_REQUIRED/, "Informe a observação de conclusão."],
  [/RELATED_EVENT_NOT_FOUND/, "O evento vinculado não pertence a esta obra."],
  [/SSMA_ACTION_COMPLETE_VIA_SSMA/, "Esta ação nasceu de uma ação corretiva SSMA de campo. Conclua pelo app SSMA, anexando a foto de evidência (ou a justificativa do administrador)."],
  [/NEW_RESPONSIBLE_REQUIRED/, "Selecione o novo responsável."],
  [/SAME_RESPONSIBLE/, "A pessoa selecionada já é a responsável pela ação."],
  [/NEW_RESPONSIBLE_NOT_ELIGIBLE/, "O novo responsável precisa ser membro ativo desta obra e não pode ter perfil somente leitura."],
  [/FORWARD_REASON_REQUIRED/, "Informe o motivo do encaminhamento (mínimo de 5 caracteres)."],
];

function slaOperationError(error: { message?: string } | null, fallback: string): string {
  const message = error?.message ?? "";
  return SLA_OPERATION_ERRORS.find(([pattern]) => pattern.test(message))?.[1] ?? (message || fallback);
}

type SlaActionRow = { id: string; status: string; responsible_user_id: string | null };

/** Confirma a persistência: a RPC devolveu a linha da ação pedida, no estado esperado. */
function persisted(data: unknown, actionId: string, expect: (row: SlaActionRow) => boolean): boolean {
  const row = (Array.isArray(data) ? data[0] : data) as SlaActionRow | null | undefined;
  return Boolean(row && row.id === actionId && expect(row));
}

const NOT_PERSISTED = "A operação não foi confirmada pelo banco de dados. Nada foi alterado; atualize a página e tente novamente.";

export async function assumeSlaActionAction(
  _prevState: AssumeSlaActionState,
  formData: FormData
): Promise<AssumeSlaActionState> {
  const supabase = await createSupabaseServerClient();
  try {
    const projectId = requiredField(formData, "projectId");
    const actionId = requiredField(formData, "actionId");
    // "Isso interrompe apenas o SLA de assumir, não necessariamente o prazo de conclusão" (seção 8) — por isso o status
    // vira ACKNOWLEDGED, nunca IN_PROGRESS/COMPLETED aqui.
    const { data, error } = await supabase.rpc("sla_action_assume", { p_action_id: actionId });
    if (error) return { error: slaOperationError(error, "Falha ao assumir ação."), success: false };
    if (!persisted(data, actionId, (row) => row.status === "ACKNOWLEDGED")) return { error: NOT_PERSISTED, success: false };
    revalidatePath(`/${projectId}/acoes`);
    return { error: null, success: true };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Falha ao assumir ação.", success: false };
  }
}

// ---------------- Iniciar ação ("Estudando solução") ----------------

export async function startSlaActionAction(
  _prevState: StartSlaActionState,
  formData: FormData
): Promise<StartSlaActionState> {
  const supabase = await createSupabaseServerClient();
  try {
    const projectId = requiredField(formData, "projectId");
    const actionId = requiredField(formData, "actionId");
    const { data, error } = await supabase.rpc("sla_action_start", { p_action_id: actionId });
    if (error) return { error: slaOperationError(error, "Falha ao iniciar ação."), success: false };
    if (!persisted(data, actionId, (row) => row.status === "IN_PROGRESS")) return { error: NOT_PERSISTED, success: false };
    revalidatePath(`/${projectId}/acoes`);
    return { error: null, success: true };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Falha ao iniciar ação.", success: false };
  }
}

// ---------------- Concluir ação ----------------

export async function completeSlaActionAction(
  _prevState: CompleteSlaActionState,
  formData: FormData
): Promise<CompleteSlaActionState> {
  const supabase = await createSupabaseServerClient();
  try {
    const projectId = requiredField(formData, "projectId");
    const actionId = requiredField(formData, "actionId");
    const completionNote = requiredField(formData, "completionNote");
    const { data, error } = await supabase.rpc("sla_action_complete", {
      p_action_id: actionId,
      p_completion_note: completionNote,
      p_related_event_id: optionalField(formData, "relatedEventId"),
      p_related_document_version_id: optionalField(formData, "relatedDocumentVersionId"),
    });
    if (error) return { error: slaOperationError(error, "Falha ao concluir ação."), success: false };
    if (!persisted(data, actionId, (row) => row.status === "COMPLETED")) return { error: NOT_PERSISTED, success: false };
    revalidatePath(`/${projectId}/acoes`);
    return { error: null, success: true };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Falha ao concluir ação.", success: false };
  }
}

// ---------------- Encaminhar ação (ENVIAR PARA / direcionar) ----------------
//
// Responsável atual (com motivo) ou ADMINISTRADOR. Prazos e escalonamento originais são mantidos (o banco não toca neles).

export async function reassignSlaActionAction(
  _prevState: ReassignSlaActionState,
  formData: FormData
): Promise<ReassignSlaActionState> {
  const supabase = await createSupabaseServerClient();
  try {
    const projectId = requiredField(formData, "projectId");
    const actionId = requiredField(formData, "actionId");
    const newResponsibleUserId = requiredField(formData, "newResponsibleUserId");
    const { data, error } = await supabase.rpc("sla_action_forward", {
      p_action_id: actionId,
      p_new_responsible_user_id: newResponsibleUserId,
      p_reason: optionalField(formData, "reason"),
    });
    if (error) return { error: slaOperationError(error, "Falha ao encaminhar ação."), success: false };
    if (!persisted(data, actionId, (row) => row.responsible_user_id === newResponsibleUserId)) return { error: NOT_PERSISTED, success: false };
    revalidatePath(`/${projectId}/acoes`);
    return { error: null, success: true };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Falha ao encaminhar ação.", success: false };
  }
}

// ---------------- Configurar matriz de SLA (ADMINISTRADOR) ----------------
//
// Escrita já é bloqueada por RLS para quem não é ADMINISTRADOR
// (sla_matrix_rules_write_admin_only, has_project_permission(project_id,
// 'ADMIN'), migration 20260822054900) — mas a checagem explícita abaixo
// dá um erro claro em vez de deixar a mensagem crua do Postgres vazar
// para a UI, e é a "autorização revalidada no servidor" pedida (nunca
// confia só na UI ter ocultado o formulário). Só altera
// sla_matrix_rules — nunca sla_actions já criadas (nenhum recálculo
// retroativo: ações existentes mantêm os prazos já computados no
// momento em que foram criadas).
export async function configureSlaMatrixRuleAction(
  _prevState: ConfigureSlaMatrixState,
  formData: FormData
): Promise<ConfigureSlaMatrixState> {
  const supabase = await createSupabaseServerClient();

  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) {
    return { error: "Sessão expirada. Faça login novamente.", success: false };
  }

  try {
    const projectId = requiredField(formData, "projectId");
    const riskLevel = requiredField(formData, "riskLevel");
    const area = optionalField(formData, "area");
    const timeUnit = requiredField(formData, "timeUnit");
    const assumeDeadlineValue = Number(requiredField(formData, "assumeDeadlineValue"));
    const respondDeadlineValueRaw = optionalField(formData, "respondDeadlineValue");
    const completeDeadlineValueRaw = optionalField(formData, "completeDeadlineValue");
    const escalation2AfterValue = Number(requiredField(formData, "escalation2AfterValue"));
    const boardAfterValue = Number(requiredField(formData, "boardAfterValue"));
    const respondDeadlineValue = respondDeadlineValueRaw ? Number(respondDeadlineValueRaw) : null;
    const completeDeadlineValue = completeDeadlineValueRaw ? Number(completeDeadlineValueRaw) : null;
    const notifyByEmail = formData.get("notifyByEmail") === "on";
    const requiresAcknowledgmentConfirmation = formData.get("requiresAcknowledgmentConfirmation") === "on";
    const requiresDelayJustification = formData.get("requiresDelayJustification") === "on";

    // Autorização revalidada no servidor — nunca confia só em RLS
    // devolver um erro genérico, nem em o formulário estar oculto na UI.
    const permission = await getCurrentProjectPermission(projectId);
    if (permission !== "ADMINISTRADOR") {
      return { error: "Edição da Matriz de SLA exige permissão ADMINISTRADOR.", success: false };
    }

    const validation = validateSlaMatrixRuleValues({
      assumeDeadlineValue,
      respondDeadlineValue,
      completeDeadlineValue,
      escalation2AfterValue,
      boardAfterValue,
    });
    if (!validation.valid) {
      return { error: validation.error, success: false };
    }

    // "Anterior" para a auditoria e alvo da gravação: a regra EFETIVA para
    // a chave (projeto, risco, área) escolhida pelo MESMO desempate
    // determinístico usado no cálculo de prazos (pickDeterministicMatrixRule).
    // Antes, para a regra geral (area = null), o upsert com onConflict
    // "project_id,risk_level,area" NUNCA colidia (NULLs são distintos no
    // índice único) e gravava uma linha NOVA — que não era a aplicada pelos
    // prazos. Agora: existe linha efetiva => UPDATE por id; não existe =>
    // INSERT. Duplicatas antigas não são apagadas nem desativadas aqui.
    // .is("area", null) para o caso genérico — .eq() com null nunca bate.
    const existingQuery = supabase
      .from("sla_matrix_rules")
      .select(
        "id,project_id,risk_level,area,active,created_at,time_unit,assume_deadline_value,respond_deadline_value,complete_deadline_value,escalation_2_after_value,board_after_value,notify_by_email,requires_acknowledgment_confirmation,requires_delay_justification"
      )
      .eq("project_id", projectId)
      .eq("risk_level", riskLevel)
      .eq("active", true);
    const { data: existingRows, error: existingError } = await (area
      ? existingQuery.eq("area", area)
      : existingQuery.is("area", null));
    if (existingError) {
      return { error: existingError.message, success: false };
    }
    const existing = (existingRows ?? []) as Array<Record<string, unknown> & { id: string; created_at: string | null }>;
    const { selected } = pickDeterministicMatrixRule(
      existing.map((row) => ({ id: row.id, createdAt: row.created_at }) as unknown as SlaMatrixRule)
    );
    const previousRow = selected ? (existing.find((row) => row.id === selected.id) ?? null) : null;
    // Só os valores da regra entram no "Anterior" da auditoria (mesmo formato de antes).
    const previousValues = previousRow
      ? {
          time_unit: previousRow.time_unit,
          assume_deadline_value: previousRow.assume_deadline_value,
          respond_deadline_value: previousRow.respond_deadline_value,
          complete_deadline_value: previousRow.complete_deadline_value,
          escalation_2_after_value: previousRow.escalation_2_after_value,
          board_after_value: previousRow.board_after_value,
          notify_by_email: previousRow.notify_by_email,
          requires_acknowledgment_confirmation: previousRow.requires_acknowledgment_confirmation,
          requires_delay_justification: previousRow.requires_delay_justification,
        }
      : null;

    const values = {
      time_unit: timeUnit,
      assume_deadline_value: assumeDeadlineValue,
      respond_deadline_value: respondDeadlineValue,
      complete_deadline_value: completeDeadlineValue,
      escalation_2_after_value: escalation2AfterValue,
      board_after_value: boardAfterValue,
      notify_by_email: notifyByEmail,
      requires_acknowledgment_confirmation: requiresAcknowledgmentConfirmation,
      requires_delay_justification: requiresDelayJustification,
      is_default: false,
      active: true,
      updated_by_user_id: authData.user.id,
    };

    const { error } = previousRow
      ? await supabase
          .from("sla_matrix_rules")
          .update({ ...values, updated_at: new Date().toISOString() })
          .eq("id", previousRow.id)
      : await supabase.from("sla_matrix_rules").insert({
          project_id: projectId,
          risk_level: riskLevel,
          area,
          ...values,
        });

    if (error) {
      return { error: error.message, success: false };
    }

    // Auditoria com valores anteriores e novos — admin client só para
    // este INSERT (mesmo padrão de send-contract-alert-email.ts:
    // audit_log_entries não tem policy de INSERT para authenticated,
    // só é gravável via RPCs SECURITY DEFINER ou, aqui, pelo admin
    // client; a escrita em sla_matrix_rules em si continua 100% sob RLS
    // normal, autorização já revalidada acima).
    const admin = createSupabaseAdminClient();
    await admin.from("audit_log_entries").insert({
      project_id: projectId,
      actor_type: "USER",
      actor_user_id: authData.user.id,
      actor_label: null,
      action: "SLA_MATRIX_RULE_UPDATED",
      entity_type: "SLA_MATRIX_RULE",
      entity_id: `${projectId}:${riskLevel}:${area ?? "GLOBAL"}`,
      detail: formatSlaMatrixRuleAuditDetail(riskLevel, previousValues, {
        time_unit: timeUnit,
        assume_deadline_value: assumeDeadlineValue,
        respond_deadline_value: respondDeadlineValue,
        complete_deadline_value: completeDeadlineValue,
        escalation_2_after_value: escalation2AfterValue,
        board_after_value: boardAfterValue,
        notify_by_email: notifyByEmail,
        requires_acknowledgment_confirmation: requiresAcknowledgmentConfirmation,
        requires_delay_justification: requiresDelayJustification,
      }),
    });

    revalidatePath(`/${projectId}/acoes/configuracao`);
    return { error: null, success: true };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Falha ao salvar regra de SLA.", success: false };
  }
}

// ---------------- Configurar responsáveis por área (ADMIN) ----------------

export async function configureSlaAreaResponsiblesAction(
  _prevState: ConfigureSlaResponsiblesState,
  formData: FormData
): Promise<ConfigureSlaResponsiblesState> {
  const supabase = await createSupabaseServerClient();

  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) {
    return { error: "Sessão expirada. Faça login novamente.", success: false };
  }

  try {
    const projectId = requiredField(formData, "projectId");
    const area = requiredField(formData, "area");
    if ((await getCurrentProjectPermission(projectId)) !== "ADMINISTRADOR") {
      return { error: "Apenas administradores podem alterar a matriz de responsáveis.", success: false };
    }

    const responsibleDirect = parseSlaResponsibleSelection(optionalField(formData, "responsibleDirectUserId"));
    const secondaryResponsible = parseSlaResponsibleSelection(optionalField(formData, "secondaryResponsibleUserId"));
    const escalation1 = parseSlaResponsibleSelection(optionalField(formData, "escalation1UserId"));
    const board = parseSlaResponsibleSelection(optionalField(formData, "boardUserId"));

    if (secondaryResponsible && area !== "ENGENHARIA" && area !== "PLANEJAMENTO") {
      return {
        error: "O corresponsável adicional só pode ser definido para Engenharia ou Planejamento.",
        success: false,
      };
    }

    if (
      secondaryResponsible &&
      responsibleDirect &&
      secondaryResponsible.kind === responsibleDirect.kind &&
      secondaryResponsible.id === responsibleDirect.id
    ) {
      return { error: "Selecione pessoas diferentes como responsável e corresponsável.", success: false };
    }

    const selections = [responsibleDirect, secondaryResponsible, escalation1, board].filter(
      (selection): selection is SlaResponsibleSelection => selection !== null
    );
    const memberIds = Array.from(new Set(selections.filter((selection) => selection.kind === "member").map((selection) => selection.id)));
    const invitationIds = Array.from(new Set(selections.filter((selection) => selection.kind === "invitation").map((selection) => selection.id)));

    if (memberIds.length > 0) {
      const { data, error: membersError } = await supabase
        .from("project_memberships")
        .select("user_id")
        .eq("project_id", projectId)
        .eq("status", "ACTIVE")
        .in("user_id", memberIds);
      if (membersError || (data?.length ?? 0) !== memberIds.length) {
        return { error: "Um dos usuários selecionados não está ativo neste projeto.", success: false };
      }
    }

    if (invitationIds.length > 0) {
      const { data, error: invitationsError } = await supabase
        .from("project_member_invitations")
        .select("id")
        .eq("project_id", projectId)
        .eq("status", "PENDING")
        .in("id", invitationIds);
      if (invitationsError || (data?.length ?? 0) !== invitationIds.length) {
        return { error: "Um dos pré-cadastros selecionados não está mais aguardando o primeiro login.", success: false };
      }
    }

    const memberId = (selection: SlaResponsibleSelection | null) => selection?.kind === "member" ? selection.id : null;
    const invitationId = (selection: SlaResponsibleSelection | null) => selection?.kind === "invitation" ? selection.id : null;

    const { error } = await supabase.from("sla_area_responsibles").upsert(
      {
        project_id: projectId,
        area,
        responsible_direct_user_id: memberId(responsibleDirect),
        responsible_direct_invitation_id: invitationId(responsibleDirect),
        secondary_responsible_user_id: memberId(secondaryResponsible),
        secondary_responsible_invitation_id: invitationId(secondaryResponsible),
        escalation_1_user_id: memberId(escalation1),
        escalation_1_invitation_id: invitationId(escalation1),
        // Campo legado do antigo modelo de quatro níveis. A matriz atual
        // usa Nível 1, Nível 2 e Nível 3, portanto este valor é limpo.
        escalation_2_user_id: null,
        board_user_id: memberId(board),
        board_invitation_id: invitationId(board),
        updated_by_user_id: authData.user.id,
      },
      { onConflict: "project_id,area" }
    );

    if (error) {
      return { error: error.message, success: false };
    }

    revalidatePath(`/${projectId}/acoes/configuracao`);
    revalidatePath(`/${projectId}/usuarios`);
    return { error: null, success: true };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : "Falha ao salvar responsáveis da área.",
      success: false,
    };
  }
}

// ---------------- Motor de escalonamento (determinístico) ----------------

/**
 * Varre as ações abertas do projeto e aplica o motor determinístico
 * (computeEscalation) — nunca decide via IA se um prazo expirou (seção
 * 10). Qualquer membro do projeto pode disparar a varredura (é só
 * "verificar se o tempo passou", não uma decisão privilegiada) — a
 * autoridade real de que a transição é válida está na RPC
 * escalate_sla_action (concorrência otimista, nunca duplica
 * escalonamento). Cada e-mail de escalonamento é melhor-esforço: uma
 * falha de envio não impede as demais ações de serem escaladas.
 */
export async function processSlaEscalationsAction(
  _prevState: ProcessSlaEscalationsState,
  formData: FormData
): Promise<ProcessSlaEscalationsState> {
  const supabase = await createSupabaseServerClient();

  try {
    const projectId = requiredField(formData, "projectId");

    const [actions, matrixRules, areaResponsibles, project, projectSettings] = await Promise.all([
      getSlaActions(projectId),
      getSlaMatrixRules(projectId),
      getSlaAreaResponsibles(projectId),
      getProject(projectId),
      getSlaProjectSettings(projectId),
    ]);

    const businessHoursConfig = resolveBusinessHoursConfig(projectSettings, projectId);
    const now = new Date().toISOString();
    const openActions = actions.filter((a) => a.status !== "COMPLETED" && a.status !== "CANCELLED");

    let escalatedCount = 0;
    const baseUrl = getAppBaseUrl();

    // Ações vinculadas a um alerta de risco: a ENTREGA do e-mail passa pela
    // outbox comum (mesma idempotency_key do motor horário e das ações
    // humanas) — o botão manual nunca gera um segundo e-mail. Sem a feature
    // (tabelas novas ausentes), o fluxo antigo continua intacto.
    const riskCaseByActionId = new Map<string, string>();
    const closedRiskCaseActionIds = new Set<string>();
    if (isWeeklyReportsEnabled() && openActions.length > 0) {
      const { data: linked } = await supabase
        .from("risk_alert_cases")
        .select("id,sla_action_id,title,reference,status,state")
        .eq("project_id", projectId)
        .in("sla_action_id", openActions.map((a) => a.id));
      for (const row of linked ?? []) {
        if (!row.sla_action_id) continue;
        // Caso encerrado (origem fechou) ou resolvido: o ciclo de risco já não o trata; escalar a ação geraria cobrança
        // de algo encerrado. A ação fica como está; a divergência é tratada pela página do alerta.
        if (row.status === "CLOSED" || row.state === "RESOLVED") closedRiskCaseActionIds.add(row.sla_action_id as string);
        // Caso de TESTE do piloto nunca entra no escalonamento manual por e-mail.
        else if (!isPilotTestCase({ title: row.title as string | null, reference: row.reference as string | null })) riskCaseByActionId.set(row.sla_action_id as string, row.id as string);
      }
    }

    for (const action of openActions) {
      if (closedRiskCaseActionIds.has(action.id)) continue;
      const rule = resolveMatrixRule(matrixRules, action.riskLevel, action.area);
      const result = computeEscalation({
        status: action.status,
        currentEscalationLevel: action.currentEscalationLevel,
        assumeDueAt: action.assumeDueAt,
        respondDueAt: action.respondDueAt,
        completeDueAt: action.completeDueAt,
        acknowledgedAt: action.acknowledgedAt,
        completedAt: action.completedAt,
        contractualDeadline: action.contractualDeadline,
        now,
        rule,
        businessHoursConfig,
      });

      if (!result.shouldEscalate || !result.reason) {
        continue;
      }

      const responsibles = areaResponsibles.find((item) => item.area === action.area);
      const destination = resolveEscalationDestination(result.recommendedLevel, responsibles, {
        actionResponsibleUserId: action.responsibleUserId,
        currentLevel: action.currentEscalationLevel,
      });

      const { error: escalateError } = await supabase.rpc("escalate_sla_action", {
        p_action_id: action.id,
        p_expected_current_level: action.currentEscalationLevel,
        p_new_level: destination.level,
        p_reason: result.reason,
      });

      if (escalateError) {
        // Outra chamada concorrente pode já ter escalado esta ação —
        // não interrompe a varredura das demais.
        continue;
      }

      escalatedCount += 1;

      if (rule.notifyByEmail && project && riskCaseByActionId.has(action.id)) {
        // Origem MANUAL na outbox; envio pelo worker; chave idêntica ao motor.
        if (destination.userId) {
          const { data: enqueued, error: enqueueError } = await supabase.rpc("enqueue_manual_escalation_email", {
            p_action_id: action.id,
            p_level: destination.level,
            p_recipient_user_id: destination.userId,
          });
          if (enqueueError) throw new Error(`Falha ao enfileirar escalonamento: ${enqueueError.message}`);
          // A RPC só enfileira com risk_alert_case vinculado; se o caso sumiu
          // entre a consulta e a chamada, a ação volta ao fluxo antigo abaixo.
          if ((enqueued as { skipped?: string } | null)?.skipped !== "NO_RISK_ALERT_CASE") continue;
        } else {
          continue;
        }
      }

      // WhatsApp SIMULADO (desligado por padrão), só CRÍTICO que chegou à Diretoria. Este ponto só é alcançado quando a ação NÃO
      // está vinculada a um alerta de risco (esse caso segue pela outbox e é tratado no ciclo), então não há envio duplicado.
      await runManualEscalationHook(
        {
          projectId,
          projectName: project?.name ?? null,
          recipientUserId: destination.userId ?? null,
          actionId: action.id,
          actionTitle: action.title,
          actionUrl: buildSlaActionUrl(baseUrl, projectId, action.id),
          riskLevel: action.riskLevel,
          newLevel: destination.level,
        },
        notifyDirectorateWhatsappSafely
      ).catch(() => false); // o canal nunca interrompe a varredura de escalonamentos

      if (rule.notifyByEmail && project) {
        const notifiedUserId = destination.userId;

        if (notifiedUserId) {
          const { data: recipientProfile } = await supabase
            .from("profiles")
            .select("email,name")
            .eq("id", notifiedUserId)
            .maybeSingle();

          if (recipientProfile?.email) {
            try {
              // Fail-closed só para os botões de ação — ver comentário
              // equivalente em ledger/[eventId]/send-alert-actions.ts.
              const actionButtons = await issueEmailAlertActionButtons({
                projectId,
                alertKind: "SLA_ACTION",
                alertId: action.id,
                intendedRecipientEmail: recipientProfile.email,
              }).catch(() => []);

              await sendSlaEscalationEmail({
                projectId,
                actionId: action.id,
                recipientEmail: recipientProfile.email,
                email: {
                  recipientName: recipientProfile.name ?? null,
                  projectName: project.name,
                  severity: RISK_LEVEL_TO_ALERT_SEVERITY[action.riskLevel],
                  actionTitle: action.title,
                  areaLabel: slaAreaLabels[action.area],
                  currentResponsibleName: action.responsibleName,
                  originalDeadline: action.assumeDueAt,
                  overdueBy: formatDurationBetween(action.assumeDueAt, now),
                  previousLevelLabel: ESCALATION_LEVEL_LABELS[action.currentEscalationLevel],
                  escalationLevelLabel: ESCALATION_LEVEL_LABELS[destination.level],
                  recommendedAction: result.reasons[result.reasons.length - 1] ?? null,
                  eventUrl: buildSlaActionUrl(baseUrl, projectId, action.id),
                  actionButtons,
                },
              });
            } catch (emailError) {
              if (!(emailError instanceof EmailSendError)) {
                throw emailError;
              }
              // Falha de envio não desfaz o escalonamento já aplicado —
              // ele já está correto/auditado no banco.
            }
          }
        }
      }
    }

    revalidatePath(`/${projectId}/acoes`);
    return { error: null, escalatedCount };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : "Falha ao processar escalonamentos.",
      escalatedCount: 0,
    };
  }
}

// ---------------- Configurar timezone/expediente do projeto (ADMIN) ----------------

// Correção de timezone: o cálculo de horário útil nunca usa UTC como
// horário comercial — America/Sao_Paulo é o default institucional
// (ver apps/web/lib/sla/time-units.ts), configurável por projeto aqui.
export async function configureSlaProjectSettingsAction(
  _prevState: ConfigureSlaProjectSettingsState,
  formData: FormData
): Promise<ConfigureSlaProjectSettingsState> {
  const supabase = await createSupabaseServerClient();

  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) {
    return { error: "Sessão expirada. Faça login novamente.", success: false };
  }

  try {
    const projectId = requiredField(formData, "projectId");
    const timezone = requiredField(formData, "timezone");
    const businessDayStartHour = Number(requiredField(formData, "businessDayStartHour"));
    const businessDayEndHour = Number(requiredField(formData, "businessDayEndHour"));

    // Valida o identificador IANA antes de gravar — nunca deixa o banco
    // aceitar um valor que o motor de SLA não conseguiria interpretar
    // depois (Intl.DateTimeFormat lança para timezone inválida).
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    } catch {
      return { error: `Timezone inválida: "${timezone}". Use um identificador IANA (ex.: America/Sao_Paulo).`, success: false };
    }

    const { error } = await supabase.from("sla_project_settings").upsert(
      {
        project_id: projectId,
        timezone,
        business_day_start_hour: businessDayStartHour,
        business_day_end_hour: businessDayEndHour,
        updated_by_user_id: authData.user.id,
      },
      { onConflict: "project_id" }
    );

    if (error) {
      return { error: error.message, success: false };
    }

    revalidatePath(`/${projectId}/acoes/configuracao`);
    return { error: null, success: true };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : "Falha ao salvar timezone/expediente do projeto.",
      success: false,
    };
  }
}
