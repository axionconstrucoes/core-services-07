// FIXTURE estática (R14): monta o componente REAL TimelineFilters e o farol REAL SourceBeacon com dados SINTÉTICOS (sem login/Supabase/rede).
// Cenas por hash: #tl-40 (40 participantes), #tl-3 (3 participantes), #tl-0 (nenhum), #beacons.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { TimelineFilters } from "@/components/timeline/timeline-filters";
import { SourceBeacon } from "@/components/integrations/source-beacon";
import { emptyTimelineFilterCriteria } from "@/lib/timeline-export/types";

const scene = (location.hash || "#tl-40").slice(1);
const n = scene.startsWith("tl-") ? Number(scene.slice(3)) : 0;
const participants = Array.from({ length: n }, (_, i) => ({ address: `pessoa.sintetica${String(i + 1).padStart(2, "0")}@exemplo.invalid`, eventCount: (i * 7) % 23 + 1 }));

function Timeline() {
  const [criteria, setCriteria] = useState(emptyTimelineFilterCriteria());
  return (
    <div style={{ padding: 16, maxWidth: 1600 }}>
      <TimelineFilters criteria={criteria} participants={participants} projectStartDate="2026-01-01" projectEndDate="2026-12-31" onChange={setCriteria} isSearching={false} resultCount={0} searchProgress={0} searchScannedCount={0} searchError={null} />
    </div>
  );
}
const tones = [
  { ok: true, label: "Autorizado", reason: "Comprovado.", at: "2026-12-13T10:00:00Z", tone: "VERDE" as const },
  { ok: false, label: "Aguardando aceite", reason: "Pendente.", at: null, tone: "AMARELO" as const },
  { ok: false, label: "Coleta desatualizada", reason: "Degradado.", at: null, tone: "LARANJA" as const },
  { ok: false, label: "Falha de conexão", reason: "Falha efetiva.", at: null, tone: "VERMELHO" as const },
  { ok: false, label: "Sem comprovação", reason: "Evidência insuficiente.", at: null, tone: "CINZA_ESCURO" as const },
  { ok: false, label: "Legado sem tom", reason: "Sem campo tone (compatibilidade).", at: null },
];
function Beacons() {
  return <div style={{ padding: 16, display: "flex", gap: 16, flexWrap: "wrap" }}>{tones.map((b) => <SourceBeacon key={b.label} beacon={b} />)}</div>;
}
createRoot(document.getElementById("root")!).render(scene === "beacons" ? <Beacons /> : <Timeline />);
setTimeout(() => { (window as unknown as { __ready: boolean }).__ready = true; }, 150);
