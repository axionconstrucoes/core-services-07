// Recuperação de integração (incidente Gmail 429 de 01/12/2026): quando uma integração que gerou alerta técnico volta a
// operar (status CONECTADO e sem aviso de falha), o incidente é encerrado e a Diretoria recebe UMA confirmação de
// recuperação, com cópia de controle para o CRM. Sem migration: usa status/resolved_at de acc_system_health_incidents.
//
// Garantias:
//   - Uma única confirmação por incidente: o encerramento é condicional (status = OPEN) e a confirmação usa um registro
//     próprio de incidente (impressão digital "recuperacao:<id>", único por projeto), com a outbox idempotente de sempre.
//   - Incidente nunca notificado (notified_at nulo) é encerrado sem e-mail: não houve alerta a confirmar.
//   - A impressão digital do incidente encerrado ganha o sufixo ":encerrado:<id>", para que uma NOVA falha igual no
//     futuro abra um incidente novo (e um novo alerta), em vez de ficar silenciada pelo antigo.

type Admin = {
  from: (table: string) => any; // eslint-disable-line @typescript-eslint/no-explicit-any
};

export type RecoveryDelivery = (
  incident: { id: string; projectId: string; projectName: string; sourceType: string; summary: string; kind: "RECUPERACAO" },
  nowIso: string
) => Promise<{ ok: boolean }>;

export const RECOVERY_CONFIRMATION_MAX_AGE_MS = 30 * 24 * 3600e3;

export interface RecoveryResult {
  resolved: number;
  confirmationsSent: number;
  confirmationFailures: number;
}

export function recoverySummary(sourceType: string, failureSummary: string, firstDetectedAt: string | null): string {
  return (
    `RECUPERADA: a integração ${sourceType} voltou a operar normalmente. ` +
    `Falha encerrada: "${failureSummary}"` +
    (firstDetectedAt ? ` (detectada em ${firstDetectedAt}).` : ".")
  ).slice(0, 500);
}

export async function processIntegrationRecoveries(
  admin: Admin,
  deliver: RecoveryDelivery,
  nowIso: string
): Promise<RecoveryResult> {
  const result: RecoveryResult = { resolved: 0, confirmationsSent: 0, confirmationFailures: 0 };
  const projectNames = new Map<string, string>();

  const { data: healthy, error } = await admin
    .from("project_integrations")
    .select("project_id,source_type,projects!inner(name,code)")
    .eq("status", "CONECTADO")
    .is("last_connection_error", null);
  if (error) throw new Error(`Falha ao verificar integrações recuperadas: ${error.message}`);

  for (const row of (healthy ?? []) as Array<Record<string, any>>) { // eslint-disable-line @typescript-eslint/no-explicit-any
    const { data: openIncidents } = await admin
      .from("acc_system_health_incidents")
      .select("id,fingerprint,summary,notified_at,first_detected_at")
      .eq("project_id", row.project_id)
      .eq("source_type", row.source_type)
      .eq("status", "OPEN")
      .not("fingerprint", "like", "recuperacao:%");

    for (const incident of (openIncidents ?? []) as Array<Record<string, any>>) { // eslint-disable-line @typescript-eslint/no-explicit-any
      // Encerramento condicional: só uma execução "ganha" o incidente.
      const { data: claimed } = await admin
        .from("acc_system_health_incidents")
        .update({ status: "RESOLVED", resolved_at: nowIso, fingerprint: `${incident.fingerprint}:encerrado:${incident.id}` })
        .eq("id", incident.id)
        .eq("status", "OPEN")
        .select("id")
        .maybeSingle();
      if (!claimed) continue;
      result.resolved += 1;
      if (!incident.notified_at) continue; // não houve alerta: nada a confirmar
      // Proteção contra disparo histórico: alerta notificado há mais de 30 dias é encerrado sem nova mensagem.
      if (Date.parse(nowIso) - Date.parse(incident.notified_at) > RECOVERY_CONFIRMATION_MAX_AGE_MS) continue;

      const projectRef = Array.isArray(row.projects) ? row.projects[0] : row.projects;
      const projectName = `${projectRef?.code ?? ""} — ${projectRef?.name ?? "Projeto"}`.replace(/^ — /, "");
      const summary = recoverySummary(row.source_type, String(incident.summary ?? ""), incident.first_detected_at ?? null);
      await admin
        .from("acc_system_health_incidents")
        .upsert(
          {
            project_id: row.project_id,
            source_type: row.source_type,
            fingerprint: `recuperacao:${incident.id}`,
            summary,
            status: "RESOLVED",
            resolved_at: nowIso,
            last_detected_at: nowIso,
          },
          { onConflict: "project_id,fingerprint", ignoreDuplicates: true }
        );
      projectNames.set(row.project_id, projectName);
    }
  }

  // Entrega (e retentativa) das confirmações ainda não aceitas. A outbox por destinatário (incident_id) nunca envia
  // duas vezes ao mesmo destinatário; notified_at só é gravado quando todos aceitaram.
  const since = new Date(Date.parse(nowIso) - 72 * 3600e3).toISOString();
  const { data: pending } = await admin
    .from("acc_system_health_incidents")
    .select("id,project_id,source_type,summary")
    .like("fingerprint", "recuperacao:%")
    .is("notified_at", null)
    .gte("last_detected_at", since);
  for (const confirmation of (pending ?? []) as Array<Record<string, any>>) { // eslint-disable-line @typescript-eslint/no-explicit-any
    const delivery = await deliver(
      {
        id: confirmation.id,
        projectId: confirmation.project_id,
        projectName: projectNames.get(confirmation.project_id) ?? "Projeto",
        sourceType: confirmation.source_type,
        summary: confirmation.summary,
        kind: "RECUPERACAO",
      },
      nowIso
    );
    if (delivery.ok) {
      result.confirmationsSent += 1;
      await admin.from("acc_system_health_incidents").update({ notified_at: nowIso }).eq("id", confirmation.id);
    } else {
      result.confirmationFailures += 1;
    }
  }
  return result;
}
