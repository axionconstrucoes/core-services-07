// R25 REV.04 / A28 — cadastro das EXIGÊNCIAS contratuais de seguro (RASCUNHO -> confirmação por ADMINISTRADOR -> revogação com motivo) e validação humana das apólices,
// com a situação documental de cada exigência. Sem exigência confirmada o pilar SEGUROS é INDETERMINADO: a ausência de upload NÃO prova descumprimento.
// Server component: leitura sob RLS; escrita por Server Actions -> RPCs (o banco é a autoridade). Dados sintéticos só em testes.
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FeatureInfo } from "@/components/shared/feature-info";
import { confirmInsuranceRequirementAction, revokeInsuranceRequirementAction, saveInsuranceRequirementAction, validateInsurancePolicyAction, revokeInsurancePolicyValidationAction } from "@/app/[projectId]/seguros/actions-requirements";
import type { DocumentState, InsuranceAssessmentItem } from "@/lib/insurance-ui/obligation-assessment";

export interface RequirementRow { id: string; modality: string; clause_ref: string; source_ref: string | null; required_amount: number | string | null; presentation_due: string | null; status: string }
export interface PolicyBrief { id: string; modality: string; policy_number: string | null; insurer_name: string; status: string; coverage_start: string | null; coverage_end: string | null }
export interface ValidationBrief { policy_id: string; validation_id: string; is_current: boolean; validated_at: string }
const MODALITIES = ["SEGURO_GARANTIA_EXECUTANTE", "ADIANTAMENTO_PAGAMENTO", "RETENCAO_PAGAMENTOS", "POS_ENTREGA", "RISCOS_ENGENHARIA", "RC_GERAL", "RC_CRUZADA", "RC_PROFISSIONAL", "MAQUINAS_EQUIPAMENTOS"];
const STATE_LABEL: Record<DocumentState, string> = { NAO_RECEBIDO: "Não recebido", RECEBIDO: "Recebido", AGUARDANDO_REVISAO: "Aguardando revisão", VALIDADO: "Validado", INCOMPATIBILIDADE_COMPROVADA: "Incompatibilidade comprovada", VENCIDO: "Vencido", CANCELADO: "Cancelado", SUBSTITUIDO: "Substituído" };

export function RequirementsManager(p: { projectId: string; requirements: RequirementRow[]; policies: PolicyBrief[]; validations: ValidationBrief[]; items: InsuranceAssessmentItem[]; canManage: boolean; canAdmin: boolean }) {
  const itemOf = new Map(p.items.map((i) => [i.requirementId, i]));
  const valOf = new Map(p.validations.map((v) => [v.policy_id, v]));
  return (
    <Card data-testid="requirements-manager">
      <CardHeader><CardTitle className="flex items-center gap-1.5">Exigências contratuais de seguro<FeatureInfo helpId="seguros.exigencias.painel" /></CardTitle></CardHeader>
      <CardContent className="flex flex-col gap-4 text-sm">
        <p className="text-muted-foreground">Só vale o que o contrato exige: cada exigência precisa de cláusula e fonte e de <strong>confirmação humana</strong> (administrador). Apólices ainda não carregadas não significam descumprimento; sem exigência confirmada a conformidade permanece indeterminada.</p>
        {p.requirements.length === 0 ? <p role="status">Nenhuma exigência cadastrada. O ACC não presume seguros exigidos.</p> : (
          <ul className="flex flex-col gap-2">
            {p.requirements.map((r) => { const it = itemOf.get(r.id); return (
              <li key={r.id} className="flex flex-col gap-1 rounded border p-2" data-testid={`req-${r.id}`}>
                <span><strong>{r.modality}</strong> — {r.clause_ref} · {r.status}{r.status === "CONFIRMADA" && it ? ` · situação documental: ${STATE_LABEL[it.documentState]} · pilar SEGUROS: ${it.pillarContribution}` : ""}</span>
                {it ? <span className="text-xs text-muted-foreground">{it.reason}</span> : null}
                {it?.futureRisk ? <span className="text-xs" data-testid={`future-risk-${r.id}`} role="status">Risco futuro (não é descumprimento hoje): cobertura termina em {it.futureRisk.coverageEndsOn}, {it.futureRisk.gapDays} dia(s) antes do término exigido ({it.futureRisk.requiredEndsOn}) · {it.futureRisk.windowOpen ? "janela de atenção aberta" : `janela abre em ${it.futureRisk.windowOpensOn}`} · fonte: {it.futureRisk.source} · responsável: {it.futureRisk.responsible ?? "não definido"} · ação: {it.futureRisk.preventiveAction} · reavaliação em {it.futureRisk.reassessOn} · escalonamento: {it.futureRisk.escalation}<span className="block text-muted-foreground" data-testid={`future-risk-execucao-${r.id}`}>Datas de reavaliação/escalonamento acima são orientações calculadas na abertura desta tela; o ACC ainda NÃO reavalia nem escala sozinho (sem envio, tarefa ou agendamento automático).</span></span> : null}
                <div className="flex flex-wrap items-center gap-2">
                  {p.canAdmin && r.status === "RASCUNHO" ? (<form action={confirmInsuranceRequirementAction}><input type="hidden" name="projectId" value={p.projectId} /><input type="hidden" name="requirementId" value={r.id} />{/* help-exempt: botão descrito em seguros.exigencias.painel (ícone do título) */}<Button type="submit" size="sm">Confirmar exigência</Button></form>) : null}
                  {p.canAdmin && r.status !== "REVOGADA" ? (
                    <form action={revokeInsuranceRequirementAction} className="flex items-center gap-1"><input type="hidden" name="projectId" value={p.projectId} /><input type="hidden" name="requirementId" value={r.id} />
                      {/* help-exempt: motivo da revogação, descrito em seguros.exigencias.painel */}<input name="reason" required minLength={5} aria-label="Motivo da revogação" placeholder="Motivo da revogação" className="rounded border px-2 py-1" />
                      {/* help-exempt: botão descrito em seguros.exigencias.painel (ícone do título) */}<Button type="submit" size="sm" variant="outline">Revogar</Button></form>
                  ) : null}
                </div>
              </li>); })}
          </ul>
        )}
        {p.canManage ? (
          <form action={saveInsuranceRequirementAction} className="grid gap-2 md:grid-cols-3" data-testid="requirement-form">
            <input type="hidden" name="projectId" value={p.projectId} />
            <label className="flex flex-col gap-1">Modalidade{/* help-exempt: campo descrito em seguros.exigencias.painel */}<select name="modality" required defaultValue="" className="rounded border px-2 py-1"><option value="" disabled>Escolha…</option>{MODALITIES.map((m) => <option key={m} value={m}>{m}</option>)}</select></label>
            <label className="flex flex-col gap-1">Cláusula do contrato (obrigatória){/* help-exempt: campo descrito em seguros.exigencias.painel */}<input name="clause_ref" required className="rounded border px-2 py-1" /></label>
            <label className="flex flex-col gap-1">Fonte (documento/aditivo, obrigatória){/* help-exempt: campo descrito em seguros.exigencias.painel */}<input name="source_ref" required className="rounded border px-2 py-1" /></label>
            <label className="flex flex-col gap-1">Valor exigido{/* help-exempt: campo descrito em seguros.exigencias.painel */}<input name="required_amount" inputMode="decimal" className="rounded border px-2 py-1" /></label>
            <label className="flex flex-col gap-1">Prazo de apresentação{/* help-exempt: campo descrito em seguros.exigencias.painel */}<input name="presentation_due" type="date" className="rounded border px-2 py-1" /></label>
            <label className="flex flex-col gap-1">Data do contrato (início da vigência exigida){/* help-exempt: campo descrito em seguros.exigencias.painel */}<input name="contract_date" type="date" className="rounded border px-2 py-1" /></label>
            <label className="flex flex-col gap-1">Início expresso (só se o contrato diferir){/* help-exempt: campo descrito em seguros.exigencias.painel */}<input name="explicit_start" type="date" className="rounded border px-2 py-1" /></label>
            <label className="flex flex-col gap-1">Término do contrato{/* help-exempt: campo descrito em seguros.exigencias.painel */}<input name="contract_end" type="date" className="rounded border px-2 py-1" /></label>
            <label className="flex flex-col gap-1">Coberturas exigidas (separe por ;){/* help-exempt: campo descrito em seguros.exigencias.painel */}<input name="coverages" className="rounded border px-2 py-1" /></label>
            <label className="flex flex-col gap-1">Beneficiário exigido{/* help-exempt: campo descrito em seguros.exigencias.painel */}<input name="beneficiary" className="rounded border px-2 py-1" /></label>
            <label className="flex flex-col gap-1">Endossos exigidos (separe por ;){/* help-exempt: campo descrito em seguros.exigencias.painel */}<input name="endorsements" className="rounded border px-2 py-1" /></label>
            <label className="flex flex-col gap-1">Meses de obrigação pós-entrega{/* help-exempt: campo descrito em seguros.exigencias.painel */}<input name="post_delivery_months" inputMode="numeric" className="rounded border px-2 py-1" /></label>
            <label className="flex flex-col gap-1">Data de entrega de referência{/* help-exempt: campo descrito em seguros.exigencias.painel */}<input name="delivery_date" type="date" className="rounded border px-2 py-1" /></label>
            <div className="flex items-end">{/* help-exempt: botão descrito em seguros.exigencias.painel (ícone do título) */}<Button type="submit">Salvar exigência (rascunho)</Button></div>
          </form>
        ) : <p className="text-xs text-muted-foreground">Cadastro de exigências: gerentes e administradores.</p>}
        <div className="flex flex-col gap-1">
          <h3 className="font-medium">Validação humana das apólices</h3>
          {p.policies.length === 0 ? <p role="status">Nenhuma apólice carregada no ACC ainda.</p> : (
            <ul className="flex flex-col gap-1">
              {p.policies.map((pol) => { const v = valOf.get(pol.id); return (
                <li key={pol.id} className="flex flex-wrap items-center gap-2" data-testid={`pol-${pol.id}`}>
                  <span>{pol.modality} · {pol.policy_number ?? "s/nº"} · {pol.insurer_name} · {pol.status} · {pol.coverage_start ?? "?"} a {pol.coverage_end ?? "?"} — {v ? (v.is_current ? `validada em ${v.validated_at.slice(0, 10)}` : "validação INVALIDADA (apólice alterada depois da validação)") : "não validada"}</span>
                  {p.canManage ? (<form action={validateInsurancePolicyAction}><input type="hidden" name="projectId" value={p.projectId} /><input type="hidden" name="policyId" value={pol.id} />{/* help-exempt: botão descrito em seguros.exigencias.painel */}<Button type="submit" size="sm" variant="outline">{v && v.is_current ? "Revalidar" : "Validar conteúdo atual"}</Button></form>) : null}
                  {p.canManage && v ? (<form action={revokeInsurancePolicyValidationAction}><input type="hidden" name="projectId" value={p.projectId} /><input type="hidden" name="validationId" value={v.validation_id} />{/* help-exempt: botão descrito em seguros.exigencias.painel */}<Button type="submit" size="sm" variant="outline">Revogar validação</Button></form>) : null}
                </li>); })}
            </ul>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
