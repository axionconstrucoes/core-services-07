// R16 — Valida as consultas A18 (sintaxe, READ ONLY, ausência de to_jsonb/LIMIT/corpo) contra um esquema mínimo em PGlite e confere cada coluna citada contra as migrations.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";
let ok = 0, fail = 0; const check = async (n, f) => { try { await f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", e.message); fail++; } };
const sql = readFileSync(new URL("../docs/homologacao/r15/sql/leituras-producao-somente-leitura.sql", import.meta.url), "utf8");
const mig = readdirSync(new URL("../supabase/migrations/", import.meta.url)).filter((f) => f.endsWith(".sql")).map((f) => readFileSync(new URL(`../supabase/migrations/${f}`, import.meta.url), "utf8")).join("\n").toLowerCase();
const db = new PGlite();
await db.exec(`create table public.sla_matrix_rules(id serial, project_id uuid, risk_level text, area text, time_unit text, assume_deadline_value numeric, respond_deadline_value numeric, complete_deadline_value numeric, escalation_2_after_value numeric, board_after_value numeric, is_default boolean, active boolean, updated_at timestamptz);
create table public.emails(id uuid default gen_random_uuid(), project_id uuid, sent_at timestamptz, provider_message_id text, provider_thread_id text, project_scope_status text, body_fetched_at timestamptz);
create table public.email_attachments(id serial, project_id uuid, processing_status text);
create table public.email_mailbox_collection_controls(id serial);
create table public.weekly_report_workbooks(id serial, project_id uuid, email_id uuid, status text, summary jsonb);`);
const pid = "11111111-1111-1111-1111-111111111111";
const e1 = (await db.query(`insert into emails(project_id,sent_at,provider_message_id,provider_thread_id,project_scope_status,body_fetched_at) values ('${pid}','2026-11-02','m1','t1','IN_SCOPE',now()),('${pid}','2026-11-02','m1','t1','IN_SCOPE',now()),('${pid}','2026-11-20','m2','t2','IN_SCOPE',null) returning id`)).rows;
await db.exec(`insert into weekly_report_workbooks(project_id,email_id,status,summary) values ('${pid}','${e1[0].id}','EXTRACTED','{"sheetCoverage":{"integral":false}}'),('${pid}','${e1[2].id}','EXTRACTED',null);
insert into sla_matrix_rules(project_id,risk_level,area,time_unit,assume_deadline_value,escalation_2_after_value,board_after_value,is_default,active) values ('${pid}','CRITICAL',null,'BUSINESS_HOURS',6,1,1,false,true),('${pid}','CRITICAL',null,'BUSINESS_HOURS',1,1,1,false,true);`);
const body = sql.replace(/^--.*$/gm, "");
await check("sem to_jsonb, sem LIMIT, sem corpo/assunto/endereços; READ ONLY + timeout", () => { assert.doesNotMatch(body, /to_jsonb|\blimit\b|body_text|body_html|snippet|subject|from_address|to_address|file_name|original_file_name/i); assert.match(body, /begin read only/i); assert.match(body, /statement_timeout/i); });
await check("toda coluna qualificada (r./e./a./w.) existe nas migrations", () => { const cols = new Set([...body.matchAll(/\b[raew]\.([a-z_0-9]+)/g)].map((m) => m[1])); for (const c of cols) assert.ok(mig.includes(c), `coluna ${c} não encontrada nas migrations`); });
await check("executa em transação somente leitura e devolve os resultados esperados (dedupe, duplicidade de SLA, semanas)", async () => {
  const stmts = body.replace(/:'pid'/g, `'${pid}'`).split(/;\s*\n/).map((s) => s.trim()).filter(Boolean);
  const out = []; for (const s of stmts) { const r = await db.query(s); if (r.rows?.length || /^select|^with/i.test(s)) out.push(r.rows); }
  assert.equal(Number(out[1][0].regras_ativas), 2);               // Q1b duplicidade
  assert.equal(Number(out[2][0].linhas), 3); assert.equal(Number(out[2][0].mensagens_distintas), 2); assert.equal(Number(out[2][0].threads_distintas), 2); assert.equal(Number(out[2][0].corpo_nao_coletado), 1);
  assert.ok(out.at(-1).length >= 3 && out.at(-1).some((r) => r.estado === "NAO_RECEBIDO"));   // semana sem registro aparece
});
await check("transação READ ONLY bloqueia escrita", async () => { await db.exec("begin read only"); await assert.rejects(db.exec("insert into email_attachments(project_id) values (null)")); await db.exec("rollback"); });
console.log(`\nA18 queries: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
