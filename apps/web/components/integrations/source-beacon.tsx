import type { Beacon } from "@/lib/integrations/user-integration-matrix";
import { formatDateTime } from "@/lib/labels";

// Farol com ícone e texto (nunca só cor).
// R13: tons adicionais (não depende só da cor: cada tom tem ícone e prefixo para leitor de tela). Sem `tone` = comportamento anterior.
const toneStyle = {
  VERDE: { cls: "border-emerald-300 bg-emerald-800 text-white", icon: "✓", sr: "Comprovado: " },
  AMARELO: { cls: "border-amber-300 bg-amber-200 text-amber-950", icon: "…", sr: "Pendente de ação ou autorização: " },
  LARANJA: { cls: "border-orange-300 bg-orange-700 text-white", icon: "!", sr: "Degradado ou parcial: " },
  VERMELHO: { cls: "border-red-300 bg-red-800 text-white", icon: "✕", sr: "Falha ou bloqueio: " },
  CINZA_ESCURO: { cls: "border-slate-400 bg-slate-700 text-white", icon: "?", sr: "Não verificado: " },
} as const;

export function SourceBeacon({ beacon, showReason = true }: { beacon: Beacon; showReason?: boolean }) {
  const t = toneStyle[beacon.tone ?? (beacon.ok ? "VERDE" : "VERMELHO")];
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span
        className={`inline-flex w-fit items-center gap-1.5 rounded border px-2 py-1 text-xs font-semibold ${t.cls}`}
        title={beacon.reason}
      >
        <span aria-hidden="true" className={`inline-block h-2.5 w-2.5 rounded-full ${beacon.ok ? "bg-white" : "bg-white"}`} />
        <span className="sr-only">{t.sr}</span>
        {t.icon} {beacon.label}
      </span>
      {showReason ? <span className="max-w-64 text-xs text-muted-foreground">{beacon.reason}</span> : null}
      {showReason ? <span className="text-xs text-muted-foreground">{beacon.at ? `Evidência de ${formatDateTime(beacon.at)}` : "Sem data de evidência"}</span> : null}
    </div>
  );
}
