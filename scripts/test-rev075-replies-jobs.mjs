// REV.07.5 — acc-replies / acc-ssma-replies: jobs de processamento de respostas que NUNCA geram alertas novos e nascem desligados.
// Testes estruturais sobre migration, workflow, heartbeat, rota e função (sem rede/banco). Resultado também em JSON (arg 1).
import { readFileSync, writeFileSync } from "node:fs";
const read = (p) => readFileSync(p, "utf8");
const res = [];
function t(id, title, fn) { let ok = false, obt = ""; try { const r = fn(); ok = r === true; obt = ok ? "ok" : String(r); } catch (e) { obt = e.message; } res.push({ id, group: "K", title, rule: "REV.07.5 §4", source: "estrutural (código)", level: "UNITÁRIO", env: "isolado (leitura de arquivos)", status: ok ? "APROVADO" : "REPROVADO", expected: "true", obtained: obt, durationMs: 0 }); }
const mig = read("supabase/migrations/20261218100000_replies_jobs.sql").replace(/^\s*--.*$/gm, "");
const rb = read("supabase/rollbacks/20261218100000_replies_jobs.rollback.sql");
const route = read("apps/web/app/api/cron/ssma-notifications/route.ts");
const server = read("apps/web/lib/ssma/field-notifications/server.ts");
const wf = read(".github/workflows/weekly-schedule-email-ingestion.yml");
const hb = read("scripts/scheduler-heartbeat.mjs");
const body = (name) => { const i = server.indexOf(`export async function ${name}`); const j = server.indexOf("\ninterface PendingConfirmation", i); return server.slice(i, j); };
t("REP-01", "acc-replies despacha SOMENTE a fase replies do workflow (nunca all/alerts/intake)", () => /acc_scheduler_dispatch_workflow\('replies', '\{"phase":"replies"\}'/.test(mig) && !/"phase":"(all|alerts|intake|compare|classify)"/.test(mig));
t("REP-02", "Os dois jobs nascem DESLIGADOS (alter_job active := false) e nenhum é ativado", () => (mig.match(/active := false/g) ?? []).length === 2 && !/active := true/.test(mig));
t("REP-03", "Heartbeats 'replies' (workflow) e 'ssma-replies' (rota repliesOnly) registrados; minuto 4 sem colisão", () => /'replies',\s+'GITHUB_WORKFLOW'/.test(mig) && /'ssma-replies',\s+'VERCEL_ROUTE',\s+'\/api\/cron\/ssma-notifications\?repliesOnly=1'/.test(mig) && /'4-59\/10/.test(mig) && /'4-59\/5/.test(mig));
t("REP-04", "Rollback transacional, recusa com job ativo ou já despachado", () => /begin;/.test(rb) && /commit;/.test(rb) && (rb.match(/ROLLBACK_BLOCKED/g) ?? []).length >= 2);
t("REP-05", "Heartbeat do workflow aceita o job 'replies' e o workflow o usa quando phase=replies", () => /"replies"/.test(hb) && /github\.event\.inputs\.phase == 'replies' && 'replies' \|\| 'weekly-all'/.test(wf));
t("REP-06", "Rota SSMA: modo repliesOnly retorna ANTES da varredura que notifica", () => { const a = route.indexOf("if (repliesOnly)"); const b = route.indexOf("await sweepFieldNotifications("); return a > 0 && b > a && /return Response\.json\(\{ dryRun, repliesOnly: true/.test(route); });
t("REP-07", "repliesOnly não combina com dryRun", () => /repliesOnly && dryRun/.test(route));
t("REP-08", "sweepSsmaRepliesOnly NÃO notifica críticos, NÃO notifica atrasos, NÃO faz follow-up/escalonamento", () => { const b = body("sweepSsmaRepliesOnly"); return b.length > 200 && !/notifyCriticalRecord|loadOverdueActions|notifyEvent|followUpSsmaCorrectiveActions|loadTakeover/.test(b) && /sendPendingSsmaReplyConfirmations/.test(b); });
t("REP-09", "Autenticação preservada: a rota exige CRON_SECRET ou o segredo do agendador SSMA (401 sem segredo)", () => /status: 401/.test(route) && /isCronRequestAuthorized\(request, process\.env\[SCHEDULER_SSMA_CRON_SECRET_ENV\]\)/.test(route));
t("REP-10", "Workflow semanal: job ingest NAO roda por schedule quando o pg_cron e o agendador unico", () => { const lines = wf.replace(/\r/g, "").split("\n"); const i = lines.findIndex((l) => l === "  ingest:"); const c = lines.slice(i + 1, i + 5).find((l) => l.startsWith("    if:")) ?? ""; return c.includes("github.event_name != 'schedule'") && c.includes("ACC_SCHEDULER_PG_CRON_ENABLED != 'true'") && c.includes("ACC_WEEKLY_REPORTS_ENABLED == 'true'"); });
for (const r of res.filter((x) => x.status !== "APROVADO")) console.log("FAIL", r.id, r.title, "->", r.obtained);
console.log(`REV.07.5 replies: ${res.filter((x) => x.status === "APROVADO").length}/${res.length} aprovados`);
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(res, null, 2));
process.exit(res.some((x) => x.status !== "APROVADO") ? 1 : 0);
