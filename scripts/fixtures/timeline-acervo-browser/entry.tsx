// FIXTURE estática (R25 REV.06): monta o componente REAL TimelineArchiveResults (modo listagem) com 60 itens SINTÉTICOS (sem login/Supabase/rede).
import { createRoot } from "react-dom/client";
import { TimelineArchiveResults } from "@/components/timeline/timeline-archive-results";

const KINDS = ["EMAIL", "ANEXO_EMAIL", "DOCUMENTO", "DIARIO_OBRA", "RELATORIO_SEMANAL", "EVENTO"] as const;
const hits = Array.from({ length: 60 }, (_, i) => ({ id: "h" + i, kind: KINDS[i % KINDS.length], sourceType: "SINTETICO", date: `2026-${String(1 + (i % 12)).padStart(2, "0")}-15`, title: `Item sintético ${i + 1}`, detail: "Descrição sintética do item do acervo.", matchedIn: "Metadados", href: "#" }));
createRoot(document.getElementById("root")!).render(<div style={{ padding: 16, maxWidth: 1100 }}><TimelineArchiveResults hits={hits} listing /></div>);
setTimeout(() => { (window as unknown as { __ready: boolean }).__ready = true; }, 150);
