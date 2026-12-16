import type { ProjectInsuranceAssessment } from "@/lib/insurance-ui/obligation-assessment";

const LABEL: Record<string, string> = { NORMAL: "Normal", ATENCAO: "Atenção", CRITICO: "Crítico", INDETERMINADO: "Indeterminado", INDETERMINADA: "Indeterminado", NAO_APLICAVEL: "Não aplicável" };

/** R24/A25 — pilar SEGUROS: avaliação das exigências CONTRATUAIS contra as apólices do projeto. Estado sempre em texto (não só cor). Alertas são simulados. */
export function ObligationAssessmentPanel({ assessment }: { assessment: ProjectInsuranceAssessment }) {
  return (
    <section aria-labelledby="seg-pilar-titulo" className="rounded-lg border p-4">
      <h2 id="seg-pilar-titulo" className="text-base font-semibold">Pilar SEGUROS — exigências contratuais</h2>
      <p className="mt-1 text-sm">Nível do pilar: <strong data-testid="seguros-pillar-level">{LABEL[assessment.pillarLevel] ?? assessment.pillarLevel}</strong></p>
      <p className="mt-1 text-sm text-muted-foreground">{assessment.note}</p>
      {assessment.items.length > 0 && (
        <ul className="mt-3 flex flex-col gap-2 text-sm">
          {assessment.items.map((it) => (
            <li key={it.requirementId} className="rounded border p-2">
              <span className="font-medium">{it.modality}</span> · {it.clauseRef} · <strong>{LABEL[it.level] ?? it.level}</strong>
              <div className="text-muted-foreground">{it.reason}</div>
            </li>
          ))}
        </ul>
      )}
      {assessment.alerts.length > 0 && <p className="mt-2 text-xs text-muted-foreground">{assessment.alerts.length} alerta(s) simulado(s) — nenhuma mensagem é enviada por esta tela.</p>}
    </section>
  );
}
