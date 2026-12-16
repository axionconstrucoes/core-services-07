// Leitura SOMENTE LEITURA dos fatos do Centro de Saúde (service role no servidor; a página é restrita a administradores). Erro de leitura => fato null => INDETERMINADO.
import "server-only";
import { createSupabaseAdminClient } from "@axion/db/admin";
import { createSupabaseServerClient } from "@axion/db/server";
import { intervalSeconds } from "@/lib/pilares/process-facts";
import { buildHealthCenter, type HeartbeatFact, type IncidentFact } from "./health-center";

export async function getHealthCenter(projectId: string) {
  const now = new Date().toISOString();
  let heartbeats: HeartbeatFact[] | null = null; let incidents: IncidentFact[] | null = null;
  try {
    const admin = createSupabaseAdminClient();
    const [hb, inc] = await Promise.all([
      admin.from("acc_scheduler_heartbeats").select("job,kind,expected_interval,max_run,last_dispatch_at,last_started_at,last_finished_at,last_conclusion,last_success_at,last_failure_at,last_failure_code"),
      admin.from("acc_system_health_incidents").select("fingerprint,status,summary,first_detected_at,last_detected_at").eq("source_type", "SCHEDULER"),
    ]);
    if (!hb.error && hb.data) heartbeats = hb.data.map((r) => ({ job: r.job as string, kind: r.kind as string, expected_interval_seconds: intervalSeconds(r.expected_interval as string | null), max_run_seconds: intervalSeconds(r.max_run as string | null), last_dispatch_at: (r.last_dispatch_at as string | null) ?? null, last_started_at: (r.last_started_at as string | null) ?? null, last_finished_at: (r.last_finished_at as string | null) ?? null, last_conclusion: (r.last_conclusion as string | null) ?? null, last_success_at: (r.last_success_at as string | null) ?? null, last_failure_at: (r.last_failure_at as string | null) ?? null, last_failure_code: (r.last_failure_code as string | null) ?? null }));
    if (!inc.error && inc.data) incidents = inc.data as IncidentFact[];
  } catch { /* fatos permanecem null => INDETERMINADO */ }
  let lastEmailReceivedAt: string | null = null, attachmentsPending: number | null = null, attachmentsFailed: number | null = null, documentsAwaitingProcessing: number | null = null;
  try {
    const sb = await createSupabaseServerClient();
    const [e, p, f, d] = await Promise.all([
      sb.from("emails").select("sent_at").eq("project_id", projectId).order("sent_at", { ascending: false }).limit(1),
      sb.from("email_attachments").select("id", { count: "exact", head: true }).eq("project_id", projectId).eq("processing_status", "PENDING"),
      sb.from("email_attachments").select("id", { count: "exact", head: true }).eq("project_id", projectId).eq("processing_status", "FAILED"),
      sb.from("document_versions").select("id", { count: "exact", head: true }).eq("project_id", projectId).eq("processing_status", "AWAITING_PROCESSING"),
    ]);
    if (!e.error) lastEmailReceivedAt = (e.data?.[0]?.sent_at as string | undefined) ?? null;
    if (!p.error) attachmentsPending = p.count ?? 0; if (!f.error) attachmentsFailed = f.count ?? 0; if (!d.error) documentsAwaitingProcessing = d.count ?? 0;
  } catch { /* idem */ }
  return buildHealthCenter({ now, heartbeats, incidents, lastEmailReceivedAt, attachmentsPending, attachmentsFailed, documentsAwaitingProcessing, directoryApiEnabled: process.env.ACC_DIRECTORY_API_ENABLED === "true" });
}
