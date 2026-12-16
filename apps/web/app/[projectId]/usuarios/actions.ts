"use server";

// Server Actions de "Usuários & Permissões". Toda escrita passa pelo
// client de sessão (createSupabaseServerClient) — nunca service-role —
// chamando as RPCs SECURITY DEFINER oficiais (find_profile_by_email,
// add_project_member, set_project_member_status), que já validam
// ADMINISTRADOR ativo internamente. Nenhum INSERT/UPDATE direto em
// project_memberships/profiles é feito aqui.

import { revalidatePath } from "next/cache";
import { createSupabaseServerClient } from "@axion/db/server";
import { getCurrentProjectPermission } from "@/lib/contract-review";
import { getProjectMembers } from "@/lib/data";
import { getAddableProfiles } from "@/lib/users/addable-profiles";
import { planParticipantChanges, type MemberInput } from "@/lib/users/participant-selection";
import { loadDirectory } from "@/lib/directory/load-directory";
import { runPreRegistrationBatch } from "@/lib/directory/preregister-batch";
import type {
  AddProjectMemberState,
  FoundProfile,
  PreRegisterMemberState,
  DirectoryBatchState,
  SaveParticipantsState,
  SearchProfileState,
  SetMemberJobTitleState,
  SetMemberStatusState,
  SetMemberWhatsappContactState,
  UpdateMemberPermissionState,
} from "./actions-state";

const AXION_EMAIL_DOMAIN = "@axion.com.br";

// Papéis permitidos ao adicionar um novo membro (LEITURA deliberadamente
// fora — o formulário só oferece ADMINISTRADOR/GERENTE/COLABORADOR, exatamente
// como especificado). GERENTE, não GESTOR: toda inclusão nova usa o nome
// atual do papel (mesma autorização — ver ProjectPermission em @axion/types).
// O RPC add_project_member também valida isto no servidor (aceitando
// GESTOR e GERENTE) — este allowlist é só para uma mensagem de erro mais
// clara antes de round-trip até o banco.
const ALLOWED_NEW_MEMBER_PERMISSIONS = ["ADMINISTRADOR", "GERENTE", "COLABORADOR"] as const;

// Os papéis reais do banco (seção 6 — "não reintroduzir ADMIN/EDITOR/VIEWER").
// GESTOR e GERENTE lado a lado: membros existentes com GESTOR (nunca
// convertidos) continuam podendo ser editados para qualquer papel,
// GERENTE incluso.
const ALL_PERMISSIONS = ["ADMINISTRADOR", "GESTOR", "GERENTE", "COLABORADOR", "LEITURA"] as const;

const ALLOWED_AREAS = [
  "DIRETORIA",
  "ADMINISTRATIVO",
  "COMERCIAL",
  "FINANCEIRO",
  "ENGENHARIA",
  "ORÇAMENTO",
  "JURÍDICO",
  "PLANEJAMENTO",
  "COMPRAS",
  "SSMA/ESG",
] as const;

function requiredField(formData: FormData, name: string): string {
  const value = String(formData.get(name) ?? "").trim();
  if (!value) throw new Error(`Campo obrigatório ausente: ${name}`);
  return value;
}

function optionalField(formData: FormData, name: string): string | null {
  const value = String(formData.get(name) ?? "").trim();
  return value || null;
}

// Busca por e-mail completo @axion.com.br via a RPC oficial
// find_profile_by_email — mesma proteção contra enumeração já embutida
// nela (exige ADMINISTRADOR do projeto, só igualdade exata, só domínio
// corporativo). Não existe, hoje, uma RPC de busca parcial por nome sem
// nova migration — deliberadamente fora do escopo desta tarefa ("não
// altere banco/migrations"); buscar por nome parcial não é suportado
// ainda.
export async function searchProfileForMembershipAction(
  _prevState: SearchProfileState,
  formData: FormData
): Promise<SearchProfileState> {
  const supabase = await createSupabaseServerClient();
  const projectId = requiredField(formData, "projectId");
  const query = requiredField(formData, "query").toLowerCase();

  if (!query.includes("@") || !query.endsWith(AXION_EMAIL_DOMAIN)) {
    return {
      error: `Busque pelo e-mail completo @axion.com.br (busca por nome parcial ainda não é suportada).`,
      result: null,
      searchedEmail: query,
      notFound: false,
    };
  }

  const { data, error } = await supabase.rpc("find_profile_by_email", {
    p_project_id: projectId,
    p_email: query,
  });

  if (error) {
    return { error: error.message, result: null, searchedEmail: query, notFound: false };
  }

  const row = (data as { id: string; name: string; avatar_initials: string }[] | null)?.[0] ?? null;

  if (!row) {
    return {
      error: "Nenhum profile encontrado para este e-mail. O usuário precisa ter feito o primeiro login no ACC — ou pode ser pré-cadastrado abaixo.",
      result: null,
      searchedEmail: query,
      notFound: true,
    };
  }

  const { data: existingMembership, error: membershipError } = await supabase
    .from("project_memberships")
    .select("user_id")
    .eq("project_id", projectId)
    .eq("user_id", row.id)
    .maybeSingle();

  if (membershipError) {
    return { error: membershipError.message, result: null, searchedEmail: query, notFound: false };
  }

  const found: FoundProfile = {
    id: row.id,
    name: row.name,
    avatarInitials: row.avatar_initials,
    alreadyMember: existingMembership !== null,
  };

  return {
    error: found.alreadyMember ? "Este usuário já pertence a este projeto." : null,
    result: found,
    searchedEmail: query,
    notFound: false,
  };
}

export async function addProjectMemberAction(
  _prevState: AddProjectMemberState,
  formData: FormData
): Promise<AddProjectMemberState> {
  const supabase = await createSupabaseServerClient();

  try {
    const projectId = requiredField(formData, "projectId");
    const userId = requiredField(formData, "userId");
    const permission = requiredField(formData, "permission");
    const area = requiredField(formData, "area");

    if (!ALLOWED_NEW_MEMBER_PERMISSIONS.includes(permission as (typeof ALLOWED_NEW_MEMBER_PERMISSIONS)[number])) {
      throw new Error(`Papel inválido: ${permission}.`);
    }

    if (!ALLOWED_AREAS.includes(area as (typeof ALLOWED_AREAS)[number])) {
      throw new Error(`Área inválida: ${area}.`);
    }

    const { error } = await supabase.rpc("add_project_member", {
      p_project_id: projectId,
      p_user_id: userId,
      p_permission: permission,
      p_area: area,
    });

    if (error) {
      throw new Error(error.message);
    }

    revalidatePath(`/${projectId}/usuarios`);
    return { error: null, success: true };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : "Falha ao adicionar usuário ao projeto.",
      success: false,
    };
  }
}

export async function setMemberStatusAction(
  _prevState: SetMemberStatusState,
  formData: FormData
): Promise<SetMemberStatusState> {
  const supabase = await createSupabaseServerClient();

  try {
    const projectId = requiredField(formData, "projectId");
    const userId = requiredField(formData, "userId");
    const status = requiredField(formData, "status");

    if (status !== "ACTIVE" && status !== "INACTIVE") {
      throw new Error(`Status inválido: ${status}.`);
    }

    const { error } = await supabase.rpc("set_project_member_status", {
      p_project_id: projectId,
      p_user_id: userId,
      p_status: status,
    });

    if (error) {
      throw new Error(error.message);
    }

    revalidatePath(`/${projectId}/usuarios`);
    return { error: null, success: true };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : "Falha ao alterar status do membro.",
      success: false,
    };
  }
}

// Edição de permissão — a RPC oficial confirmada no banco chama-se
// update_project_member_role (não "update_project_member_permission").
// A própria RPC já bloqueia: alterar o próprio papel, quem não é
// ADMINISTRADOR do projeto, papel inválido, e — via o trigger
// prevent_last_administrator_removal (20260824090000) — rebaixar o
// último ADMINISTRADOR ativo do projeto. Nenhuma dessas checagens é
// duplicada aqui: o erro da RPC é só repassado.
export async function updateMemberPermissionAction(
  _prevState: UpdateMemberPermissionState,
  formData: FormData
): Promise<UpdateMemberPermissionState> {
  const supabase = await createSupabaseServerClient();

  try {
    const projectId = requiredField(formData, "projectId");
    const userId = requiredField(formData, "userId");
    const newPermission = requiredField(formData, "newPermission");

    // Diferente do formulário de "Adicionar usuário" (que exclui
    // LEITURA de propósito), editar um membro existente aceita os 4
    // papéis reais — LEITURA é um rebaixamento legítimo aqui.
    if (!ALL_PERMISSIONS.includes(newPermission as (typeof ALL_PERMISSIONS)[number])) {
      throw new Error(`Papel inválido: ${newPermission}.`);
    }

    const { error } = await supabase.rpc("update_project_member_role", {
      p_project_id: projectId,
      p_user_id: userId,
      p_new_permission: newPermission,
    });

    if (error) {
      throw new Error(error.message);
    }

    revalidatePath(`/${projectId}/usuarios`);
    return { error: null, success: true };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : "Falha ao alterar permissão do membro.",
      success: false,
    };
  }
}

// Cargo (profiles.title) — RPC set_profile_job_title, migration
// 20260825120000, AINDA NÃO APLICADA em nenhum ambiente. Até lá, esta
// action falha com um erro do Postgres ("function ... does not
// exist"), nunca silenciosamente — é o comportamento esperado até a
// migration ser revisada e aplicada.
export async function setMemberJobTitleAction(
  _prevState: SetMemberJobTitleState,
  formData: FormData
): Promise<SetMemberJobTitleState> {
  const supabase = await createSupabaseServerClient();

  try {
    const projectId = requiredField(formData, "projectId");
    const userId = requiredField(formData, "userId");
    const jobTitle = optionalField(formData, "jobTitle");

    const { error } = await supabase.rpc("set_profile_job_title", {
      p_project_id: projectId,
      p_user_id: userId,
      p_job_title: jobTitle,
    });

    if (error) {
      throw new Error(error.message);
    }

    revalidatePath(`/${projectId}/usuarios`);
    return { error: null, success: true };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : "Falha ao definir o cargo do membro.",
      success: false,
    };
  }
}

// Pré-cadastro — RPC pre_register_project_member, migration
// 20260825120500, AINDA NÃO APLICADA em nenhum ambiente. Mesmo
// comportamento acima: falha explícita até a migration ser aplicada,
// nunca uma gravação alternativa (nunca INSERT direto, nunca
// service-role).
export async function preRegisterProjectMemberAction(
  _prevState: PreRegisterMemberState,
  formData: FormData
): Promise<PreRegisterMemberState> {
  const supabase = await createSupabaseServerClient();

  try {
    const projectId = requiredField(formData, "projectId");
    const email = requiredField(formData, "email").toLowerCase();
    const name = requiredField(formData, "name");
    const jobTitle = optionalField(formData, "jobTitle");
    const permission = requiredField(formData, "permission");
    const area = requiredField(formData, "area");

    if (!email.endsWith(AXION_EMAIL_DOMAIN)) {
      throw new Error(`Pré-cadastro restrito a e-mails ${AXION_EMAIL_DOMAIN}.`);
    }

    if (!ALLOWED_NEW_MEMBER_PERMISSIONS.includes(permission as (typeof ALLOWED_NEW_MEMBER_PERMISSIONS)[number])) {
      throw new Error(`Papel inválido: ${permission}.`);
    }

    if (!ALLOWED_AREAS.includes(area as (typeof ALLOWED_AREAS)[number])) {
      throw new Error(`Área inválida: ${area}.`);
    }

    const { error } = await supabase.rpc("pre_register_project_member", {
      p_project_id: projectId,
      p_email: email,
      p_name: name,
      p_job_title: jobTitle,
      p_area: area,
      p_permission: permission,
    });

    if (error) {
      throw new Error(error.message);
    }

    revalidatePath(`/${projectId}/usuarios`);
    return { error: null, success: true };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : "Falha ao pré-cadastrar usuário.",
      success: false,
    };
  }
}

const WHATSAPP_CONTACT_ERRORS: Record<string, string> = {
  AUTH_REQUIRED: "Sessão expirada. Faça login novamente.",
  ADMIN_REQUIRED: "Apenas administradores do projeto podem cadastrar o WhatsApp de um membro.",
  MEMBER_NOT_ACTIVE: "O usuário não é membro ativo deste projeto.",
  INVALID_INTERNATIONAL_PHONE: "Informe o telefone no formato internacional, com + e código do país (ex.: +5527999990000).",
  PHONE_REQUIRED_FOR_AUTHORIZATION: "Informe o telefone antes de autorizar o canal.",
};

// Telefone internacional + autorização do canal WhatsApp (simulado, só alertas CRÍTICOS na Diretoria). RPC
// set_person_whatsapp_contact: valida ADMINISTRADOR no banco e audita cada mudança com o telefone mascarado.
export async function setMemberWhatsappContactAction(
  _prevState: SetMemberWhatsappContactState,
  formData: FormData
): Promise<SetMemberWhatsappContactState> {
  const supabase = await createSupabaseServerClient();
  try {
    const projectId = requiredField(formData, "projectId");
    const userId = requiredField(formData, "userId");
    const { error } = await supabase.rpc("set_person_whatsapp_contact", {
      p_project_id: projectId,
      p_user_id: userId,
      p_phone: String(formData.get("phone") ?? ""),
      p_channel_authorized: formData.get("channelAuthorized") === "on",
    });
    if (error) {
      const code = Object.keys(WHATSAPP_CONTACT_ERRORS).find((key) => error.message.includes(key));
      throw new Error(code ? WHATSAPP_CONTACT_ERRORS[code] : "Não foi possível salvar o contato WhatsApp.");
    }
    revalidatePath(`/${projectId}/usuarios`);
    return { error: null, success: true };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Falha ao salvar o contato WhatsApp.", success: false };
  }
}

// Salvar participantes (seleção por checkbox). Fonte de verdade: project_memberships.
// - exige ADMINISTRADOR ativo do projeto E confirmação explícita (confirmed=on);
// - o plano é RECALCULADO aqui no servidor a partir do estado atual do banco (nada vem pronto do cliente);
// - cada mudança usa as RPCs existentes (add_project_member / set_project_member_status), que revalidam
//   o administrador, recusam auto-alteração, protegem o último administrador e gravam audit_log_entries;
// - desmarcar = INACTIVE (reversível). Nunca há DELETE/remove_project_member aqui.
export async function saveProjectParticipantsAction(
  _prevState: SaveParticipantsState,
  formData: FormData
): Promise<SaveParticipantsState> {
  const fail = (error: string, applied = 0, failedAt: string | null = null): SaveParticipantsState => ({
    error,
    success: false,
    applied,
    failedAt,
  });
  try {
    const supabase = await createSupabaseServerClient();
    const projectId = requiredField(formData, "projectId");
    if (formData.get("confirmed") !== "on") return fail("Confirme explicitamente as alterações antes de salvar.");
    if ((await getCurrentProjectPermission(projectId)) !== "ADMINISTRADOR") {
      return fail("Apenas administradores do projeto podem alterar participantes.");
    }
    const { data: authData } = await supabase.auth.getUser();
    const currentUserId = authData.user?.id ?? null;

    const selectedIds = formData.getAll("selected").map(String);
    let additions: Record<string, { permission?: string; area?: string }> = {};
    try {
      additions = JSON.parse(String(formData.get("additions") ?? "{}"));
    } catch {
      return fail("Dados de adição inválidos.");
    }
    if (typeof additions !== "object" || additions === null || Array.isArray(additions)) return fail("Dados de adição inválidos.");

    const members = (await getProjectMembers(projectId)) as unknown as Array<{
      userId: string;
      status: "ACTIVE" | "INACTIVE";
      permission: string;
      area: string | null;
      user: { name: string; email: string };
    }>;
    const memberInputs: MemberInput[] = members.map((m) => ({ ...m, projectId }));
    const addable = await getAddableProfiles(projectId);

    const plan = planParticipantChanges({
      projectId,
      members: memberInputs,
      selectedIds,
      additions,
      candidateIds: addable.candidates.map((c) => c.id),
      currentUserId,
    });
    if (plan.blocked.length > 0) return fail(plan.blocked[0].message);
    if (plan.operations.length === 0) return fail("Nenhuma alteração a salvar.");

    let applied = 0;
    for (const op of plan.operations) {
      const { error } =
        op.type === "ADD"
          ? await supabase.rpc("add_project_member", {
              p_project_id: projectId,
              p_user_id: op.userId,
              p_permission: op.permission,
              p_area: op.area,
            })
          : await supabase.rpc("set_project_member_status", {
              p_project_id: projectId,
              p_user_id: op.userId,
              p_status: op.type === "DEACTIVATE" ? "INACTIVE" : "ACTIVE",
            });
      if (error) {
        revalidatePath(`/${projectId}/usuarios`);
        return fail(`${error.message} (${applied} alteração(ões) já aplicada(s) antes da falha).`, applied, op.userId);
      }
      applied += 1;
    }
    revalidatePath(`/${projectId}/usuarios`);
    revalidatePath(`/${projectId}/acoes/configuracao`);
    return { error: null, success: true, applied, failedAt: null };
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Falha ao salvar participantes.");
  }
}

// R25/A16 — pré-cadastro EM LOTE a partir do diretório corporativo (checkbox). Só ADMINISTRADOR do projeto. O diretório é RECARREGADO no servidor
// (a lista vinda do navegador nunca é confiável); papel/área são escolhidos explicitamente e valem para o lote; ADMINISTRADOR não é permitido em lote;
// o lote apenas PREPARA (directory_stage_preregistration): não cria convite nem vínculo. A confirmação é INDIVIDUAL (confirmStagedPreRegistrationAction),
// só então a RPC oficial pre_register_project_member cria o convite PENDING. Nenhum acesso é concedido pelo lote.
export async function preRegisterDirectorySelectionAction(_prev: DirectoryBatchState, formData: FormData): Promise<DirectoryBatchState> {
  try {
    const projectId = requiredField(formData, "projectId");
    const permission = await getCurrentProjectPermission(projectId);
    if (permission !== "ADMINISTRADOR") return { error: "Apenas administradores do projeto podem preparar pré-cadastros a partir do diretório.", success: false, items: [] };
    const supabase = await createSupabaseServerClient();
    const { data: profs } = await supabase.from("profiles").select("id, email");
    const dir = await loadDirectory(supabase, { domain: AXION_EMAIL_DOMAIN.slice(1), profiles: ((profs ?? []) as Array<{ id: string; email: string | null }>).filter((p) => !!p.email).map((p) => ({ id: p.id, email: p.email as string })) });
    if (!dir.report) return { error: dir.message, success: false, items: [] };
    const selected = formData.getAll("email").map((v) => String(v));
    const result = await runPreRegistrationBatch({
      projectId, rows: dir.report.rows, selectedEmails: selected, permission: String(formData.get("permission") ?? ""), area: String(formData.get("area") ?? ""),
      rpc: (args) => supabase.rpc("directory_stage_preregistration", args),
    });
    if (!result.ok) return { error: result.error, success: false, items: result.items };
    revalidatePath(`/${projectId}/usuarios`);
    return { error: null, success: result.items.every((i) => i.outcome !== "FALHOU"), items: result.items };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Falha ao preparar a seleção do diretório.", success: false, items: [] };
  }
}

// R25/A16 (AUD-R25-04) — confirmação INDIVIDUAL de uma pessoa preparada: só aqui o convite PENDING é criado (RPC valida ADMINISTRADOR do projeto).
export async function confirmStagedPreRegistrationAction(formData: FormData): Promise<void> {
  const projectId = requiredField(formData, "projectId");
  const stagedId = requiredField(formData, "stagedId");
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("directory_confirm_staged", { p_staged_id: stagedId });
  if (error) throw new Error(error.message);
  revalidatePath(`/${projectId}/usuarios`);
}

export async function cancelStagedPreRegistrationAction(formData: FormData): Promise<void> {
  const projectId = requiredField(formData, "projectId");
  const stagedId = requiredField(formData, "stagedId");
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("directory_cancel_staged", { p_staged_id: stagedId });
  if (error) throw new Error(error.message);
  revalidatePath(`/${projectId}/usuarios`);
}
