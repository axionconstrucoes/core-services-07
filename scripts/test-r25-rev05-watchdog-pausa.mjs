// R25 REV.05 / A49+A57 — watchdog consciente de pausa (migration 20261222100000) em PostgreSQL 17 DESCARTÁVEL (PGlite) com TODAS as migrations reexecutadas.
// Prova: job com pg_cron inativo => incidente PAUSED (não falha, sem NO_RECENT_SUCCESS); RESPONSE_EXPIRED não é falha; job ativo mantém a lógica anterior
// (NO_RECENT_SUCCESS/JOB_FAILED/DISPATCH_FAILED reais continuam alertando); retomada resolve PAUSED; rollback restaura o corpo anterior e resolve PAUSED.
// Uso: node --import ./scripts/lib/block-live-ai.mjs scripts/test-r25-rev05-watchdog-pausa.mjs
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(here, "..", "supabase", "migrations");
const NEW = "20261222100000_scheduler_watchdog_paused_awareness.sql";
const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
// PROPOSTA (supabase/proposals): redefine funcoes protegidas do agendador (acc_scheduler_*) => exige revisao humana (guarda SLA_RULE_MIGRATION_EXCEPTIONS) antes de entrar em supabase/migrations.
const PROP = path.join(here, "..", "supabase", "proposals", "watchdog-paused-awareness");
if (!existsSync(path.join(PROP, NEW))) throw new Error("proposta ausente");
const PLATFORM = readFileSync(path.join(here, "test-migrations-full-replay.mjs"), "utf8").match(/const PLATFORM = `([\s\S]*?)`;/)[1];
const clean = (f) => readFileSync(path.join(f === NEW ? PROP : dir, f), "utf8").replace(/^﻿/, "").replace(/create extension if not exists pgcrypto[^;]*;/gi, "-- pgcrypto: omitido no PGlite");
let passed = 0, failed = 0;
async function check(name, fn) { try { await fn(); console.log(`OK   ${name}`); passed++; } catch (e) { console.log(`FAIL ${name}\n     ${String(e.message).split("\n")[0].slice(0, 300)}`); failed++; } }
const ok = (c, m) => { if (!c) throw new Error(m); };
const db = new PGlite(); await db.exec(PLATFORM);
for (const f of files) { try { await db.exec(clean(f)); } catch (e) { console.log(`FAIL replay ${f}: ${e.message}`); process.exit(1); } }
const q = async (s, p) => (await db.query(s, p)).rows;
const WEG = "00000000-0000-4000-8000-000000000001";
await db.query("insert into public.projects (id,name,code,client,location,start_date,baseline_end_date) values ($1,'WEG','WEG','C','L','2026-01-01','2028-01-01')", [WEG]);
// pg_cron simulado (PGlite não tem pg_cron): só o catálogo cron.job necessário ao helper.
await db.exec("create schema if not exists cron; create table cron.job (jobid serial primary key, jobname text unique, active boolean not null default true);");
const inc = () => q("select fingerprint, status, summary from public.acc_system_health_incidents where source_type='SCHEDULER' order by fingerprint");
const wipe = () => db.exec("delete from public.acc_system_health_incidents where source_type='SCHEDULER'");
const hb = (job, set) => db.exec(`update public.acc_scheduler_heartbeats set ${set} where job='${job}'`);
const jobs = (await q("select job, kind from public.acc_scheduler_heartbeats order by job"));
const GH = jobs.find((j) => j.kind === "GITHUB_WORKFLOW").job, RT = jobs.find((j) => j.kind === "VERCEL_ROUTE").job;

// Estado ANTERIOR (sem a migration nova): prova o defeito — job pausado + RESPONSE_EXPIRED viram falha.
await check("ANTES da migration: job pausado gera NO_RECENT_SUCCESS e RESPONSE_EXPIRED vira ROUTE_FAILURE (defeito reproduzido)", async () => {
  await db.exec(`insert into cron.job(jobname, active) values ('acc-${RT}', false)`);
  await hb(RT, "last_success_at = now() - interval '20 days', last_failure_at = now() - interval '1 day', last_failure_code = 'RESPONSE_EXPIRED'");
  await q("select public.acc_scheduler_watchdog()");
  const f = (await inc()).filter((r) => r.fingerprint.startsWith(`scheduler:${RT}:`)).map((r) => r.fingerprint.split(":")[2]);
  ok(f.includes("ROUTE_FAILURE") && f.includes("NO_RECENT_SUCCESS"), `esperava o defeito: ${f}`);
});

await db.exec(clean(NEW));

await check("DEPOIS: o mesmo job pausado gera apenas PAUSED (visível), e os incidentes de falha antigos são resolvidos", async () => {
  await q("select public.acc_scheduler_watchdog()");
  const rows = (await inc()).filter((r) => r.fingerprint.startsWith(`scheduler:${RT}:`));
  const open = rows.filter((r) => r.status === "OPEN").map((r) => r.fingerprint.split(":")[2]);
  ok(JSON.stringify(open) === JSON.stringify(["PAUSED"]), `OPEN: ${open}`);
  ok(rows.filter((r) => r.status === "RESOLVED").map((r) => r.fingerprint.split(":")[2]).sort().join() === "NO_RECENT_SUCCESS,ROUTE_FAILURE", "falhas antigas deveriam estar RESOLVED");
  ok(/PAUSADO/.test(rows.find((r) => r.fingerprint.endsWith(":PAUSED")).summary) && /Não é falha/.test(rows.find((r) => r.fingerprint.endsWith(":PAUSED")).summary), "texto");
});
await check("retomada (job ativo de novo, sem sucesso recente): PAUSED é resolvido e NO_RECENT_SUCCESS volta a valer (alerta legítimo NÃO é suprimido)", async () => {
  await db.exec(`update cron.job set active = true where jobname='acc-${RT}'`);
  await q("select public.acc_scheduler_watchdog()");
  const open = (await inc()).filter((r) => r.fingerprint.startsWith(`scheduler:${RT}:`) && r.status === "OPEN").map((r) => r.fingerprint.split(":")[2]);
  ok(open.includes("NO_RECENT_SUCCESS") && !open.includes("PAUSED"), `OPEN: ${open}`);
});
await check("job ATIVO com RESPONSE_EXPIRED isolado e sucesso recente: sem incidente (desfecho desconhecido não é falha)", async () => {
  await wipe(); await hb(RT, "last_success_at = now(), last_failure_at = now(), last_failure_code = 'RESPONSE_EXPIRED'");
  await q("select public.acc_scheduler_watchdog()");
  ok((await inc()).filter((r) => r.fingerprint.startsWith(`scheduler:${RT}:`) && r.status === "OPEN").length === 0, "não deveria abrir incidente");
});
await check("job ATIVO: falha REAL de despacho (HTTP 422) continua gerando DISPATCH_FAILED", async () => {
  await wipe(); await db.exec(`insert into cron.job(jobname, active) values ('acc-${GH}', true)`);
  await hb(GH, "last_success_at = now(), last_failure_at = now(), last_failure_code = 'DISPATCH_HTTP_422', last_started_at = now() - interval '1 hour'");
  await q("select public.acc_scheduler_watchdog()");
  ok((await inc()).some((r) => r.fingerprint === `scheduler:${GH}:DISPATCH_FAILED` && r.status === "OPEN"), "DISPATCH_FAILED esperado");
});
await check("job ATIVO: JOB_FAILED real (conclusion=failure) continua gerando incidente", async () => {
  await wipe(); await hb(GH, "last_failure_code = null, last_failure_at = null, last_conclusion = 'failure', last_success_at = now()");
  await q("select public.acc_scheduler_watchdog()");
  ok((await inc()).some((r) => r.fingerprint === `scheduler:${GH}:JOB_FAILED` && r.status === "OPEN"), "JOB_FAILED esperado");
});
await check("segurança: funções SECURITY DEFINER, search_path vazio e sem EXECUTE para anon/authenticated/public", async () => {
  for (const fn of ["acc_scheduler_watchdog", "acc_scheduler_job_paused"]) {
    const r = (await q("select prosecdef, proconfig from pg_proc where pronamespace='public'::regnamespace and proname=$1", [fn]))[0];
    ok(r.prosecdef && JSON.stringify(r.proconfig).includes("search_path="), `${fn}: definer/search_path`);
    for (const role of ["anon", "authenticated"]) ok(!(await q("select has_function_privilege($1, p.oid, 'execute') x from pg_proc p where pronamespace='public'::regnamespace and proname=$2", [role, fn]))[0].x, `${fn}: ${role} executa`);
  }
});
await check("idempotência: reexecutar a migration e o watchdog não duplica incidentes", async () => {
  await db.exec(clean(NEW)); await q("select public.acc_scheduler_watchdog()"); const a = (await inc()).length; await q("select public.acc_scheduler_watchdog()"); ok((await inc()).length === a, "duplicou");
});
await check("rollback: restaura corpo anterior (job pausado volta a NO_RECENT_SUCCESS), resolve PAUSED e remove o helper; reaplicar volta ao novo", async () => {
  await db.exec(`update cron.job set active = false where jobname='acc-${RT}'`); await hb(RT, "last_success_at = now() - interval '20 days', last_failure_code = null, last_failure_at = null");
  await q("select public.acc_scheduler_watchdog()"); ok((await inc()).some((r) => r.fingerprint === `scheduler:${RT}:PAUSED` && r.status === "OPEN"), "PAUSED aberto");
  await db.exec(readFileSync(path.join(PROP, NEW.replace(".sql", ".rollback.sql")), "utf8").replace(/^﻿/, ""));
  ok((await q("select count(*)::int n from pg_proc where pronamespace='public'::regnamespace and proname='acc_scheduler_job_paused'"))[0].n === 0, "helper removido");
  ok((await inc()).filter((r) => r.fingerprint.endsWith(":PAUSED") && r.status === "OPEN").length === 0, "PAUSED resolvido");
  await q("select public.acc_scheduler_watchdog()"); ok((await inc()).some((r) => r.fingerprint === `scheduler:${RT}:NO_RECENT_SUCCESS` && r.status === "OPEN"), "comportamento anterior restaurado");
  await db.exec(clean(NEW)); await q("select public.acc_scheduler_watchdog()");
  ok((await inc()).some((r) => r.fingerprint === `scheduler:${RT}:PAUSED` && r.status === "OPEN"), "reaplicação");
});
console.log(`\nR25 REV.05 watchdog/pausa: ${passed} OK, ${failed} falha(s).`); process.exit(failed ? 1 : 0);
