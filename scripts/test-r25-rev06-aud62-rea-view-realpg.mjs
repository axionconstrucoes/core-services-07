// AUD-R25-62 — reprodução em PostgreSQL 17 descartável da view rea.projetos (definer) com 2 projetos ACC e dados sintéticos.
// Réplica mínima do schema `rea` de produção (view/funções idênticas, conferidas por metadados). NÃO roda no CI. Sem produção.
import { createRequire } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const url = process.env.ACC_REALPG_URL;
if (!url) { console.log("PULADO: defina ACC_REALPG_URL."); process.exit(0); }
const U0 = new URL(url); if (U0.hostname !== "127.0.0.1" || U0.port !== "55434") { console.error("RECUSADO"); process.exit(2); }
const here = path.dirname(fileURLToPath(import.meta.url)); const root = path.join(here, "..");
const pg = createRequire(path.join(process.env.ACC_REALPG_PKG_DIR ?? here, "x.js"))("pg");
const dir = path.join(root, "supabase", "migrations"); const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
const read = (f) => readFileSync(path.join(dir, f), "utf8").replace(/^﻿/, "");
const a62 = (f) => readFileSync(path.join(root, "docs/homologacao/r25-rev06/aud62", f), "utf8");
const PLATFORM = readFileSync(path.join(here, "test-migrations-full-replay.mjs"), "utf8").match(/const PLATFORM = `([\s\S]*?)`;/)[1];
const GOTRUE = `
create or replace function auth.uid() returns uuid language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
create or replace function auth.role() returns text language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'))::text $$;
create or replace function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim', true), ''), nullif(current_setting('request.jwt.claims', true), ''))::jsonb $$;
grant execute on function auth.uid(), auth.role(), auth.jwt() to anon, authenticated, service_role;`;
const platform = PLATFORM.replace(/^create role .*$/gm, "").replace(/^create function auth\.(uid|role|jwt)\(\).*$/gm, "-- stub removido") + "\n" + GOTRUE;
let passed = 0, failed = 0;
const check = async (n, fn) => { try { await fn(); console.log(`OK   ${n}`); passed++; } catch (e) { console.log(`FAIL ${n}\n     ${String(e.message).split("\n")[0].slice(0, 400)}`); failed++; } };
const ok = (c, m) => { if (!c) throw new Error(m); };
const admin = new pg.Client({ connectionString: url }); await admin.connect();
const db = `acc_a62_${Date.now().toString(36)}`;
await admin.query(`create database ${db} template template0 encoding 'UTF8' lc_collate 'C' lc_ctype 'C'`);
const dbUrl = (() => { const b = new URL(url); b.pathname = `/${db}`; return b.toString(); })();
for (const [r, x] of [["anon", "nologin"], ["authenticated", "nologin"], ["service_role", "nologin bypassrls"]]) await admin.query(`do $$ begin create role ${r} ${x}; exception when duplicate_object then null; end $$`);
const su = new pg.Client({ connectionString: dbUrl }); await su.connect(); const open = [];
const uid = (n) => `00000000-0000-4000-8000-${String(6200 + n).padStart(12, "0")}`;
const PA = "10000000-0000-4000-8000-0000000062a0", PB = "10000000-0000-4000-8000-0000000062b0";
const EM = { U1: "u1@exemplo.invalid", U2: "u2@exemplo.invalid", REA: "rea@exemplo.invalid" };
const as = async (n, email, role = "authenticated") => { const c = new pg.Client({ connectionString: dbUrl }); await c.connect(); open.push(c);
  await c.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify(n == null ? { role } : { sub: uid(n), role, email })]); await c.query(`set role ${role}`); return c; };
const seen = async (c) => (await c.query("select code from rea.projetos order by 1")).rows.map((r) => r.code);
try {
  await su.query(platform); for (const f of files) await su.query(read(f));
  const users = [[1, EM.U1], [2, EM.U2], [3, EM.REA]];
  for (const [n, e] of users) { await su.query("insert into auth.users (id,email) values ($1,$2)", [uid(n), e]); await su.query("insert into public.profiles (id,name,email) values ($1,$2,$3) on conflict (id) do nothing", [uid(n), `U${n}`, e]); }
  await su.query("insert into public.projects (id,name,code,client,location,start_date,baseline_end_date) values ($1,'Obra A','A62A','Cliente A','L','2026-01-01','2027-01-01'),($2,'Obra B','A62B','Cliente B','L','2026-01-01','2027-01-01')", [PA, PB]);
  await su.query("insert into public.project_memberships (project_id,user_id,permission,status) values ($1,$2,'ADMINISTRADOR','ACTIVE'),($3,$4,'ADMINISTRADOR','ACTIVE')", [PA, uid(1), PB, uid(2)]);
  // réplica do schema rea de produção (definições conferidas por metadados em 15/12/2026)
  await su.query(`create schema rea; grant usage on schema rea to authenticated;
    create table rea.equipe (id uuid primary key default gen_random_uuid(), email text not null, papel text not null, ativo boolean not null default true);
    create table rea.alocacoes (id uuid primary key default gen_random_uuid(), project_id uuid not null references public.projects(id));
    grant select on rea.equipe, rea.alocacoes to authenticated;
    create function rea.papel_atual() returns text language sql stable security definer set search_path to '' as $$ select e.papel from rea.equipe e where e.ativo and lower(e.email) = lower(coalesce(auth.jwt() ->> 'email', '')) $$;
    create function rea.pode_ler() returns boolean language sql stable set search_path to '' as $$ select rea.papel_atual() is not null $$;
    create view rea.projetos as select id, code, name, client, status, location, contract_number from public.projects p where rea.pode_ler();
    grant select on rea.projetos to authenticated;`);
  await check("ESTADO DE PRODUÇÃO (rea.equipe vazia): ninguém enxerga linhas pela view (exposição hoje = nula)", async () => {
    for (const [n, e] of users) ok((await seen(await as(n, e))).length === 0, `usuário ${n} viu linhas`);
  });
  await check("anon não alcança a view (sem USAGE no schema rea)", async () => { const c = await as(null, null, "anon"); let d = false; try { await c.query("select * from rea.projetos"); } catch (e) { d = /permission denied/i.test(e.message); } ok(d, "anon não foi negado"); });
  await su.query("insert into rea.equipe (email,papel) values ($1,'TECNICO')", [EM.REA]);
  await check("EXPOSIÇÃO LATENTE: após cadastrar um usuário REA (não membro de nenhum projeto ACC), a view definer entrega os 2 projetos (acesso entre projetos)", async () => {
    const r = await seen(await as(3, EM.REA)); ok(r.length === 2 && r.includes("A62A") && r.includes("A62B"), `viu ${JSON.stringify(r)}`);
    const tbl = await (await as(3, EM.REA)).query("select count(*)::int n from public.projects"); ok(tbl.rows[0].n === 0, "RLS de projects deveria negar na tabela direta");
  });
  await su.query(a62("AUD62_CORRECAO_PROPOSTA.sql"));
  await check("OPÇÃO A (security_invoker): usuário REA sem vínculo ACC não vê nenhum projeto", async () => ok((await seen(await as(3, EM.REA))).length === 0, "ainda vê"));
  await check("OPÇÃO A: membro do ACC que também está no REA vê SOMENTE o próprio projeto (sem cruzar)", async () => {
    await su.query("insert into rea.equipe (email,papel) values ($1,'TECNICO')", [EM.U1]);
    const r = await seen(await as(1, EM.U1)); ok(JSON.stringify(r) === '["A62A"]', `viu ${JSON.stringify(r)}`);
  });
  await su.query(a62("AUD62_ROLLBACK.sql"));
  await check("ROLLBACK devolve o comportamento original (definer): reaparece a exposição", async () => ok((await seen(await as(3, EM.REA))).length === 2, "rollback não restaurou"));
  await su.query(a62("AUD62_CORRECAO_ALTERNATIVA_B.sql")); await su.query("insert into rea.alocacoes (project_id) values ($1)", [PA]);
  await check("OPÇÃO B (definer filtrado por alocação REA): usuário REA vê só o projeto alocado (A), nunca o B", async () => ok(JSON.stringify(await seen(await as(3, EM.REA))) === '["A62A"]', "filtro incorreto"));
  await su.query(a62("AUD62_ROLLBACK.sql"));
  await check("rollback final idempotente e segue com 2 projetos visíveis (estado original)", async () => { await su.query(a62("AUD62_ROLLBACK.sql")); ok((await seen(await as(3, EM.REA))).length === 2, "estado inesperado"); });
} finally {
  while (open.length) await open.pop().end().catch(() => {}); await su.end().catch(() => {});
  await admin.query(`drop database if exists ${db} with (force)`).catch(() => {}); await admin.end().catch(() => {});
}
console.log(`\nRESULTADO: ${passed} passaram, ${failed} falharam (base ${db} apagada)`); process.exit(failed ? 1 : 0);
