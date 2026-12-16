// R16 AUD-R15-07 — SLA da WEG: defaults globais ≠ valores do proprietário; regra POR PROJETO prevalece sem tocar defaults/outros projetos;
// duplicidades (caso real 22/09: a mais ANTIGA vence — pode ser a errada); correção específica + rollback validados em PGlite.
import { register } from "node:module";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
register("./ts-module-resolver.mjs", import.meta.url);
const R = await import("../apps/web/lib/sla/resolve-matrix-rule");
const C = await import("../apps/web/lib/sla/compute-deadlines");
const DM = await import("../apps/web/lib/sla/default-matrix");
let ok = 0, fail = 0; const check = async (n, f) => { try { await f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", e.message); fail++; } };
const rule = (o) => ({ id: "r", projectId: "weg", area: null, respondDeadlineValue: null, completeDeadlineValue: null, escalation2AfterValue: 1, boardAfterValue: 1, notifyByEmail: true, requiresAcknowledgmentConfirmation: false, requiresDelayJustification: true, isDefault: false, active: true, ...o });
const WEG = [rule({ id: "c", riskLevel: "CRITICAL", timeUnit: "BUSINESS_HOURS", assumeDeadlineValue: 6 }), rule({ id: "h", riskLevel: "HIGH", timeUnit: "BUSINESS_HOURS", assumeDeadlineValue: 12 }), rule({ id: "m", riskLevel: "MEDIUM", timeUnit: "BUSINESS_DAYS", assumeDeadlineValue: 2 }), rule({ id: "l", riskLevel: "LOW", timeUnit: "BUSINESS_DAYS", assumeDeadlineValue: 5 })];
await check("DEFAULT global diverge dos valores do proprietário (CRÍTICO 1 h corrida; ALTO 4 h úteis) e NÃO deve ser alterado globalmente", () => { assert.deepEqual([DM.DEFAULT_SLA_MATRIX.CRITICAL.timeUnit, DM.DEFAULT_SLA_MATRIX.CRITICAL.assumeDeadlineValue, DM.DEFAULT_SLA_MATRIX.HIGH.assumeDeadlineValue], ["CLOCK_HOURS", 1, 4]); assert.deepEqual([DM.DEFAULT_SLA_MATRIX.MEDIUM.assumeDeadlineValue, DM.DEFAULT_SLA_MATRIX.LOW.assumeDeadlineValue], [2, 5]); });
await check("regra do PROJETO prevalece sobre o default; outro projeto (sem regras) continua no default", () => {
  const a = R.resolveMatrixRule(WEG, "CRITICAL", "ENGENHARIA"); assert.deepEqual([a.timeUnit, a.assumeDeadlineValue, a.isDefault], ["BUSINESS_HOURS", 6, false]);
  assert.equal(R.resolveMatrixRule(WEG, "HIGH", "FINANCEIRO").assumeDeadlineValue, 12);
  const other = R.resolveMatrixRule([], "CRITICAL", "ENGENHARIA"); assert.deepEqual([other.timeUnit, other.assumeDeadlineValue, other.isDefault], ["CLOCK_HOURS", 1, true]);
});
await check("caso real 22/09: duplicidade ativa => a MAIS ANTIGA vence (1 h) e a nova (6 h) é ignorada; detectada por findDuplicateMatrixRules", () => {
  const dup = [rule({ id: "old", riskLevel: "CRITICAL", timeUnit: "CLOCK_HOURS", assumeDeadlineValue: 1, createdAt: "2026-09-20T10:00:00Z" }), rule({ id: "new", riskLevel: "CRITICAL", timeUnit: "BUSINESS_HOURS", assumeDeadlineValue: 6, createdAt: "2026-09-22T10:00:00Z" })];
  const r = R.resolveMatrixRule(dup, "CRITICAL", "ENGENHARIA"); assert.equal(r.ruleId, "old"); assert.deepEqual(r.ignoredDuplicateRuleIds, ["new"]);
  assert.equal(R.findDuplicateMatrixRules(dup)[0].selectedRuleId, "old");
});
await check("precedência: regra por ÁREA > geral > default; inativa é ignorada", () => {
  const rs = [...WEG, rule({ id: "a", riskLevel: "CRITICAL", area: "JURIDICO", timeUnit: "BUSINESS_HOURS", assumeDeadlineValue: 3 }), rule({ id: "x", riskLevel: "LOW", area: null, active: false, timeUnit: "BUSINESS_DAYS", assumeDeadlineValue: 99 })];
  assert.equal(R.resolveMatrixRule(rs, "CRITICAL", "JURIDICO").assumeDeadlineValue, 3); assert.equal(R.resolveMatrixRule(rs, "CRITICAL", "ENGENHARIA").assumeDeadlineValue, 6); assert.equal(R.resolveMatrixRule(rs, "LOW", "ENGENHARIA").assumeDeadlineValue, 5);
});
await check("calendário/fuso: 6 h úteis (08–18, America/Sao_Paulo) criada sexta 16:00 BRT => segunda 12:00 BRT (2 h sexta + 4 h segunda); 12 h => segunda 18:00; 12 h úteis; fim de semana não conta", () => {
  const brt = (iso) => new Date(iso).toLocaleString("sv-SE", { timeZone: "America/Sao_Paulo" });
  const fri16 = "2026-12-11T19:00:00Z"; // 16:00 BRT (UTC-3)
  assert.equal(brt(C.computeSlaDeadlines(fri16, R.resolveMatrixRule(WEG, "CRITICAL", "ENGENHARIA")).assumeDueAt), "2026-12-14 12:00:00");
  assert.equal(brt(C.computeSlaDeadlines(fri16, R.resolveMatrixRule(WEG, "HIGH", "ENGENHARIA")).assumeDueAt), "2026-12-14 18:00:00");
});
// ---- SQL de correção específica + rollback (PGlite, esquema mínimo)
const apl = readFileSync(new URL("../docs/homologacao/r16/sla-weg/sla_weg_aplicar.sql", import.meta.url), "utf8");
const rol = readFileSync(new URL("../docs/homologacao/r16/sla-weg/sla_weg_rollback.sql", import.meta.url), "utf8");
const W = "11111111-1111-1111-1111-111111111111", O = "22222222-2222-2222-2222-222222222222", U = "33333333-3333-3333-3333-333333333333";
const db = new PGlite();
await db.exec(`create table public.sla_matrix_rules(id uuid default gen_random_uuid() primary key, project_id uuid, risk_level text, area text, time_unit text, assume_deadline_value numeric, escalation_2_after_value numeric, board_after_value numeric, is_default boolean, active boolean, updated_by_user_id uuid, created_at timestamptz default now(), updated_at timestamptz default now());
insert into public.sla_matrix_rules(project_id,risk_level,area,time_unit,assume_deadline_value,escalation_2_after_value,board_after_value,is_default,active,updated_by_user_id,created_at) values
('${W}','CRITICAL',null,'CLOCK_HOURS',1,1,2,false,true,'${U}','2026-09-20'),('${W}','CRITICAL',null,'CLOCK_HOURS',1,2,3,false,true,'${U}','2026-09-22'),('${W}','HIGH',null,'BUSINESS_HOURS',4,4,4,false,true,'${U}','2026-09-20'),('${W}','HIGH',null,'BUSINESS_HOURS',4,6,8,false,true,'${U}','2026-09-22'),
('${O}','CRITICAL',null,'CLOCK_HOURS',1,1,2,false,true,'${U}','2026-09-20');`);
const snap = async () => JSON.stringify((await db.query(`select id, project_id, risk_level, active, assume_deadline_value from sla_matrix_rules order by id`)).rows);
const exec = async (sql, vars) => { let s = sql.replace(/^--.*$/gm, "").replace(/select gen_random_uuid\(\) as batch \\gset/, "create temp table _b as select gen_random_uuid() as batch;").replace(/:'batch'::uuid/g, vars.batch ? `'${vars.batch}'::uuid` : "(select batch from _b)").replace(/:'pid'/g, `'${W}'`).replace(/\bbegin;|\bcommit;/g, ""); await db.exec(s); };
const before = await snap(); const otherBefore = JSON.stringify((await db.query(`select * from sla_matrix_rules where project_id='${O}'`)).rows);
await check("aplicar: 1 regra geral ativa por risco com os valores do proprietário; outro projeto intacto; nada apagado", async () => {
  await exec(apl, {});
  const g = (await db.query(`select risk_level, time_unit, assume_deadline_value::int a, count(*)::int n from sla_matrix_rules where project_id='${W}' and active and area is null group by 1,2,3 order by 1`)).rows;
  assert.deepEqual(g.map((r) => [r.risk_level, r.time_unit, r.a, r.n]), [["CRITICAL", "BUSINESS_HOURS", 6, 1], ["HIGH", "BUSINESS_HOURS", 12, 1], ["LOW", "BUSINESS_DAYS", 5, 1], ["MEDIUM", "BUSINESS_DAYS", 2, 1]]);
  assert.equal(JSON.stringify((await db.query(`select * from sla_matrix_rules where project_id='${O}'`)).rows), otherBefore);
  assert.equal(Number((await db.query(`select count(*) c from sla_matrix_rules where project_id='${W}'`)).rows[0].c), 4 + 4);
  assert.deepEqual((await db.query(`select escalation_2_after_value::int e from sla_matrix_rules where project_id='${W}' and active and risk_level='CRITICAL'`)).rows[0], { e: 1 }); // escalonamento da regra mais antiga preservado
});
await check("rollback: reativa as desativadas e desativa as inseridas (estado ativo idêntico ao original)", async () => {
  const batch = (await db.query(`select batch from acc_r16_sla_weg_snapshot limit 1`)).rows[0].batch; await exec(rol, { batch });
  const act = (rows) => rows.filter((r) => r.active).map((r) => r.id).sort();
  const nowRows = (await db.query(`select id, project_id, risk_level, active from sla_matrix_rules where project_id='${W}'`)).rows; const orig = JSON.parse(before).filter((r) => r.project_id === W);
  assert.deepEqual(act(nowRows.filter((r) => orig.some((o) => o.id === r.id))), act(orig)); assert.equal(nowRows.filter((r) => !orig.some((o) => o.id === r.id) && r.active).length, 0);
});
console.log(`\nSLA WEG: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
