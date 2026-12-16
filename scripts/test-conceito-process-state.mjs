// R18 AUD-R17-04/05 — estado de processamento do CONCEITO BASE a partir de fatos reais (puro, sem rede/banco).
import assert from "node:assert/strict";
import { register } from "node:module";
register("./ts-module-resolver.mjs", import.meta.url);
const M = await import("../apps/web/components/conceito-base/conceito-base-model.ts");
const H = await import("../apps/web/lib/pilares/process-facts.ts");
let ok = 0, bad = 0;
const check = (n, f) => { try { f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "\n    ", e.message); bad++; } };
const F = (o = {}) => ({ jobRunning: false, jobFailed: false, attachmentsFailed: 0, attachmentsPending: 0, sheets: [], ...o });
const NOW = new Date("2026-12-14T12:00:00Z");
check("pilares sem pipeline assíncrono: OCIOSO (nunca simulado)", () => { for (const id of ["QUALIDADE", "SEGUROS", "PROCEDIMENTOS"]) assert.equal(M.deriveProcess(id, F({ jobRunning: true })).process, "OCIOSO"); });
check("PROCESSANDO somente com worker comprovadamente em execução", () => { assert.equal(M.deriveProcess("PRAZO", F({ jobRunning: true })).process, "PROCESSANDO"); });
check("NEGATIVO: anexos PENDING NÃO provam processamento => AGUARDANDO (e informa a fila)", () => {
  const r = M.deriveProcess("PRAZO", F({ attachmentsPending: 420 })); assert.equal(r.process, "AGUARDANDO"); assert.match(r.detail, /420 documento/);
});
check("NEGATIVO: sem atividade/worker parado e sem fila => OCIOSO; atividade recente não é fato aceito (não existe campo)", () => {
  assert.equal(M.deriveProcess("PRAZO", F()).process, "OCIOSO"); assert.equal("recentActivity" in F(), false);
});
check("NEGATIVO: erro de leitura NÃO vira OCIOSO — NAO_COMPROVADO (workers, fila ou falhas nulos)", () => {
  for (const k of ["jobRunning", "jobFailed", "attachmentsPending", "attachmentsFailed"]) assert.equal(M.deriveProcess("CUSTO", F({ [k]: null })).process, "NAO_COMPROVADO", k);
});
check("falha comprovada (anexo, aba ou worker) => FALHA, mesmo com leituras parciais ausentes", () => {
  assert.equal(M.deriveProcess("CUSTO", F({ attachmentsFailed: 2, jobRunning: null })).process, "FALHA");
  assert.equal(M.deriveProcess("CUSTO", F({ sheets: [{ category: "FINANCEIRO", status: "FAILED" }] })).process, "FALHA");
  assert.equal(M.deriveProcess("CUSTO", F({ jobFailed: true })).process, "FALHA");
});
check("CONCLUÍDO só com abas do pilar extraídas/validadas, fila vazia e nenhum worker rodando", () => {
  const sheets = [{ category: "LINHA_BASE", status: "EXTRACTED" }, { category: "CURVA_S", status: "HUMAN_VALIDATED" }];
  assert.equal(M.deriveProcess("PRAZO", F({ sheets })).process, "CONCLUIDO");
  assert.equal(M.deriveProcess("PRAZO", F({ sheets, attachmentsPending: 1 })).process, "AGUARDANDO");
  assert.equal(M.deriveProcess("PRAZO", F({ sheets: [{ category: "LINHA_BASE", status: "PENDING_HUMAN_REVIEW" }] })).process, "OCIOSO");
});
check("barra: anima só PROCESSANDO; percentual só se finito (clamp); demais estados estáticos e sem percentual", () => {
  assert.deepEqual(M.barState({ process: "PROCESSANDO", progress: 42 }), { mode: "DETERMINADA", pct: 42 });
  assert.deepEqual(M.barState({ process: "PROCESSANDO", progress: 140 }), { mode: "DETERMINADA", pct: 100 });
  assert.equal(M.barState({ process: "PROCESSANDO", progress: NaN }).mode, "INDETERMINADA"); assert.equal(M.barState({ process: "PROCESSANDO", progress: null }).mode, "INDETERMINADA");
  for (const [p, m] of [["CONCLUIDO", "CONCLUIDA"], ["AGUARDANDO", "AGUARDANDO"], ["OCIOSO", "PARADA"], ["FALHA", "FALHA"], ["NAO_COMPROVADO", "NAO_COMPROVADO"]]) assert.deepEqual(M.barState({ process: p, progress: 50 }), { mode: m, pct: null });
});
const hb = (o) => ({ job: "weekly-all", last_started_at: null, last_finished_at: null, last_conclusion: null, max_run_seconds: 1800, ...o });
check("heartbeat: execução comprovada = iniciada, não finalizada depois, dentro de max_run", () => {
  assert.equal(H.isRunning(hb({ last_started_at: "2026-12-14T11:50:00Z" }), NOW), true);
  assert.equal(H.isRunning(hb({ last_started_at: "2026-12-14T11:50:00Z", last_finished_at: "2026-12-14T11:55:00Z" }), NOW), false);
  assert.equal(H.isRunning(hb({ last_started_at: "2026-12-14T08:00:00Z" }), NOW), false, "iniciada há horas e sem fim: excedeu max_run, não prova execução");
  assert.equal(H.isRunning(hb({}), NOW), false);
});
check("factsFor: heartbeat ausente/ilegível => null (não comprovado); job que não alimenta o pilar não conta", () => {
  const base = { attachmentsFailed: 0, attachmentsPending: 0, sheets: [] };
  assert.equal(H.factsFor("PRAZO", null, base, NOW).jobRunning, null);
  assert.equal(H.factsFor("PRAZO", [], base, NOW).jobRunning, null);
  assert.equal(H.factsFor("PRAZO", [hb({ job: "diario", last_started_at: "2026-12-14T11:59:00Z" })], base, NOW).jobRunning, null);
  assert.equal(H.factsFor("PRAZO", [hb({ last_started_at: "2026-12-14T11:59:00Z" })], base, NOW).jobRunning, true);
  assert.equal(H.factsFor("QUALIDADE", null, base, NOW).jobRunning, false);
});
check("intervalSeconds: formatos do Postgres; desconhecido => 30 min", () => {
  assert.equal(H.intervalSeconds("00:30:00"), 1800); assert.equal(H.intervalSeconds("1 day 00:00:00"), 86400); assert.equal(H.intervalSeconds(null), 1800);
});
console.log(`\nRESULTADO: ${ok} passaram, ${bad} falharam`); process.exit(bad ? 1 : 0);
