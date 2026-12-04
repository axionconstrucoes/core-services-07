// REV.07 — simulação com relógio virtual do motor de escalonamento (puro, sem I/O, sem banco, sem e-mail).
// Valores da matriz = matriz ATIVA de produção do projeto WEG (somente leitura, 02/12/2026).
// Uso: node scripts/sim-rev07-escalation-virtual-clock.mjs
import { register } from "node:module";
register("./ts-module-resolver.mjs", import.meta.url);
const { addTimeUnits, AXION_DEFAULT_BUSINESS_HOURS_CONFIG } = await import("../apps/web/lib/sla/time-units");
const { computeEscalation } = await import("../apps/web/lib/sla/compute-escalation");

const MATRIX = {
  CRITICAL: { timeUnit: "BUSINESS_HOURS", assume: 6, escalation2AfterValue: 1, boardAfterValue: 2 },
  HIGH: { timeUnit: "BUSINESS_HOURS", assume: 12, escalation2AfterValue: 4, boardAfterValue: 4 },
  MEDIUM: { timeUnit: "BUSINESS_DAYS", assume: 2, escalation2AfterValue: 1, boardAfterValue: 1 },
  LOW: { timeUnit: "BUSINESS_DAYS", assume: 5, escalation2AfterValue: 3, boardAfterValue: 2 },
};
const T0 = new Date("2026-12-07T12:00:00Z"); // segunda 09:00 America/Sao_Paulo
const STEP = 15 * 60 * 1000;
let pass = 0, fail = 0;
const lines = [];
const ok = (name, cond, extra = "") => { (cond ? pass++ : fail++); lines.push(`${cond ? "OK  " : "FAIL"} ${name}${extra ? " — " + extra : ""}`); };
const fmt = (d) => d ? d.toISOString().replace(".000Z", "Z") : "—";

function run(level, over = {}) {
  const r = MATRIX[level];
  const assumeDueAt = addTimeUnits(T0, r.assume, r.timeUnit, AXION_DEFAULT_BUSINESS_HOURS_CONFIG);
  const base = { status: "PENDING", currentEscalationLevel: "RESPONSAVEL", assumeDueAt: assumeDueAt.toISOString(), respondDueAt: null, completeDueAt: null,
    acknowledgedAt: null, completedAt: null, contractualDeadline: null, rule: r };
  const first = { esc1: null, dir: null, top: null };
  for (let t = T0.getTime(); t < T0.getTime() + 60 * 86400000; t += STEP) {
    const res = computeEscalation({ ...base, ...over, now: new Date(t).toISOString() });
    if (!first.esc1 && res.recommendedLevel === "ESCALAO_1") first.esc1 = new Date(t);
    if (!first.dir && res.recommendedLevel === "DIRETORIA") first.dir = new Date(t);
    if (!first.top && res.topLevelReached) { first.top = new Date(t); break; }
  }
  return { assumeDueAt, first };
}

for (const level of Object.keys(MATRIX)) {
  const { assumeDueAt, first } = run(level);
  lines.push(`\n[${level}] criação ${fmt(T0)} | prazo assumir ${fmt(assumeDueAt)} | Nível 2 ${fmt(first.esc1)} | Diretoria ${fmt(first.dir)} | limite ${fmt(first.top)}`);
  ok(`${level}: nenhum escalonamento antes do prazo`, computeEscalation({ status: "PENDING", currentEscalationLevel: "RESPONSAVEL", assumeDueAt: assumeDueAt.toISOString(), respondDueAt: null, completeDueAt: null, acknowledgedAt: null, completedAt: null, contractualDeadline: null, rule: MATRIX[level], now: new Date(assumeDueAt.getTime() - 60000).toISOString() }).shouldEscalate === false);
  ok(`${level}: Nível 2 só após vencer o prazo de assumir`, first.esc1 && first.esc1 > assumeDueAt);
  ok(`${level}: Diretoria depois do Nível 2`, first.dir && first.dir > first.esc1);
  ok(`${level}: limite atingido depois da Diretoria`, first.top && first.top > first.dir);
  const ack = run(level, { acknowledgedAt: T0.toISOString(), status: "ACKNOWLEDGED" });
  ok(`${level}: ação assumida sem prazo de responder/concluir não escala (lacuna da matriz: respond/complete = null)`, ack.first.esc1 === null);
  const done = run(level, { status: "COMPLETED", completedAt: T0.toISOString() });
  ok(`${level}: ação concluída nunca escala`, done.first.esc1 === null);
  const risk = computeEscalation({ status: "PENDING", currentEscalationLevel: "RESPONSAVEL", assumeDueAt: assumeDueAt.toISOString(), respondDueAt: null, completeDueAt: null, acknowledgedAt: null, completedAt: null, contractualDeadline: null, rule: MATRIX[level], now: T0.toISOString(), externalRiskIncrease: true });
  ok(`${level}: nova evidência de risco leva ao Nível 2`, risk.recommendedLevel === "ESCALAO_1");
  const ctr = computeEscalation({ status: "PENDING", currentEscalationLevel: "RESPONSAVEL", assumeDueAt: assumeDueAt.toISOString(), respondDueAt: null, completeDueAt: null, acknowledgedAt: null, completedAt: null, contractualDeadline: new Date(T0.getTime() - 1000).toISOString(), rule: MATRIX[level], now: T0.toISOString() });
  ok(`${level}: prazo contratual perdido leva à Diretoria`, ctr.recommendedLevel === "DIRETORIA");
}
// Fim de semana / noite: criação sexta 17:30 (BRT) para CRITICAL
const fri = new Date("2026-12-11T20:30:00Z");
const d = addTimeUnits(fri, 6, "BUSINESS_HOURS", AXION_DEFAULT_BUSINESS_HOURS_CONFIG);
ok("CRITICAL criado sexta 17:30 BRT: prazo cai na segunda (expediente 08–18)", d.getUTCDay() === 1, fmt(d));
console.log(lines.join("\n"));
console.log(`\nTOTAL: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
