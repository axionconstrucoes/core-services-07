// Controle compensatório: a guarda de privilégios pós-migration detecta regressões (PGlite local, sem rede).
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const G = readFileSync(new URL("../docs/homologacao/r21/guarda_privilegios_pos_migration.sql", import.meta.url), "utf8");
const A9B = readFileSync(new URL("../docs/homologacao/r14/a9b-v2/a9b_v2_revogar_privilegios.sql", import.meta.url), "utf8");
let ok = 0, fail = 0;
const check = async (n, f) => { try { await f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", e.message); fail++; } };
const fresh = async () => { const d = new PGlite(); for (const r of ["anon", "authenticated", "service_role"]) await d.exec(`create role ${r} nologin`); await d.exec("grant usage on schema public to anon, authenticated, service_role; alter default privileges in schema public grant all on tables to anon, authenticated, service_role; set acc.a9b_skip_identity = '1'"); return d; };
const run = async (d) => { try { await d.exec(G); return null; } catch (e) { try { await d.exec("rollback"); } catch { /* */ } return e.message; } };
await check("banco com defaults amplos (estado anterior à A9b): guarda FALHA", async () => { const d = await fresh(); await d.exec("create table public.t (id int)"); assert.match(await run(d) ?? "", /GUARDA_PRIVILEGIOS_FALHOU/); });
await check("após a A9b: guarda PASSA; nada é gravado (transação somente leitura)", async () => { const d = await fresh(); await d.exec("create table public.t (id int)"); await d.exec("create schema supabase_migrations"); await d.exec("create table public.projects (id uuid primary key)"); await d.exec("set acc.a9b_skip_identity = '1'"); await d.exec(A9B); assert.equal(await run(d), null); });
await check("regressão: migration posterior concede TRUNCATE a authenticated => guarda FALHA e lista o objeto", async () => { const d = await fresh(); await d.exec("create table public.t (id int)"); await d.exec("create table public.projects (id uuid primary key)"); await d.exec(A9B); await d.exec("create table public.nova (id int); grant truncate on public.nova to authenticated"); assert.match(await run(d) ?? "", /nova:authenticated:TRUNCATE/); });
await check("regressão: PUBLIC com privilégio perigoso => guarda FALHA", async () => { const d = await fresh(); await d.exec("create table public.projects (id uuid primary key)"); await d.exec(A9B); await d.exec("create table public.x (id int); grant references on public.x to public"); assert.match(await run(d) ?? "", /GUARDA_PRIVILEGIOS_FALHOU/); });
await check("regressão: default privileges de postgres reabertos => guarda FALHA", async () => { const d = await fresh(); await d.exec("create table public.projects (id uuid primary key)"); await d.exec(A9B); await d.exec("alter default privileges for role postgres in schema public grant truncate on tables to authenticated"); assert.match(await run(d) ?? "", /default privileges|GUARDA_PRIVILEGIOS_FALHOU/); });
console.log(`\nGuarda de privilégios: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
