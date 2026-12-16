// R18 AUD-R17-08 — rollback ANTES e APÓS o uso da migration 20261220100000, contra PostgreSQL local descartável (PGlite).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { as, createLocalDb, expectError } from "./lib/pglite-supabase-stub.mjs";
let passed = 0, failed = 0;
const check = async (n, f) => { try { await f(); console.log(`OK   ${n}`); passed++; } catch (e) { console.log(`FAIL ${n}\n     ${e.message}`); failed++; } };
const MIG = ["20261027120000_alert_followups.sql", "20261027130000_project_delivery_items.sql", "20261027150000_delivery_item_respond.sql", "20261027160000_delivery_end_date_change_history.sql", "20261220100000_delivery_lead_days.sql"];
const P = "00000000-0000-4000-8000-000000000001", G = "00000000-0000-4000-8000-0000000000f7";
const sql = (f) => readFileSync(new URL(`../supabase/rollbacks/${f}`, import.meta.url), "utf8");
async function fresh() {
  const db = await createLocalDb(MIG);
  await db.query("insert into public.profiles (id,name,email) values ($1,'ger','g@exemplo.invalid')", [G]);
  await db.query("insert into public.projects (id,name,baseline_end_date) values ($1,'Obra','2026-12-31')", [P]);
  await db.query("insert into public.project_memberships (project_id,user_id,permission,status) values ($1,$2,'GERENTE','ACTIVE')", [P, G]);
  await as(db, { role: "authenticated", uid: G }, () => db.query("select public.delivery_items_seed_checklist($1)", [P]));
  return db;
}
const cols = async (db, t, c) => (await db.query("select 1 from information_schema.columns where table_schema='public' and table_name=$1 and column_name=$2", [t, c])).rows.length;
const use = async (db) => {
  const it = (await db.query("select id from public.project_delivery_items where checklist_key='AVCB'")).rows[0];
  await as(db, { role: "authenticated", uid: G }, async () => { await db.query("select public.delivery_item_update_fields($1,$2::jsonb)", [it.id, JSON.stringify({ applicability_confirmed: true })]); await db.query("select public.delivery_item_set_lead_days($1,15,'uso')", [it.id]); });
  return it.id;
};
await check("ANTES do uso: rollback integral remove colunas, tabela, funções e restaura o check de eventos; reaplicável", async () => {
  const db = await fresh(); await db.exec(sql("20261220100000_delivery_lead_days.rollback.sql"));
  assert.equal(await cols(db, "project_delivery_items", "lead_days"), 0); assert.equal(await cols(db, "projects", "delivery_reference_date"), 0);
  assert.equal((await db.query("select to_regclass('public.project_delivery_reference_events') t")).rows[0].t, null);
  await expectError(db.query("insert into public.project_delivery_item_events (item_id,project_id,kind,detail) select id,project_id,'LEAD_DAYS_CHANGED','x' from public.project_delivery_items limit 1"), /check|violates/);
  assert.equal((await db.query("select count(*)::int c from public.project_delivery_items")).rows[0].c, 14, "dados das providências intactos");
});
await check("APÓS gravação: o rollback integral RECUSA (ROLLBACK_BLOCKED) e não altera nada", async () => {
  const db = await fresh(); const id = await use(db);
  await expectError(db.exec(sql("20261220100000_delivery_lead_days.rollback.sql")), /ROLLBACK_BLOCKED/);
  await db.query("rollback").catch(() => {});
  assert.equal(await cols(db, "project_delivery_items", "lead_days"), 1); assert.equal((await db.query("select lead_days l from public.project_delivery_items where id=$1", [id])).rows[0].l, 15);
});
await check("APÓS gravação: rollback_apos_uso preserva colunas, datas e histórico, arquiva o estado e desliga a automação/RPCs", async () => {
  const db = await fresh(); const id = await use(db);
  const before = (await db.query("select deadline::text d, lead_days l from public.project_delivery_items where id=$1", [id])).rows[0];
  const evBefore = (await db.query("select count(*)::int c from public.project_delivery_item_events where item_id=$1", [id])).rows[0].c;
  await db.exec(sql("20261220100000_delivery_lead_days.rollback_apos_uso.sql"));
  const after = (await db.query("select deadline::text d, lead_days l from public.project_delivery_items where id=$1", [id])).rows[0]; assert.deepEqual(after, before);
  assert.equal((await db.query("select count(*)::int c from public.project_delivery_item_events where item_id=$1", [id])).rows[0].c, evBefore);
  assert.equal((await db.query("select count(*)::int c from public.project_delivery_lead_days_archive where item_id=$1 and lead_days=15", [id])).rows[0].c, 1);
  assert.equal((await db.query("select count(*)::int c from public.project_delivery_reference_archive where project_id=$1", [P])).rows[0].c, 1);
  assert.ok((await db.query("select count(*)::int c from public.project_delivery_reference_events")).rows[0].c >= 1, "histórico de referência preservado");
  await expectError(as(db, { role: "authenticated", uid: G }, () => db.query("select public.delivery_item_set_lead_days($1,5,'x')", [id])), /does not exist|não existe/);
  await db.query("update public.project_delivery_items set deadline='2027-01-01' where id=$1", [id]); // sem automação: data fica como valor expresso
  assert.equal((await db.query("select deadline::text d from public.project_delivery_items where id=$1", [id])).rows[0].d.slice(0, 10), "2027-01-01");
  // R21 AUD-05: arquivo somente servidor
  for (const t of ["project_delivery_lead_days_archive", "project_delivery_reference_archive"]) {
    assert.equal((await db.query("select relrowsecurity r from pg_class where oid = ('public.' || $1)::regclass", [t])).rows[0].r, true, `${t} sem RLS`);
    for (const role of ["anon", "authenticated"]) for (const priv of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]) {
      assert.equal((await db.query("select has_table_privilege($1, ('public.' || $2)::regclass, $3) ok", [role, t, priv])).rows[0].ok, false, `${role} ${priv} em ${t}`);
    }
    const acl = (await db.query("select coalesce(relacl::text,'') a from pg_class where oid = ('public.' || $1)::regclass", [t])).rows[0].a; assert.ok(!/(^|[{,])=/.test(acl), `PUBLIC com privilégio em ${t}: ${acl}`);
    await expectError(as(db, { role: "authenticated", uid: G }, () => db.query(`select * from public.${t}`)), /permission|permiss/);
    await expectError(as(db, { role: "authenticated", uid: G }, () => db.query(`insert into public.${t} (project_id) values ($1)`, [P])), /permission|permiss|column|coluna|null/);
    await expectError(as(db, { role: "anon" }, () => db.query(`select * from public.${t}`)), /permission|permiss/);
  }

});
console.log(`\nRESULTADO: ${passed} passaram, ${failed} falharam`); process.exit(failed ? 1 : 0);
