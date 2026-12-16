// Centro de Saúde (R25 REV.05/A57): painel SOMENTE LEITURA. Reutiliza watchdog/heartbeats/incidentes; sem ações, sem botões, sem indicador fictício.
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { STATE_LABEL, type HealthComponent, type HealthState } from "@/lib/health/health-center";

const TONE: Record<HealthState, string> = { OPERACIONAL: "text-emerald-300", DEGRADADO: "text-red-300", EM_RECUPERACAO: "text-amber-300", BLOQUEADO: "text-sky-300", INDETERMINADO: "text-muted-foreground" };
const fmt = (v: string | null) => (v ? new Date(v).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "—");

export function HealthCenterPanel({ overall, components }: { overall: HealthState; components: HealthComponent[] }) {
  return (
    <Card data-testid="health-center">
      <CardHeader><CardTitle>Centro de Saúde — estado geral: <span className={TONE[overall]}>{STATE_LABEL[overall]}</span></CardTitle></CardHeader>
      <CardContent className="flex flex-col gap-2 text-sm">
        <p className="text-muted-foreground">Estado real dos coletores e workers, a partir dos registros do agendador e dos incidentes. Sem evidência o estado é <strong>indeterminado</strong>; job pausado por decisão aparece como <strong>bloqueado</strong>, não como falha. Transporte saudável não prova que há dado novo.</p>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            {/* help-exempt: cabeçalhos de tabela descritos no texto introdutório do Centro de Saúde */}
            <thead><tr><th scope="col" className="p-1">Componente</th><th scope="col" className="p-1">Estado</th><th scope="col" className="p-1">Última tentativa</th><th scope="col" className="p-1">Último sucesso</th><th scope="col" className="p-1">Último dado</th><th scope="col" className="p-1">Backlog</th><th scope="col" className="p-1">Incidentes</th><th scope="col" className="p-1">Próxima ação</th></tr></thead>
            <tbody>
              {components.map((c) => (
                <tr key={c.id} className="border-t align-top" data-testid={`health-${c.id}`}>
                  {/* help-exempt: rótulo da linha é o nome do componente, descrito no texto introdutório */}
                  <th scope="row" className="p-1 font-medium">{c.label}</th>
                  <td className={`p-1 ${TONE[c.state]}`}>{STATE_LABEL[c.state]}{c.recovery ? ` (${c.recovery})` : ""}</td>
                  <td className="p-1">{fmt(c.lastAttemptAt)}</td><td className="p-1">{fmt(c.lastSuccessAt)}</td><td className="p-1">{fmt(c.lastDataAt)}</td>
                  <td className="p-1">{c.backlog ?? "—"}</td><td className="p-1">{c.openIncidents.length ? c.openIncidents.join(", ") : "—"}</td><td className="p-1">{c.nextAction}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}
