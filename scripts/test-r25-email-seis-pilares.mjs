// R25 / A26 — classificador de e-mails com os SEIS pilares: SEGUROS e PROCEDIMENTOS_ENTREGA emitem sinais (indício, nunca prova), regras antigas
// continuam funcionando, e a migration aditiva amplia só o conjunto permitido (PGlite local). Sem rede/IA/produção.
import { register } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createLocalDb, migrationsDir } from "./lib/pglite-supabase-stub.mjs";

register("./ts-module-resolver.mjs", import.meta.url);
const { classifyEmail } = await import("../apps/web/lib/email-classification/classify.ts");
const P = await import("../apps/web/lib/email-classification/pillars.ts");
const R = await import("../apps/web/lib/email-classification/rules.ts");
const T = await import("../apps/web/lib/email-classification/types.ts");
const C = await import("../apps/web/lib/risk-alerts/collect-email-risk-cases.ts");
let ok = 0, fail = 0;
const check = async (n, f) => { try { await f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", String(e.message).split("\n")[0].slice(0, 300)); fail++; } };

const ctx = {
  facts: { projectId: "P1", contractRefs: ["CT-1"] }, internalDomains: ["axion.com.br"],
  partyByEmail: { "cli@cliente.com": { matches: [{ organization_id: "o1", org_kind: "CLIENTE", link_status: "ACTIVE", role_in_project: "CLIENTE", delegation_scope: [], valid_now: true }], ambiguous: false, domain_shared: false, known: true } },
};
const run = (subject, bodyText) => classifyEmail({ id: "e1", candidateProjectId: "P1", subject, bodyText, from: "cli@cliente.com" }, ctx);

await check("SEGUROS: apólice vencida/endosso pendente gera sinal SEGUROS (indício)", () => {
  const r = run("Apólice CT-1", "A apólice do seguro garantia está vencida e o endosso ainda está pendente.");
  const s = r.signals.find((x) => x.pillar === "SEGUROS"); assert.ok(s, "sem sinal SEGUROS"); assert.equal(s.kind ?? s.signal_kind, "SEGURO_PENDENCIA_APOLICE");
  assert.ok(r.pillars.includes("SEGUROS"));
});
await check("PROCEDIMENTOS_ENTREGA: AVCB/habite-se pendente gera sinal do pilar", () => {
  const r = run("Entrega CT-1", "O AVCB ainda está pendente e o habite-se está aguardando a vistoria.");
  const s = r.signals.find((x) => x.pillar === "PROCEDIMENTOS_ENTREGA"); assert.ok(s, "sem sinal ENTREGA"); assert.ok(r.pillars.includes("PROCEDIMENTOS_ENTREGA"));
});
await check("menção neutra a seguro/AVCB (sem pendência) NÃO gera sinal (sem falso alarme)", () => {
  const r = run("Informativo CT-1", "Segue a apólice do seguro anexa para conhecimento. O AVCB foi emitido conforme combinado.");
  assert.ok(!r.signals.some((x) => x.pillar === "SEGUROS" || x.pillar === "PROCEDIMENTOS_ENTREGA"), JSON.stringify(r.signals.map((x) => x.pillar)));
});
await check("os quatro pilares históricos continuam sendo detectados (atraso → PRAZO, reajuste → CUSTO)", () => {
  const r = run("CT-1", "Haverá atraso na entrega dos materiais e solicitamos reajuste de preço.");
  assert.ok(r.signals.some((x) => x.pillar === "PRAZO")); assert.ok(r.signals.some((x) => x.pillar === "CUSTO"));
});
await check("uma mesma mensagem contribui para vários pilares", () => {
  const r = run("CT-1", "Há atraso na entrega do material e a apólice do seguro está vencida.");
  assert.ok(r.pillars.includes("PRAZO") && r.pillars.includes("SEGUROS"));
});
await check("toda regra tem pilar oficial (ou JURIDICO como origem); versão de regras mudou para r25", () => {
  for (const rule of R.SIGNAL_RULES) assert.ok(rule.pillar === "JURIDICO" || P.PILLARS.includes(rule.pillar), rule.id);
  assert.equal(T.RULE_VERSION, "r25-1.0.0");
});
await check("coletor de alertas: SEGUROS responde pelo Jurídico; ENTREGA pela Engenharia; todos os pilares têm área", () => {
  assert.equal(C.EMAIL_PILLAR_AREA.SEGUROS, "JURIDICO"); assert.equal(C.EMAIL_PILLAR_AREA.PROCEDIMENTOS_ENTREGA, "ENGENHARIA");
  for (const p of P.PILLARS) assert.ok(C.EMAIL_PILLAR_AREA[p], p);
});
await check("migration aditiva: sinais com SEGUROS/ENTREGA passam; pilar inventado e JURIDICO continuam recusados (PGlite)", async () => {
  const db = await createLocalDb([], "create schema if not exists auth; create table public.email_risk_signals (id serial primary key, pillar text, functional_area text);");
  await db.exec("alter table public.email_risk_signals add constraint email_risk_signals_pillar_four_check check (pillar is null or pillar in ('PRAZO','CUSTO','SEGURANCA','QUALIDADE'));");
  await db.query("insert into public.email_risk_signals(pillar) values ('PRAZO')");
  await assert.rejects(db.query("insert into public.email_risk_signals(pillar) values ('SEGUROS')"), /check|violates/i);
  await db.exec(readFileSync(path.join(migrationsDir, "20261221110000_email_signal_six_pillars.sql"), "utf8"));
  for (const p of ["SEGUROS", "PROCEDIMENTOS_ENTREGA", "PRAZO"]) await db.query("insert into public.email_risk_signals(pillar) values ($1)", [p]);
  for (const p of ["JURIDICO", "INVENTADO"]) await assert.rejects(db.query("insert into public.email_risk_signals(pillar) values ($1)", [p]), /check|violates/i);
  assert.equal((await db.query("select count(*)::int c from public.email_risk_signals where pillar='PRAZO'")).rows[0].c, 2, "linhas históricas preservadas");
  await db.exec(readFileSync(path.join(migrationsDir, "20261221110000_email_signal_six_pillars.sql"), "utf8")); // idempotente
});
console.log(`\nR25 e-mail seis pilares: ${ok} OK, ${fail} falha(s).`);
process.exit(fail ? 1 : 0);
