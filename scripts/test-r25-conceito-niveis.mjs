// R25 — criticidade real de SEGUROS e PROCEDIMENTOS DE ENTREGA no CONCEITO BASE (puro; sem rede/banco).
import { register } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
register("./ts-module-resolver.mjs", import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const L = await import("../apps/web/lib/pilares/insurance-delivery-levels.ts");
let ok = 0, fail = 0;
const check = async (n, f) => { try { await f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", String(e.message).split("\n")[0].slice(0, 300)); fail++; } };
const item = (o = {}) => ({ id: "i", title: "AVCB", phase: "ENTREGA", checklistKey: null, deadline: "2026-12-30", internalDeadline: null, responsibleUserId: null, dependencyKind: null, dependencyName: null, status: "PENDENTE", risk: null, evidence: null, justification: null, blocksDelivery: false, applicabilityConfirmed: true, cnoNumber: null, leadDays: 15, ...o });
const TODAY = "2026-12-13";

await check("sem procedimento confirmado => INDETERMINADO (14 a confirmar não viram NORMAL)", () => {
  const r = L.assessDeliveryPillar(Array.from({ length: 14 }, () => item({ applicabilityConfirmed: false })), TODAY);
  assert.equal(r.level, "INDETERMINADO"); assert.equal(r.toConfirm, 14); assert.equal(r.confirmed, 0);
  assert.equal(L.assessDeliveryPillar([], TODAY).level, "INDETERMINADO");
});
await check("confirmado, dentro do prazo, antecedência configurada => NORMAL", () => assert.equal(L.assessDeliveryPillar([item()], TODAY).level, "NORMAL"));
await check("data-limite operacional vencida sem comprovação => CRITICO (preventivo, não violação)", () => assert.equal(L.assessDeliveryPillar([item({ deadline: "2026-12-01" })], TODAY).level, "CRITICO"));
await check("data-limite em até 7 dias => ATENCAO", () => assert.equal(L.assessDeliveryPillar([item({ deadline: "2026-12-18" })], TODAY).level, "ATENCAO"));
await check("concluído COM evidência => NORMAL; concluído SEM evidência vencido => ainda CRITICO", () => {
  assert.equal(L.assessDeliveryPillar([item({ status: "CONCLUIDO", evidence: "doc", deadline: "2026-12-01" })], TODAY).level, "NORMAL");
  assert.equal(L.assessDeliveryPillar([item({ status: "CONCLUIDO", evidence: null, deadline: "2026-12-01" })], TODAY).level, "CRITICO");
});
await check("antecedência não configurada (vazio ≠ zero) => INDETERMINADO; zero é válido e avaliado", () => {
  const a = L.assessDeliveryPillar([item({ leadDays: null })], TODAY); assert.equal(a.level, "INDETERMINADO"); assert.equal(a.withoutLeadDays, 1);
  assert.equal(L.assessDeliveryPillar([item({ leadDays: 0, deadline: "2026-12-30" })], TODAY).level, "NORMAL");
});
await check("item NORMAL não esconde item crítico; item não confirmado fica fora do cálculo; não aplicável ignorado", () => {
  const r = L.assessDeliveryPillar([item(), item({ deadline: "2026-12-01" }), item({ applicabilityConfirmed: false, deadline: "2026-01-01" }), item({ status: "NAO_APPLICABLE".replace("APPLICABLE", "APLICAVEL") })], TODAY);
  assert.equal(r.level, "CRITICO"); assert.equal(r.confirmed, 2); assert.equal(r.toConfirm, 1);
});
await check("worstLevel: elevado > INDETERMINADO > NORMAL; vazio => INDETERMINADO", () => {
  assert.equal(L.worstLevel(["NORMAL", "INDETERMINADO"]), "INDETERMINADO"); assert.equal(L.worstLevel(["NORMAL", "ATENCAO", "INDETERMINADO"]), "ATENCAO");
  assert.equal(L.worstLevel(["ALTO_RISCO", "CRITICO"]), "CRITICO"); assert.equal(L.worstLevel([]), "INDETERMINADO"); assert.equal(L.worstLevel(["NORMAL"]), "NORMAL");
});
await check("mapeamento visual: INDETERMINADO => DADOS_INSUFICIENTES (cinza), nunca verde; legado ausente => INDETERMINADO", () => {
  assert.equal(L.levelToConceito("INDETERMINADO"), "DADOS_INSUFICIENTES"); assert.equal(L.levelToConceito("NORMAL"), "NORMAL"); assert.equal(L.levelToConceito("CRITICO"), "CRITICO");
  assert.equal(L.legacySeverityToLevel(undefined), "INDETERMINADO"); assert.equal(L.legacySeverityToLevel("SEM_DADOS"), "INDETERMINADO"); assert.equal(L.legacySeverityToLevel("HIGH"), "ALTO_RISCO");
});
await check("página Conceito Base usa os níveis reais de SEGUROS e PROCEDIMENTOS (não mais null fixo)", () => {
  const t = readFileSync(path.join(root, "apps/web/app/[projectId]/pilares/page.tsx"), "utf8");
  assert.match(t, /getConceitoLevels\(/); assert.match(t, /levelToConceito\(levels\.entrega\.level\)/); assert.match(t, /levelToConceito\(levels\.seguros\.level\)/);
});
console.log(`\nR25 conceito níveis: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
