// R17 — migration 20261220100000_delivery_lead_days.sql (antecedência em dias corridos) contra PostgreSQL LOCAL descartável (PGlite) com as migrations REAIS.
import assert from "node:assert/strict";
import { as, createLocalDb, expectError } from "./lib/pglite-supabase-stub.mjs";
let passed = 0, failed = 0;
const check = async (n, f) => { try { await f(); console.log(`OK   ${n}`); passed++; } catch (e) { console.log(`FAIL ${n}\n     ${e.message}`); failed++; } };
const U = { ana: "00000000-0000-4000-8000-0000000000a1", ger: "00000000-0000-4000-8000-0000000000f7", adm2: "00000000-0000-4000-8000-0000000000d5" };
const P1 = "00000000-0000-4000-8000-000000000001", P2 = "00000000-0000-4000-8000-000000000002";
const db = await createLocalDb(["20261027120000_alert_followups.sql", "20261027130000_project_delivery_items.sql", "20261027150000_delivery_item_respond.sql", "20261027160000_delivery_end_date_change_history.sql", "20261220100000_delivery_lead_days.sql"]);
for (const [k, id] of Object.entries(U)) await db.query("insert into public.profiles (id,name,email) values ($1,$2,$3)", [id, k, `${k}@exemplo.invalid`]);
await db.query("insert into public.projects (id,name,baseline_end_date) values ($1,'Obra 1','2026-12-31'),($2,'Obra 2','2026-12-31')", [P1, P2]);
for (const [p, u, perm] of [[P1, U.ana, "COLABORADOR"], [P1, U.ger, "GERENTE"], [P2, U.adm2, "ADMINISTRADOR"]]) await db.query("insert into public.project_memberships (project_id,user_id,permission,status) values ($1,$2,$3,'ACTIVE')", [p, u, perm]);
const auth = (uid, fn) => as(db, { role: "authenticated", uid }, fn);
await auth(U.ger, () => db.query("select public.delivery_items_seed_checklist($1)", [P1]));
await auth(U.adm2, () => db.query("select public.delivery_items_seed_checklist($1)", [P2]));
const item = async (k, p = P1) => (await db.query("select * from public.project_delivery_items where project_id=$1 and checklist_key=$2", [p, k])).rows[0];
const ev = async (id) => (await db.query("select kind, detail, actor_user_id from public.project_delivery_item_events where item_id=$1 order by created_at, id", [id])).rows;
const setLead = (id, n, reason, uid = U.ger) => auth(uid, () => db.query("select public.delivery_item_set_lead_days($1,$2,$3)", [id, n, reason]));
const confirm = (id, uid = U.ger) => auth(uid, () => db.query("select public.delivery_item_update_fields($1,$2::jsonb)", [id, JSON.stringify({ applicability_confirmed: true })]));
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);

await check("sem aplicabilidade contratual confirmada NÃO aceita antecedência (nada de alerta genérico)", async () => { const a = await item("AVCB"); await expectError(setLead(a.id, 15, "x"), /Confirme antes/); await expectError(db.query("update public.project_delivery_items set lead_days=15 where id=$1", [a.id]), /lead_days_contractual/); });
await check("AVCB 15 dias corridos antes de 31/12/2026 => data-limite 16/12/2026, persistida, com histórico (anterior→novo, autor, motivo)", async () => {
  const a = await item("AVCB"); await confirm(a.id); await setLead(a.id, 15, "Cláusula de entrega do contrato");
  const r = await item("AVCB"); assert.deepEqual([r.lead_days, day(r.deadline)], [15, "2026-12-16"]);
  const e = (await ev(a.id)).find((x) => x.kind === "LEAD_DAYS_CHANGED"); assert.match(e.detail, /não configurada → 15/); assert.match(e.detail, /sem data → 2026-12-16/); assert.match(e.detail, /Cláusula de entrega/); assert.equal(e.actor_user_id, U.ger);
});
await check("zero ≠ vazio: 0 = a própria data de entrega; limpar volta a NÃO configurada, REMOVE a data calculada e preserva o histórico", async () => {
  const a = await item("AVCB"); await setLead(a.id, 0, "Exigido na data da entrega"); assert.equal(day((await item("AVCB")).deadline), "2026-12-31");
  await setLead(a.id, null, "Removida a antecedência"); const r = await item("AVCB"); assert.equal(r.lead_days, null);
  assert.equal(day(r.deadline), null, "data operacional calculada NÃO pode ficar obsoleta após limpar");
  assert.ok((await ev(a.id)).filter((x) => x.kind === "LEAD_DAYS_CHANGED").length >= 3);
});
await check("NEGATIVO: limpar a antecedência restaura a data EXPRESSA anterior (contratual), não a calculada", async () => {
  const c = await item("DATABOOK"); await auth(U.ger, () => db.query("select public.delivery_item_update_fields($1,$2::jsonb)", [c.id, JSON.stringify({ deadline: "2026-11-20" })]));
  assert.equal(day((await item("DATABOOK")).deadline), "2026-11-20");
  await confirm(c.id); await setLead(c.id, 10, "Antecedência de 10 dias"); assert.equal(day((await item("DATABOOK")).deadline), "2026-12-21"); assert.equal(day((await item("DATABOOK")).deadline_manual), "2026-11-20");
  await setLead(c.id, null, "Volta à data expressa"); const r = await item("DATABOOK"); assert.equal(day(r.deadline), "2026-11-20"); assert.equal(r.deadline_manual, null); assert.equal(r.lead_days, null);
  await setLead(c.id, null, "Sem alteração").catch(() => {}); // idempotente: limpar de novo não quebra
  assert.equal(day((await item("DATABOOK")).deadline), "2026-11-20");
  await db.query("update public.project_delivery_items set deadline=null, deadline_manual=null where id=$1", [c.id]);
});
await check("valida: inteiro 0..3650; motivo obrigatório na alteração; colaborador e outra obra não alteram", async () => {
  const a = await item("AVCB"); await expectError(setLead(a.id, -1, "x"), /0 a 3650/); await expectError(setLead(a.id, 4000, "x"), /0 a 3650/); await expectError(setLead(a.id, 10, "  "), /motivo/);
  await expectError(setLead(a.id, 10, "x", U.ana), /permissão/); await expectError(setLead(a.id, 10, "x", U.adm2), /permissão/);
  const c = await item("CNO"); await expectError(setLead(c.id, 5, "x"), /Confirme antes|procedimentos de entrega/);
});
await check("recálculo: ANTECIPAR o planejamento recalcula automaticamente; item sem antecedência não é tocado", async () => {
  const a = await item("AVCB"); await setLead(a.id, 15, "Reaplicado"); const b = await item("DATABOOK"); await confirm(b.id); await setLead(b.id, 30, "Prazo contratual do databook");
  const proj = async () => (await db.query("select delivery_reference_date d, delivery_reference_source s, delivery_reference_pending_date pd from public.projects where id=$1", [P1])).rows[0];
  assert.equal(day((await proj()).d), "2026-12-31"); assert.equal((await proj()).s, "PLANEJAMENTO");
  await db.query("update public.projects set baseline_end_date='2026-12-20' where id=$1", [P1]);
  assert.equal(day((await item("AVCB")).deadline), "2026-12-05"); assert.equal(day((await item("DATABOOK")).deadline), "2026-11-20");
  const e = (await ev(a.id)).filter((x) => x.kind === "DEADLINE_RECALCULATED"); assert.equal(e.length, 1); assert.match(e[0].detail, /2026-12-16 → 2026-12-05/);
  assert.equal(day((await item("AGUA_PEDIDO")).deadline), null, "item sem antecedência não é tocado");
  await db.query("update public.projects set baseline_end_date='2026-12-31' where id=$1", [P1]); // volta (adiamento) — fica pendente
});
await check("NEGATIVO: ADIAR o planejamento NÃO desloca a obrigação (fica PENDENTE), registra evento e só muda com confirmação explícita com motivo", async () => {
  const proj = async () => (await db.query("select baseline_end_date::text b, delivery_reference_date::text d, delivery_reference_pending_date::text pd from public.projects where id=$1", [P1])).rows[0];
  const before = day((await item("AVCB")).deadline); // 2026-12-05 (referência aplicada 2026-12-20)
  await db.query("update public.projects set baseline_end_date='2027-02-10' where id=$1", [P1]);
  assert.equal(day((await item("AVCB")).deadline), before, "adiamento silencioso proibido");
  const p = await proj(); assert.equal(p.d.slice(0, 10), "2026-12-20"); assert.equal(p.pd.slice(0, 10), "2027-02-10");
  const rk = async () => (await db.query("select kind from public.project_delivery_reference_events where project_id=$1 order by created_at, id", [P1])).rows.map((r) => r.kind);
  assert.ok((await rk()).includes("ADIAMENTO_PENDENTE"));
  await expectError(auth(U.ger, () => db.query("select public.project_confirm_delivery_postponement($1,'  ')", [P1])), /motivo/);
  await expectError(auth(U.ana, () => db.query("select public.project_confirm_delivery_postponement($1,'x')", [P1])), /permissão/);
  await auth(U.ger, () => db.query("select public.project_confirm_delivery_postponement($1,$2)", [P1, "Aditivo nº 2 prorrogou a entrega (aprovado pelo cliente)"]));
  assert.equal(day((await item("AVCB")).deadline), "2027-01-26"); assert.equal((await proj()).pd, null);
  assert.ok((await rk()).includes("ADIAMENTO_CONFIRMADO"));
  const reason = (await db.query("select reason, actor_user_id from public.project_delivery_reference_events where project_id=$1 and kind='ADIAMENTO_CONFIRMADO'", [P1])).rows[0]; assert.match(reason.reason, /Aditivo/); assert.equal(reason.actor_user_id, U.ger);
  assert.equal(day((await item("DATABOOK")).deadline), "2027-01-11");
});
await check("data CONTRATUAL (com fundamento + motivo) prevalece: mudar o planejamento não a desloca; remoção volta ao planejamento", async () => {
  await expectError(auth(U.ger, () => db.query("select public.project_set_contract_delivery_date($1,'2027-01-15','','x')", [P1])), /fundamento/);
  await expectError(auth(U.ana, () => db.query("select public.project_set_contract_delivery_date($1,'2027-01-15','Cláusula 9.1','x')", [P1])), /permissão/);
  await auth(U.ger, () => db.query("select public.project_set_contract_delivery_date($1,'2027-01-15','Cláusula 9.1 do contrato','Data contratual de entrega')", [P1]));
  assert.equal(day((await item("AVCB")).deadline), "2026-12-31");
  await db.query("update public.projects set baseline_end_date='2027-06-30' where id=$1", [P1]);
  assert.equal(day((await item("AVCB")).deadline), "2026-12-31", "planejamento não afeta a referência contratual");
  assert.ok((await db.query("select 1 from public.project_delivery_reference_events where project_id=$1 and kind='PLANEJAMENTO_ALTERADO_SEM_EFEITO'", [P1])).rows.length >= 1);
  await auth(U.ger, () => db.query("select public.project_set_contract_delivery_date($1,null,null,'Cláusula revogada')", [P1]));
  assert.equal(day((await item("AVCB")).deadline), "2027-06-15");
  await db.query("update public.projects set baseline_end_date='2026-12-31' where id=$1", [P1]); // antecipa => aplica
  assert.equal(day((await item("AVCB")).deadline), "2026-12-16");
});
await check("NEGATIVO: usuário NÃO altera as colunas de referência por UPDATE direto (só pelas funções)", async () => {
  await expectError(auth(U.ger, () => db.query("update public.projects set delivery_reference_date='2030-01-01' where id=$1", [P1])), /referência de data de entrega/);
  await expectError(auth(U.ger, () => db.query("update public.projects set contract_delivery_date='2030-01-01' where id=$1", [P1])), /referência de data de entrega/);
});
await check("planejamento sem data NÃO apaga nem inventa a data-limite (fica pendente); isolamento entre obras", async () => {
  await db.query("update public.projects set baseline_end_date=null where id=$1", [P1]); assert.equal(day((await item("AVCB")).deadline), "2026-12-16");
  assert.equal((await item("AVCB", P2)).lead_days, null, "obra 2 intacta");
  assert.equal((await db.query("select count(*)::int c from public.project_delivery_items where project_id=$1 and lead_days is not null", [P2])).rows[0].c, 0);
});
await check("funções internas não executáveis por papéis de aplicação; set_lead_days só authenticated", async () => {
  const q = (fn) => db.query(`select has_function_privilege('anon', '${fn}', 'execute') a, has_function_privilege('authenticated', '${fn}', 'execute') u`);
  for (const fn of ["public.project_delivery_items_apply_lead_days()", "public.project_delivery_items_log_lead_days()", "public.projects_recalc_delivery_lead_days()", "public.projects_guard_delivery_reference()"]) assert.deepEqual((await q(fn)).rows[0], { a: false, u: false }, fn);
  for (const fn of ["public.delivery_item_set_lead_days(uuid,integer,text)", "public.project_set_contract_delivery_date(uuid,date,text,text)", "public.project_confirm_delivery_postponement(uuid,text)"]) assert.deepEqual((await q(fn)).rows[0], { a: false, u: true });
});
// R21 AUD-R21-05: escrita DIRETA (sem as RPCs) por membros não pode contornar GESTOR/motivo/histórico
// "negado" = erro OU nenhuma linha afetada (RLS) E estado inalterado; nunca aceito com efeito.
const denied = async (uid, sql, params, why) => {
  let rc = null, err = null;
  try { const r = await auth(uid, () => db.query(sql, params)); rc = r.affectedRows ?? r.rowCount ?? (r.rows ? r.rows.length : 0); } catch (e) { err = e; }
  if (!err && rc) throw new Error(`aceito com efeito (${rc} linha[s]): ${why}`);
  return err ? `erro: ${String(err.message).slice(0, 60)}` : "0 linhas (RLS)";
};
await check("NEGATIVO R21: UPDATE direto de lead_days/lead_days_reason/deadline_manual por membro (colaborador e gerente) não tem efeito", async () => {
  const a = await item("AVCB"); const how = [];
  for (const uid of [U.ana, U.ger]) for (const col of ["lead_days = 7", "lead_days_reason = 'x'", "deadline_manual = '2026-01-01'"]) how.push(await denied(uid, `update public.project_delivery_items set ${col} where id = $1`, [a.id], col));
  const a2 = await item("AVCB", P2);
  for (const col of ["lead_days = 7", "lead_days_reason = 'x'", "deadline_manual = '2026-01-01'"]) how.push("adm:" + await denied(U.adm2, `update public.project_delivery_items set ${col} where id = $1`, [a2.id], col));
  { const b2 = await item("AVCB", P2); if (b2.lead_days !== a2.lead_days || String(b2.deadline_manual) !== String(a2.deadline_manual)) throw new Error("estado do administrador alterado"); }
  const after = await item("AVCB"); if (after.lead_days !== a.lead_days || after.lead_days_reason !== a.lead_days_reason || String(after.deadline_manual) !== String(a.deadline_manual)) throw new Error("estado alterado apesar da negação");
  console.log("     caminhos:", [...new Set(how)].join(" | "));
});
await check("NEGATIVO R21: INSERT direto com antecedência; escrita direta/exclusão no histórico de referência não têm efeito", async () => {
  await denied(U.ger, "insert into public.project_delivery_items (project_id, title, phase, checklist_key, lead_days) values ($1,'x','ENTREGA','R21X',3)", [P1], "insert item");
  if ((await db.query("select 1 from public.project_delivery_items where checklist_key='R21X'")).rows.length) throw new Error("item R21X criado");
  await denied(U.ger, "insert into public.project_delivery_reference_events (project_id, kind, new_date, basis, reason) values ($1,'REFERENCIA_DEFINIDA','2026-01-01','x','x')", [P1], "insert evento");
  const n0 = (await db.query("select count(*)::int n from public.project_delivery_reference_events")).rows[0].n;
  await denied(U.ger, "delete from public.project_delivery_reference_events where project_id = $1", [P1], "delete evento");
  await denied(U.ger, "update public.project_delivery_reference_events set reason = 'adulterado' where project_id = $1", [P1], "update evento");
  const n1 = (await db.query("select count(*)::int n from public.project_delivery_reference_events")).rows[0].n; if (n0 !== n1) throw new Error("histórico alterado");
  if ((await db.query("select 1 from public.project_delivery_reference_events where reason = 'adulterado'")).rows.length) throw new Error("histórico adulterado");
});
await check("R21: o caminho legítimo (RPC como gestor) continua funcionando depois das negações", async () => {
  const a = await item("AVCB"); await setLead(a.id, 11, "Cláusula 4.2"); const b = await item("AVCB"); if (b.lead_days !== 11) throw new Error("RPC não gravou"); await setLead(a.id, null, "Removida");
});
console.log(`\nRESULTADO: ${passed} passaram, ${failed} falharam`); process.exit(failed ? 1 : 0);
