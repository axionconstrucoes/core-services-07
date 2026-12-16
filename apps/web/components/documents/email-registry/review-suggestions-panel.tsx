// R25/A23 (AUD-R25-06) — sugestões de revisão ATIVAS das abas validadas por humano. O valor validado nunca muda sozinho: a pessoa aceita ou rejeita
// (com motivo). Server component: lê com a sessão do usuário (RLS) e decide por Server Action → RPC auditada.
import { createSupabaseServerClient } from "@axion/db/server";
import { FeatureInfo } from "@/components/shared/feature-info";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { decideReviewSuggestionAction } from "@/app/[projectId]/documentos/emails/actions";

export async function ReviewSuggestionsPanel({ projectId, emailId, workbookIds, canDecide }: { projectId: string; emailId: string; workbookIds: string[]; canDecide: boolean }) {
  if (workbookIds.length === 0) return null;
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.from("weekly_report_review_suggestions").select("id, category, diff_keys, created_at").in("workbook_id", workbookIds).eq("status", "ATIVA").order("created_at");
  const rows = (data ?? []) as Array<{ id: string; category: string; diff_keys: string[]; created_at: string }>;
  if (rows.length === 0) return null;
  return (
    <Card data-testid="review-suggestions-panel">
      <CardHeader><CardTitle className="flex items-center gap-1.5">Sugestões de revisão pendentes<FeatureInfo helpId="juridico.emails.sugestao-revisao" /></CardTitle></CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        <p className="text-muted-foreground">A nova leitura do arquivo difere do valor validado por humano. O valor validado foi mantido; decida se aceita a nova leitura ou a rejeita.</p>
        <ul className="flex flex-col gap-2">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-col gap-1 rounded border p-2">
              <span>Aba {r.category} — diferença em: {r.diff_keys.join(", ") || "estrutura"}</span>
              {canDecide ? (
                <form action={decideReviewSuggestionAction} className="flex flex-wrap items-center gap-2">
                  <input type="hidden" name="projectId" value={projectId} /><input type="hidden" name="emailId" value={emailId} /><input type="hidden" name="suggestionId" value={r.id} />
                  {/* help-exempt: campo de motivo da decisão, descrito em juridico.emails.sugestao-revisao (ícone ao lado do título do painel) */}
                  <input name="note" aria-label="Motivo da decisão (obrigatório para rejeitar)" placeholder="Motivo (obrigatório para rejeitar)" className="min-w-64 rounded border px-2 py-1" />
                  {/* help-exempt: botão de decisão descrito em juridico.emails.sugestao-revisao (ícone ao lado do título do painel) */}
                  <Button type="submit" name="decision" value="ACEITAR" size="sm">Aceitar nova leitura</Button>
                  {/* help-exempt: botão de decisão descrito em juridico.emails.sugestao-revisao (ícone ao lado do título do painel) */}
                  <Button type="submit" name="decision" value="REJEITAR" size="sm" variant="outline">Rejeitar</Button>
                </form>
              ) : <span className="text-xs text-muted-foreground">Somente gerentes/administradores decidem.</span>}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
