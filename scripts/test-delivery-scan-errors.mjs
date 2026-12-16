// R18 AUD-R17-06/07 — varredura de alertas de providências: erros de consulta não são engolidos; degradação registrada; idempotência;
// providências sem confirmação contratual NÃO geram alerta e NÃO são canceladas. Cliente Supabase FALSO (sem rede/banco).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { register } from "node:module";
import { fileURLToPath } from "node:url";
if (!process.execArgv.includes("--conditions=react-server") && !process.env.ACC_SCAN_TEST_CHILD) { // "server-only" só resolve na condição react-server do Next
  const r = spawnSync(process.execPath, ["--conditions=react-server", "--no-warnings", "--import", "./scripts/lib/block-live-ai.mjs", fileURLToPath(import.meta.url)], { stdio: "inherit", env: { ...process.env, ACC_SCAN_TEST_CHILD: "1" } });
  process.exit(r.status ?? 1);
}
register("./ts-module-resolver.mjs", import.meta.url);
const { scanDeliveryAlerts } = await import("../apps/web/lib/delivery/delivery-alert-scan.ts");
let ok = 0, bad = 0;
const check = async (n, f) => { try { await f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "\n    ", e.message); bad++; } };
const P = "p1";
const baseItem = (o) => ({ project_id: P, id: "i", title: "AVCB", phase: "ENTREGA", checklist_key: "AVCB", deadline: "2027-07-10", internal_deadline: null, responsible_user_id: "u1", dependency_kind: null, dependency_name: null, status: "PENDENTE", risk: "BAIXA", evidence: null, justification: null, blocks_delivery: false, applicability_confirmed: true, cno_number: null, ...o });
// cliente falso: from(t).select().in()... eq()... order() — todos encadeáveis e "thenable"
function fake({ items, leads, projects, admins, followups, opened = [] }) {
  const tables = { project_delivery_items: null, projects, project_memberships: admins, alert_followups: followups };
  return { opened, from(t) {
    let sel = "";
    const q = { select(s) { sel = s; return q; }, in() { return q; }, eq() { return q; }, order() { return q; },
      then(res, rej) { const r = t === "project_delivery_items" ? (sel.startsWith("id,lead_days") ? leads : items) : tables[t]; return Promise.resolve(r).then(res, rej); } };
    return q;
  }, rpc(name, args) { if (name === "alert_followup_open") opened.push(args); return Promise.resolve({ error: null }); } };
}
const ok_ = (data) => ({ data, error: null });
const err = (code) => ({ data: null, error: { code, message: "x" } });
const NOW = new Date("2027-07-20T15:00:00Z");
const full = (o = {}) => ({ items: ok_([baseItem({})]), leads: ok_([{ id: "i", lead_days: null }]), projects: ok_([{ id: P, baseline_end_date: "2027-08-15" }]), admins: ok_([{ project_id: P, user_id: "adm" }]), followups: ok_([]), ...o });
await check("coluna de antecedência ausente (schema antigo): DEGRADAÇÃO registrada, varredura segue", async () => {
  const r = await scanDeliveryAlerts(fake(full({ leads: err("42703") })), NOW);
  assert.deepEqual(r.degraded, ["ANTECEDENCIA_INDISPONIVEL_SCHEMA"]); assert.equal(r.opened, 1);
});
await check("falha OPERACIONAL ao ler antecedências (não é schema): aborta — nunca segue com severidade incorreta", async () => {
  await assert.rejects(scanDeliveryAlerts(fake(full({ leads: err("57014") })), NOW), /antecedências/);
});
await check("falha ao ler projetos ou acompanhamentos abertos: aborta (evita alerta incorreto/duplicado)", async () => {
  await assert.rejects(scanDeliveryAlerts(fake(full({ projects: err("XX000") })), NOW), /projetos/);
  await assert.rejects(scanDeliveryAlerts(fake(full({ followups: err("XX000") })), NOW), /duplicidade/);
});
await check("falha ao ler responsáveis (administradores): degradação registrada, item com responsável segue", async () => {
  const r = await scanDeliveryAlerts(fake(full({ admins: err("XX000") })), NOW); assert.ok(r.degraded.includes("RESPONSAVEIS_INDISPONIVEIS")); assert.equal(r.opened, 1);
});
await check("idempotência: acompanhamento já aberto não é aberto de novo", async () => {
  const f = fake(full({ followups: ok_([{ source_id: "i" }]) })); const r = await scanDeliveryAlerts(f, NOW); assert.equal(r.opened, 0); assert.equal(f.opened.length, 0); assert.equal(r.alreadyTracked, 1);
});
await check("providência SEM confirmação contratual: não alerta, é contada como pendente de validação e acompanhamento existente NÃO é cancelado", async () => {
  const f = fake(full({ items: ok_([baseItem({ applicability_confirmed: false })]), followups: ok_([{ source_id: "i" }]) })); const r = await scanDeliveryAlerts(f, NOW);
  assert.equal(r.opened, 0); assert.equal(r.pendingContractValidation, 1); assert.equal(f.opened.length, 0);
});
console.log(`\nRESULTADO: ${ok} passaram, ${bad} falharam`); process.exit(bad ? 1 : 0);
