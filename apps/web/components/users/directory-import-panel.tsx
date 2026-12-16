"use client";

// R25 / A16 — Diretório corporativo na aba Usuários: lista os colaboradores do domínio, com pesquisa, filtro e checkbox individual/múltiplo.
// O checkbox SÓ SELECIONA: nenhum acesso é concedido. "Preparar selecionados" apenas REGISTRA a proposta (papel e área escolhidos explicitamente; ADMINISTRADOR não é
// permitido em lote) — sem convite e sem vínculo. A confirmação é INDIVIDUAL, por pessoa, na lista "Preparados". Estados são textos (não dependem de cor).

import { useActionState, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { FieldLabel } from "@/components/admin/field-label";
import { FeatureInfo } from "@/components/shared/feature-info";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { preRegisterDirectorySelectionAction, confirmStagedPreRegistrationAction, cancelStagedPreRegistrationAction } from "@/app/[projectId]/usuarios/actions";
import { initialDirectoryBatchState } from "@/app/[projectId]/usuarios/actions-state";

export interface DirectoryPanelRow { email: string; name: string; department: string | null; title: string | null; state: string; suspended: boolean; domainOk: boolean; conflict: string | null }
export interface StagedRow { id: string; email: string; name: string; area: string | null; permission: string }
export interface DirectoryPanelProps {
  projectId: string;
  staged?: StagedRow[];
  status: "OK" | "VAZIO" | "INDISPONIVEL" | "ERRO";
  message: string;
  lastSyncAt: string | null;
  source: string | null;
  rows: DirectoryPanelRow[];
}

const STATE_LABEL: Record<string, string> = {
  ENCONTRADO_NO_DIRETORIO: "Encontrado no diretório",
  PRE_CADASTRADO: "Pré-cadastrado",
  HABILITADO_NO_ACC: "Habilitado no ACC",
  VINCULADO_A_PROJETO: "Vinculado a projeto",
  AUTORIZADO_PARA_FUNCAO: "Autorizado para função",
};
const AREAS = ["DIRETORIA", "ADMINISTRATIVO", "COMERCIAL", "FINANCEIRO", "ENGENHARIA", "ORÇAMENTO", "JURÍDICO", "PLANEJAMENTO", "COMPRAS", "SSMA/ESG"];
const FILTERS = [["TODOS", "Todos"], ["SELECIONAVEIS", "Selecionáveis"], ["SUSPENSOS", "Suspensos"], ["CONFLITOS", "Com conflito"], ["NO_ACC", "Já no ACC"]] as const;

/** Linha elegível a seleção: no domínio, ativa, sem conflito e ainda sem perfil. */
export function isSelectable(r: DirectoryPanelRow): boolean { return r.domainOk && !r.suspended && !r.conflict && r.state === "ENCONTRADO_NO_DIRETORIO"; }

export function DirectoryImportPanel(p: DirectoryPanelProps) {
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>("SELECIONAVEIS");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [state, action, pending] = useActionState(preRegisterDirectorySelectionAction, initialDirectoryBatchState);
  const visible = useMemo(() => p.rows.filter((r) => {
    if (q && !`${r.name} ${r.email} ${r.department ?? ""}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (filter === "SELECIONAVEIS") return isSelectable(r);
    if (filter === "SUSPENSOS") return r.suspended;
    if (filter === "CONFLITOS") return !!r.conflict;
    if (filter === "NO_ACC") return r.state !== "ENCONTRADO_NO_DIRETORIO";
    return true;
  }), [p.rows, q, filter]);
  const selectableVisible = visible.filter(isSelectable);
  const toggle = (email: string) => setPicked((s) => { const n = new Set(s); if (n.has(email)) n.delete(email); else n.add(email); return n; });
  const allVisible = selectableVisible.length > 0 && selectableVisible.every((r) => picked.has(r.email));

  return (
    <Card data-testid="directory-import-panel">
      <CardHeader><CardTitle>Diretório corporativo (@axion.com.br)</CardTitle></CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        <p className="text-muted-foreground">Selecionar um colaborador <strong>não concede acesso</strong>. &ldquo;Preparar&rdquo; só registra a proposta de papel e área: nenhum convite, vínculo ou acesso é criado. Cada pessoa só é pré-cadastrada quando o administrador a confirma individualmente na lista de preparados; papéis elevados são atribuídos individualmente.</p>
        {p.status !== "OK" ? (
          <p role="status" data-testid="directory-status">{p.message}</p>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">{p.message} Fonte: {p.source === "SYNTHETIC" ? "dados sintéticos (não é o Google Workspace)" : "diretório"}; última leitura: {p.lastSyncAt ?? "—"}.</p>
            <div className="flex flex-wrap items-end gap-2">
              <div className="flex flex-col gap-1"><FieldLabel htmlFor="dir-q" helpId="admin.usuarios.diretorio-pesquisa">Pesquisar</FieldLabel><Input id="dir-q" aria-label="Pesquisar colaborador" value={q} onChange={(e) => setQ(e.target.value)} placeholder="nome, e-mail ou departamento" /></div>
              <div className="flex flex-col gap-1"><FieldLabel htmlFor="dir-filtro" helpId="admin.usuarios.diretorio-filtro">Filtro</FieldLabel>
                <Select id="dir-filtro" aria-label="Filtro" value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>{FILTERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
              </div>
            </div>
            <form action={action} className="flex flex-col gap-3">
              <input type="hidden" name="projectId" value={p.projectId} />
              {[...picked].map((e) => <input key={e} type="hidden" name="email" value={e} />)}
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead><tr>
                    <th className="p-2"><input type="checkbox" aria-label="Selecionar todos os selecionáveis visíveis" checked={allVisible} onChange={() => setPicked((s) => { const n = new Set(s); for (const r of selectableVisible) { if (allVisible) n.delete(r.email); else n.add(r.email); } return n; })} /></th>
                    <th className="p-2"><span className="inline-flex items-center gap-1">Nome<FeatureInfo helpId="admin.usuarios.diretorio-selecao" /></span></th><th className="p-2">E-mail</th><th className="p-2">Departamento / cargo</th><th className="p-2">Situação</th>
                  </tr></thead>
                  <tbody>
                    {visible.map((r) => (
                      <tr key={r.email} className="border-t">
                        <td className="p-2"><input type="checkbox" aria-label={`Selecionar ${r.name || r.email}`} disabled={!isSelectable(r)} checked={picked.has(r.email)} onChange={() => toggle(r.email)} /></td>
                        <td className="p-2">{r.name || "—"}</td><td className="p-2">{r.email}</td>
                        <td className="p-2">{[r.department, r.title].filter(Boolean).join(" · ") || "—"}</td>
                        <td className="p-2">{r.conflict ? `Conflito de identidade — ${r.conflict}` : r.suspended ? "Conta suspensa no diretório" : !r.domainOk ? "Fora do domínio corporativo" : (STATE_LABEL[r.state] ?? r.state)}</td>
                      </tr>
                    ))}
                    {visible.length === 0 ? <tr><td className="p-2" colSpan={5}>Nenhum colaborador para este filtro.</td></tr> : null}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <div className="flex flex-col gap-1"><FieldLabel htmlFor="dir-papel" helpId="admin.usuarios.diretorio-papel">Papel (obrigatório)</FieldLabel>
                  <Select id="dir-papel" name="permission" required defaultValue=""><option value="" disabled>Escolha…</option><option value="COLABORADOR">Colaborador</option><option value="GERENTE">Gerente</option></Select>
                </div>
                <div className="flex flex-col gap-1"><FieldLabel htmlFor="dir-area" helpId="admin.usuarios.diretorio-area">Área (obrigatória)</FieldLabel>
                  <Select id="dir-area" name="area" required defaultValue=""><option value="" disabled>Escolha…</option>{AREAS.map((a) => <option key={a} value={a}>{a}</option>)}</Select>
                </div>
                <Button type="submit" disabled={pending || picked.size === 0}>{pending ? "Preparando…" : `Preparar selecionados (${picked.size})`}</Button>
              </div>
              {state.error ? <p role="alert" className="text-red-700">{state.error}</p> : null}
              {state.items.length > 0 ? (
                <ul aria-label="Resultado da preparação" className="list-disc pl-5">{state.items.map((i) => <li key={i.email}>{i.email}: {i.outcome === "PREPARADO" ? "preparado (aguarda confirmação individual; nenhum acesso concedido)" : i.outcome === "IGNORADO" ? `ignorado — ${i.reason}` : `falhou — ${i.reason}`}</li>)}</ul>
              ) : null}
            </form>
            {(p.staged ?? []).length > 0 ? (
              <section aria-label="Preparados aguardando confirmação" data-testid="directory-staged" className="flex flex-col gap-2">
                <h3 className="font-medium">Preparados — aguardando confirmação individual</h3>
                <p className="text-xs text-muted-foreground">Confirmar cria o convite pendente com o papel e a área indicados; o acesso só é ativado no primeiro login da pessoa.</p>
                <ul className="flex flex-col gap-1">
                  {(p.staged ?? []).map((s) => (
                    <li key={s.id} className="flex flex-wrap items-center gap-2">
                      <span>{s.name} ({s.email}) — {s.permission} · {s.area ?? "sem área"}</span>
                      <form action={confirmStagedPreRegistrationAction}><input type="hidden" name="projectId" value={p.projectId} /><input type="hidden" name="stagedId" value={s.id} /><Button type="submit" size="sm">Confirmar pré-cadastro</Button></form>
                      <form action={cancelStagedPreRegistrationAction}><input type="hidden" name="projectId" value={p.projectId} /><input type="hidden" name="stagedId" value={s.id} /><Button type="submit" size="sm" variant="outline">Cancelar</Button></form>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}
