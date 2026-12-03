import { respondToContractAlertBatchPartial } from "@/lib/email-actions/respond-to-contract-alert-batch-partial";

export const runtime = "nodejs";

// REV.07.5 — resposta PARCIAL do lote, caso a caso. Atrás de flag (ACC_BATCH_PARTIAL_RESPONSES=true): desligada => 404 e o endpoint atômico
// (/respond) segue sendo o único caminho. A RPC valida permissão/estado/prazo POR CASO com a sessão do usuário; resposta 200 traz o
// resultado individual e `fullSuccess` só é true sem rejeição e sem pendência. HTTP 207 quando houve rejeição ou caso ainda pendente.
export async function POST(request: Request, { params }: { params: Promise<{ batchId: string }> }) {
  if (process.env.ACC_BATCH_PARTIAL_RESPONSES !== "true") return new Response(null, { status: 404 });
  const { batchId } = await params;
  let body: unknown;
  try { body = await request.json(); } catch { return Response.json({ error: "Corpo da requisição inválido." }, { status: 422 }); }
  const raw = (body as { responses?: unknown } | null)?.responses;
  if (!Array.isArray(raw)) return Response.json({ error: "Formato de respostas inválido." }, { status: 422 });
  const responses: Array<{ eventId: string; action: string; assignedUserId: string | null; plan: string | null; committedDueAt: string | null; committedInputKind: "DATETIME" | "DATE" | null }> = [];
  for (const r of raw) {
    const c = r as Record<string, unknown> | null;
    if (!c || typeof c !== "object" || typeof c.eventId !== "string" || typeof c.action !== "string") return Response.json({ error: "Resposta com formato inválido." }, { status: 422 });
    responses.push({
      eventId: c.eventId,
      action: c.action,
      assignedUserId: typeof c.assignedUserId === "string" ? c.assignedUserId : null,
      plan: typeof c.plan === "string" ? c.plan : null,
      committedDueAt: typeof c.committedDueAt === "string" ? c.committedDueAt : null,
      committedInputKind: c.committedInputKind === "DATETIME" ? "DATETIME" : c.committedInputKind === "DATE" ? "DATE" : null,
    });
  }
  const outcome = await respondToContractAlertBatchPartial({ batchId, responses });
  if (!outcome.ok) return Response.json({ error: outcome.error }, { status: outcome.status });
  const partial = !outcome.decision.fullSuccess;
  return Response.json({ batchId, fullSuccess: outcome.decision.fullSuccess, batchClosed: outcome.batchClosed, pending: outcome.pending, counts: outcome.decision.counts, outcomes: outcome.decision.outcomes, confirmation: outcome.confirmation }, { status: partial ? 207 : 200 });
}
