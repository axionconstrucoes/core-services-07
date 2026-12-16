// FIXTURE estática (R16): monta o componente REAL ConceitoBase com estados SINTÉTICOS. Cenas por hash: #misto, #ocioso, #todos-processando.
import { createRoot } from "react-dom/client";
import { ConceitoBase } from "@/components/conceito-base/conceito-base";
import type { ConceitoPillarState } from "@/components/conceito-base/conceito-base-model";

const scene = (location.hash || "#misto").slice(1);
const mk = (id: ConceitoPillarState["id"], criticality: ConceitoPillarState["criticality"], process: ConceitoPillarState["process"] = "OCIOSO", progress: number | null = null, detail: string | null = null): ConceitoPillarState => ({ id, criticality, process, progress, detail, href: `/p/${id}` });
const scenes: Record<string, ConceitoPillarState[]> = {
  misto: [mk("PRAZO", "CRITICO", "PROCESSANDO"), mk("CUSTO", "ALTO_RISCO"), mk("SEGURANCA", "ATENCAO", "PROCESSANDO", 42), mk("QUALIDADE", "NORMAL"), mk("SEGUROS", "DADOS_INSUFICIENTES"), mk("PROCEDIMENTOS", "DADOS_INSUFICIENTES")],
  // R17: um estado de processamento REAL por pilar (ativo crítico, concluído, falha, ocioso com fila, dados insuficientes ativo)
  // R18: os SEIS estados reais, um por pilar (PROCESSANDO crítico, CONCLUÍDO, FALHA, AGUARDANDO com fila, NÃO COMPROVADO, OCIOSO)
  estados: [mk("PRAZO", "CRITICO", "PROCESSANDO"), mk("CUSTO", "NORMAL", "CONCLUIDO"), mk("SEGURANCA", "ATENCAO", "FALHA", null, "2 documento(s) com falha"), mk("QUALIDADE", "NORMAL", "AGUARDANDO", null, "420 documento(s) aguardando processamento"), mk("SEGUROS", "DADOS_INSUFICIENTES", "NAO_COMPROVADO", null, "leitura do estado de processamento indisponível"), mk("PROCEDIMENTOS", "DADOS_INSUFICIENTES", "OCIOSO")],
  ocioso: (["PRAZO", "CUSTO", "SEGURANCA", "QUALIDADE", "SEGUROS", "PROCEDIMENTOS"] as const).map((i) => mk(i, "DADOS_INSUFICIENTES")),
};
createRoot(document.getElementById("root")!).render(<div style={{ padding: 16, maxWidth: 1400, margin: "0 auto" }}><ConceitoBase states={scenes[scene] ?? scenes.misto} /></div>);
setTimeout(() => { (window as unknown as { __ready: boolean }).__ready = true; }, 150);
