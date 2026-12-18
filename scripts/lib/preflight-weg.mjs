// Pré-voo / pós-voo do piloto WEG (R08-F). PURO e SOMENTE LEITURA: recebe o ambiente (variáveis), um snapshot de evidências coletado
// por quem tem acesso (consultas SELECT, painel Vercel, Actions) e o estado do Git/DNS, e devolve PASS | FAIL | WARN | NOT_RUN por
// verificação. Não abre conexões, não grava, não envia, não imprime valores de variáveis (apenas presença/estado).
// Etapas com critérios SEPARADOS: PRE_VOO, DRY_RUN, ENVIO, POS_ENVIO, ENCERRAMENTO. Evidência de envio só é exigida em POS_ENVIO.

export const STAGES = ["PRE_VOO", "DRY_RUN", "ENVIO", "POS_ENVIO", "ENCERRAMENTO"];
/** Baseline histórico da outbox (12/12/2026); atualizar só com evidência. O caso A existente é PENDING -> SENT (não cria linha). */
export const OUTBOX_BASELINE = Object.freeze({ total: 37, SUPPRESSED: 28, SENT: 7, SKIPPED: 1, PENDING: 1 });
export const CASE_A_OUTBOX_ID = "e91b28e3-a178-41fa-879b-56dd419b9c6d";
export const WINDOW1 = Object.freeze({ sources: ["RISCO"], types: ["RISK_PILOT_SINGLE"], maxPerHour: 1, maxPerDay: 1, reserveHour: 0, reserveDay: 0, batch: 1 });
export const AUTHORIZED_RECIPIENTS = Object.freeze({ to: "reynaldo@axion.com.br", cc: "crm@axion.com.br" });

const res = (id, status, detail) => ({ id, status, detail });
// JOB-2: a variável existir (ou estar no ambiente local) não prova contenção. Só aprova com evidência remota: variável remota incluindo o
// piloto E log de um run do commit atual da main mostrando a retenção de risco/por item e a retenção SSMA. Sem evidência => WARN.
function repliesHoldCheck(hold, vars) {
  const sha = (v) => typeof v === "string" && v.length >= 7;
  const missing = [];
  if (vars?.repliesHoldIncludesPilot !== true) missing.push("variável remota incluindo o projeto piloto");
  const run = hold?.workflowRunHeadSha, main = hold?.mainHeadSha;
  if (!(sha(run) && sha(main) && (run.startsWith(main) || main.startsWith(run)))) missing.push("run do workflow no commit atual da main");
  if (hold?.riskAndItemLogLine !== true) missing.push("log da retenção de risco/por item");
  if (hold?.ssmaLogLine !== true) missing.push("log da retenção SSMA");
  return missing.length === 0 ? res("JOB-2", "PASS", `retenção aplicada nas três fases no commit ${run.slice(0, 8)}`) : res("JOB-2", "WARN", `job 13 ativo sem evidência de contenção (D2); falta: ${missing.join("; ")}`);
}

const has = (env, k) => typeof env[k] === "string" && env[k].trim() !== "";
const setEq = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

/**
 * @param {{stage:string, env:Record<string,string|undefined>, config:any, snapshot?:any, git?:any, dns?:any}} input
 *  config = resultado de parseGovernorConfig(env) (injetado para manter este arquivo puro e sem TS).
 */
export function evaluatePreflight({ stage, env, config, snapshot = null, git = null, dns = null }) {
  if (!STAGES.includes(stage)) throw new Error(`etapa inválida: ${stage}`);
  const out = [];
  const armed = has(env, "ACC_PILOT_SINGLE_ALERT_CASE_ID") || has(env, "ACC_PILOT_SINGLE_ALERT_RECIPIENT_ID");
  const armedBoth = has(env, "ACC_PILOT_SINGLE_ALERT_CASE_ID") && has(env, "ACC_PILOT_SINGLE_ALERT_RECIPIENT_ID");
  const sendStage = stage === "ENVIO";

  // ---- configuração (todas as etapas)
  out.push(config.invalid.length === 0 ? res("CFG-1", "PASS", "configuração do governador válida") : res("CFG-1", "FAIL", `configuração inválida: ${config.invalid.join("; ")}`));
  if (sendStage) {
    out.push(config.killSwitch === false ? res("KS-1", "PASS", "Kill Switch desligado (janela de envio)") : res("KS-1", "FAIL", "Kill Switch deve estar desligado SÓ durante a janela de envio"));
    out.push(armedBoth ? res("ARM-1", "PASS", "envio único armado (caso e destinatário)") : res("ARM-1", "FAIL", "envio único não armado"));
    const src = [...config.enabledSources];
    out.push(setEq(src, WINDOW1.sources) ? res("SRC-1", "PASS", "fonte restrita a RISCO") : res("SRC-1", "FAIL", `fontes habilitadas: ${src.join(",")}`));
    out.push(src.includes("RELATORIO_SEMANAL") ? res("SRC-2", "FAIL", "RELATORIO_SEMANAL habilitada (digest das quartas 10:00 UTC)") : res("SRC-2", "PASS", "digest semanal barrado"));
    const types = config.enabledTypes ? [...config.enabledTypes] : null;
    out.push(types && setEq(types, WINDOW1.types) ? res("TYP-1", "PASS", "tipo restrito a RISK_PILOT_SINGLE") : res("TYP-1", "FAIL", `tipos habilitados: ${types ? types.join(",") : "TODOS"}`));
    const lim = config.maxPerHour === 1 && config.maxPerDay === 1 && config.criticalReservePerHour === 0 && config.criticalReservePerDay === 0 && config.batchSize === 1;
    out.push(lim ? res("LIM-1", "PASS", "limites 1/h, 1/dia, reserva 0, lote 1") : res("LIM-1", "FAIL", `limites: h=${config.maxPerHour} d=${config.maxPerDay} reserva=${config.criticalReservePerHour}/${config.criticalReservePerDay} lote=${config.batchSize}`));
    out.push(config.enabledProjects && config.enabledProjects.size === 1 ? res("PRJ-1", "PASS", "um único projeto habilitado") : res("PRJ-1", "FAIL", "habilite exatamente o projeto do piloto"));
    out.push(config.dynamicControl ? res("DYN-1", "PASS", "interruptor dinâmico em modo enforce") : res("DYN-1", "FAIL", "ACC_ALERT_DYNAMIC_CONTROL=enforce é obrigatório na janela"));
  } else {
    out.push(config.killSwitch === true ? res("KS-1", "PASS", "Kill Switch ligado") : res("KS-1", "FAIL", `Kill Switch deve estar LIGADO em ${stage}`));
    out.push(!armed ? res("ARM-1", "PASS", "sem armamento do envio único") : res("ARM-1", "FAIL", `envio único armado em ${stage} (desarmar)`));
  }
  out.push(env.ACC_EMAIL_REPLY_CONFIRMATIONS_ENABLED === "true" ? res("D1-1", "FAIL", "ACC_EMAIL_REPLY_CONFIRMATIONS_ENABLED=true não é necessário no piloto (E1/E2 usam RISK_ACTION_CONFIRMATION)") : res("D1-1", "PASS", "confirmação por token de SLA/resumo/contrato desabilitada (D1)"));
  out.push(config.outboundProduction ? res("OUT-1", "WARN", "ACC_OUTBOUND_MODE=production exige allowlist + limite (verificar)") : res("OUT-1", "PASS", "modo piloto de saída"));

  // ---- Git (local)
  if (git) {
    out.push(git.clean ? res("GIT-1", "PASS", `working tree limpa em ${git.head}`) : res("GIT-1", "WARN", `${git.dirtyCount} alteração(ões) local(is) não commitada(s)`));
    out.push(git.publishedContainsHead === true ? res("GIT-2", "PASS", "commit local contido no remoto") : git.publishedContainsHead === false ? res("GIT-2", sendStage ? "FAIL" : "WARN", "commit local NÃO está publicado: produção roda outro código") : res("GIT-2", "NOT_RUN", "publicação não verificada"));
  } else out.push(res("GIT-1", "NOT_RUN", "estado do Git não informado"));

  // ---- DNS (somente leitura)
  if (dns) {
    out.push(dns.spf ? res("DNS-1", "PASS", "SPF presente") : res("DNS-1", sendStage ? "FAIL" : "WARN", "SPF ausente (entregabilidade): bloqueia o envio real"));
    out.push(dns.dkim ? res("DNS-2", "PASS", "DKIM presente no seletor em uso") : res("DNS-2", sendStage ? "FAIL" : "WARN", "DKIM não encontrado (seletor em uso desconhecido)"));
    out.push(dns.dmarc ? res("DNS-3", dns.dmarcPolicy === "none" ? "WARN" : "PASS", `DMARC presente (p=${dns.dmarcPolicy ?? "?"})`) : res("DNS-3", "WARN", "DMARC ausente"));
    out.push(dns.mx ? res("DNS-4", "PASS", "MX presente") : res("DNS-4", "FAIL", "MX ausente"));
  } else out.push(res("DNS-1", "NOT_RUN", "DNS não consultado"));

  // ---- snapshot remoto (evidência coletada por operador; nunca consultada por este código)
  if (!snapshot) {
    for (const id of ["OBX-1", "JOB-1", "DEP-1", "WF-1", "VAR-1", "GML-1", "CRD-1"]) out.push(res(id, "NOT_RUN", "sem snapshot de evidências (consulta read-only a ser feita pelo operador)"));
  } else {
    const o = snapshot.outbox;
    if (stage === "POS_ENVIO") {
      const row = snapshot.caseRow;
      out.push(row && row.id === CASE_A_OUTBOX_ID && row.status === "SENT" && row.attemptCount === 1 && row.providerMessageIdPresent ? res("OBX-1", "PASS", "caso A: PENDING -> SENT, 1 tentativa, provider_message_id presente (mesma linha)") : res("OBX-1", "FAIL", `caso A fora do esperado: ${JSON.stringify(row ?? null)}`));
      const exp = { total: OUTBOX_BASELINE.total + (snapshot.expectedNewRows ?? 0), SENT: OUTBOX_BASELINE.SENT + 1 + (snapshot.expectedNewSent ?? 0), PENDING: OUTBOX_BASELINE.PENDING - 1 };
      const ok = o && o.total === exp.total && o.byStatus.SENT === exp.SENT && (o.byStatus.PENDING ?? 0) === exp.PENDING;
      out.push(ok ? res("OBX-2", "PASS", `transição por ID confere (total ${o.total}, SENT ${o.byStatus.SENT}, PENDING ${o.byStatus.PENDING ?? 0})`) : res("OBX-2", "FAIL", `contagens divergem do esperado ${JSON.stringify(exp)} obtido ${JSON.stringify(o)}`));
      out.push((snapshot.messagesInSent ?? null) === 1 ? res("OBX-3", "PASS", "exatamente 1 mensagem em Enviados") : res("OBX-3", "FAIL", `mensagens em Enviados: ${snapshot.messagesInSent ?? "não verificado"}`));
      out.push(snapshot.recipients && snapshot.recipients.to === AUTHORIZED_RECIPIENTS.to && snapshot.recipients.cc === AUTHORIZED_RECIPIENTS.cc && snapshot.recipients.bcc === null ? res("OBX-4", "PASS", "To/Cc/Bcc conferem (Bcc ausente)") : res("OBX-4", "FAIL", "destinatários fora do autorizado ou Bcc presente"));
      out.push(snapshot.ledger && snapshot.ledger.emailSent === 1 && snapshot.ledger.pilotRun === 1 ? res("EVL-1", "PASS", "Event Ledger: RISK_ALERT_EMAIL_SENT=1 e RISK_ALERT_PILOT_SINGLE_RUN=1") : res("EVL-1", "FAIL", `Event Ledger divergente: ${JSON.stringify(snapshot.ledger ?? null)}`));
    } else {
      // Sem envio esperado: a outbox deve estar exatamente no baseline (nenhuma evidência de envio é exigida aqui).
      const same = o && o.total === OUTBOX_BASELINE.total && Object.entries(OUTBOX_BASELINE).every(([k, v]) => k === "total" || (o.byStatus[k] ?? 0) === v);
      out.push(stage === "ENVIO" ? res("OBX-1", "PASS", "baseline da outbox lido antes do envio") : same ? res("OBX-1", "PASS", "outbox no baseline (37 = 28/7/1/1)") : res("OBX-1", "FAIL", `outbox diverge do baseline: ${JSON.stringify(o ?? null)}`));
    }
    out.push((snapshot.uncertainCount ?? 0) === 0 ? res("UNC-1", "PASS", "nenhuma linha FAILED/UNCERTAIN") : res("UNC-1", "FAIL", `${snapshot.uncertainCount} linha(s) UNCERTAIN: reconciliar antes de qualquer janela`));
    const jobs = snapshot.jobs?.activeIds ?? null;
    let job2 = null;
    if (jobs) {
      const unexpected = jobs.filter((j) => ![6, 8, 9, 10, 12, 13].includes(j));
      out.push(unexpected.length === 0 ? res("JOB-1", "PASS", `jobs ativos esperados: ${jobs.join(",")}`) : res("JOB-1", "FAIL", `jobs ativos inesperados: ${unexpected.join(",")}`));
      job2 = jobs.includes(13) ? repliesHoldCheck(snapshot.repliesHold, snapshot.workflowVars) : res("JOB-2", "PASS", "job 13 inativo");
      out.push(job2);
    } else out.push(res("JOB-1", "NOT_RUN", "jobs não informados"));
    out.push(snapshot.deployment ? (snapshot.deployment.state === "READY" && (!git?.head || snapshot.deployment.commit?.startsWith(git.mainRef ?? "")) ? res("DEP-1", "PASS", `deployment ${snapshot.deployment.state}`) : res("DEP-1", "WARN", `deployment ${snapshot.deployment.state} @ ${snapshot.deployment.commit}`)) : res("DEP-1", "NOT_RUN", "deployment não informado"));
    // R09 - coexistência de deployments: a janela dinâmica só vale em deployments que rodam o código candidato. Qualquer deployment de produção
    // ainda ativo com commit diferente (ou sem a camada) ignora a janela => reprova nas etapas de envio; avisa nas demais.
    const live = snapshot.deployment?.activeCommits;
    out.push(Array.isArray(live) && live.length > 0
      ? (live.every((c) => typeof c === "string" && c.length >= 7 && (!git?.head || c.startsWith(git.head.slice(0, 7)) || git.head.startsWith(c.slice(0, 7))))
        ? res("DEP-2", "PASS", `todos os ${live.length} deployment(s) ativos rodam o commit candidato`)
        : res("DEP-2", sendStage ? "FAIL" : "WARN", "há deployment ativo com commit diferente do candidato (política de janela dinâmica divergente)"))
      : res("DEP-2", "NOT_RUN", "commits dos deployments ativos não informados"));
    out.push(snapshot.workflows ? (snapshot.workflows.pilotSingleEnabled === (sendStage) ? res("WF-1", "PASS", "workflow pilot-single-alert no estado esperado para a etapa") : res("WF-1", "FAIL", `workflow pilot-single-alert habilitado=${snapshot.workflows.pilotSingleEnabled} (esperado ${sendStage})`)) : res("WF-1", "NOT_RUN", "workflows não informados"));
    out.push(snapshot.gmail ? (snapshot.gmail.reynaldo === "OPERACIONAL" && snapshot.gmail.crm === "OPERACIONAL" ? res("GML-1", "PASS", "caixas reynaldo@ e crm@ OPERACIONAIS") : res("GML-1", "FAIL", `estado das caixas: ${JSON.stringify(snapshot.gmail)}`)) : res("GML-1", "NOT_RUN", "estado das caixas não informado"));
    // Variáveis do GitHub Actions (vars.*) que decidem QUEM agenda e SE o workflow de respostas faz algo (leitura exclusiva do operador).
    const wv = snapshot.workflowVars;
    out.push(!wv ? res("VAR-1", "NOT_RUN", "variáveis do GitHub Actions não informadas (ACC_SCHEDULER_PG_CRON_ENABLED / ACC_WEEKLY_REPORTS_ENABLED)")
      : wv.schedulerPgCron === "true" ? res("VAR-1", "PASS", "agendador único = pg_cron (o schedule do GitHub não executa a ingestão)")
        : res("VAR-1", "FAIL", "ACC_SCHEDULER_PG_CRON_ENABLED != true: risco de DOIS agendadores (pg_cron + schedule do GitHub)"));
    // VAR-2: com respostas semanais ligadas, o aviso só fecha com a retenção da WEG COMPROVADA no commit vigente (JOB-2 PASS com job 13 ativo e
    // run do commit candidato). Evidência ausente, incompleta ou desatualizada mantém o WARN.
    if (wv) {
      if (wv.weeklyReportsEnabled !== "true") out.push(res("VAR-2", "PASS", "ACC_WEEKLY_REPORTS_ENABLED != true: o workflow do job 13 não executa a fase replies"));
      else {
        const runSha = snapshot.repliesHold?.workflowRunHeadSha;
        const sameAsCandidate = !git?.head || (typeof runSha === "string" && (git.head.startsWith(runSha.slice(0, 7)) || runSha.startsWith(git.head.slice(0, 7))));
        const closed = job2?.status === "PASS" && Array.isArray(jobs) && jobs.includes(13) && sameAsCandidate;
        out.push(closed
          ? res("VAR-2", "PASS", `ACC_WEEKLY_REPORTS_ENABLED=true com retenção da WEG comprovada (JOB-2) no commit ${runSha.slice(0, 8)}`)
          : res("VAR-2", "WARN", `ACC_WEEKLY_REPORTS_ENABLED=true: o job 13 processa respostas e a retenção não está comprovada no commit vigente (JOB-2 ${job2?.status ?? "não avaliado"}${job2?.status === "PASS" && !sameAsCandidate ? ", run de outro commit" : ""})`));
      }
    }
    out.push(snapshot.credentialRevoked === true ? res("CRD-1", "PASS", "revogação da credencial exposta confirmada") : snapshot.credentialRevoked === false ? res("CRD-1", "FAIL", "credencial exposta NÃO revogada") : res("CRD-1", "NOT_RUN", "revogação não confirmada (somente o titular no console do provedor)"));
  }
  const summary = { FAIL: 0, WARN: 0, NOT_RUN: 0, PASS: 0 };
  for (const r of out) summary[r.status] += 1;
  return { stage, results: out, summary, go: summary.FAIL === 0 && (stage !== "ENVIO" || summary.NOT_RUN === 0 && summary.WARN === 0) };
}

/** Critérios de abortagem durante a janela. Qualquer um => parar, não retentar, desarmar, preservar evidências. */
export function evaluateAbort(o) {
  const reasons = [];
  if (o.recipientOutsideAllowlist) reasons.push("destinatário não autorizado");
  if (o.bccPresent) reasons.push("Bcc inesperado");
  if ((o.messagesSent ?? 0) > 1) reasons.push("mais de uma mensagem no envio único");
  if (o.baselineDivergence) reasons.push("divergência de baseline");
  if (o.ambiguousTimeout) reasons.push("timeout ambíguo");
  if (o.failedOrUncertainInWindow) reasons.push("FAILED/UNCERTAIN relacionado à janela");
  if (o.duplicate) reasons.push("duplicidade");
  if (o.unexpectedGovernorError) reasons.push("erro inesperado do governador");
  if (o.sourceOrTypeUnauthorized) reasons.push("fonte ou tipo não autorizado");
  if (o.monitoringLost) reasons.push("perda de capacidade de monitoramento");
  if (o.containmentFailed) reasons.push("falha no mecanismo de contenção");
  if (o.windowExpired) reasons.push("janela expirada");
  return { abort: reasons.length > 0, reasons, then: reasons.length ? ["conter", "não retentar", "preservar evidências", "desarmar", "confirmar estado final", "emitir relatório"] : [] };
}
