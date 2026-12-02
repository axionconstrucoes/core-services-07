// Orquestração de leitura do Dashboard Visual — todas as buscas em
// Promise.all (seção 21: evitar N+1), toda a computação real fica nos
// módulos puros deste diretório (testáveis isoladamente). Nunca chama
// nenhum provider de IA (seção 16/21).
//
// Filtro temporal (seção 17): aplicado só às métricas de FLUXO que
// representam "itens que chegaram no período" — e-mails, findings
// (Alertas), comprovações ESG, volume por fonte. NÃO aplicado a
// Situação Geral (posição de risco atual), Ações/SLA (vencidas/vencem
// hoje são posição atual, não fluxo), Adicionais/Aditivos/Valor
// Contratual/Prazo (nenhum desses é uma métrica de fluxo no requisito).

import "server-only";

import { createSupabaseServerClient } from "@axion/db/server";
import { getAdditionalProposals } from "@/lib/additionals/get-additional-proposals";
import { getFindingsForProject } from "@/lib/additionals/findings/get-findings";
import { getCurationRunsForProject } from "@/lib/additionals/findings/curation-run";
import type { AiFinding } from "@/lib/additionals/findings/types";
import { getEmailAccounts } from "@/lib/email/inbound/ingestion-controls/get-email-accounts";
import { getProjectEmailIngestionConfig } from "@/lib/email/inbound/ingestion-controls/get-project-email-ingestion-config";
import { getLatestEmailSyncRun } from "@/lib/email/inbound/ingestion-controls/get-sync-runs";
import { getEsgObligationEvidenceForProject, getEsgObligationSubmissionsForProject, getEsgObligations } from "@/lib/esg/esg-obligations-data";
import { getSsmaOperationEvidence } from "@/lib/integrations/esg-ssma/get-ssma-operation-evidence";
import { getSlaActions } from "@/lib/sla/sla-actions-data";
import { getContractChanges, getIntegrationConfigs, getProject, getSourceDefinitions } from "@/lib/data";
import { resolveEsgSsmaIntegrationLabel } from "@/lib/ui/resolve-esg-ssma-display-status";
import { resolveWeeklyCronogramaStatus } from "@/lib/schedule/weekly-ingestion/resolve-weekly-cronograma-status";
import { resolveEmailIntegrationDisplayStatus, resolveAllIntegrationStatuses, summarizeIntegrationStatuses } from "@/lib/ui/resolve-integration-display-status";

import { getCronogramaWeeklyFacts } from "./get-cronograma-weekly-facts";
import { computeAdditionalProposalsSummary } from "./compute-additional-proposals-summary";
import { buildContractValueTable, computeAditivosContratuaisSummary, selectFormalizedAditivos } from "./compute-contract-value";
import { computeDeadlineSummary } from "./compute-deadline-summary";
import { computeEmailSummary } from "./compute-email-summary";
import { computeEsgSummary } from "./compute-esg-summary";
import { computeSlaActionsSummary } from "./compute-sla-summary";
import { computeEmailMailboxVolumeRows, computeGenericSourceVolumeRows } from "./compute-source-volume-rows";
import { getEmailVolumeRows } from "./get-email-volume-rows";
import { resolveActiveFindingsSummary, resolveGeneralSituation } from "./resolve-active-findings-summary";
import { resolveEmailProcessingSets } from "./resolve-email-processing-sets";
import { isWithinTimeRange, resolveTimeRange, type ResolvedTimeRange } from "./resolve-time-range";

export async function getDashboardVisualData(projectId: string, searchParams: { range?: string; from?: string; to?: string }) {
  const supabase = await createSupabaseServerClient();
  const sources = getSourceDefinitions();

  const [
    project,
    emailRows,
    findings,
    curationRuns,
    proposals,
    esgObligations,
    esgSubmissions,
    esgEvidence,
    slaActions,
    integrationConfigs,
    ingestionConfig,
    latestSyncRun,
    contractChanges,
    emailAccounts,
    ssmaEvidence,
    cronogramaFacts,
  ] = await Promise.all([
    getProject(projectId),
    getEmailVolumeRows(supabase, projectId),
    getFindingsForProject(supabase, projectId),
    getCurationRunsForProject(supabase, projectId),
    getAdditionalProposals(supabase, projectId),
    getEsgObligations(projectId),
    getEsgObligationSubmissionsForProject(projectId),
    getEsgObligationEvidenceForProject(projectId),
    getSlaActions(projectId),
    getIntegrationConfigs(projectId),
    getProjectEmailIngestionConfig(supabase, projectId),
    getLatestEmailSyncRun(supabase, projectId),
    getContractChanges(projectId),
    getEmailAccounts(supabase),
    getSsmaOperationEvidence(supabase, projectId),
    getCronogramaWeeklyFacts(supabase, projectId),
  ]);

  const range = resolveTimeRange(searchParams, new Date(), project?.startDate ?? null);

  // Status real (reutiliza integralmente o pacote publicado no commit 17c0ee3 — nunca recriado).
  const linkedAccount = emailAccounts.find((account) => account.id === ingestionConfig?.emailAccountId) ?? null;
  const clientDomains = ingestionConfig?.domains.filter((d) => d.domainRole !== "AXION") ?? [];
  const storedEmailIntegration = integrationConfigs.find(
    (config) => config.sourceType === "EMAIL"
  );

  const hasSuccessfulEmailSync =
    Boolean(ingestionConfig?.lastSyncAt) ||
    Boolean(latestSyncRun?.completedAt);

  const emailStatus =
    storedEmailIntegration?.status === "CONECTADO" &&
    hasSuccessfulEmailSync
      ? "CONECTADO"
      : resolveEmailIntegrationDisplayStatus({
          configEnabled: ingestionConfig?.enabled ?? null,
          hasEmailAccount: Boolean(ingestionConfig?.emailAccountId),
          hasClientDomain: clientDomains.length > 0,
          accountStatus: linkedAccount?.status ?? null,
          syncHealth: storedEmailIntegration
            ? { status: storedEmailIntegration.status, lastConnectionError: storedEmailIntegration.lastConnectionError ?? null }
            : null,
        });
  // ESG/SSMA: o STATUS da integração externa não é promovido por registros internos; só o RÓTULO informa que o módulo SSMA está operacional
  // (ver resolve-esg-ssma-display-status.ts).
  const storedEsgSsma = integrationConfigs.find((config) => config.sourceType === "ESG_SSMA");
  const sourcesForStatus = sources.map((source) => (source.type === "ESG_SSMA" ? { ...source, label: resolveEsgSsmaIntegrationLabel(source.label, storedEsgSsma?.status ?? null, ssmaEvidence) } : source));
  // Cronograma: regra semanal (MPP anexo de e-mail de remetente autorizado, processado); Excel/Curva S nunca promove.
  const cronogramaResolution = resolveWeeklyCronogramaStatus({
    storedStatus: integrationConfigs.find((config) => config.sourceType === "CRONOGRAMA")?.status ?? null,
    facts: cronogramaFacts,
    now: new Date(),
  });
  const integrationEntries = resolveAllIntegrationStatuses(sourcesForStatus, integrationConfigs, emailStatus, {
    CRONOGRAMA: { status: cronogramaResolution.status, detail: cronogramaResolution.detail },
  });
  const integrationStatusGroups = summarizeIntegrationStatuses(integrationEntries);
  // Fatos do e-mail por etapa para o Dashboard executivo (lib/dashboard/email-pipeline-stages.ts) — só o que já foi lido acima.
  const emailFacts = {
    serviceStatus: emailStatus,
    ingestionEnabled: ingestionConfig ? Boolean(ingestionConfig.enabled) : null,
    lastSuccessfulSyncAt: ingestionConfig?.lastSyncAt ?? latestSyncRun?.completedAt ?? null,
    enabledMailboxes: ingestionConfig ? ingestionConfig.mailboxes.filter((m) => m.enabled).length : null,
  };

  const findingsInRange = filterFindingsByRange(findings, range);
  const activeFindingsSummary = resolveActiveFindingsSummary(findingsInRange);
  // Posição ATUAL dos achados ativos (sem filtro de período): é a que o Dashboard Executivo mostra ao lado do Risco atual,
  // que também não é filtrado. O Dashboard Visual continua usando a versão filtrada pelo período escolhido.
  const activeFindingsSummaryCurrent = resolveActiveFindingsSummary(findings);
  const generalSituation = resolveGeneralSituation(findings); // posição atual — nunca filtrada pelo período

  const processingSets = resolveEmailProcessingSets(curationRuns, findings);
  const emailSummary = computeEmailSummary(emailRows, processingSets, range);

  const mailboxAccounts = (ingestionConfig?.mailboxes ?? []).filter((m) => m.enabled).map((m) => ({ emailAddress: m.mailboxAddress }));
  const emailVolume = computeEmailMailboxVolumeRows(mailboxAccounts, emailRows, processingSets, range, latestSyncRun?.completedAt ?? latestSyncRun?.startedAt ?? null);
  const genericVolumeRows = computeGenericSourceVolumeRows(sources, integrationConfigs);

  const formalizedAditivos = selectFormalizedAditivos(proposals);
  const aditivosSummary = computeAditivosContratuaisSummary(formalizedAditivos);
  const contractValueTable = buildContractValueTable(formalizedAditivos, project?.startDate ?? null);

  const additionalProposalsSummary = computeAdditionalProposalsSummary(proposals);

  const deadlineSummary = computeDeadlineSummary(
    { startDate: project?.startDate ?? null, baselineEndDate: project?.baselineEndDate ?? null },
    contractChanges
  );

  // ESG = posição atual das obrigações: não filtrar pelo período do dashboard.
  const esgSummary = computeEsgSummary(esgObligations, esgSubmissions, esgEvidence, new Date().toISOString().slice(0, 10));

  const slaSummary = computeSlaActionsSummary(slaActions, new Date()); // posição atual — nunca filtrada pelo período

  return {
    project,
    range,
    integrationStatusGroups,
    integrationEntries,
    emailFacts,
    cronogramaResolution,
    activeFindingsSummary,
    activeFindingsSummaryCurrent,
    generalSituation,
    emailSummary,
    sourceVolume: { rows: [...emailVolume.rows, ...genericVolumeRows], totals: emailVolume.totals },
    aditivosSummary,
    contractValueTable,
    additionalProposalsSummary,
    deadlineSummary,
    esgSummary,
    slaSummary,
    slaActions,
    recentFindings: [...findings].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()).slice(0, 3),
    ceoFinding: findings.find((f) => f.expertIds.includes("ceo")) ?? null,
  };
}

function filterFindingsByRange(findings: AiFinding[], range: ResolvedTimeRange): AiFinding[] {
  return findings.filter((f) => isWithinTimeRange(f.createdAt, range));
}
