// R25 REV.05 / A57 — Centro de Saúde. REUTILIZA os fatos que já existem (acc_scheduler_heartbeats, acc_system_health_incidents, contagens de backlog, último dado
// recebido); não cria sistema concorrente nem indicador fictício. Puro e testável. Estados: OPERACIONAL / DEGRADADO / EM_RECUPERACAO / BLOQUEADO / INDETERMINADO.
// Regra de ouro: sem evidência => INDETERMINADO (nunca OPERACIONAL). Pausa deliberada (incidente PAUSED) => BLOQUEADO (aguarda decisão), não "falha".
export type HealthState = "OPERACIONAL" | "DEGRADADO" | "EM_RECUPERACAO" | "BLOQUEADO" | "INDETERMINADO";

export interface HeartbeatFact {
  job: string; kind: string; expected_interval_seconds: number; max_run_seconds: number;
  last_dispatch_at: string | null; last_started_at: string | null; last_finished_at: string | null; last_conclusion: string | null;
  last_success_at: string | null; last_failure_at: string | null; last_failure_code: string | null;
}
export interface IncidentFact { fingerprint: string; status: "OPEN" | "RESOLVED"; summary: string; first_detected_at: string; last_detected_at: string }
export interface HealthFacts {
  now: string; heartbeats: HeartbeatFact[] | null; incidents: IncidentFact[] | null;
  lastEmailReceivedAt: string | null; attachmentsPending: number | null; attachmentsFailed: number | null; documentsAwaitingProcessing: number | null;
  directoryApiEnabled: boolean;
}
export interface HealthComponent {
  id: string; label: string; state: HealthState; lastAttemptAt: string | null; lastSuccessAt: string | null; lastFailureAt: string | null;
  lastDataAt: string | null; delayMinutes: number | null; backlog: number | null; openIncidents: string[]; recovery: string | null; nextAction: string; evidence: string[];
}

const mins = (a: string | null, b: string) => (a ? Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 60_000)) : null);
const FAIL_REASONS = ["DISPATCH_FAILED", "DISPATCH_WITHOUT_START", "STARTED_WITHOUT_FINISH", "JOB_FAILED", "ROUTE_FAILURE"];
const jobIncidents = (inc: IncidentFact[], job: string) => inc.filter((i) => i.status === "OPEN" && i.fingerprint.startsWith(`scheduler:${job}:`)).map((i) => i.fingerprint.split(":")[2]);

export function classifyScheduler(h: HeartbeatFact | undefined, incidents: IncidentFact[] | null, now: string): Pick<HealthComponent, "state" | "recovery" | "nextAction" | "evidence" | "openIncidents"> {
  if (!h || incidents === null) return { state: "INDETERMINADO", recovery: null, nextAction: "Sem registro do agendador/incidentes: verificar a leitura do banco e o workflow.", evidence: ["sem heartbeat ou incidentes legíveis"], openIncidents: [] };
  const open = jobIncidents(incidents, h.job); const ev: string[] = [];
  if (open.includes("PAUSED")) return { state: "BLOQUEADO", recovery: null, nextAction: "Job pausado por decisão do administrador (pg_cron inativo). Retomar exige autorização específica.", evidence: ["incidente PAUSED aberto"], openIncidents: open };
  const nowMs = Date.parse(now); const lastOk = h.last_success_at ? Date.parse(h.last_success_at) : null; const lastFail = h.last_failure_at ? Date.parse(h.last_failure_at) : null;
  const stale = lastOk === null || nowMs - lastOk > h.expected_interval_seconds * 3 * 1000;
  const failing = open.filter((r) => FAIL_REASONS.includes(r));
  if (h.last_started_at && (!h.last_finished_at || Date.parse(h.last_finished_at) < Date.parse(h.last_started_at)) && nowMs - Date.parse(h.last_started_at) <= h.max_run_seconds * 1000) ev.push("execução em andamento");
  const running = ev.includes("execução em andamento");
  if (lastOk !== null) ev.push(`último sucesso ${h.last_success_at}`);
  if (failing.length && (running || (lastOk !== null && lastFail !== null && lastOk > lastFail))) return { state: "EM_RECUPERACAO", recovery: running ? "nova execução em andamento" : "sucesso posterior à falha; aguardando o watchdog resolver o incidente", nextAction: "Aguardar o próximo ciclo; escalar se o incidente persistir após 2 ciclos.", evidence: ev, openIncidents: open };
  if (failing.length) return { state: "DEGRADADO", recovery: null, nextAction: "Investigar a falha registrada (workflow/rota) e corrigir; nada é reativado automaticamente.", evidence: [...ev, ...failing], openIncidents: open };
  if (stale) return { state: lastOk === null ? "INDETERMINADO" : "DEGRADADO", recovery: null, nextAction: lastOk === null ? "Job nunca teve sucesso registrado: verificar se foi ativado." : "Sem sucesso dentro de 3 intervalos: verificar o agendador.", evidence: [...ev, "sucesso fora da janela esperada"], openIncidents: open };
  return { state: "OPERACIONAL", recovery: null, nextAction: "Nenhuma.", evidence: ev, openIncidents: open };
}

const byJob = (f: HealthFacts, job: string) => f.heartbeats?.find((h) => h.job === job);
function sched(f: HealthFacts, id: string, label: string, job: string, extra: Partial<HealthComponent> = {}): HealthComponent {
  const h = byJob(f, job); const c = classifyScheduler(h, f.incidents, f.now);
  return { id, label, state: c.state, lastAttemptAt: h?.last_dispatch_at ?? h?.last_started_at ?? null, lastSuccessAt: h?.last_success_at ?? null, lastFailureAt: h?.last_failure_at ?? null, lastDataAt: null, delayMinutes: mins(h?.last_success_at ?? null, f.now), backlog: null, openIncidents: c.openIncidents, recovery: c.recovery, nextAction: c.nextAction, evidence: c.evidence, ...extra };
}

/** Constrói TODOS os componentes a partir de fatos reais. Nada é inventado: o que não tem fonte vira INDETERMINADO com a razão. */
export function buildHealthCenter(f: HealthFacts): { overall: HealthState; components: HealthComponent[] } {
  const cs: HealthComponent[] = [];
  const g = sched(f, "gmail", "Gmail (coleta)", "gmail-sync");
  // Transporte saudável não prova dado novo: o atraso do ÚLTIMO e-mail é informado, e a ausência de dado recente NÃO rebaixa nem comprova saúde do dado.
  const dataDelay = mins(f.lastEmailReceivedAt, f.now);
  cs.push({ ...g, lastDataAt: f.lastEmailReceivedAt, delayMinutes: dataDelay, evidence: [...g.evidence, f.lastEmailReceivedAt ? `último e-mail ${f.lastEmailReceivedAt} (${Math.floor((dataDelay ?? 0) / 1440)} dia(s))` : "nenhum e-mail registrado", "transporte ≠ dado: sem leitura do Gmail não se distingue ausência de mensagens de perímetro que descarta"], nextAction: g.state === "OPERACIONAL" && (dataDelay ?? 0) > 3 * 1440 ? "Transporte OK, porém sem e-mail novo há mais de 3 dias: conferir no Gmail se houve mensagens do perímetro (contagem 'rejeitadas_pelo_perimetro' no log do workflow)." : g.nextAction });
  cs.push(sched(f, "drive", "Drive (fotos SSMA)", "ssma-drive"));
  cs.push(sched(f, "construmanager", "ConstruManager", "construmanager"));
  cs.push(sched(f, "diario", "Diário de Obra", "diario"));
  const dw = sched(f, "document-worker", "OCR / Document Worker", "document-worker", { backlog: f.attachmentsPending });
  cs.push({ ...dw, evidence: [...dw.evidence, f.attachmentsPending === null ? "backlog desconhecido" : `anexos PENDING: ${f.attachmentsPending}`, `anexos FAILED: ${f.attachmentsFailed ?? "?"}`, `versões aguardando processamento: ${f.documentsAwaitingProcessing ?? "?"}`] });
  cs.push(sched(f, "mpp-worker", "Cronogramas (MPP worker)", "mpp-worker"));
  cs.push(sched(f, "risk-alerts", "Risk Alerts", "risk-alerts"));
  cs.push(sched(f, "weekly", "Relatórios semanais (Weekly All)", "weekly-all"));
  cs.push(sched(f, "ssma-notifications", "SSMA Notifications", "ssma-notifications"));
  const rep = sched(f, "replies", "Replies (respostas por e-mail)", "replies"); const srep = sched(f, "ssma-replies", "SSMA Replies", "ssma-replies");
  cs.push(rep, srep);
  // Supabase/Vercel: só há evidência INDIRETA. Heartbeats legíveis ⇒ banco respondeu; o job system-health (rota Vercel) com sucesso recente ⇒ a rota respondeu.
  cs.push({ id: "supabase", label: "Supabase (banco)", state: f.heartbeats === null ? "INDETERMINADO" : "OPERACIONAL", lastAttemptAt: f.now, lastSuccessAt: f.heartbeats === null ? null : f.now, lastFailureAt: null, lastDataAt: null, delayMinutes: null, backlog: null, openIncidents: [], recovery: null, nextAction: f.heartbeats === null ? "Leitura do banco falhou: verificar conectividade." : "Nenhuma.", evidence: [f.heartbeats === null ? "leitura de heartbeats falhou" : "leitura de heartbeats respondeu nesta consulta"] });
  const sh = sched(f, "vercel", "Vercel (rotas de cron)", "system-health"); cs.push({ ...sh, evidence: [...sh.evidence, "evidência indireta: job system-health é uma rota Vercel"] });
  cs.push({ id: "directory-api", label: "Directory API (Google)", state: f.directoryApiEnabled ? "INDETERMINADO" : "BLOQUEADO", lastAttemptAt: null, lastSuccessAt: null, lastFailureAt: null, lastDataAt: null, delayMinutes: null, backlog: null, openIncidents: [], recovery: null, nextAction: f.directoryApiEnabled ? "Sem sonda de saúde implementada." : "Preparada, NÃO ativada: depende de autorização do proprietário (escopos mínimos).", evidence: [f.directoryApiEnabled ? "habilitada por configuração" : "desabilitada por decisão (não ativar sem autorização)"] });
  const rank: Record<HealthState, number> = { OPERACIONAL: 0, INDETERMINADO: 1, BLOQUEADO: 2, EM_RECUPERACAO: 3, DEGRADADO: 4 };
  const overall = cs.reduce<HealthState>((w, c) => (rank[c.state] > rank[w] ? c.state : w), "OPERACIONAL");
  return { overall, components: cs };
}
export const STATE_LABEL: Record<HealthState, string> = { OPERACIONAL: "Operacional", DEGRADADO: "Degradado", EM_RECUPERACAO: "Em recuperação", BLOQUEADO: "Bloqueado (aguarda decisão)", INDETERMINADO: "Indeterminado" };
