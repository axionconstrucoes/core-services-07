// FIXTURE estática (R25 REV.06): monta o componente REAL HealthCenterPanel com fatos SINTÉTICOS (sem login/Supabase/rede).
// Cenas por hash: #misto (coleta ok, workers pausados deliberadamente, falha real) e #sem-evidencia (tudo INDETERMINADO).
import { createRoot } from "react-dom/client";
import { HealthCenterPanel } from "@/components/integrations/health-center-panel";
import { buildHealthCenter, type HeartbeatFact, type IncidentFact } from "@/lib/health/health-center";

const NOW = "2026-12-14T12:00:00Z";
const hb = (job: string, o: Partial<HeartbeatFact> = {}): HeartbeatFact => ({ job, kind: "GITHUB_WORKFLOW", expected_interval_seconds: 900, max_run_seconds: 600, last_dispatch_at: "2026-12-14T11:50:00Z", last_started_at: "2026-12-14T11:50:05Z", last_finished_at: "2026-12-14T11:52:00Z", last_conclusion: "success", last_success_at: "2026-12-14T11:52:00Z", last_failure_at: null, last_failure_code: null, ...o });
const inc = (job: string, reason: string): IncidentFact => ({ fingerprint: `scheduler:${job}:${reason}`, status: "OPEN", summary: reason === "PAUSED" ? "Job PAUSADO deliberadamente. Não é falha." : `Falha ${reason}`, first_detected_at: "2026-12-10T10:00:00Z", last_detected_at: "2026-12-14T11:55:00Z" });
const scene = (location.hash || "#misto").slice(1);
const facts = scene === "sem-evidencia"
  ? { now: NOW, heartbeats: null, incidents: null, lastEmailReceivedAt: null, attachmentsPending: null, attachmentsFailed: null, documentsAwaitingProcessing: null, directoryApiEnabled: false }
  : { now: NOW, heartbeats: [hb("gmail-sync"), hb("document-worker", { last_success_at: "2026-11-25T00:42:56Z" }), hb("mpp-worker", { last_success_at: "2026-11-20T00:00:00Z" }), hb("diario", { last_success_at: "2026-12-14T11:30:00Z", last_failure_at: "2026-12-14T11:55:00Z", last_failure_code: "JOB_FAILURE", last_conclusion: "failure" }), hb("replies", { last_failure_at: "2026-12-14T11:40:00Z", last_failure_code: "DISPATCH_HTTP_422" })],
      incidents: [inc("document-worker", "PAUSED"), inc("mpp-worker", "PAUSED"), inc("diario", "JOB_FAILED"), inc("replies", "DISPATCH_FAILED")], lastEmailReceivedAt: "2026-12-07T13:36:28Z", attachmentsPending: 420, attachmentsFailed: 0, documentsAwaitingProcessing: 3, directoryApiEnabled: false };
const { overall, components } = buildHealthCenter(facts);
createRoot(document.getElementById("root")!).render(<div style={{ padding: 16, maxWidth: 1600 }}><HealthCenterPanel overall={overall} components={components} /></div>);
setTimeout(() => { (window as unknown as { __ready: boolean }).__ready = true; }, 150);
