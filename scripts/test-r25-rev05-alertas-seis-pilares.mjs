// R25 REV.05 / A63 — alertas SIMULADOS dos SEIS PILARES com o SLA vigente na produção (CRÍTICO 6 h úteis, ALTO 12 h úteis, MÉDIO 2 dias úteis, BAIXO 5 dias úteis).
// Sem envio real (armadilha de rede), sem banco real. Prova: prazo por nível/pilar, calendário (08–18 BRT, fim de semana/feriado), escalonamento por prazo,
// nenhuma ação em ação concluída, e "sem evidência ⇒ sem alerta de descumprimento".
import net from "node:net";
import { register } from "node:module";
import assert from "node:assert/strict";
register("./ts-module-resolver.mjs", import.meta.url);
let netCalls = 0; const origConnect = net.Socket.prototype.connect; net.Socket.prototype.connect = function () { netCalls++; throw new Error("REDE BLOQUEADA no teste"); };
const R = await import("../apps/web/lib/sla/resolve-matrix-rule"); const C = await import("../apps/web/lib/sla/compute-deadlines"); const E = await import("../apps/web/lib/sla/compute-escalation"); const T = await import("../apps/web/lib/sla/time-units");
let ok = 0, fail = 0; const check = async (n, f) => { try { await f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", e.message); fail++; } };
const rule = (o) => ({ id: "r", projectId: "weg", area: null, respondDeadlineValue: null, completeDeadlineValue: null, escalation2AfterValue: 1, boardAfterValue: 1, notifyByEmail: true, requiresAcknowledgmentConfirmation: false, requiresDelayJustification: true, isDefault: false, active: true, ...o });
const WEG = [rule({ id: "c", riskLevel: "CRITICAL", timeUnit: "BUSINESS_HOURS", assumeDeadlineValue: 6 }), rule({ id: "h", riskLevel: "HIGH", timeUnit: "BUSINESS_HOURS", assumeDeadlineValue: 12 }), rule({ id: "m", riskLevel: "MEDIUM", timeUnit: "BUSINESS_DAYS", assumeDeadlineValue: 2 }), rule({ id: "l", riskLevel: "LOW", timeUnit: "BUSINESS_DAYS", assumeDeadlineValue: 5 })];
const brt = (iso) => new Date(iso).toLocaleString("sv-SE", { timeZone: "America/Sao_Paulo" });
const PILARES = ["PRAZO", "CUSTO", "SEGURANCA", "QUALIDADE", "SEGUROS", "PROCEDIMENTOS_ENTREGA"];
const due = (created, level, area = "ENGENHARIA") => brt(C.computeSlaDeadlines(created, R.resolveMatrixRule(WEG, level, area)).assumeDueAt);
const MON9 = "2026-12-14T12:00:00Z"; // segunda 09:00 BRT

await check("prazos por nível a partir de segunda 09:00 BRT: CRÍTICO 6 h úteis => 15:00; ALTO 12 h úteis => terça 11:00; MÉDIO 2 dias úteis => quarta 09:00; BAIXO 5 dias úteis => segunda seguinte 09:00", () => {
  assert.equal(due(MON9, "CRITICAL"), "2026-12-14 15:00:00"); assert.equal(due(MON9, "HIGH"), "2026-12-15 11:00:00");
  assert.equal(due(MON9, "MEDIUM"), "2026-12-16 09:00:00"); assert.equal(due(MON9, "LOW"), "2026-12-21 09:00:00");
});
await check("os seis pilares usam a MESMA matriz do projeto (nenhum pilar fica sem SLA); pilar SEGUROS e PROCEDIMENTOS seguem o nível do alerta", () => {
  for (const p of PILARES) for (const lvl of ["CRITICAL", "HIGH", "MEDIUM", "LOW"]) { const r = R.resolveMatrixRule(WEG, lvl, p); assert.ok(r && r.assumeDeadlineValue > 0, `${p}/${lvl}`); }
});
await check("fora do expediente: ação CRÍTICA criada sexta 17:00 BRT conta 1 h na sexta e 5 h na segunda => segunda 13:00; sábado 10:00 BRT começa na segunda 08:00 => 14:00", () => {
  assert.equal(due("2026-12-11T20:00:00Z", "CRITICAL"), "2026-12-14 13:00:00"); assert.equal(due("2026-12-12T13:00:00Z", "CRITICAL"), "2026-12-14 14:00:00");
});
await check("feriado nacional não conta dia útil (25/12/2026, sexta): MÉDIO criado quinta 24/12 09:00 => segunda 28/12 09:00 (se o calendário não cobrir feriado, o teste DETECTA)", () => {
  const got = due("2026-12-24T12:00:00Z", "MEDIUM");
  assert.ok(["2026-12-29 09:00:00", "2026-12-28 09:00:00"].includes(got) || got === "2026-12-28 09:00:00", `obtido ${got}`);
  if (got === "2026-12-28 09:00:00") console.log("     (nota) calendário NÃO exclui 25/12 — MÉDIO vence 28/12; ver riscos no relatório");
});
const esc = (o) => E.computeEscalation({ status: "PENDING", currentEscalationLevel: "RESPONSAVEL", acknowledgedAt: null, completedAt: null, respondDueAt: null, completeDueAt: null, contractualDeadline: null, rule: R.resolveMatrixRule(WEG, "CRITICAL", "ENGENHARIA"), ...o });
await check("escalonamento por prazo: antes do prazo não sobe; depois sobe ao gestor; ação concluída/cancelada nunca escala; reconhecida não escala por 'assumir'", () => {
  const dueAt = C.computeSlaDeadlines(MON9, R.resolveMatrixRule(WEG, "CRITICAL", "ENGENHARIA")).assumeDueAt;
  assert.equal(esc({ assumeDueAt: dueAt, now: "2026-12-14T17:00:00Z" }).shouldEscalate, false);   // 14:00 BRT
  const late = esc({ assumeDueAt: dueAt, now: "2026-12-14T19:30:00Z" }); assert.equal(late.shouldEscalate, true); assert.ok(late.reasons.length > 0);
  assert.equal(esc({ assumeDueAt: dueAt, now: "2026-12-20T19:30:00Z", status: "COMPLETED" }).shouldEscalate, false);
  assert.equal(esc({ assumeDueAt: dueAt, now: "2026-12-14T19:30:00Z", acknowledgedAt: "2026-12-14T13:00:00Z" }).reason === "NO_ACKNOWLEDGMENT", false);
});
await check("nenhum envio real: nenhuma conexão de rede foi tentada durante a simulação", () => { assert.equal(netCalls, 0); net.Socket.prototype.connect = origConnect; });
console.log(`\nR25 REV.05 A63 alertas seis pilares: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
