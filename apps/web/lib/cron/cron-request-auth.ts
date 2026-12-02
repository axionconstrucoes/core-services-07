// Autenticação das rotas de cron — PURA (sem "server-only" para ser
// testável por script Node). O segredo só é aceito no header
// `Authorization: Bearer <CRON_SECRET>`: query string, cookies ou outros
// headers nunca autenticam. Comparação em tempo constante; o header nunca
// é registrado nem devolvido.

import { timingSafeEqual } from "node:crypto";

/** Segredo DEDICADO do ciclo de alertas de risco (piloto) — nunca o CRON_SECRET dos crons Vercel. */
export const RISK_ALERTS_CRON_SECRET_ENV = "ACC_RISK_ALERTS_CRON_SECRET";
export const SCHEDULER_RISK_CRON_SECRET_ENV = "ACC_SCHEDULER_RISK_CRON_SECRET";
export const SCHEDULER_SSMA_CRON_SECRET_ENV = "ACC_SCHEDULER_SSMA_CRON_SECRET";
/** Segredo DEDICADO do watchdog do system-health (= Vault acc_system_health_watchdog_secret); só vale nessa rota. */
export const SYSTEM_HEALTH_WATCHDOG_SECRET_ENV = "ACC_SYSTEM_HEALTH_WATCHDOG_SECRET";

export function isCronRequestAuthorized(request: Pick<Request, "headers">, cronSecret: string | undefined): boolean {
  const expectedSecret = cronSecret?.trim();
  if (!expectedSecret) return false;
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return false;
  const presented = Buffer.from(header.slice("Bearer ".length));
  const expected = Buffer.from(expectedSecret);
  return presented.length === expected.length && timingSafeEqual(presented, expected);
}


// O agendador pode executar o ciclo regular e a prévia, sem acesso aos modos do piloto.
export function isRiskSchedulerRequestAuthorized(
  request: Pick<Request, "headers">,
  params: URLSearchParams,
  cronSecret: string | undefined,
): boolean {
  for (const key of params.keys()) {
    if (key !== "dryRun" && key !== "projectId" && key !== "inboundCheck") return false;
  }
  return isCronRequestAuthorized(request, cronSecret);
}
