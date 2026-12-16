// Funções PURAS (testáveis) que transformam o estado dos workers (heartbeats) em fatos de processamento do CONCEITO BASE.
import { PILLAR_JOBS, type ConceitoPillarId, type ProcessFacts } from "@/components/conceito-base/conceito-base-model";

export interface Heartbeat { job: string; last_started_at: string | null; last_finished_at: string | null; last_conclusion: string | null; max_run_seconds: number }

/** Execução comprovada: iniciada, não finalizada depois do início e ainda dentro do tempo máximo (max_run). */
export function isRunning(h: Heartbeat, now: Date): boolean {
  if (!h.last_started_at) return false;
  const started = Date.parse(h.last_started_at);
  if (!Number.isFinite(started)) return false;
  const finished = h.last_finished_at ? Date.parse(h.last_finished_at) : NaN;
  if (Number.isFinite(finished) && finished >= started) return false;
  return now.getTime() - started <= h.max_run_seconds * 1000;
}

export function factsFor(id: ConceitoPillarId, hb: Heartbeat[] | null, base: Omit<ProcessFacts, "jobRunning" | "jobFailed">, now: Date): ProcessFacts {
  const jobs = PILLAR_JOBS[id];
  if (!jobs || hb === null) return { ...base, jobRunning: jobs ? null : false, jobFailed: jobs ? null : false };
  const mine = hb.filter((h) => jobs.includes(h.job));
  if (mine.length === 0) return { ...base, jobRunning: null, jobFailed: null }; // sem registro do worker => não comprovado
  return { ...base, jobRunning: mine.some((h) => isRunning(h, now)), jobFailed: mine.some((h) => h.last_conclusion === "failure") };
}

/** Converte "00:30:00" (intervalo do Postgres) em segundos; formato desconhecido => 30 min (padrão da tabela). */
export function intervalSeconds(v: string | null): number {
  const m = /^(?:(\d+) days? )?(\d{1,2}):(\d{2}):(\d{2})/.exec(v ?? "");
  if (!m) return 30 * 60;
  return Number(m[1] ?? 0) * 86400 + Number(m[2]) * 3600 + Number(m[3]) * 60 + Number(m[4]);
}
