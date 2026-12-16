// Leitura (somente SELECT) dos FATOS reais de processamento que alimentam as barras do CONCEITO BASE (R18).
// Estado dos workers: acc_scheduler_heartbeats (servidor, service role; tabela sem acesso para usuários). Documentos/abas: sessão do usuário (RLS).
// Erro de leitura NUNCA vira OCIOSO: o fato fica null e o estado resultante é NAO_COMPROVADO.
import "server-only";
import { createSupabaseAdminClient } from "@axion/db/admin";
import { createSupabaseServerClient } from "@axion/db/server";
import { CONCEITO_PILLARS, deriveProcess, type ConceitoPillarId, type ProcessFacts, type ProcessState } from "@/components/conceito-base/conceito-base-model";
import { factsFor, intervalSeconds, type Heartbeat } from "./process-facts";

export async function getPillarProcessStates(projectId: string): Promise<Record<ConceitoPillarId, { process: ProcessState; detail: string | null }>> {
  const now = new Date();
  const base: Omit<ProcessFacts, "jobRunning" | "jobFailed"> = { attachmentsFailed: null, attachmentsPending: null, sheets: null };
  let hb: Heartbeat[] | null = null;
  try {
    const supabase = await createSupabaseServerClient();
    const [pend, fail, wb] = await Promise.all([
      supabase.from("email_attachments").select("id", { count: "exact", head: true }).eq("project_id", projectId).eq("processing_status", "PENDING"),
      supabase.from("email_attachments").select("id", { count: "exact", head: true }).eq("project_id", projectId).eq("processing_status", "FAILED"),
      supabase.from("weekly_report_workbooks").select("id").eq("project_id", projectId).order("created_at", { ascending: false }).limit(1),
    ]);
    if (!pend.error) base.attachmentsPending = pend.count ?? 0;
    if (!fail.error) base.attachmentsFailed = fail.count ?? 0;
    const wbId = !wb.error ? (wb.data?.[0]?.id as string | undefined) : undefined;
    if (wbId) {
      const { data: sheets, error } = await supabase.from("weekly_report_sheets").select("category,status").eq("workbook_id", wbId);
      if (!error) base.sheets = (sheets ?? []).map((r) => ({ category: r.category as string, status: r.status as string }));
    } else if (!wb.error) base.sheets = [];
  } catch {
    // fatos permanecem null => NAO_COMPROVADO (nunca OCIOSO)
  }
  try {
    const admin = createSupabaseAdminClient();
    const { data, error } = await admin.from("acc_scheduler_heartbeats").select("job,last_started_at,last_finished_at,last_conclusion,max_run");
    if (!error && data) hb = data.map((r) => ({ job: r.job as string, last_started_at: (r.last_started_at as string | null) ?? null, last_finished_at: (r.last_finished_at as string | null) ?? null, last_conclusion: (r.last_conclusion as string | null) ?? null, max_run_seconds: intervalSeconds(r.max_run as string | null) }));
  } catch {
    hb = null;
  }
  return Object.fromEntries(CONCEITO_PILLARS.map((c) => [c.id, deriveProcess(c.id, factsFor(c.id, hb, base, now))])) as Record<ConceitoPillarId, { process: ProcessState; detail: string | null }>;
}
