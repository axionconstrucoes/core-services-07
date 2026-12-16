// R15/R16 — regras determinísticas do CORE: antecedência em dias corridos, seguros contratuais, cobertura por aba, AUD-R15-01..10. Sem rede.
import { register } from "node:module";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
register("./ts-module-resolver.mjs", import.meta.url);
const D = await import("../apps/web/lib/delivery/delivery-offset");
const I = await import("../apps/web/lib/insurance/insurance-obligation-rules");
const S = await import("../apps/web/lib/schedule/weekly-report/sheet-coverage");
let ok = 0, fail = 0; const check = (n, f) => { try { f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", e.message); fail++; } };

// ---------- seguros
const term = I.requiredPolicyTerm({ contractDate: "2026-03-01", contractEnd: "2027-06-30" });
const RP = { term: true, amount: true, coverages: ["RC"], beneficiary: "WEG", endorsements: [] };
const pol = (o = {}) => ({ status: "VIGENTE", periods: [{ start: "2026-03-01", end: "2027-06-30" }], insured: 1000, coverages: ["RC"], beneficiary: "WEG", endorsements: [], evidenceAttached: true, validatedAt: "2026-12-01", validatedBy: "u1", ...o });
const ev = (o = {}) => I.evaluateInsurance({ today: "2026-12-13", required: true, extractionComplete: true, presentationDue: "2026-04-01", requiredParams: RP, requiredAmount: 1000, policy: pol(), requiredTerm: term, ...o });
check("#1 exigido, comprovado, validado e atual => NORMAL", () => assert.equal(ev().level, "NORMAL"));
check("#2 não exigido => NAO_APLICAVEL; extração incompleta => INDETERMINADA", () => { assert.equal(ev({ required: false, policy: null }).level, "NAO_APLICAVEL"); assert.equal(ev({ required: false, extractionComplete: false, policy: null }).level, "INDETERMINADA"); });
check("#3 vigência exigida começa na data do contrato; exceção expressa prevalece; término por duração/pós-entrega", () => {
  assert.deepEqual([term.start, term.startBasis, term.end, term.endBasis], ["2026-03-01", "DATA_DO_CONTRATO", "2027-06-30", "DURACAO_CONTRATUAL"]);
  assert.equal(I.requiredPolicyTerm({ contractDate: "2026-03-01", explicitStart: "2026-04-15" }).startBasis, "EXPRESSA_NO_CONTRATO");
  const p = I.requiredPolicyTerm({ contractDate: "2026-03-01", contractEnd: "2027-06-30", postDeliveryMonths: 60, deliveryDate: "2027-06-30" });
  assert.deepEqual([p.end, p.endBasis], ["2032-06-30", "POS_ENTREGA"]);
});
check("#4 apólice obrigatória ausente com apresentação vencida => CRITICO / AUSENCIA_DE_COMPROVACAO", () => { const r = ev({ policy: null }); assert.deepEqual([r.level, r.finding], ["CRITICO", "AUSENCIA_DE_COMPROVACAO"]); });
check("#18 vencida/cancelada/valor insuficiente/cobertura/beneficiário/endosso => IRREGULARIDADE_COMPROVADA crítica; ausência não é irregularidade", () => {
  assert.notEqual(ev({ policy: null }).finding, "IRREGULARIDADE_COMPROVADA");
  for (const o of [{ status: "VENCIDA" }, { status: "CANCELADA" }, { insured: 10 }, { coverages: ["OUTRA"] }, { beneficiary: "X" }]) assert.deepEqual([ev({ policy: pol(o) }).level, ev({ policy: pol(o) }).finding], ["CRITICO", "IRREGULARIDADE_COMPROVADA"], JSON.stringify(o));
  assert.equal(ev({ requiredParams: { ...RP, endorsements: ["E1"] }, policy: pol({ endorsements: [] }) }).finding, "IRREGULARIDADE_COMPROVADA");
});
// AUD-R15-02 falso NORMAL
check("AUD-02 falso NORMAL: apólice anexada mas NÃO validada => INDETERMINADA; validação antiga => INDETERMINADA", () => {
  assert.deepEqual([ev({ policy: pol({ validatedAt: null, validatedBy: null }) }).level, ev({ policy: pol({ validatedAt: null, validatedBy: null }) }).finding], ["INDETERMINADA", "DADOS_ESSENCIAIS_INSUFICIENTES"]);
  assert.equal(ev({ policy: pol({ validatedAt: "2026-06-01" }) }).finding, "VALIDACAO_DESATUALIZADA");
});
check("AUD-02 falso NORMAL: dado essencial exigido ausente (valor/coberturas/beneficiário/endossos) => nunca NORMAL; vencida a apresentação => CRITICO", () => {
  for (const o of [{ insured: null }, { coverages: null }, { beneficiary: null }]) { const r = ev({ policy: pol(o), presentationDue: "2027-02-01" }); assert.notEqual(r.level, "NORMAL"); assert.equal(r.level, "INDETERMINADA"); assert.equal(ev({ policy: pol(o) }).level, "CRITICO"); }
  assert.equal(ev({ requiredParams: { ...RP, endorsements: ["E1"] }, policy: pol({ endorsements: null }), presentationDue: "2027-02-01" }).level, "INDETERMINADA");
  assert.equal(ev({ policy: pol({ periods: [] }), presentationDue: "2027-02-01" }).level, "INDETERMINADA");
});
check("AUD-02 só parâmetros EXIGIDOS são avaliados (valor não exigido ausente não impede NORMAL)", () => assert.equal(ev({ requiredParams: { term: true, amount: false, coverages: [], beneficiary: null, endorsements: [] }, policy: pol({ insured: null, coverages: null, beneficiary: null, endorsements: null }) }).level, "NORMAL"));
// AUD-R15-03 lacuna
check("AUD-03 lacuna de cobertura comprovada => CRITICA; distingue histórica/atual/futura", () => {
  const hist = ev({ policy: pol({ periods: [{ start: "2026-03-01", end: "2026-06-30" }, { start: "2026-08-01", end: "2027-06-30" }] }) });
  assert.deepEqual([hist.level, hist.finding, hist.gaps[0].temporal, hist.gaps[0].start, hist.gaps[0].end], ["CRITICO", "LACUNA_DE_COBERTURA", "HISTORICA", "2026-07-01", "2026-07-31"]);
  const cur = ev({ policy: pol({ periods: [{ start: "2026-03-01", end: "2026-11-30" }] }) });
  assert.deepEqual([cur.finding, cur.gaps[0].temporal], ["LACUNA_DE_COBERTURA", "ATUAL"]);
  const startLate = ev({ policy: pol({ periods: [{ start: "2026-04-10", end: "2027-06-30" }] }) });
  assert.deepEqual([startLate.finding, startLate.gaps[0].start], ["LACUNA_DE_COBERTURA", "2026-03-01"]);
  const fut = ev({ policy: pol({ periods: [{ start: "2026-03-01", end: "2027-01-05" }] }) });
  assert.deepEqual([fut.level, fut.finding, fut.futureRisk], ["ATENCAO", "VENCIMENTO_PROXIMO", true]);
  assert.equal(ev({ policy: pol({ periods: [{ start: "2026-03-01", end: "2027-06-30" }] }) }).gaps.length, 0);
});
check("seguros: apresentação a vencer => ATENCAO; sem data e sem apólice => INDETERMINADA", () => { assert.equal(ev({ policy: null, presentationDue: "2026-12-30" }).finding, "APRESENTACAO_A_VENCER"); assert.equal(ev({ policy: null, presentationDue: null }).level, "INDETERMINADA"); });
// AUD-R15-10 meses
check("AUD-10 meses: sem overflow; fevereiro/bissexto/30-31; dia inexistente exige convenção; datas expressas prevalecem", () => {
  assert.deepEqual(I.addMonthsStrict("2026-01-15", 1), { date: "2026-02-15", ambiguous: false });
  assert.deepEqual(I.addMonthsStrict("2026-01-31", 1), { date: null, ambiguous: true });
  assert.equal(I.addMonthsStrict("2026-01-31", 1, "ULTIMO_DIA_DO_MES").date, "2026-02-28");
  assert.equal(I.addMonthsStrict("2028-01-31", 1, "ULTIMO_DIA_DO_MES").date, "2028-02-29");
  assert.equal(I.addMonthsStrict("2026-01-31", 1, "PRIMEIRO_DIA_DO_MES_SEGUINTE").date, "2026-03-01");
  assert.equal(I.addMonthsStrict("2026-03-31", 1, "ULTIMO_DIA_DO_MES").date, "2026-04-30");
  assert.equal(I.addMonthsStrict("2026-12-15", 2).date, "2027-02-15"); assert.equal(I.addMonthsStrict("2026-05-31", 7).date, "2026-12-31"); assert.equal(I.addMonthsStrict("2026-05-31", 6).date, null);
  const amb = I.requiredPolicyTerm({ contractDate: "2026-03-01", postDeliveryMonths: 1, deliveryDate: "2026-01-31" });
  assert.deepEqual([amb.end, amb.endBasis], [null, "CONVENCAO_DE_MESES_AMBIGUA"]);
  assert.equal(I.requiredPolicyTerm({ contractDate: "2026-03-01", postDeliveryMonths: 1, deliveryDate: "2026-01-31", explicitEnd: "2026-03-05" }).end, "2026-03-05");
  assert.equal(ev({ requiredTerm: amb, presentationDue: "2027-02-01", policy: pol({ periods: [{ start: "2026-03-01", end: "2026-12-31" }] }) }).level, "INDETERMINADA");
});

// ---------- procedimentos
const EXIG = { basis: "EXIGIDO" };
const al = (o = {}) => D.evaluateProcedureAlert({ today: "2026-12-17", applicability: EXIG, operationalDeadline: "2026-12-16", contractualDeadline: null, status: "EM_ANDAMENTO", hasEvidence: false, ...o });
check("#6 AVCB 15 dias antes de 31/12/2026 => 16/12/2026", () => { const r = D.computeOperationalDeadline("2026-12-31", 15); assert.deepEqual([r.status, r.deadline], ["CALCULADA", "2026-12-16"]); });
check("#7 contagem inclui sábados, domingos e feriados", () => { assert.equal(D.computeOperationalDeadline("2027-01-04", 14).deadline, "2026-12-21"); assert.equal(D.computeOperationalDeadline("2026-12-27", 2).deadline, "2026-12-25"); });
check("#8 antecedência 0 = a própria data de entrega", () => assert.equal(D.computeOperationalDeadline("2026-12-31", 0).deadline, "2026-12-31"));
check("#9 antecedência não configurada NÃO é zero; inválidos rejeitados", () => {
  for (const v of [null, undefined, "", "  "]) assert.equal(D.computeOperationalDeadline("2026-12-31", v).status, "NAO_CONFIGURADA");
  for (const v of [-1, 1.5, "abc", "1,5", NaN, 4000, {}]) assert.equal(D.computeOperationalDeadline("2026-12-31", v).status, "INVALIDA", String(v));
  assert.equal(D.computeOperationalDeadline("2026-12-31", "15").deadline, "2026-12-16"); assert.equal(D.computeOperationalDeadline(null, 15).status, "SEM_DATA_REFERENCIA");
});
check("#10 recálculo ao alterar a data de entrega (incl. bissexto)", () => { assert.equal(D.computeOperationalDeadline("2027-02-10", 15).deadline, "2027-01-26"); assert.equal(D.computeOperationalDeadline("2028-03-01", 1).deadline, "2028-02-29"); });
check("#11 histórico exige autor e motivo e só existe se algo mudou", () => {
  const c = { at: "2026-12-13T10:00:00Z", author: "u1", reason: "Aditivo 2", contractRef: "Cl. 12.3", field: "ANTECEDENCIA", previous: "15", next: "20", previousDeadline: "2026-12-16", nextDeadline: "2026-12-11" };
  assert.equal(D.recordDeadlineChange(c).nextDeadline, "2026-12-11"); assert.equal(D.recordDeadlineChange({ ...c, next: "15", nextDeadline: "2026-12-16" }), null); assert.throws(() => D.recordDeadlineChange({ ...c, reason: " " }));
});
check("#12/#13 contratual preservada; planejada posterior não posterga; planejada sem contratual avisa", () => {
  const r = D.resolveReferenceDate({ contractual: "2026-12-31", planned: "2027-02-15", basis: "PLANEJADA" });
  assert.deepEqual([r.date, r.basis], ["2026-12-31", "CONTRATUAL"]); assert.match(r.warning, /não posterga/);
  assert.equal(D.resolveReferenceDate({ contractual: "2026-12-31", planned: "2026-12-10", basis: "PLANEJADA" }).date, "2026-12-10");
  assert.match(D.resolveReferenceDate({ contractual: null, planned: "2026-12-10", basis: "PLANEJADA" }).warning, /NÃO é a data do contrato/);
});
check("AUD-01 contratual vencida SEM evidência => OBRIGACAO_VENCIDA_SEM_COMPROVACAO (crítica), NÃO violação comprovada", () => { const a = al({ contractualDeadline: "2026-12-15" }); assert.deepEqual([a.level, a.severity], ["OBRIGACAO_VENCIDA_SEM_COMPROVACAO", "CRITICO"]); assert.match(a.reason, /NÃO comprovada/); assert.notEqual(a.level, "VIOLACAO_CONTRATUAL_COMPROVADA"); });
check("AUD-01 violação comprovada exige evidência suficiente; operacional vencida => CRITICO_PREVENTIVO", () => {
  assert.equal(al({ contractualDeadline: "2026-12-15", violationEvidence: true }).level, "VIOLACAO_CONTRATUAL_COMPROVADA");
  assert.equal(al({ violationEvidence: false }).level, "CRITICO_PREVENTIVO"); assert.match(al().reason, /NÃO é violação/);
});
check("#15 concluído COM evidência => NENHUM; SEM evidência não encerra", () => { assert.equal(al({ status: "CONCLUIDO", hasEvidence: true }).level, "NENHUM"); assert.equal(al({ status: "CONCLUIDO", hasEvidence: false }).level, "CRITICO_PREVENTIVO"); });
check("atenção 7 dias antes; sem nenhuma data => INDETERMINADO", () => { assert.equal(al({ today: "2026-12-10" }).level, "ATENCAO"); assert.equal(al({ operationalDeadline: null }).level, "INDETERMINADO"); });
check("AUD-09 NÃO APLICÁVEL manual sem fundamento/autorização/validação é IGNORADO (continua alertando)", () => {
  const na = (m) => al({ applicability: { basis: "EXIGIDO", manualNotApplicable: m } });
  assert.equal(na({ justification: "", contractRef: null, authorizedBy: null, validatedAt: null }).level, "CRITICO_PREVENTIVO");
  assert.equal(na({ justification: "x", contractRef: "Cl.1", authorizedBy: null, validatedAt: "2026-12-01" }).level, "CRITICO_PREVENTIVO");
  assert.equal(na({ justification: "x", contractRef: "Cl.1", authorizedBy: "dir", validatedAt: null }).level, "CRITICO_PREVENTIVO");
  assert.equal(na({ justification: "Cliente executa", contractRef: "Cl.1", authorizedBy: "dir", validatedAt: "2026-12-01" }).level, "NENHUM");
});
check("AUD-09/#5 não exigido (verificado) não alerta; EXTRAÇÃO INCOMPLETA ≠ não exigido (INDETERMINADO)", () => { assert.equal(al({ applicability: { basis: "NAO_EXIGIDO" } }).level, "NENHUM"); const r = al({ applicability: { basis: "EXTRACAO_INCOMPLETA" } }); assert.equal(r.level, "INDETERMINADO"); assert.notEqual(r.level, "NENHUM"); });
const walk = (d, out = []) => { for (const f of readdirSync(d)) { if (f === "node_modules" || f === ".next") continue; const p = path.join(d, f); statSync(p).isDirectory() ? walk(p, out) : /\.(ts|tsx)$/.test(f) && out.push(p); } return out; };
check("#16 antecedência/seguros independem de SLA", () => { for (const f of ["delivery/delivery-offset.ts", "insurance/insurance-obligation-rules.ts"]) assert.doesNotMatch(readFileSync(new URL(`../apps/web/lib/${f}`, import.meta.url), "utf8").replace(/\/\/.*$/gm, ""), /sla|business|úteis|uteis/i, f); });
check("#20 'DOCUMENTAÇÃO DE ENTREGA FINAL' não existe no código", () => { const bad = walk(new URL("../apps/web", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")).filter((f) => /documenta[çc][ãa]o de entrega final/i.test(readFileSync(f, "utf8"))); assert.deepEqual(bad, []); });

// ---------- Excel
const idx = [{ index: 0, name: "Baseline", hidden: false, rowCount: 50 }, { index: 1, name: "Curva S", hidden: false, rowCount: 30 }, { index: 2, name: "Notas", hidden: false, rowCount: 5 }, { index: 3, name: "Auxiliar", hidden: true, rowCount: 9 }];
const sh = (name, status, extra = {}) => ({ category: "X", status, originalSheetName: name, metrics: null, riskClassification: null, ...extra });
const full = (extra = {}) => idx.map((e) => sh(e.name, "EXTRACTED", { metrics: {}, ...extra }));
check("AUD-06 só a 1ª aba lida ⇒ NÃO integral; demais INDEXADAS (inclui oculta)", () => { const c = S.buildSheetCoverage(idx, [sh("Baseline", "EXTRACTED", { metrics: {} })]); assert.equal(c.integral, false); assert.equal(c.counts.PROCESSADA, 1); assert.equal(c.counts.INDEXADA, 3); assert.equal(c.rows[3].hidden, true); });
check("AUD-06 todas identificadas/EXTRAIDAS sem análise NÃO é integral; PROCESSADAS é; revisão/falha/mapeada impedem", () => {
  assert.equal(S.buildSheetCoverage(idx, idx.map((e) => sh(e.name, "EXTRACTED"))).integral, false);
  assert.equal(S.buildSheetCoverage(idx, idx.map((e) => sh(e.name, "EXTRACTED"))).counts.EXTRAIDA, 4);
  assert.equal(S.buildSheetCoverage(idx, full()).integral, true);
  const a = full(); a[3] = sh("Auxiliar", "PENDING_HUMAN_REVIEW"); assert.equal(S.buildSheetCoverage(idx, a).integral, false);
  a[3] = sh("Auxiliar", "FAILED"); assert.equal(S.buildSheetCoverage(idx, a).counts.FALHA, 1); a[3] = sh("Auxiliar", "HUMAN_MAPPED"); assert.equal(S.buildSheetCoverage(idx, a).counts.PARCIALMENTE_PROCESSADA, 1);
  assert.equal(S.buildSheetCoverage([], []).integral, false);
});
check("AUD-06 NÃO APLICÁVEL exige justificativa; ANALISADA_CONTRATUALMENTE por confronto; limitações propagadas", () => {
  const base = full().slice(0, 3);
  assert.equal(S.buildSheetCoverage(idx, base, { notApplicable: new Map([["Auxiliar", "  "]]) }).integral, false);
  const c = S.buildSheetCoverage(idx, base, { notApplicable: new Map([["Auxiliar", "Aba de cálculo interno sem dado contratual"]]), contractAnalyzed: new Set(["Baseline"]), workbookLimitations: ["macros detectadas e NUNCA executadas"] });
  assert.equal(c.integral, true); assert.equal(c.rows[0].disposition, "ANALISADA_CONTRATUALMENTE"); assert.equal(c.rows[3].disposition, "NAO_APLICAVEL_JUSTIFICADA"); assert.match(c.rows[0].limitations[0], /NUNCA executadas/);
});
check("AUD-06 integrado ao pipeline real (process-workbook grava summary.sheetCoverage)", () => { const t = readFileSync(new URL("../apps/web/lib/schedule/weekly-report/process-workbook.ts", import.meta.url), "utf8"); assert.match(t, /buildSheetCoverage\(sheetIndex, sheets/); assert.match(t, /sheetCoverage:/); });
console.log(`\nR15/R16 core rules: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
