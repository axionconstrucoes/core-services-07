import { runGmailPilotAuthCheck } from "@/lib/email/gmail-auth-check";
import { isCronRequestAuthorized, isRiskSchedulerRequestAuthorized, RISK_ALERTS_CRON_SECRET_ENV, SCHEDULER_RISK_CRON_SECRET_ENV } from "@/lib/cron/cron-request-auth";
import { isWeeklyReportsEnabled } from "@/lib/feature-flags/weekly-reports";
import { authorizePilotSingleRequest, runPilotSingleAlert, runPilotSingleConfirmation } from "@/lib/risk-alerts/run-pilot-single-alert";
import { runRiskAlertCycle } from "@/lib/risk-alerts/run-risk-alert-cycle";
import { runInboundMailboxCheck } from "@/lib/risk-alerts/replies/inbound-check";
import { startRouteMetrics } from "@/lib/cron/route-metrics";
import { createSupabaseAdminClient } from "@axion/db/admin";
import { getEmailProvider } from "@/lib/email/get-email-provider";
import { deliverEmailReplyConfirmations } from "@/lib/email-replies/token-reply-confirmations";
import { answerPendingSpecialistConsultations, deliverSpecialistMails } from "@/lib/email-replies/specialist-consultations";
import { isSpecialistEmailEnabled } from "@/lib/email-replies/specialist-flag";
import { createDefaultCycleExpertConsultant } from "@/lib/risk-alerts/experts/cycle-expert-consultant";

// O GitHub usa ACC_RISK_ALERTS_CRON_SECRET. O agendador do Supabase usa
// ACC_SCHEDULER_RISK_CRON_SECRET, restrito ao ciclo regular e à prévia.
// Ambos usam Authorization: Bearer; a rota não aceita CRON_SECRET.
// - ACC_WEEKLY_REPORTS_ENABLED != "true" => 204 sem tocar no banco.
// - ?dryRun=1 => só o plano (nenhuma escrita, nenhum envio), para
//   inspeção manual controlada.
// - ?projectId=<uuid> => restringe a um projeto.
// - Execução concorrente na mesma instância => 409 (o ciclo já é
//   idempotente pela outbox; entre instâncias, o workflow tem
//   concurrency group e as chaves únicas impedem duplicidade).
// - ?pilotSingleCase=<uuid do caso> => execução MANUAL ÚNICA do piloto WEG (run-pilot-single-alert.ts), no lugar do ciclo:
//   nunca roda o ciclo normal, não liga risk_alerts_enabled e usa a mesma cadeia de guardas do provider. Com dryRun=1 só
//   simula (sem escrita/envio). ?pilotSingleRecipient=<uuid do usuário da allowlist> seleciona UM destinatário lógico (obrigatório
//   na execução real quando a entrega é a caixa única axion@). Sem dryRun, só envia se o id do caso for IDÊNTICO ao configurado em
//   ACC_PILOT_SINGLE_ALERT_CASE_ID no servidor (armamento explícito e removível); ausente/divergente => 403.
//   &pilotSingleStage=confirmation => em vez do alerta, entrega UMA confirmação de resposta pendente do caso de TESTE armado.
// - ?dryRun=1&inboundCheck=1 => acrescenta ao dry-run o bloco `inboundCheck` (inbound-check.ts): prova, com as variáveis
//   ACC_RISK_ALERTS_INBOUND_* DESTA implantação (Vercel), a renovação do token, o escopo concedido e o perfil da caixa configurada —
//   mesmo com zero escalonamentos. Só indicadores (nenhum e-mail/token), sem consultar mensagens, sem gravar, sem enviar.
//   inboundCheck sem dryRun=1 => 400 (nunca acompanha um ciclo real).
// A janela do consolidado (quarta 07:00 no timezone do projeto) é decidida
// pelo próprio ciclo a cada hora — o agendamento em UTC nunca fixa o
// horário local.
export const runtime = "nodejs";
export const maxDuration = 300;

let inFlight = false;

const EMAIL_REPLY_CONFIRMATIONS_ENABLED_ENV = "ACC_EMAIL_REPLY_CONFIRMATIONS_ENABLED";

async function deliverReplyConfirmationsIfEnabled(input: { dryRun: boolean; scoped: boolean }) {
  if (input.dryRun || input.scoped || process.env[EMAIL_REPLY_CONFIRMATIONS_ENABLED_ENV] !== "true") return null;
  try {
    return await deliverEmailReplyConfirmations({ client: createSupabaseAdminClient(), provider: getEmailProvider() });
  } catch {
    return { error: "Falha ao entregar confirmações de resposta por e-mail." };
  }
}

// ESPECIALISTA por e-mail (Lote 3): responde às consultas registradas pelo worker (Expert da área, limite diário de IA reservado
// na fronteira do provedor) e entrega recibo/resposta ao remetente. FALHA FECHADA: só com ACC_EMAIL_SPECIALIST_ENABLED=true (valor
// exato), nunca em dry-run nem na execução restrita a uma obra. A consulta NÃO altera o item de origem.
async function runSpecialistEmailIfEnabled(input: { dryRun: boolean; scoped: boolean }) {
  if (input.dryRun || input.scoped || !isSpecialistEmailEnabled()) return null;
  try {
    const client = createSupabaseAdminClient();
    const answers = await answerPendingSpecialistConsultations({ client, consultant: createDefaultCycleExpertConsultant(client) });
    const mails = await deliverSpecialistMails({ client, provider: getEmailProvider() });
    return { answers, mails };
  } catch {
    return { error: "Falha ao processar as consultas ao especialista por e-mail." };
  }
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  if (!isCronRequestAuthorized(request, process.env[RISK_ALERTS_CRON_SECRET_ENV]) &&
      !isRiskSchedulerRequestAuthorized(request, url.searchParams, process.env[SCHEDULER_RISK_CRON_SECRET_ENV])) {
    return Response.json({ error: "Não autorizado." }, { status: 401 });
  }
  if (!isWeeklyReportsEnabled()) {
    return new Response(null, { status: 204 });
  }
  if (inFlight) {
    return Response.json({ error: "Ciclo de alertas já em execução." }, { status: 409 });
  }

  // ?pilotAuthCheck=1 => DIAGNÓSTICO somente-leitura da autenticação Gmail do piloto (gmail-auth-check.ts): renova o access token com as
  // credenciais da Vercel e devolve só campos normalizados. Nunca envia, nunca chama o Gmail de mensagens, nunca toca na outbox nem
  // no ciclo. Mesma autenticação (segredo dedicado) da rota; sem endpoint novo.
  if (url.searchParams.get("pilotAuthCheck") === "1") {
    // ?identity=<participante autorizado> verifica a credencial PRÓPRIA dele (sem identity => identidade institucional).
    const check = await runGmailPilotAuthCheck({ identity: url.searchParams.get("identity") });
    return Response.json(check, { status: check.ok ? 200 : 207, headers: { "Cache-Control": "no-store" } });
  }

  const dryRun = url.searchParams.get("dryRun") === "1";
  const projectId = url.searchParams.get("projectId");
  const inboundCheckRequested = url.searchParams.get("inboundCheck") === "1";
  if (inboundCheckRequested && !dryRun) {
    return Response.json({ error: "inboundCheck exige dryRun=1." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }

  const pilotSingle = authorizePilotSingleRequest(url.searchParams);
  if (pilotSingle !== null) {
    if (!pilotSingle.ok) return Response.json({ error: pilotSingle.error }, { status: pilotSingle.status });
    inFlight = true;
    try {
      const run = pilotSingle.stage === "confirmation" ? runPilotSingleConfirmation : runPilotSingleAlert;
      const single = await run({ caseId: pilotSingle.caseId, dryRun: pilotSingle.dryRun, recipientUserId: pilotSingle.recipientUserId });
      return Response.json(single, { status: single.failed > 0 ? 207 : 200 });
    } catch {
      return Response.json({ error: "Falha na execução única do piloto." }, { status: 500 });
    } finally {
      inFlight = false;
    }
  }

  inFlight = true;
  const stopMetrics = startRouteMetrics();
  try {
    // Diagnóstico da credencial de leitura de respostas (só dry-run): nunca lança, não depende de haver escalonamentos.
    const inboundCheck = inboundCheckRequested ? await runInboundMailboxCheck() : null;
    const result = await runRiskAlertCycle({ dryRun, projectId: projectId && /^[0-9a-f-]{36}$/i.test(projectId) ? projectId : null });
    const failed = result.projects.reduce((sum, project) => sum + project.failed, 0);
    // Confirmações das respostas por e-mail (SLA, resumo semanal por item, contrato — fila gravada pelo worker SÓ depois
    // da gravação). FALHA FECHADA: só com ACC_EMAIL_REPLY_CONFIRMATIONS_ENABLED=true (valor exato), nunca em dry-run nem
    // na execução restrita a uma obra. Mesmo provedor (e travas do piloto) dos alertas; erro aqui nunca derruba o ciclo.
    const replyConfirmations = await deliverReplyConfirmationsIfEnabled({ dryRun, scoped: Boolean(projectId) });
    const specialistEmail = await runSpecialistEmailIfEnabled({ dryRun, scoped: Boolean(projectId) });
    return Response.json({ ...result, ...(replyConfirmations ? { replyConfirmations } : {}), ...(specialistEmail ? { specialistEmail } : {}), ...(inboundCheck ? { inboundCheck } : {}), metrics: stopMetrics() }, { status: failed > 0 ? 207 : 200 });
  } catch {
    // Nunca vaza detalhes (tokens, e-mails) no corpo da resposta.
    return Response.json({ error: "Falha ao processar alertas de risco." }, { status: 500 });
  } finally {
    inFlight = false;
  }
}
