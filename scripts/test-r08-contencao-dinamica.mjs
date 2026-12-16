// R08-C — Interruptor operacional dinâmico (janela com expiração, sem redeploy). Provedor FAKE, ledger em memória, sem rede/banco/e-mail real.
// Uso: node scripts/test-r08-contencao-dinamica.mjs
import { readFileSync, readdirSync } from "node:fs";
import { register } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

register("./ts-module-resolver.mjs", import.meta.url);
const G = await import("../apps/web/lib/email/alert-send-governor");
const C = await import("../apps/web/lib/email/alert-send-control");
const { GovernedEmailProvider, AlertSendBlockedError } = await import("../apps/web/lib/email/governed-email-provider");
const { FakeEmailProvider } = await import("../apps/web/lib/email/fake-email-provider");
const { createSupabaseGovernorLedger } = await import("../apps/web/lib/email/alert-send-governor-ledger");

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(path.join(here, "..", rel), "utf8");
let passed = 0;
let failed = 0;
async function check(id, fn) {
  try { await fn(); passed += 1; console.log(`OK   ${id}`); } catch (e) { failed += 1; console.log(`FAIL ${id}\n     ${e instanceof Error ? e.message : e}`); }
}
const assert = (c, m = "asserção falhou") => { if (!c) throw new Error(m); };
const eq = (a, b, m = "") => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m} esperado ${JSON.stringify(b)} obtido ${JSON.stringify(a)}`); };

const P1 = "00000000-0000-4000-8000-000000000001";
const P2 = "00000000-0000-4000-8000-000000000002";
const T0 = new Date("2026-12-14T13:00:00.000Z");
const MIN = 60_000;
let seq = 0;
const newId = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
const PILOT_ENV = { AXION_EMAIL_PROVIDER: "fake", ACC_OUTBOUND_MODE: "pilot", ACC_PILOT_RECIPIENT: "crm@axion.com.br" };
Object.assign(process.env, PILOT_ENV);

/** Ledger em memória: mesma semântica do adaptador (líquido = ADMITTED sem RELEASED) + linhas de controle com horário do "banco". */
function memoryLedger(clock) {
  const rows = [];
  const net = (list) => {
    const released = new Set(list.filter((r) => r.action === G.GOVERNOR_ACTIONS.RELEASED).map((r) => r.entityId));
    return new Set(list.filter((r) => r.action === G.GOVERNOR_ACTIONS.ADMITTED && !released.has(r.entityId)).map((r) => r.entityId));
  };
  const L = {
    rows, failControl: false, hangControl: false,
    async rankOfNetAdmission(s, id) { const ids = [...net(rows.filter((r) => r.t >= Date.parse(s)))]; const i = ids.indexOf(id); return i < 0 ? Number.MAX_SAFE_INTEGER : i + 1; },
    async countNetAdmissions(s) { return net(rows.filter((r) => r.t >= Date.parse(s))).size; },
    async hasNetAdmissionForKey(h, s) { return net(rows.filter((r) => r.t >= Date.parse(s) && r.entityId.startsWith(`${h}.`))).size > 0; },
    async readControlRows(projectId, sinceIso) {
      if (L.hangControl) return new Promise(() => {});
      if (L.failControl) throw new Error("db down");
      return rows.filter((r) => r.action === G.GOVERNOR_ACTIONS.CONTROL && r.projectId === projectId && r.t >= Date.parse(sinceIso)).map((r) => ({ entityId: r.entityId, occurredAt: new Date(r.t).toISOString(), detail: r.detail }));
    },
    onRecord: null,
    async record(e) { rows.push({ ...e, t: clock().getTime() }); if (L.onRecord) await L.onRecord(e); },
  };
  return L;
}
class CountingFake extends FakeEmailProvider {
  sent = [];
  async send(input) { const r = await super.send(input); this.sent.push(input); return r; }
}
const msg = (over = {}) => ({ to: "colab@axion.com.br", subject: "Alerta", text: "corpo", correlationId: "c-1", governance: { type: "RISK_PILOT_SINGLE", projectId: P1, dedupKey: `k-${++seq}` }, ...over });
function setup(env = {}, startAt = T0) {
  let now = startAt;
  const clock = () => now;
  const ledger = memoryLedger(clock);
  const inner = new CountingFake();
  const full = { ...PILOT_ENV, ACC_ALERT_DYNAMIC_CONTROL: "enforce", ACC_ALERT_ENABLED_SOURCES: "RISCO", ACC_ALERT_ENABLED_TYPES: "RISK_PILOT_SINGLE", ...env };
  const provider = new GovernedEmailProvider({ inner, env: () => full, ledger: () => ledger, now: () => now, newId });
  return { ledger, inner, provider, setNow: (d) => { now = d; }, clock, env: full };
}
const open = (s, over = {}) => s.ledger.record(C.buildOpenEntry({ projectId: P1, actor: "operador", reason: "janela piloto", now: s.clock(), durationMs: 15 * MIN, newId, ...over }));
const close = (s) => s.ledger.record(C.buildCloseEntry({ projectId: P1, actor: "operador", reason: "encerramento", now: s.clock(), newId }));
async function attempt(s, m = msg()) {
  try { await s.provider.send(m); return { sent: true }; } catch (e) { if (e instanceof AlertSendBlockedError) return { sent: false, reason: e.reason, detail: e.message }; throw e; }
}

await check("R08C-1 sem ACC_ALERT_DYNAMIC_CONTROL o comportamento anterior é preservado (nenhum registro exigido)", async () => {
  const s = setup({ ACC_ALERT_DYNAMIC_CONTROL: undefined });
  const r = await attempt(s);
  assert(r.sent === true && s.inner.sent.length === 1, JSON.stringify(r));
});
await check("R08C-2 modo enforce sem registro de janela: BLOQUEIA (falha fechada), nada sai", async () => {
  const s = setup();
  const r = await attempt(s);
  eq([r.sent, r.reason], [false, "DYNAMIC_CONTROL_BLOCKED"]);
  assert(r.detail.includes("NO_CONTROL_RECORD"));
  assert(s.inner.sent.length === 0);
});
await check("R08C-3 janela aberta (15 min) libera; o evento fica auditado no ledger com responsável, motivo e horário", async () => {
  const s = setup();
  await open(s);
  assert((await attempt(s)).sent === true && s.inner.sent.length === 1);
  const ctl = s.ledger.rows.find((r) => r.action === G.GOVERNOR_ACTIONS.CONTROL);
  assert(ctl.detail.actor === "operador" && ctl.detail.reason === "janela piloto" && ctl.detail.openedAt && ctl.detail.expiresAt);
});
await check("R08C-4 expiração: 14 min libera, 15 min bloqueia (desarme automático, sem ninguém fechar)", async () => {
  const s = setup();
  await open(s);
  s.setNow(new Date(T0.getTime() + 14 * MIN)); assert((await attempt(s)).sent === true);
  s.setNow(new Date(T0.getTime() + 15 * MIN)); const r = await attempt(s);
  eq([r.sent, r.reason], [false, "DYNAMIC_CONTROL_BLOCKED"]); assert(r.detail.includes("EXPIRED"));
});
await check("R08C-5 teto de 60 min: janela declarada de 24 h é limitada a 60 min pelo horário do banco", async () => {
  const s = setup();
  s.ledger.rows.push({ action: G.GOVERNOR_ACTIONS.CONTROL, projectId: P1, entityId: "forjado", t: T0.getTime(), detail: { state: "OPEN", policyVersion: 1, actor: "x", reason: "y", openedAt: T0.toISOString(), expiresAt: new Date(T0.getTime() + 24 * 3600e3).toISOString() } });
  s.setNow(new Date(T0.getTime() + 59 * MIN)); assert((await attempt(s)).sent === true);
  s.setNow(new Date(T0.getTime() + 61 * MIN)); assert((await attempt(s)).sent === false);
  let threw = false; try { C.buildOpenEntry({ projectId: P1, actor: "a", reason: "b", now: T0, durationMs: 61 * MIN, newId }); } catch { threw = true; }
  assert(threw, "abrir janela > 60 min deve ser recusado");
});
await check("R08C-6 fechar tem efeito imediato; reabrir libera de novo; o registro mais recente vence (idempotente)", async () => {
  const s = setup();
  await open(s); assert((await attempt(s)).sent === true);
  s.setNow(new Date(T0.getTime() + 1000)); await close(s); await close(s);
  const r = await attempt(s); eq([r.sent, r.reason], [false, "DYNAMIC_CONTROL_BLOCKED"]); assert(r.detail.includes("CLOSED"));
  s.setNow(new Date(T0.getTime() + 2000)); await open(s); assert((await attempt(s)).sent === true);
});
await check("R08C-7 replay: registro OPEN antigo reapresentado (ou com expiresAt forjado no futuro) não reabre nada", async () => {
  const s = setup({}, new Date(T0.getTime() + 3 * 3600e3));
  s.ledger.rows.push({ action: G.GOVERNOR_ACTIONS.CONTROL, projectId: P1, entityId: "antigo", t: T0.getTime(), detail: { state: "OPEN", policyVersion: 1, actor: "x", reason: "y", openedAt: T0.toISOString(), expiresAt: new Date(T0.getTime() + 99 * 3600e3).toISOString() } });
  assert((await attempt(s)).sent === false, "fora da janela de consulta");
  const direct = C.evaluateControl([{ entityId: "a", occurredAt: new Date(T0.getTime() - 2 * 3600e3).toISOString(), detail: { state: "OPEN", policyVersion: 1, openedAt: new Date(T0.getTime() - 2 * 3600e3).toISOString(), actor: "x", reason: "y", expiresAt: new Date(T0.getTime() + 99 * 3600e3).toISOString() } }], T0, { source: "RISCO", type: "RISK_PILOT_SINGLE" });
  eq(direct, { allow: false, code: "EXPIRED" });
  const future = C.evaluateControl([{ entityId: "a", occurredAt: new Date(T0.getTime() + 10 * MIN).toISOString(), detail: { state: "OPEN", policyVersion: 1, openedAt: new Date(T0.getTime() + 10 * MIN).toISOString(), actor: "x", reason: "y", expiresAt: new Date(T0.getTime() + 20 * MIN).toISOString() } }], T0, { source: "RISCO", type: "RISK_PILOT_SINGLE" });
  eq(future, { allow: false, code: "NOT_YET_VALID" });
});
await check("R08C-8 banco indisponível, ledger ausente ou sem leitura de controle: BLOQUEIA (DYNAMIC_CONTROL_UNAVAILABLE)", async () => {
  const s = setup(); await open(s); s.ledger.failControl = true;
  eq([(await attempt(s)).sent, (await attempt(s)).reason], [false, "DYNAMIC_CONTROL_UNAVAILABLE"]);
  const noRead = setup(); await open(noRead); delete noRead.ledger.readControlRows;
  eq((await attempt(noRead)).reason, "DYNAMIC_CONTROL_UNAVAILABLE");
  const inner = new CountingFake();
  const prov = new GovernedEmailProvider({ inner, env: () => ({ ...PILOT_ENV, ACC_ALERT_DYNAMIC_CONTROL: "enforce" }), ledger: () => null, now: () => T0, newId });
  let reason = null; try { await prov.send(msg()); } catch (e) { reason = e.reason; }
  assert(reason !== null && inner.sent.length === 0, `sem ledger: ${reason}`);
});
await check("R08C-9 timeout: leitura do controle que nunca responde bloqueia em ~5 s (não trava, não libera)", async () => {
  const s = setup(); await open(s); s.ledger.hangControl = true;
  const t = Date.now(); const r = await attempt(s); const dt = Date.now() - t;
  eq([r.sent, r.reason], [false, "DYNAMIC_CONTROL_UNAVAILABLE"]);
  assert(dt >= 4500 && dt < 9000, `duração ${dt} ms`);
});
await check("R08C-10 configuração inválida da variável bloqueia tudo (INVALID_CONFIG); valores aceitos: enforce | off | ausente", async () => {
  eq(G.parseGovernorConfig({ ACC_ALERT_DYNAMIC_CONTROL: "enforce" }).dynamicControl, true);
  eq(G.parseGovernorConfig({ ACC_ALERT_DYNAMIC_CONTROL: "off" }).dynamicControl, false);
  eq(G.parseGovernorConfig({}).dynamicControl, false);
  assert(G.parseGovernorConfig({ ACC_ALERT_DYNAMIC_CONTROL: "true" }).invalid.length === 1);
  const s = setup({ ACC_ALERT_DYNAMIC_CONTROL: "ligado" }); await open(s);
  eq((await attempt(s)).reason, "INVALID_CONFIG");
});
await check("R08C-11 o Kill Switch por variável continua soberano: janela aberta NÃO o supera", async () => {
  const s = setup({ ACC_ALERT_KILL_SWITCH: "true" }); await open(s);
  eq((await attempt(s)).reason, "KILL_SWITCH"); assert(s.inner.sent.length === 0);
});
await check("R08C-12 escopo da janela: fora da fonte/tipo autorizados é bloqueado; a janela não amplia a configuração", async () => {
  const s = setup({ ACC_ALERT_ENABLED_TYPES: "RISK_PILOT_SINGLE,RISK_ACTION_CONFIRMATION", ACC_ALERT_ENABLED_SOURCES: "RISCO" });
  await open(s, { types: ["RISK_PILOT_SINGLE"] });
  assert((await attempt(s)).sent === true);
  const r = await attempt(s, msg({ governance: { type: "RISK_ACTION_CONFIRMATION", projectId: P1, dedupKey: `k-${++seq}` } }));
  eq([r.sent, r.reason], [false, "DYNAMIC_CONTROL_BLOCKED"]); assert(r.detail.includes("OUT_OF_SCOPE"));
  const wide = setup({ ACC_ALERT_ENABLED_TYPES: "RISK_PILOT_SINGLE" }); await open(wide, { types: ["RISK_PILOT_SINGLE", "RISK_ACTION_CONFIRMATION"] });
  eq((await attempt(wide, msg({ governance: { type: "RISK_ACTION_CONFIRMATION", projectId: P1, dedupKey: `k-${++seq}` } }))).reason, "TYPE_NOT_ENABLED");
});
await check("R08C-13 isolamento entre projetos: janela do projeto 1 não libera o projeto 2", async () => {
  const s = setup(); await open(s);
  const r = await attempt(s, msg({ governance: { type: "RISK_PILOT_SINGLE", projectId: P2, dedupKey: `k-${++seq}` } }));
  eq([r.sent, r.reason], [false, "DYNAMIC_CONTROL_BLOCKED"]);
});
await check("R08C-14 concorrência: janela fechada com 12 envios simultâneos => nenhum sai; aberta + limite 1/h => exatamente 1", async () => {
  const closed = setup(); await open(closed); closed.setNow(new Date(T0.getTime() + 1000)); await close(closed);
  const res = await Promise.all(Array.from({ length: 12 }, () => attempt(closed)));
  assert(res.every((r) => r.sent === false) && closed.inner.sent.length === 0);
  const limited = setup({ ACC_ALERT_MAX_PER_HOUR: "1", ACC_ALERT_MAX_PER_DAY: "1", ACC_ALERT_ENABLED_PROJECTS: P1 }); await open(limited);
  const res2 = await Promise.all(Array.from({ length: 12 }, () => attempt(limited)));
  eq(res2.filter((r) => r.sent).length, 1, "enviados"); eq(limited.inner.sent.length, 1);
});
await check("R08C-15 duplicidade/replay do mesmo evento: segunda tentativa com a mesma chave é suprimida (DUPLICATE) mesmo com janela aberta", async () => {
  const s = setup({ ACC_ALERT_MAX_PER_HOUR: "5", ACC_ALERT_MAX_PER_DAY: "5", ACC_ALERT_ENABLED_PROJECTS: P1 }); await open(s);
  const m = msg({ governance: { type: "RISK_PILOT_SINGLE", projectId: P1, dedupKey: "evento-unico" } });
  assert((await attempt(s, m)).sent === true);
  eq((await attempt(s, m)).reason, "DUPLICATE"); eq(s.inner.sent.length, 1);
});
await check("R08C-16 requisição já admitida antes do fechamento conclui (limite técnico documentado); as seguintes são barradas", async () => {
  const s = setup(); await open(s);
  assert((await attempt(s)).sent === true);
  s.setNow(new Date(T0.getTime() + 500)); await close(s);
  assert((await attempt(s)).sent === false); eq(s.inner.sent.length, 1);
});
await check("R08C-17 reinício do processo: estado vive só no ledger (nova instância do governador enxerga o mesmo estado)", async () => {
  const s = setup(); await open(s);
  const reborn = new GovernedEmailProvider({ inner: s.inner, env: () => s.env, ledger: () => s.ledger, now: () => T0, newId });
  await reborn.send(msg()); eq(s.inner.sent.length, 1);
  s.setNow(new Date(T0.getTime() + 20 * MIN));
  const reborn2 = new GovernedEmailProvider({ inner: s.inner, env: () => s.env, ledger: () => s.ledger, now: () => new Date(T0.getTime() + 20 * MIN), newId });
  let blocked = false; try { await reborn2.send(msg()); } catch (e) { blocked = e instanceof AlertSendBlockedError; }
  assert(blocked);
});
await check("R08C-18 bloqueio é auditado (ALERT_GOVERNOR_SUPPRESSED com o motivo) e o portão de capacidade (peek) também respeita a janela", async () => {
  const s = setup();
  await attempt(s);
  const sup = s.ledger.rows.find((r) => r.action === G.GOVERNOR_ACTIONS.SUPPRESSED);
  assert(sup && sup.detail.reason === "DYNAMIC_CONTROL_BLOCKED", JSON.stringify(sup));
  const cap = await G.peekAlertCapacity({ config: G.parseGovernorConfig(s.env), ctx: msg().governance, ledger: s.ledger, now: T0, newId });
  eq([cap.allowed, cap.reason], [false, "DYNAMIC_CONTROL_BLOCKED"]);
  await open(s);
  eq((await G.peekAlertCapacity({ config: G.parseGovernorConfig(s.env), ctx: msg().governance, ledger: s.ledger, now: T0, newId })).allowed, true);
});
await check("R08C-19 abrir/fechar exige responsável e motivo; abrir a janela, por si só, não envia nada", async () => {
  for (const bad of [{ actor: "", reason: "r" }, { actor: "a", reason: " " }]) {
    let threw = false; try { C.buildOpenEntry({ projectId: P1, now: T0, durationMs: MIN, newId, ...bad }); } catch { threw = true; }
    assert(threw);
  }
  const s = setup(); await open(s); eq(s.inner.sent.length, 0);
  const malformed = C.evaluateControl([{ entityId: "a", occurredAt: T0.toISOString(), detail: "{nao-e-json" }], T0, { source: "RISCO", type: "RISK_PILOT_SINGLE" });
  eq(malformed, { allow: false, code: "MALFORMED" });
  eq(C.evaluateControl([{ entityId: "a", occurredAt: T0.toISOString(), detail: { state: "OPEN", policyVersion: 1, expiresAt: new Date(T0.getTime() + MIN).toISOString() } }], T0, { source: "RISCO", type: "RISK_PILOT_SINGLE" }).code, "MALFORMED");
});
await check("R08C-20 adaptador Supabase: lê e grava o controle em audit_log_entries (entity_type ALERT_CONTROL), sem migration", async () => {
  const table = [];
  const client = { from(t) {
    const f = [];
    const b = { select() { return b; }, eq(c, v) { f.push((r) => r[c] === v); return b; }, in() { return b; }, order() { return b; }, gte(c, v) { f.push((r) => new Date(r[c]) >= new Date(v)); return b; }, like() { return b; }, limit() { return Promise.resolve({ data: table.filter((r) => f.every((x) => x(r))), error: null }); },
      insert(row) { table.push({ ...row, occurred_at: T0.toISOString() }); return Promise.resolve({ error: null }); } };
    return b; } };
  const ledger = createSupabaseGovernorLedger(client);
  await ledger.record(C.buildOpenEntry({ projectId: P1, actor: "op", reason: "teste", now: T0, durationMs: 10 * MIN, newId }));
  assert(table[0].entity_type === "ALERT_CONTROL" && table[0].action === "ALERT_CONTROL" && table[0].project_id === P1);
  const rows = await ledger.readControlRows(P1, new Date(T0.getTime() - 3600e3).toISOString());
  eq(rows.length, 1); assert(C.evaluateControl(rows, T0, { source: "RISCO", type: "RISK_PILOT_SINGLE" }).allow === true);
  eq((await ledger.readControlRows(P2, new Date(T0.getTime() - 3600e3).toISOString())).length, 0);
});
await check("R08C-21 integração: motivos novos provam 'não saiu' (linha fica PENDING/adiada, não vira falha) e todos os envios usam o provedor governado", async () => {
  const od = read("apps/web/lib/email/outbound-delivery.ts");
  assert(od.includes('"DYNAMIC_CONTROL_BLOCKED", "DYNAMIC_CONTROL_UNAVAILABLE"'));
  const gov = read("apps/web/lib/email/alert-send-governor.ts");
  assert(gov.includes("const gate = await dynamicControlGate(input, base.source, base.type);"));
  assert(gov.indexOf("evaluateStaticPolicy(config, ctx);") < gov.indexOf("dynamicControlGate(input, base.source"), "Kill Switch/config são avaliados antes do portão dinâmico");
});

// ------------------------------------------------------------------ R09: endurecimento
const SC = { source: "RISCO", type: "RISK_PILOT_SINGLE" };
const okDetail = (over = {}) => ({ state: "OPEN", policyVersion: 1, actor: "op", reason: "janela", openedAt: T0.toISOString(), expiresAt: new Date(T0.getTime() + 10 * MIN).toISOString(), ...over });
await check("R09C-1 OPEN e CLOSED no MESMO instante do banco (em qualquer ordem de id): ambíguo => prevalece o bloqueio", () => {
  for (const [idOpen, idClosed] of [["a", "b"], ["b", "a"]]) {
    const r = C.evaluateControl([{ entityId: idOpen, occurredAt: T0.toISOString(), detail: okDetail() }, { entityId: idClosed, occurredAt: T0.toISOString(), detail: { state: "CLOSED", policyVersion: 1, actor: "op", reason: "x" } }], T0, SC);
    eq(r, { allow: false, code: "AMBIGUOUS" });
  }
  // empate com registro ilegível também bloqueia; empate de dois OPEN iguais não é ambíguo
  eq(C.evaluateControl([{ entityId: "a", occurredAt: T0.toISOString(), detail: okDetail() }, { entityId: "b", occurredAt: T0.toISOString(), detail: "lixo" }], T0, SC), { allow: false, code: "AMBIGUOUS" });
  assert(C.evaluateControl([{ entityId: "a", occurredAt: T0.toISOString(), detail: okDetail() }, { entityId: "b", occurredAt: T0.toISOString(), detail: okDetail() }], T0, SC).allow === true);
});
await check("R09C-2 versão de política desconhecida (ausente ou mais nova) é ilegível: bloqueia (coexistência segura entre deployments)", () => {
  for (const v of [undefined, 0, 2, 99]) eq(C.evaluateControl([{ entityId: "a", occurredAt: T0.toISOString(), detail: okDetail({ policyVersion: v }) }], T0, SC), { allow: false, code: "UNSUPPORTED_VERSION" });
});
await check("R09C-3 autorização antiga reapresentada (openedAt incompatível com o horário do banco) não vale", () => {
  const reused = okDetail({ openedAt: new Date(T0.getTime() - 40 * MIN).toISOString(), expiresAt: new Date(T0.getTime() + 10 * MIN).toISOString() });
  eq(C.evaluateControl([{ entityId: "a", occurredAt: T0.toISOString(), detail: reused }], T0, SC), { allow: false, code: "STALE_AUTHORIZATION" });
  eq(C.evaluateControl([{ entityId: "a", occurredAt: T0.toISOString(), detail: okDetail({ openedAt: "não-é-data" }) }], T0, SC).code, "MALFORMED");
});
await check("R09C-4 revalidação imediatamente antes do envio: janela fechada entre a admissão e a chamada ao provedor => NADA sai e a admissão é devolvida", async () => {
  const s = setup({ ACC_ALERT_MAX_PER_HOUR: "20", ACC_ALERT_MAX_PER_DAY: "50" });
  await open(s);
  let closed = false;
  s.ledger.onRecord = async (e) => { if (e.action === G.GOVERNOR_ACTIONS.ADMITTED && !closed) { closed = true; s.setNow(new Date(T0.getTime() + 1000)); await close(s); } };
  const r = await attempt(s);
  eq([r.sent, r.reason], [false, "DYNAMIC_CONTROL_BLOCKED"]); assert(r.detail.includes("CLOSED"));
  assert(s.inner.sent.length === 0, "nada pode sair");
  const adm = s.ledger.rows.filter((x) => x.action === G.GOVERNOR_ACTIONS.ADMITTED).length;
  const rel = s.ledger.rows.filter((x) => x.action === G.GOVERNOR_ACTIONS.RELEASED).length;
  assert(adm === 1 && rel === 1, `admissão devolvida (adm=${adm}, rel=${rel})`);
});
await check("R09C-5 banco indisponível exatamente na revalidação: bloqueia (falha segura) e nada sai", async () => {
  const s = setup({ ACC_ALERT_MAX_PER_HOUR: "20", ACC_ALERT_MAX_PER_DAY: "50" });
  await open(s);
  let tripped = false;
  s.ledger.onRecord = async (e) => { if (e.action === G.GOVERNOR_ACTIONS.ADMITTED && !tripped) { tripped = true; s.ledger.failControl = true; } };
  const r = await attempt(s);
  eq([r.sent, r.reason], [false, "DYNAMIC_CONTROL_UNAVAILABLE"]);
  assert(s.inner.sent.length === 0);
});
await check("R09C-6 expiração DURANTE a admissão: relógio avançado entre admitir e enviar => bloqueia na revalidação", async () => {
  const s = setup({ ACC_ALERT_MAX_PER_HOUR: "20", ACC_ALERT_MAX_PER_DAY: "50" });
  await open(s);
  let jumped = false;
  s.ledger.onRecord = async (e) => { if (e.action === G.GOVERNOR_ACTIONS.ADMITTED && !jumped) { jumped = true; s.setNow(new Date(T0.getTime() + 16 * MIN)); } };
  const r = await attempt(s);
  eq([r.sent, r.reason], [false, "DYNAMIC_CONTROL_BLOCKED"]); assert(r.detail.includes("EXPIRED")); assert(s.inner.sent.length === 0);
});
await check("R09C-7 concorrência autorização × envio: 8 envios simultâneos, janela fechada pelo operador durante a corrida => nenhum envio sai DEPOIS do fechamento ser visível", async () => {
  const s = setup({ ACC_ALERT_MAX_PER_HOUR: "20", ACC_ALERT_MAX_PER_DAY: "50" });
  await open(s);
  let n = 0;
  s.ledger.onRecord = async (e) => { if (e.action === G.GOVERNOR_ACTIONS.ADMITTED && ++n === 3) await close(s); };
  const res = await Promise.all(Array.from({ length: 8 }, () => attempt(s, msg())));
  const sent = res.filter((r) => r.sent).length;
  assert(sent <= 8 && s.inner.sent.length === sent, "contagem coerente");
  // depois do fechamento, uma nova tentativa NUNCA passa
  assert((await attempt(s)).sent === false);
  // toda admissão cujo envio foi barrado foi devolvida (saldo líquido = enviados)
  const adm = s.ledger.rows.filter((x) => x.action === G.GOVERNOR_ACTIONS.ADMITTED).length;
  const rel = s.ledger.rows.filter((x) => x.action === G.GOVERNOR_ACTIONS.RELEASED).length;
  assert(adm - rel === sent, `saldo líquido ${adm - rel} != enviados ${sent}`);
});
await check("R09C-8 permissões de escrita: RLS ligado, SEM política de INSERT/UPDATE/DELETE/ALL em audit_log_entries e trigger append-only (só a service role grava)", () => {
  const dir = path.join(here, "..", "supabase", "migrations");
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql"));
  let all = "";
  for (const f of files) all += `\n-- ${f}\n` + readFileSync(path.join(dir, f), "utf8");
  assert(/alter table public\.audit_log_entries enable row level security/i.test(all), "RLS");
  assert(/audit_log_entries_prevent_update_delete/i.test(all), "trigger append-only");
  const pols = all.match(/create policy[^;]*on\s+(public\.)?audit_log_entries[^;]*;/gi) ?? [];
  assert(pols.length >= 1, "política de leitura existe");
  for (const p of pols) assert(!/for\s+(insert|update|delete|all)\b/i.test(p), `política de escrita inesperada: ${p.slice(0, 80)}`);
  assert(!/grant\s+(insert|update|delete|all)[^;]*on\s+(table\s+)?public\.audit_log_entries\s+to\s+(authenticated|anon)/i.test(all), "grant de escrita a authenticated/anon");
});

console.log("");
console.log(`R08 contenção dinâmica: ${passed} OK, ${failed} FAIL`);
if (failed > 0) process.exit(1);
