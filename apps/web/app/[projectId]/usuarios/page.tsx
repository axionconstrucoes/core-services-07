import { requireProjectAdminPage } from "@/lib/email-authorization/guard";
import type { Metadata } from "next";
import { createSupabaseServerClient } from "@axion/db/server";
import { PageHeader } from "@/components/layout/page-header";
import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/shared/empty-state";
import { ProjectParticipantsPanel } from "@/components/users/project-participants-panel";
import { getAddableProfiles } from "@/lib/users/addable-profiles";
import { buildParticipantRows, resolveEligibleSlaPeople } from "@/lib/users/participant-selection";
import type { MembershipArea } from "@axion/types";
import { ManageMembersPanel } from "@/components/users/manage-members-panel";
import { DirectoryImportPanel } from "@/components/users/directory-import-panel";
import { loadDirectory } from "@/lib/directory/load-directory";
import { MemberRowActions } from "@/components/users/member-row-actions";
import { MemberWhatsappForm } from "@/components/users/member-whatsapp-form";
import { MemberSourceBeacons } from "@/components/users/member-source-beacons";
import { ProjectSourceSelector } from "@/components/users/project-source-selector";
import { getUserIntegrationEvidence } from "@/lib/integrations/get-user-integration-evidence";
import { buildUserSourceRows } from "@/lib/integrations/user-integration-matrix";
import { SlaAreaResponsiblesForm } from "@/components/sla/sla-area-responsibles-form";
import { SlaMatrixConfigForm } from "@/components/sla/sla-matrix-config-form";
import { SlaProjectSettingsForm } from "@/components/sla/sla-project-settings-form";
import { FeatureInfo } from "@/components/shared/feature-info";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getCurrentProjectPermission } from "@/lib/contract-review";
import { getProject, getProjectMemberInvitations, getProjectMembers, getProjects } from "@/lib/data";
import {
  memberInvitationStatusLabels,
  membershipAreaLabels,
  membershipStatusLabels,
  originLabels,
  permissionLabels,
  slaAreaLabels,
} from "@/lib/labels";
import { isWeeklyReportsEnabled } from "@/lib/feature-flags/weekly-reports";
import { resolveBusinessHoursConfig, resolveGenericMatrixRule } from "@/lib/sla/resolve-matrix-rule";
import { formatInvitationSelection, formatMemberSelection } from "@/lib/sla/responsible-selection";
import { getSlaAreaResponsibles, getSlaMatrixRules, getSlaProjectSettings } from "@/lib/sla/sla-actions-data";
import type { SlaArea, SlaRiskLevel } from "@/lib/sla/types";

const RISK_LEVELS: SlaRiskLevel[] = ["LOW", "MEDIUM", "HIGH", "CRITICAL"];
async function getAdministeredProjects() {
  const all = await getProjects().catch(() => []);
  const checked = await Promise.all(all.map(async (item) => ((await getCurrentProjectPermission(item.id).catch(() => null)) === "ADMINISTRADOR" ? item : null)));
  return checked.filter((item): item is NonNullable<typeof item> => item !== null);
}

const SLA_AREAS = Object.keys(slaAreaLabels) as SlaArea[];

export const metadata: Metadata = { title: "Usuários" };

export default async function UsuariosPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  await requireProjectAdminPage(projectId); // aba só para administradores (o menu também a oculta)
  const supabase = await createSupabaseServerClient();

  const [members, invitations, permission, project, authData, matrixRules, areaResponsibles, projectSettings, allProjects, sourceEvidence] = await Promise.all([
    getProjectMembers(projectId),
    getProjectMemberInvitations(projectId),
    getCurrentProjectPermission(projectId),
    getProject(projectId),
    supabase.auth.getUser(),
    getSlaMatrixRules(projectId),
    getSlaAreaResponsibles(projectId),
    getSlaProjectSettings(projectId),
    getAdministeredProjects(),
    getUserIntegrationEvidence(supabase, projectId),
  ]);
  const sourceRows = new Map(buildUserSourceRows(members, sourceEvidence).map((row) => [row.userId, row]));

  // "ADMINISTRADOR ativo" — getCurrentProjectPermission já filtra por
  // status=ACTIVE na origem, então este valor só é ADMINISTRADOR quando
  // a própria membership do usuário logado está ativa.
  const canManage = permission === "ADMINISTRADOR";
  // Contatos WhatsApp só são lidos por administradores (a RLS também restringe a leitura do telefone).
  const whatsappContacts = new Map<string, { phone: string; authorized: boolean }>();
  if (canManage) {
    // Contato é da PESSOA (reaproveitado entre projetos); a RLS só entrega quem tem vínculo ativo com um projeto administrado.
    const { data: contactRows } = await supabase
      .from("person_whatsapp_contacts")
      .select("user_id,phone_e164,channel_authorized")
      .in("user_id", members.map((member) => member.userId));
    for (const row of contactRows ?? []) {
      whatsappContacts.set(row.user_id as string, { phone: row.phone_e164 as string, authorized: row.channel_authorized as boolean });
    }
  }
  const currentUserId = authData.data.user?.id ?? null;
  const projectLabel = project ? `${project.code} — ${project.name}` : "";
  const addable = canManage ? await getAddableProfiles(projectId) : { available: false, candidates: [] };
  // R25/A16: diretório corporativo (espelho local). Só administradores; a lista vazia/ausente/erro é EXPLICADA (nunca "sem colaboradores").
  const staged = canManage
    ? (((await supabase.from("workspace_directory_staged").select("id, email, name, proposed_area, proposed_permission").eq("project_id", projectId).eq("status", "PREPARADO").order("staged_at")).data ?? []) as Array<{ id: string; email: string; name: string; proposed_area: string | null; proposed_permission: string }>)
        .map((r) => ({ id: r.id, email: r.email, name: r.name, area: r.proposed_area, permission: r.proposed_permission }))
    : [];
  const directoryLoad = canManage
    ? await (async () => {
        const { data: profRows } = await supabase.from("profiles").select("id, email");
        const profiles = ((profRows ?? []) as Array<{ id: string; email: string | null }>).filter((p) => !!p.email).map((p) => ({ id: p.id, email: p.email as string }));
        const linked = new Set(members.map((m) => m.userId));
        return loadDirectory(supabase, { domain: "axion.com.br", profiles, projectLinked: linked });
      })()
    : null;
  const participantRows = buildParticipantRows(projectId, members, invitations, addable.candidates);
  const pendingInvitations = invitations.filter((invitation) => invitation.status === "PENDING");
  // Elegibilidade da Matriz: SOMENTE participantes ativos + convites pendentes DESTE projeto.
  const peopleOptions = resolveEligibleSlaPeople(
    projectId,
    members,
    invitations,
    formatMemberSelection,
    formatInvitationSelection,
    (area) => (area ? membershipAreaLabels[area as MembershipArea] : "Sem área")
  );
  const responsiblesByArea = new Map(areaResponsibles.map((responsible) => [responsible.area, responsible]));
  const businessHoursConfig = resolveBusinessHoursConfig(projectSettings, projectId);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Usuários & Permissões" description="Usuários internos Axion e terceiros com acesso a este projeto." actions={<FeatureInfo helpId="admin.usuarios.pagina" />} />

      {allProjects.length > 1 ? <ProjectSourceSelector currentProjectId={projectId} projects={allProjects.map((item) => ({ id: item.id, label: `${item.code} — ${item.name}` }))} /> : null}

      {canManage ? <ManageMembersPanel projectId={projectId} projectLabel={projectLabel} /> : null}

      {directoryLoad ? (
        <DirectoryImportPanel
          projectId={projectId}
          staged={staged}
          status={directoryLoad.status}
          message={directoryLoad.message}
          lastSyncAt={directoryLoad.lastSyncAt}
          source={directoryLoad.source}
          rows={(directoryLoad.report?.rows ?? []).map((r) => ({ email: r.email, name: r.name, department: r.department ?? null, title: r.title ?? null, state: r.state, suspended: r.suspendedInDirectory, domainOk: r.domainOk, conflict: r.conflict?.kind ?? null }))}
        />
      ) : null}

      {canManage ? (
        <ProjectParticipantsPanel
          key={participantRows.map((r) => `${r.id}:${r.status}`).join("|")}
          projectId={projectId}
          rows={participantRows}
          members={members}
          currentUserId={currentUserId}
          candidatesAvailable={addable.available}
        />
      ) : null}

      {members.length === 0 && pendingInvitations.length === 0 ? (
        <EmptyState message="Nenhum usuário com acesso a este projeto." />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>
                <span className="inline-flex items-center gap-1">
                  Usuário
                  <FeatureInfo helpId="admin.usuarios.col-usuario" />
                </span>
              </TableHead>
              <TableHead>
                <span className="inline-flex items-center gap-1">
                  Origem
                  <FeatureInfo helpId="admin.usuarios.col-origem" />
                </span>
              </TableHead>
              <TableHead>
                <span className="inline-flex items-center gap-1">
                  Cargo
                  <FeatureInfo helpId="admin.usuarios.col-cargo" />
                </span>
              </TableHead>
              <TableHead>
                <span className="inline-flex items-center gap-1">
                  Área
                  <FeatureInfo helpId="admin.usuarios.col-area" />
                </span>
              </TableHead>
              <TableHead>
                <span className="inline-flex items-center gap-1">
                  Permissão
                  <FeatureInfo helpId="admin.usuarios.col-permissao" />
                </span>
              </TableHead>
              <TableHead>
                <span className="inline-flex items-center gap-1">
                  Status
                  <FeatureInfo helpId="admin.usuarios.col-status" />
                </span>
              </TableHead>
              <TableHead className="hidden md:table-cell">
                <span className="inline-flex items-center gap-1">
                  Fontes que alimentam o ACC neste projeto
                  <FeatureInfo helpId="admin.usuarios.col-fontes" />
                </span>
              </TableHead>
              {canManage ? (
              <TableHead>
                <span className="inline-flex items-center gap-1">
                  WhatsApp (alerta crítico na Diretoria)
                  <FeatureInfo helpId="admin.usuarios.col-whatsapp" />
                </span>
              </TableHead>
            ) : null}
              <TableHead>
              <span className="inline-flex items-center gap-1">
                Ações
                <FeatureInfo helpId="admin.usuarios.col-acoes" />
              </span>
            </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.map((m) => (
              <TableRow key={m.userId}>
                <TableCell>
                  <div className="flex items-center gap-2">
                    <Avatar>{m.user.avatarInitials}</Avatar>
                    <div>
                      <p className="font-medium">{m.user.name}</p>
                      <p className="text-xs text-muted-foreground">{m.user.email}</p>
                      <div className="mt-2 md:hidden"><MemberSourceBeacons row={sourceRows.get(m.userId)} projectId={projectId} /></div>
                    </div>
                  </div>
                </TableCell>
                <TableCell>
                  <Badge variant="outline">{originLabels[m.user.origin]}</Badge>
                </TableCell>
                <TableCell className="text-muted-foreground">{m.user.title ?? "—"}</TableCell>
                <TableCell className="text-muted-foreground">
                  {m.area ? membershipAreaLabels[m.area] : "—"}
                </TableCell>
                <TableCell>
                  <Badge>{permissionLabels[m.permission]}</Badge>
                </TableCell>
                <TableCell>
                  <Badge variant={m.status === "ACTIVE" ? "default" : "outline"}>
                    {membershipStatusLabels[m.status]}
                  </Badge>
                </TableCell>
                <TableCell className="hidden md:table-cell"><MemberSourceBeacons row={sourceRows.get(m.userId)} projectId={projectId} /></TableCell>
                {canManage ? (
                  <TableCell>
                    {m.status === "ACTIVE" ? (
                      <MemberWhatsappForm
                        key={`${m.userId}:${whatsappContacts.get(m.userId)?.phone ?? ""}:${whatsappContacts.get(m.userId)?.authorized ?? false}`}
                        projectId={projectId}
                        userId={m.userId}
                        currentPhone={whatsappContacts.get(m.userId)?.phone ?? null}
                        currentAuthorized={whatsappContacts.get(m.userId)?.authorized ?? false}
                      />
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                  </TableCell>
                ) : null}
                <TableCell>
                  {canManage ? (
                    <MemberRowActions
                      projectId={projectId}
                      userId={m.userId}
                      currentStatus={m.status}
                      currentPermission={m.permission}
                      currentJobTitle={m.user.title}
                      isSelf={m.userId === currentUserId}
                    />
                  ) : null}
                </TableCell>
              </TableRow>
            ))}

            {pendingInvitations.map((invitation) => (
              <TableRow key={invitation.id} className="opacity-70">
                <TableCell>
                  <div className="flex items-center gap-2">
                    <Avatar>—</Avatar>
                    <div>
                      <p className="font-medium">{invitation.name}</p>
                      <p className="text-xs text-muted-foreground">{invitation.email}</p>
                    </div>
                  </div>
                </TableCell>
                <TableCell>
                  <Badge variant="outline">{originLabels.AXION_INTERNO}</Badge>
                </TableCell>
                <TableCell className="text-muted-foreground">{invitation.jobTitle ?? "—"}</TableCell>
                <TableCell className="text-muted-foreground">
                  {invitation.area ? membershipAreaLabels[invitation.area] : "—"}
                </TableCell>
                <TableCell>
                  <Badge>{permissionLabels[invitation.permission]}</Badge>
                </TableCell>
                <TableCell>
                  <Badge variant="outline">{memberInvitationStatusLabels[invitation.status]}</Badge>
                </TableCell>
                <TableCell className="hidden text-xs text-muted-foreground md:table-cell">Sem dados até o primeiro login</TableCell>
                {canManage ? <TableCell /> : null}
                <TableCell />
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {canManage ? (
        <section id="matriz-responsabilidades" className="scroll-mt-6 space-y-4">
          <div>
            <h2 className="flex items-center gap-1.5 text-lg font-semibold">
              Matriz de responsabilidades e prazos
              <FeatureInfo helpId="admin.usuarios.matriz-secao" />
            </h2>
            <p className="text-sm text-muted-foreground">
              Configuração exclusiva deste projeto. O Nível 1 trata a ação, o Nível 2 recebe o primeiro escalonamento e o Nível 3 corresponde à Diretoria.
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              Riscos médios e baixos são reunidos em um único e-mail às quartas-feiras, às 7h. Riscos altos e críticos mantêm o alerta e o escalonamento imediato definidos na matriz.
            </p>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-1.5">
                Responsáveis por área
                <FeatureInfo helpId="sla-config-responsaveis" />
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {SLA_AREAS.map((area) => {
                const current = responsiblesByArea.get(area);
                return (
                  <SlaAreaResponsiblesForm
                    key={area}
                    projectId={projectId}
                    area={area}
                    responsibleDirectUserId={current?.responsibleDirectUserId ?? null}
                    responsibleDirectInvitationId={current?.responsibleDirectInvitationId ?? null}
                    secondaryResponsibleUserId={current?.secondaryResponsibleUserId ?? null}
                    secondaryResponsibleInvitationId={current?.secondaryResponsibleInvitationId ?? null}
                    escalation1UserId={current?.escalation1UserId ?? null}
                    escalation1InvitationId={current?.escalation1InvitationId ?? null}
                    boardUserId={current?.boardUserId ?? null}
                    boardInvitationId={current?.boardInvitationId ?? null}
                    people={peopleOptions}
                  />
                );
              })}
              {isWeeklyReportsEnabled() ? (() => {
                // Leitura derivada da PRÓPRIA matriz (nenhuma segunda fonte):
                // quem, em Planejamento, está habilitado a enviar o cronograma
                // semanal por e-mail (1º/2º escalão). Ver
                // lib/sla/resolve-user-responsibility-tier.ts.
                const planning = responsiblesByArea.get("PLANEJAMENTO");
                const firstTier = [planning?.responsibleDirectName, planning?.secondaryResponsibleName].filter(Boolean);
                const secondTier = [planning?.escalation1Name].filter(Boolean);
                return (
                  <p className="text-xs text-muted-foreground" data-testid="weekly-schedule-planning-tiers">
                    <strong>Cronograma semanal por e-mail (Planejamento):</strong> 1º escalão —{" "}
                    {firstTier.length > 0 ? firstTier.join(", ") : "não definido"}; 2º escalão —{" "}
                    {secondTier.length > 0 ? secondTier.join(", ") : "não definido"}. Esta matriz é a única fonte do escalão; sem definição, o envio vai para revisão humana.
                  </p>
                );
              })() : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-1.5">
                Prazos por grau de risco
                <FeatureInfo helpId="sla-config-matriz-prazos" />
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px] text-xs">
                  <thead>
                    <tr className="border-b text-left">
                      <th scope="col" className="px-2 py-1.5 font-semibold text-muted-foreground"><span className="inline-flex items-center gap-1">Risco<FeatureInfo helpId="planejamento.acoes-config.col-risco" /></span></th>
                      <th scope="col" className="px-1 py-1.5 font-semibold text-muted-foreground"><span className="inline-flex items-center gap-1">Unidade<FeatureInfo helpId="planejamento.acoes-config.col-unidade" /></span></th>
                      <th scope="col" className="px-1 py-1.5 font-semibold text-muted-foreground"><span className="inline-flex items-center gap-1">Nível 1: assumir<FeatureInfo helpId="planejamento.acoes-config.col-assumir" /></span></th>
                      <th scope="col" className="px-1 py-1.5 font-semibold text-muted-foreground"><span className="inline-flex items-center gap-1">Responder<FeatureInfo helpId="planejamento.acoes-config.col-responder" /></span></th>
                      <th scope="col" className="px-1 py-1.5 font-semibold text-muted-foreground"><span className="inline-flex items-center gap-1">Concluir<FeatureInfo helpId="planejamento.acoes-config.col-concluir" /></span></th>
                      <th scope="col" className="px-1 py-1.5 font-semibold text-muted-foreground"><span className="inline-flex items-center gap-1">Nível 2<FeatureInfo helpId="planejamento.acoes-config.col-nivel2" /></span></th>
                      <th scope="col" className="px-1 py-1.5 font-semibold text-muted-foreground"><span className="inline-flex items-center gap-1">Nível 3<FeatureInfo helpId="planejamento.acoes-config.col-nivel3" /></span></th>
                      <th scope="col" className="px-1 py-1.5 font-semibold text-muted-foreground"><span className="inline-flex items-center gap-1">Opções<FeatureInfo helpId="planejamento.acoes-config.col-opcoes" /></span></th>
                      <th scope="col" className="px-1 py-1.5 font-semibold text-muted-foreground"><span className="inline-flex items-center gap-1">Ações<FeatureInfo helpId="planejamento.acoes-config.col-acoes" /></span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {RISK_LEVELS.map((riskLevel) => (
                      <SlaMatrixConfigForm
                        key={riskLevel}
                        projectId={projectId}
                        riskLevel={riskLevel}
                        rule={resolveGenericMatrixRule(matrixRules, riskLevel)}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>

          <details className="rounded-md border">
            <summary className="flex cursor-pointer items-center gap-1.5 px-3 py-2 text-sm font-medium">
              Fuso horário e horário útil
              <FeatureInfo helpId="sla-config-timezone" />
            </summary>
            <div className="border-t px-3 py-3">
              <SlaProjectSettingsForm
                projectId={projectId}
                timezone={businessHoursConfig.timeZone}
                businessDayStartHour={businessHoursConfig.businessDayStartHour}
                businessDayEndHour={businessHoursConfig.businessDayEndHour}
                isDefault={projectSettings === null}
              />
            </div>
          </details>
        </section>
      ) : null}
    </div>
  );
}
