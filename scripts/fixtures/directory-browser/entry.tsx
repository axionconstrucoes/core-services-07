// FIXTURE estática (R25): monta o componente REAL DirectoryImportPanel com diretório SINTÉTICO (nenhum dado real; Server Actions substituídas por stub).
import { createRoot } from "react-dom/client";
import { DirectoryImportPanel, type DirectoryPanelRow } from "@/components/users/directory-import-panel";

const row = (n: string, extra: Partial<DirectoryPanelRow> = {}): DirectoryPanelRow => ({ email: `${n.toLowerCase().replace(/ /g, ".")}@axion.com.br`, name: n, department: "Engenharia", title: "Analista", state: "ENCONTRADO_NO_DIRETORIO", suspended: false, domainOk: true, conflict: null, ...extra });
const rows: DirectoryPanelRow[] = [
  row("Ana Sintetica"), row("Bruno Sintetico"), row("Carla Sintetica", { department: "Financeiro" }), row("Davi Sintetico", { department: "Comercial" }),
  row("Elisa Suspensa", { suspended: true }), row("Fabio Conflito", { conflict: "MESMO_ID_EMAILS_DIFERENTES" }), row("Gabi Ja No Acc", { state: "HABILITADO_NO_ACC" }), row("Hugo Externo", { domainOk: false }),
];
const scene = (location.hash || "#cheio").slice(1);
const staged = scene === "preparados" ? [{ id: "st-1", email: "ana.sintetica@axion.com.br", name: "Ana Sintetica", area: "ENGENHARIA", permission: "COLABORADOR" }] : [];
const base = { projectId: "p-sintetico", staged, lastSyncAt: "2026-12-13T10:00:00Z", source: "SYNTHETIC" };
const props = scene === "vazio" ? { ...base, status: "VAZIO" as const, message: "Diretório vazio: nenhuma sincronização carregou colaboradores.", rows: [] }
  : scene === "indisponivel" ? { ...base, status: "INDISPONIVEL" as const, message: "Módulo do diretório não implantado neste ambiente.", rows: [] }
  : { ...base, status: "OK" as const, message: "8 colaborador(es) no espelho.", rows };
createRoot(document.getElementById("root")!).render(<div style={{ padding: 16, maxWidth: 1100, margin: "0 auto" }}><DirectoryImportPanel {...props} /></div>);
setTimeout(() => { (window as unknown as { __ready: boolean }).__ready = true; }, 150);
