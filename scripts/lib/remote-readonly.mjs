// Verificações REMOTAS SOMENTE LEITURA (R09) do GitHub Actions: variáveis de agendamento e estado dos workflows do piloto.
// Gera o trecho do snapshot que o pré-voo (preflight-weg) consome. Só faz GET; nunca escreve, habilita, desabilita ou dispara nada.
// Credencial: lida do ambiente (GITHUB_TOKEN/GH_TOKEN), usada só no cabeçalho de autorização e NUNCA impressa nem devolvida.

export const PILOT_WORKFLOW_FILES = Object.freeze({
  pilotSingle: "pilot-single-alert.yml",
  riskAlertsDryRun: "risk-alerts-weg-dry-run.yml",
  weeklyIngestion: "weekly-schedule-email-ingestion.yml",
  gmailInboundSync: "gmail-inbound-sync.yml",
  alertReminders: "alert-reminders.yml",
  contractAlertBatches: "contract-alert-batches.yml",
});
const WATCHED_VARS = Object.freeze(["ACC_SCHEDULER_PG_CRON_ENABLED", "ACC_WEEKLY_REPORTS_ENABLED", "ACC_REPLIES_HOLD_PROJECT_IDS", "ACC_ALERT_DYNAMIC_CONTROL"]);

/** Extrai owner/repo de uma URL de remoto. Credenciais embutidas na URL são descartadas (nunca retornadas). */
export function parseRepo(remoteUrl) {
  const m = String(remoteUrl ?? "").match(/github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\s*$/i);
  return m ? { owner: m[1], repo: m[2] } : null;
}

async function getJson(fetchImpl, url, token) {
  const res = await fetchImpl(url, { method: "GET", headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "acc-readonly-check", Authorization: `Bearer ${token}` } });
  if (!res.ok) return { ok: false, status: res.status };
  return { ok: true, data: await res.json() };
}

/**
 * @returns {Promise<{status:"OK"|"NOT_RUN"|"ERROR", reason?:string, workflowVars?:object, workflows?:object, manual?:string[]}>}
 */
export async function collectGithubSnapshot({ token, owner, repo, fetchImpl = globalThis.fetch }) {
  const manual = [
    "gh variable list --repo <owner>/<repo>",
    "gh workflow list --all --repo <owner>/<repo>",
    "gh workflow view pilot-single-alert.yml --repo <owner>/<repo>",
  ];
  if (!token) return { status: "NOT_RUN", reason: "sem GITHUB_TOKEN/GH_TOKEN no ambiente (leitura exige permissão de repositório)", manual };
  if (!owner || !repo) return { status: "NOT_RUN", reason: "remoto GitHub não identificado", manual };
  const base = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions`;
  const vars = await getJson(fetchImpl, `${base}/variables?per_page=100`, token);
  const wfs = await getJson(fetchImpl, `${base}/workflows?per_page=100`, token);
  if (!vars.ok && !wfs.ok) return { status: "ERROR", reason: `leitura recusada (variáveis HTTP ${vars.status}, workflows HTTP ${wfs.status})`, manual };
  const out = { status: "OK" };
  if (vars.ok) {
    const byName = new Map((vars.data?.variables ?? []).map((v) => [v.name, v.value]));
    out.workflowVars = {
      schedulerPgCron: byName.has("ACC_SCHEDULER_PG_CRON_ENABLED") ? String(byName.get("ACC_SCHEDULER_PG_CRON_ENABLED")) : "unset",
      weeklyReportsEnabled: byName.has("ACC_WEEKLY_REPORTS_ENABLED") ? String(byName.get("ACC_WEEKLY_REPORTS_ENABLED")) : "unset",
      // Só presença: a lista de projetos retidos não é impressa.
      repliesHoldConfigured: byName.has("ACC_REPLIES_HOLD_PROJECT_IDS") && String(byName.get("ACC_REPLIES_HOLD_PROJECT_IDS")).trim() !== "",
      present: WATCHED_VARS.filter((n) => byName.has(n)),
    };
  }
  if (wfs.ok) {
    const list = wfs.data?.workflows ?? [];
    const stateOf = (file) => list.find((w) => String(w.path).endsWith(`/${file}`))?.state ?? "not_found";
    const states = Object.fromEntries(Object.entries(PILOT_WORKFLOW_FILES).map(([k, f]) => [k, stateOf(f)]));
    out.workflows = {
      pilotSingleEnabled: states.pilotSingle === "active",
      states,
      activeCount: list.filter((w) => w.state === "active").length,
      suspended: list.filter((w) => w.state !== "active").map((w) => `${String(w.path).split("/").pop()}:${w.state}`).sort(),
    };
  }
  return out;
}
