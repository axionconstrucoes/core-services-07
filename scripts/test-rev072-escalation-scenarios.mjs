// REV.07.2 — cenários de escalonamento com relógio virtual (nível UNITÁRIO: motor puro + resolvedor + prazo comprometido).
// Expectativas escritas de forma INDEPENDENTE do motor (datas explícitas em BRT). Não toca banco, rede nem e-mail.
// Uso: node scripts/test-rev072-escalation-scenarios.mjs [saida.json]
import { register } from "node:module";
import { writeFileSync } from "node:fs";
register("./ts-module-resolver.mjs", import.meta.url);
const { computeEscalation } = await import("../apps/web/lib/sla/compute-escalation");
const { addTimeUnits, AXION_DEFAULT_BUSINESS_HOURS_CONFIG } = await import("../apps/web/lib/sla/time-units");
const { resolveEscalationDestination } = await import("../apps/web/lib/sla/resolve-escalation-destination");
const { validateCommittedDeadline, evaluateExtension, firstEligibleJobRun } = await import("../apps/web/lib/sla/committed-deadline");

const T = (s) => new Date(`${s.replace(" ", "T")}:00-03:00`);
const iso = (d) => d.toISOString();
const results = [];
function run(id, group, title, rule, source, level, fn) {
  const t0 = Date.now();
  let status = "APROVADO", expected = "", obtained = "";
  try { const r = fn(); expected = r.expected; obtained = r.obtained; if (!r.ok) status = "REPROVADO"; }
  catch (e) { status = "REPROVADO"; obtained = String(e.message); }
  results.push({ id, group, title, rule, source, level, env: "isolado (sem rede/banco/e-mail)", status, expected, obtained, durationMs: Date.now() - t0 });
}
const eq = (a, b) => ({ ok: JSON.stringify(a) === JSON.stringify(b), expected: JSON.stringify(b), obtained: JSON.stringify(a) });

// ---- Matriz §13 (proposta = matriz ativa de produção): níveis nos instantes-limite, 4 criticidades, sem resposta ----
const M = {
  CRITICAL: { rule: { timeUnit: "BUSINESS_HOURS", escalation2AfterValue: 1, boardAfterValue: 2 }, start: "2026-09-14 08:00", assume: 6, unit: "BUSINESS_HOURS", due: "2026-09-14 14:00", dir: "2026-09-14 15:00", top: "2026-09-14 17:00" },
  HIGH: { rule: { timeUnit: "BUSINESS_HOURS", escalation2AfterValue: 4, boardAfterValue: 4 }, start: "2026-09-14 08:00", assume: 12, unit: "BUSINESS_HOURS", due: "2026-09-15 10:00", dir: "2026-09-15 14:00", top: "2026-09-15 18:00" },
  MEDIUM: { rule: { timeUnit: "BUSINESS_DAYS", escalation2AfterValue: 1, boardAfterValue: 1 }, start: "2026-09-14 09:00", assume: 2, unit: "BUSINESS_DAYS", due: "2026-09-16 09:00", dir: "2026-09-17 09:00", top: "2026-09-18 09:00" },
  LOW: { rule: { timeUnit: "BUSINESS_DAYS", escalation2AfterValue: 3, boardAfterValue: 2 }, start: "2026-09-14 09:00", assume: 5, unit: "BUSINESS_DAYS", due: "2026-09-21 09:00", dir: "2026-09-24 09:00", top: "2026-09-28 09:00" },
};
const base = (level, extra = {}) => ({ status: "PENDING", currentEscalationLevel: "RESPONSAVEL", assumeDueAt: iso(T(M[level].due)), respondDueAt: null, completeDueAt: null, acknowledgedAt: null, completedAt: null, contractualDeadline: null, rule: M[level].rule, ...extra });
const at = (inp, d, off) => computeEscalation({ ...inp, now: iso(new Date(d.getTime() + off * 60000)) });
for (const lv of Object.keys(M)) {
  const m = M[lv];
  run(`ESC-02-${lv}-PRAZO`, "L", `${lv}: prazo inicial calculado`, `assumir = ${m.assume} (${m.unit})`, "matriz ativa 02/12", "UNITÁRIO", () => eq(iso(addTimeUnits(T(m.start), m.assume, m.unit, AXION_DEFAULT_BUSINESS_HOURS_CONFIG)), iso(T(m.due))));
  run(`ESC-02-${lv}-GESTOR`, "L", `${lv}: Gestor só após o vencimento`, "Gestor no vencimento", "§13", "UNITÁRIO", () => {
    const before = at(base(lv), T(m.due), -1).recommendedLevel, after = at(base(lv), T(m.due), 1).recommendedLevel; return eq([before, after], ["RESPONSAVEL", "ESCALAO_1"]);
  });
  run(`ESC-14-${lv}-DIRETORIA`, "L", `${lv}: Diretoria no intervalo da matriz`, "Diretoria = vencimento + intervalo", "§13", "UNITÁRIO", () => {
    const cur = { currentEscalationLevel: "ESCALAO_1" };
    return eq([at(base(lv, cur), T(m.dir), -1).recommendedLevel, at(base(lv, cur), T(m.dir), 1).recommendedLevel], ["ESCALAO_1", "DIRETORIA"]);
  });
  run(`ESC-16-${lv}-LIMITE`, "L", `${lv}: limite hierárquico (cumulativo desde o vencimento) e caso permanece aberto`, "Limite = Diretoria + boardAfter; não encerra o caso", "§13", "UNITÁRIO", () => {
    const cur = { currentEscalationLevel: "DIRETORIA" };
    const a = at(base(lv, cur), T(m.top), -1), b = at(base(lv, cur), T(m.top), 1);
    return eq([a.topLevelReached, b.topLevelReached, b.shouldEscalate], [false, true, false]);
  });
  run(`ESC-01-${lv}`, "L", `${lv}: resolvido antes do prazo nunca escala`, "COMPLETED não escala", "motor", "UNITÁRIO", () => eq(computeEscalation({ ...base(lv, { status: "COMPLETED", completedAt: iso(T(m.start)) }), now: iso(T(m.top)) }).shouldEscalate, false));
  run(`ESC-50-${lv}`, "L", `${lv}: sem novas cobranças após resolução (mesmo após o limite)`, "resolvido encerra cobrança", "motor", "UNITÁRIO", () => eq(computeEscalation({ ...base(lv, { status: "COMPLETED", completedAt: iso(T(m.dir)), currentEscalationLevel: "ESCALAO_1" }), now: iso(T(m.top)) }).topLevelReached, false));
  run(`ESC-37-${lv}`, "L", `${lv}: reexecução do mesmo ciclo é determinística (idempotência do cálculo)`, "mesma entrada, mesma saída", "motor", "UNITÁRIO", () => { const i = { ...base(lv), now: iso(T(m.dir)) }; return eq(computeEscalation(i), computeEscalation(i)); });
  run(`ESC-45-${lv}`, "L", `${lv}: prazo contratual perdido leva à Diretoria`, "§11 do requisito", "motor", "UNITÁRIO", () => eq(computeEscalation({ ...base(lv, { contractualDeadline: iso(T(m.start)) }), now: iso(T(m.start)) }).recommendedLevel === "DIRETORIA" || computeEscalation({ ...base(lv, { contractualDeadline: iso(new Date(T(m.start).getTime() - 1000)) }), now: iso(T(m.start)) }).recommendedLevel === "DIRETORIA", true));
  run(`ESC-46-${lv}`, "L", `${lv}: nova evidência de risco leva ao Nível 2`, "§11 do requisito", "motor", "UNITÁRIO", () => eq(computeEscalation({ ...base(lv, { externalRiskIncrease: true }), now: iso(T(m.start)) }).recommendedLevel, "ESCALAO_1"));
  // Prazo comprometido (EM ANDAMENTO): acompanha completeDueAt com os mesmos intervalos a partir do vencimento do compromisso
  const commitDue = M[lv].unit === "BUSINESS_HOURS" ? T("2026-09-16 15:00") : T("2026-09-30 18:00");
  const ack = (extra = {}) => ({ ...base(lv, { acknowledgedAt: iso(T(m.start)), status: "ACKNOWLEDGED", completeDueAt: iso(commitDue), ...extra }) });
  run(`ESC-03-${lv}`, "L", `${lv}: EM ANDAMENTO válido não escala antes do prazo comprometido`, "compromisso acompanhado", "§12/§15", "UNITÁRIO", () => eq(at(ack(), commitDue, -1).shouldEscalate, false));
  run(`ESC-07-${lv}`, "L", `${lv}: prazo comprometido vencido escala ao Gestor (motivo NOT_COMPLETED), prazo original preservado`, "descumprimento do compromisso", "§15", "UNITÁRIO", () => { const r = at(ack(), commitDue, 1); return eq([r.recommendedLevel, r.reason], ["ESCALAO_1", "NOT_COMPLETED"]); });
  run(`ESC-12-${lv}`, "L", `${lv}: Gestor assume e não cumpre → Diretoria pelos mesmos intervalos a partir do compromisso`, "intervalos contados do prazo monitorado", "§13", "UNITÁRIO", () => {
    const off = addTimeUnits(commitDue, M[lv].rule.escalation2AfterValue, M[lv].rule.timeUnit, AXION_DEFAULT_BUSINESS_HOURS_CONFIG);
    return eq([at(ack({ currentEscalationLevel: "ESCALAO_1" }), off, -1).recommendedLevel, at(ack({ currentEscalationLevel: "ESCALAO_1" }), off, 1).recommendedLevel], ["ESCALAO_1", "DIRETORIA"]);
  });
}
run("ESC-08", "L", "Assumida sem prazo comprometido não escala (lacuna que a regra §12 fecha)", "completeDueAt nulo", "diagnóstico 02/12", "UNITÁRIO", () => eq(computeEscalation({ ...base("CRITICAL", { acknowledgedAt: iso(T("2026-09-14 09:00")), status: "ACKNOWLEDGED" }), now: iso(T("2026-12-31 12:00")) }).shouldEscalate, false));
// ---- Prazo comprometido: validação ----
const NOW = iso(T("2026-09-14 09:00"));
run("ESC-04-CRIT", "L", "CRÍTICO sem data e hora é rejeitado", "§12", "aprovado", "UNITÁRIO", () => eq(validateCommittedDeadline("CRITICAL", { date: "2026-09-15" }, NOW).ok, false));
run("ESC-04-ALTO", "L", "ALTO sem data e hora é rejeitado", "§12", "aprovado", "UNITÁRIO", () => eq(validateCommittedDeadline("HIGH", {}, NOW).ok, false));
run("ESC-04-MED", "L", "MÉDIO sem data é rejeitado", "§12", "aprovado", "UNITÁRIO", () => eq(validateCommittedDeadline("MEDIUM", {}, NOW).ok, false));
run("ESC-04-PASSADO", "L", "Prazo no passado é rejeitado", "§12", "aprovado", "UNITÁRIO", () => eq(validateCommittedDeadline("HIGH", { dateTime: "2026-09-14T08:00" }, NOW).ok, false));
run("ESC-04-DATA", "L", "MÉDIO/BAIXO só com data: referência = fim do expediente (proposta)", "horário de referência proposto 18:00 BRT", "PROPOSTA", "UNITÁRIO", () => { const r = validateCommittedDeadline("MEDIUM", { date: "2026-09-16" }, NOW); return eq(r.ok && r.dueAt, iso(T("2026-09-16 18:00"))); });
run("ESC-04-FDS", "L", "Data em sábado é movida ao próximo dia útil (proposta)", "PROPOSTA", "PROPOSTA", "UNITÁRIO", () => { const r = validateCommittedDeadline("LOW", { date: "2026-09-19" }, NOW); return eq(r.ok && r.dueAt, iso(T("2026-09-21 18:00"))); });
// ---- Prorrogação ----
const ext = (o) => evaluateExtension({ riskLevel: "HIGH", previousDueAt: iso(T("2026-09-16 15:00")), newDue: { dateTime: "2026-09-17T15:00" }, justification: "Aguardando entrega do fornecedor", extensionsSoFar: 0, now: NOW, ...o });
run("ESC-27", "L", "Prorrogação válida registra anterior, novo prazo e justificativa", "§15", "aprovado", "UNITÁRIO", () => { const r = ext({}); return eq(r.ok && [r.extensionNumber, Boolean(r.audit.justification)], [1, true]); });
run("ESC-28", "L", "Prorrogação sem justificativa é rejeitada", "§15", "aprovado", "UNITÁRIO", () => eq(ext({ justification: "" }).ok, false));
run("ESC-29", "L", "Prorrogações sucessivas bloqueadas além do limite (exige Diretoria)", "§15 — limite PROPOSTO", "PROPOSTA", "UNITÁRIO", () => eq([ext({ extensionsSoFar: 1 }).ok, ext({ extensionsSoFar: 1, directorApproved: true }).ok], [false, true]));
run("ESC-29B", "L", "Prorrogar depois de vencido não evita escalonamento", "§15", "PROPOSTA", "UNITÁRIO", () => eq(ext({ now: iso(T("2026-09-16 16:00")) }).ok, false));
// ---- Fim de semana, feriado, fora do expediente ----
run("ESC-40", "L", "Prazo atravessando fim de semana (CRÍTICO sexta 17:00 → segunda 13:00)", "dias úteis", "motor", "UNITÁRIO", () => eq(iso(addTimeUnits(T("2026-09-18 17:00"), 6, "BUSINESS_HOURS", AXION_DEFAULT_BUSINESS_HOURS_CONFIG)), iso(T("2026-09-21 13:00"))));
const WEG = { ...AXION_DEFAULT_BUSINESS_HOURS_CONFIG, holidayCalendarId: "BR-ES-LINHARES" };
run("ESC-41", "L", "Prazo atravessando feriado (MÉDIO quarta 23/12 → segunda 28/12; 25/12 feriado)", "calendário BR-ES-LINHARES (projeto WEG)", "código", "UNITÁRIO", () => eq(iso(addTimeUnits(T("2026-12-23 09:00"), 2, "BUSINESS_DAYS", WEG)), iso(T("2026-12-28 09:00"))));
run("ESC-42", "L", "Evento fora do expediente (CRÍTICO sábado 10:00 → segunda 14:00)", "início ajustado à janela útil", "motor", "UNITÁRIO", () => eq(iso(addTimeUnits(T("2026-09-19 10:00"), 6, "BUSINESS_HOURS", AXION_DEFAULT_BUSINESS_HOURS_CONFIG)), iso(T("2026-09-21 14:00"))));
// ---- Job: formal vs efetivo ----
run("ESC-JOB", "L", "Atraso do job: primeiro ciclo elegível após o vencimento (job de 15 min)", "§13 formal ≠ efetivo", "PROPOSTA", "UNITÁRIO", () => eq(firstEligibleJobRun(iso(T("2026-09-14 14:00")), 15, 1), "2026-09-14T17:01:00.000Z"));
// ---- Hierarquia (10 áreas, configuração real de produção 02/12) ----
const REY = "REY";
const A = { ADMINISTRATIVO: ["CARLOS", null, REY], ESG_SSMA: ["CARLOS", REY, REY], PLANEJAMENTO: ["JAIME", null, REY], ENGENHARIA: ["ENG", null, REY], COMERCIAL: ["COM", null, REY], DIRETORIA: [REY, null, null], FINANCEIRO: [REY, null, null], JURIDICO: [REY, null, null], ORCAMENTO: [REY, null, null], QUALIDADE: [REY, null, null] };
for (const [area, [resp, e1, board]] of Object.entries(A)) {
  const s = { responsibleDirectUserId: resp, escalation1UserId: e1, boardUserId: board };
  run(`HIE-${area}`, "L", `${area}: sem circularidade, sem destinatário duplicado, nunca CRM`, "§16", "aprovado", "UNITÁRIO", () => {
    const n2 = resolveEscalationDestination("ESCALAO_1", s, { actionResponsibleUserId: resp, currentLevel: "RESPONSAVEL" });
    const n3 = n2.level === "DIRETORIA" ? { level: "DIRETORIA", userId: null, limitReached: n2.limitReached } : resolveEscalationDestination("DIRETORIA", s, { actionResponsibleUserId: resp, currentLevel: "ESCALAO_1" }); /* se o Nível 2 já resolveu para DIRETORIA, o motor não chama a 2a etapa (nível atual = DIRETORIA) */
    const dests = [n2.userId, n3.userId].filter(Boolean);
    const circular = dests.includes(resp);
    const dup = n2.userId && n2.userId === n3.userId;
    const crm = dests.some((d) => /crm/i.test(d));
    const noSuperior = !e1 && (!board || board === resp);
    const limitOk = noSuperior ? n2.limitReached === true && n3.limitReached === true : true;
    const dupAllowed = Boolean(e1 && e1 === board); /* mesmo destinatário por etapa = comportamento aprovado do piloto (ver ESC-18) */ return { ok: !circular && (!dup || dupAllowed) && !crm && limitOk, expected: "sem circular/duplicado/CRM; limite registrado quando não há superior", obtained: JSON.stringify({ n2, n3 }) };
  });
}
results.push({ id: "ESC-18-LEGADO", group: "L", title: "Gestor = Diretoria: supressão do 2º e-mail (substituído por ESC-18A/B na REV.07.3)", rule: "§16.3 x test-pilot-level-overrides caso 6", source: "conflito", level: "UNITÁRIO", env: "isolado", status: "BLOQUEADO", expected: "decisão do proprietário", obtained: "Comportamento aprovado do piloto envia uma mensagem por etapa com rótulos distintos; §16.3 pede não duplicar. Mantido o aprovado até decisão.", durationMs: 0 });
run("ESC-19", "L", "Responsável original é a Diretoria: não escala para si mesmo; limite hierárquico registrado", "§16.4/5", "aprovado", "UNITÁRIO", () => { const r = resolveEscalationDestination("ESCALAO_1", { responsibleDirectUserId: REY, escalation1UserId: null, boardUserId: REY }, { actionResponsibleUserId: REY, currentLevel: "RESPONSAVEL" }); return eq([r.userId, r.limitReached], [null, true]); });
run("ESC-17", "L", "Sem gestor intermediário: próximo nível válido (Diretoria)", "§16.2", "aprovado", "UNITÁRIO", () => { const r = resolveEscalationDestination("ESCALAO_1", { responsibleDirectUserId: "JAIME", escalation1UserId: null, boardUserId: REY }, { actionResponsibleUserId: "JAIME", currentLevel: "RESPONSAVEL" }); return eq([r.level, r.userId], ["DIRETORIA", REY]); });
run("ESC-23", "L", "Transferência: o novo responsável da ação nunca é destino do próprio escalonamento", "§16.4", "aprovado", "UNITÁRIO", () => { const r = resolveEscalationDestination("ESCALAO_1", { responsibleDirectUserId: "JAIME", escalation1UserId: "GESTOR", boardUserId: REY }, { actionResponsibleUserId: "GESTOR", currentLevel: "RESPONSAVEL" }); return eq(r.userId, REY); });

// ---- Itens que exigem ambiente com banco/outbox/UI: registrados como NÃO EXECUTADO (sem inflar cobertura) ----
const PENDING = [
  ["ESC-05", "EM ANDAMENTO sem providência suficiente"], ["ESC-09", "REPETE"], ["ESC-10", "Escalonamento ao gestor (envio real da outbox em homologação)"], ["ESC-11", "Gestor resolve"], ["ESC-13", "Gestor não responde"], ["ESC-15", "Diretoria resolve"],
  ["ESC-20", "Responsável desativado"], ["ESC-21", "Gestor desativado"], ["ESC-22", "Gestor sem consentimento Gmail"], ["ESC-24", "Transferência indevida"], ["ESC-25", "Transferência circular"], ["ESC-26", "Transferências sucessivas"],
  ["ESC-30", "Alteração de criticidade"], ["ESC-31", "Resolução antes do próximo job"], ["ESC-32", "Reabertura"], ["ESC-33", "Caso histórico suspenso (banco)"], ["ESC-34", "Financeiro informativo (banco)"], ["ESC-35", "Falha de envio"], ["ESC-36", "Recuperação após falha"],
  ["ESC-38", "Resposta simultânea ao escalonamento"], ["ESC-39", "Indisponibilidade temporária"], ["ESC-43", "Escalonamento indevido para CRM (outbox)"], ["ESC-44", "Escalonamento a usuário fora do piloto (banco)"], ["ESC-47", "Respostas concorrentes"], ["ESC-48", "Resolução após transferência"], ["ESC-49", "Resolução após escalonamento (banco+e-mail)"],
];
for (const [id, title] of PENDING) results.push({ id, group: "L", title, rule: "§21", source: "prompt REV.07.2", level: "PONTA A PONTA ISOLADO", env: "acc-homolog (não preparado)", status: "NÃO EXECUTADO", expected: "-", obtained: "Depende de acc-homolog com banco, outbox, provedor FAKE e processador de respostas; ambiente sem comprovação de isolamento.", durationMs: 0 });

const pass = results.filter((r) => r.status === "APROVADO").length, fail = results.filter((r) => r.status === "REPROVADO").length;
for (const r of results.filter((x) => x.status === "REPROVADO")) console.log(`FAIL ${r.id} ${r.title}\n     esperado=${r.expected} obtido=${r.obtained}`);
console.log(`REV.07.2 cenários: ${pass} aprovados, ${fail} reprovados, ${results.length - pass - fail} não executados (total ${results.length})`);
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(results, null, 2));
process.exit(fail ? 1 : 0);
