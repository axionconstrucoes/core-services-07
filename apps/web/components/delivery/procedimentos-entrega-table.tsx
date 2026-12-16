"use client";
// PROCEDIMENTOS DE ENTREGA (R17): PROCEDIMENTO | ANTECEDÊNCIA | DATA-LIMITE | RESPONSÁVEL | STATUS | EVIDÊNCIA.
// Só procedimentos CONTRATUAIS (aplicabilidade confirmada); uma única caixa numérica por linha (dias corridos). Vazio = não configurada (≠ 0).
import { useActionState, useId } from "react";

import { FeatureInfo } from "@/components/shared/feature-info";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { confirmDeliveryPostponementAction, setContractDeliveryDateAction, setDeliveryLeadDaysAction } from "@/app/[projectId]/providencias/actions";
import { initialDeliveryActionState } from "@/app/[projectId]/providencias/actions-state";
import type { DeliveryReference } from "@/lib/delivery/delivery-data";
import { evaluateProcedureAlert, type ProcedureAlert } from "@/lib/delivery/delivery-offset";
import { DELIVERY_STATUS_LABELS, type DeliveryItem } from "@/lib/delivery/delivery-items";

const ALERT_LABEL: Record<ProcedureAlert, { text: string; cls: string }> = {
  NENHUM: { text: "Sem alerta", cls: "text-muted-foreground" },
  ATENCAO: { text: "ATENÇÃO", cls: "text-yellow-300" },
  CRITICO_PREVENTIVO: { text: "CRÍTICO PREVENTIVO (prazo operacional vencido; não é violação)", cls: "font-semibold text-red-300" },
  OBRIGACAO_VENCIDA_SEM_COMPROVACAO: { text: "OBRIGAÇÃO VENCIDA SEM COMPROVAÇÃO", cls: "font-semibold text-red-300" },
  VIOLACAO_CONTRATUAL_COMPROVADA: { text: "VIOLAÇÃO CONTRATUAL COMPROVADA", cls: "font-semibold text-red-300" },
  INDETERMINADO: { text: "Sem data-limite", cls: "text-gray-300" },
};
const fmt = (d: string | null) => (d ? d.split("-").reverse().join("/") : "—");

function Row({ projectId, item, owner, today, canEdit, leadDaysAvailable }: { projectId: string; item: DeliveryItem; owner: string; today: string; canEdit: boolean; leadDaysAvailable: boolean }) {
  const [state, action, pending] = useActionState(setDeliveryLeadDaysAction.bind(null, projectId, item.id), initialDeliveryActionState);
  const uid = useId();
  const alert = evaluateProcedureAlert({
    today, applicability: { basis: "EXIGIDO" }, operationalDeadline: item.leadDays === null || item.leadDays === undefined ? null : item.deadline, contractualDeadline: null,
    status: item.status === "NAO_APLICAVEL" ? "PENDENTE" : item.status, hasEvidence: !!item.evidence?.trim(),
  });
  const a = ALERT_LABEL[item.leadDays === null || item.leadDays === undefined ? "INDETERMINADO" : alert.level];
  return (
    <tr className="border-t align-top" data-testid={`proc-${item.id}`}>
      <td className="p-2 font-medium">{item.title}</td>
      <td className="p-2">
        {canEdit && leadDaysAvailable ? (
          <form action={action} className="flex flex-col gap-1">
            <div className="flex items-center gap-1">
              {/* help-exempt: rótulo acessível do campo numérico; descrito por planejamento.providencias.antecedencia (ícone ao lado) */}
              <label htmlFor={`${uid}-n`} className="sr-only">Antecedência em dias corridos</label>
              <Input id={`${uid}-n`} name="lead_days" type="number" min={0} max={3650} step={1} inputMode="numeric" defaultValue={item.leadDays ?? ""} placeholder="não config." className="h-8 w-24" data-testid="lead-days-input" />
              <span className="text-xs text-muted-foreground">dias corridos</span>
              <FeatureInfo helpId="planejamento.providencias.antecedencia" />
            </div>
            <Input name="reason" placeholder="Motivo da alteração" aria-label="Motivo da alteração" className="h-8" />
            <Button type="submit" size="sm" disabled={pending}>{pending ? "Salvando…" : "Salvar"}</Button>
            {state.error ? <p role="alert" className="text-xs text-red-300">{state.error}</p> : null}
            {state.success ? <p className="text-xs text-green-300">{state.success}</p> : null}
          </form>
        ) : (
          <span>{item.leadDays === null || item.leadDays === undefined ? "não configurada" : `${item.leadDays} dia(s) corrido(s)`}</span>
        )}
      </td>
      <td className="p-2" data-testid="data-limite">{item.leadDays === null || item.leadDays === undefined ? "—" : fmt(item.deadline)}<div className={`text-xs ${a.cls}`}>{a.text}</div></td>
      <td className="p-2">{owner}</td>
      <td className="p-2">{DELIVERY_STATUS_LABELS[item.status]}</td>
      <td className="p-2">{item.evidence?.trim() ? item.evidence : <span className="text-muted-foreground">sem evidência</span>}</td>
    </tr>
  );
}


function ReferencePanel({ projectId, reference, canEdit }: { projectId: string; reference: DeliveryReference; canEdit: boolean }) {
  const [cState, cAction, cPending] = useActionState(setContractDeliveryDateAction.bind(null, projectId), initialDeliveryActionState);
  const [pState, pAction, pPending] = useActionState(confirmDeliveryPostponementAction.bind(null, projectId), initialDeliveryActionState);
  const src = reference.source === "CONTRATO" ? "contratual" : reference.source === "PLANEJAMENTO" ? "do planejamento (não contratual)" : "não definida";
  return (
    <div className="mb-3 rounded-md border p-3 text-sm" data-testid="referencia-entrega">
      <p>
        <span className="font-medium">Data de entrega usada nos cálculos:</span> {fmt(reference.referenceDay)} — referência {src}.
        {reference.contractDay ? <> Fundamento: {reference.contractBasis ?? "—"}.</> : null} <FeatureInfo helpId="planejamento.providencias.referencia-entrega" />
      </p>
      {reference.pendingDay ? (
        <p role="status" className="mt-1 text-yellow-300" data-testid="adiamento-pendente">
          O planejamento foi alterado para {fmt(reference.pendingDay)}, mas isso NÃO desloca nenhuma obrigação até ser confirmado com motivo. Datas-limite seguem pela referência acima.
        </p>
      ) : null}
      {canEdit ? (
        <div className="mt-2 grid gap-3 md:grid-cols-2">
          <form action={cAction} className="flex flex-col gap-1">
            <p className="text-xs font-semibold">Data de entrega contratual <FeatureInfo helpId="planejamento.providencias.referencia-entrega" /></p>
            {/* help-exempt: campo descrito por planejamento.providencias.referencia-entrega (ícone no título do formulário) */}
            {/* help-exempt: campo descrito por planejamento.providencias.referencia-entrega (ícone no título do formulário) */}
            <Input name="date" type="date" defaultValue={reference.contractDay ?? ""} aria-label="Data de entrega contratual" className="h-8" />
            {/* help-exempt: campo descrito por planejamento.providencias.referencia-entrega (ícone no título do formulário) */}
            <Input name="basis" placeholder="Fundamento (cláusula/documento)" aria-label="Fundamento contratual" className="h-8" />
            {/* help-exempt: campo descrito por planejamento.providencias.referencia-entrega (ícone no título do formulário) */}
            <Input name="reason" placeholder="Motivo" aria-label="Motivo da data contratual" className="h-8" />
            {/* help-exempt: campo descrito por planejamento.providencias.referencia-entrega (ícone no título do formulário) */}
            <Button type="submit" size="sm" disabled={cPending}>{cPending ? "Salvando…" : "Salvar data contratual"}</Button>
            {cState.error ? <p role="alert" className="text-xs text-red-300">{cState.error}</p> : null}
            {cState.success ? <p className="text-xs text-green-300">{cState.success}</p> : null}
          </form>
          {reference.pendingDay && !reference.contractDay ? (
            <form action={pAction} className="flex flex-col gap-1">
              <p className="text-xs font-semibold">Confirmar adiamento do planejamento <FeatureInfo helpId="planejamento.providencias.referencia-entrega" /></p>
              {/* help-exempt: campo descrito por planejamento.providencias.referencia-entrega (ícone no título do formulário) */}
              {/* help-exempt: campo descrito por planejamento.providencias.referencia-entrega (ícone no título do formulário) */}
              <Input name="reason" placeholder="Motivo e autorização do adiamento" aria-label="Motivo do adiamento" className="h-8" />
              {/* help-exempt: campo descrito por planejamento.providencias.referencia-entrega (ícone no título do formulário) */}
              <Button type="submit" size="sm" disabled={pPending}>{pPending ? "Confirmando…" : "Confirmar adiamento"}</Button>
              {pState.error ? <p role="alert" className="text-xs text-red-300">{pState.error}</p> : null}
              {pState.success ? <p className="text-xs text-green-300">{pState.success}</p> : null}
            </form>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function PendingValidation({ items, names }: { items: DeliveryItem[]; names: Map<string, string> }) {
  const pending = items.filter((i) => i.phase === "ENTREGA" && !i.applicabilityConfirmed && i.status !== "NAO_APLICAVEL" && i.status !== "CONCLUIDO");
  if (pending.length === 0) return null;
  return (
    <div className="mt-4 rounded-md border border-yellow-500/40 p-3" data-testid="pendentes-validacao-contratual">
      <h3 className="text-sm font-semibold">PENDENTE DE VALIDAÇÃO CONTRATUAL ({pending.length})</h3>
      <p className="mb-2 text-xs text-muted-foreground">Itens do checklist genérico. Ainda NÃO são obrigações contratuais nem violações: não geram alerta até a validação. Ação necessária: conferir no contrato assinado se o procedimento é exigido; se for, confirmar a aplicabilidade contratual na tabela de providências e configurar a antecedência; se não, marcar como não aplicável.</p>
      <ul className="grid gap-1 text-sm md:grid-cols-2">
        {pending.map((i) => <li key={i.id}>{i.title} — responsável pela validação: <span className="font-medium">{i.responsibleUserId ? names.get(i.responsibleUserId) ?? "—" : "A definir"}</span></li>)}
      </ul>
    </div>
  );
}

export function ProcedimentosEntregaTable({ projectId, items, members, today, canEdit, leadDaysAvailable, reference }: { projectId: string; items: DeliveryItem[]; members: Array<{ userId: string; name: string }>; today: string; canEdit: boolean; leadDaysAvailable: boolean; reference: DeliveryReference | null }) {
  const contractual = items.filter((i) => i.phase === "ENTREGA" && i.applicabilityConfirmed);
  const names = new Map(members.map((m) => [m.userId, m.name]));
  return (
    <section aria-label="Procedimentos de entrega" className="rounded-lg border border-border bg-card p-4" data-testid="procedimentos-entrega">
      <h2 className="text-base font-semibold">Procedimentos de entrega</h2>
      <p className="mb-3 text-xs text-muted-foreground">Somente procedimentos exigidos pelo contrato (aplicabilidade confirmada). Antecedência em dias corridos (inclui sábados, domingos e feriados): data-limite = data de entrega − antecedência. Campo vazio = não configurada (não é zero).</p>
      {reference ? <ReferencePanel projectId={projectId} reference={reference} canEdit={canEdit} /> : null}
      {!leadDaysAvailable ? <p className="mb-2 text-xs text-yellow-300">Antecedência ainda não disponível neste ambiente.</p> : null}
      {contractual.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nenhum procedimento contratual confirmado. Confirme a aplicabilidade contratual na tabela de providências abaixo para configurá-lo aqui.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-left text-sm">
            <thead><tr className="text-xs uppercase text-muted-foreground"><th className="p-2">Procedimento</th><th className="p-2">Antecedência</th><th className="p-2">Data-limite</th><th className="p-2">Responsável</th><th className="p-2">Status</th><th className="p-2">Evidência</th></tr></thead>
            <tbody>{contractual.map((i) => <Row key={i.id} projectId={projectId} item={i} owner={i.responsibleUserId ? names.get(i.responsibleUserId) ?? "—" : "A definir"} today={today} canEdit={canEdit} leadDaysAvailable={leadDaysAvailable} />)}</tbody>
          </table>
        </div>
      )}
      <PendingValidation items={items} names={names} />
    </section>
  );
}
