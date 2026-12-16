// AUD-R25-61 — acesso EFETIVO do papel anon (e isolamento entre projetos) em PostgreSQL 17 REAL descartável.
// Reexecuta TODAS as migrations numa base nova (com os privilégios padrão da plataforma Supabase: anon/authenticated
// recebem GRANT amplo em tabelas novas; as migrations revogam o que decidem) e mede, com dados sintéticos em 2 projetos,
// o que anon e um usuário de OUTRO projeto conseguem ler/inserir/alterar/apagar. NUNCA toca produção. NÃO roda no CI.
// Uso: ACC_REALPG_URL=postgres://...@127.0.0.1:55434/postgres ACC_REALPG_PKG_DIR=... node scripts/test-r25-aud61-anon-efetivo-realpg.mjs
import { createRequire } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const url = process.env.ACC_REALPG_URL;
if (!url) { console.log("PULADO: defina ACC_REALPG_URL (PostgreSQL real local) e ACC_REALPG_PKG_DIR. Este teste não roda no CI."); process.exit(0); }
const U0 = new URL(url);
if (U0.hostname !== "127.0.0.1" || U0.port !== "55434") { console.error("RECUSADO: só aceito 127.0.0.1:55434 (base descartável)."); process.exit(2); }
const here = path.dirname(fileURLToPath(import.meta.url));
const pg = createRequire(path.join(process.env.ACC_REALPG_PKG_DIR ?? here, "x.js"))("pg");
const dir = path.join(here, "..", "supabase", "migrations");
const PLATFORM = readFileSync(path.join(here, "test-migrations-full-replay.mjs"), "utf8").match(/const PLATFORM = `([\s\S]*?)`;/)[1].replace(/^create role .*$/gm, "");

const admin = new pg.Client({ connectionString: url }); await admin.connect();
const dbName = `acc_aud61_${Date.now().toString(36)}`;
await admin.query(`create database ${dbName} template template0 encoding 'UTF8' lc_collate 'C' lc_ctype 'C'`);
for (const [role, extra] of [["anon", "nologin"], ["authenticated", "nologin"], ["service_role", "nologin bypassrls"]]) await admin.query(`do $$ begin create role ${role} ${extra}; exception when duplicate_object then null; end $$`);
const dbUrl = (() => { const b = new URL(url); b.pathname = `/${dbName}`; return b.toString(); })();
const db = new pg.Client({ connectionString: dbUrl }); await db.connect();
const q = async (s, p) => (await db.query(s, p)).rows;
let ok = 0, fail = 0; const failures = [];
const check = (n, cond, det = "") => { if (cond) { console.log("OK  ", n); ok++; } else { console.log("FAIL", n, "::", det); fail++; failures.push(n); } };

try {
  await db.query(PLATFORM);
  const files = readdirSync(dir).filter((x) => x.endsWith(".sql")).sort();
  let replayFail = 0;
  for (const f of files) { try { await db.query(readFileSync(path.join(dir, f), "utf8").replace(/^﻿/, "")); } catch (e) { replayFail++; console.log(`FAIL replay ${f}: ${String(e.message).split("\n")[0]}`); } }
  console.log(`${files.length} migrations reexecutadas — base ${dbName} (falhas de replay: ${replayFail})`);
  check("replay completo sem falha", replayFail === 0);

  // ---- 0. fidelidade com a produção (A1, 14/12/2026): anon SELECT 104 / INSERT-UPDATE-DELETE 102; RLS 223/223
  const tabs = (await q("select c.relname t, c.oid, c.relrowsecurity rls from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p') order by 1"));
  const cnt = async (priv, role) => (await q(`select count(*)::int n from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p') and has_table_privilege('${role}', c.oid, '${priv}')`))[0].n;
  const fid = { tabelas: tabs.length, rls: tabs.filter((t) => t.rls).length, anon_sel: await cnt("SELECT", "anon"), anon_ins: await cnt("INSERT", "anon"), anon_upd: await cnt("UPDATE", "anon"), anon_del: await cnt("DELETE", "anon"), auth_sel: await cnt("SELECT", "authenticated"), auth_ins: await cnt("INSERT", "authenticated") };
  console.log("FIDELIDADE (produção: tabelas 223, RLS 223, anon SEL 104/INS 102/UPD 102/DEL 102, authenticated SEL 204/INS 108):", JSON.stringify(fid));
  check("RLS ligada em todas as tabelas do schema public", fid.rls === fid.tabelas, `${fid.rls}/${fid.tabelas}`);

  // ---- 1. massa sintética: 2 projetos, 4 usuários
  const uid = (n) => `00000000-0000-4000-8000-${String(6100 + n).padStart(12, "0")}`;
  const PA = "10000000-0000-4000-8000-0000000061a0", PB = "10000000-0000-4000-8000-0000000061b0";
  const U = { UA: 1, ADMA: 2, UB: 3, OUT: 4 };
  for (const n of Object.values(U)) {
    await db.query("insert into auth.users (id,email) values ($1,$2)", [uid(n), `a61-${n}@exemplo.invalid`]);
    await db.query("insert into public.profiles (id,name,email) values ($1,$2,$3) on conflict (id) do nothing", [uid(n), `A61 ${n}`, `a61-${n}@exemplo.invalid`]);
  }
  await db.query("insert into public.projects (id,name,code,client,location,start_date,baseline_end_date) values ($1,'Obra A','A61A','C','L','2026-01-01','2027-01-01'),($2,'Obra B','A61B','C','L','2026-01-01','2027-01-01')", [PA, PB]);
  const mem = (p, n, perm) => db.query("insert into public.project_memberships (project_id,user_id,permission,status) values ($1,$2,$3,'ACTIVE')", [p, uid(n), perm]);
  await mem(PA, U.UA, "COLABORADOR"); await mem(PA, U.ADMA, "ADMINISTRADOR"); await mem(PB, U.UB, "COLABORADOR");

  // ---- 2. semeadura genérica (1 linha por projeto em cada tabela que aceitar) — FKs/gatilhos desligados só na semeadura
  const cols = await q(`select table_name t, column_name c, data_type dt, udt_name u, is_nullable nn, column_default d, is_generated g, is_identity i from information_schema.columns where table_schema='public' order by table_name, ordinal_position`);
  const enums = {}; for (const r of await q("select t.typname n, e.enumlabel l from pg_enum e join pg_type t on t.oid=e.enumtypid order by e.enumsortorder")) (enums[r.n] ??= []).push(r.l);
  const byTab = {}; for (const c of cols) (byTab[c.t] ??= []).push(c);
  const valFor = (c, proj) => {
    if (c.c === "project_id") return proj;
    const u = c.u;
    if (u === "uuid") return crypto.randomUUID();
    if (["text", "varchar", "bpchar", "citext", "name"].includes(u)) return "x" + crypto.randomUUID().slice(0, 8);
    if (["int2", "int4", "int8", "numeric", "float4", "float8"].includes(u)) return "1";
    if (u === "bool") return "false";
    if (["timestamptz", "timestamp"].includes(u)) return new Date().toISOString();
    if (u === "date") return "2026-01-01";
    if (u === "time" || u === "timetz") return "00:00";
    if (u === "jsonb" || u === "json") return "{}";
    if (u === "interval") return "1 day";
    if (u === "bytea") return "\\x00";
    if (u === "inet") return "127.0.0.1";
    if (u.startsWith("_")) return "{}";
    if (enums[u]) return enums[u][0];
    return undefined;
  };
  const rowFor = (t, proj) => {
    const names = [], vals = [], casts = [];
    for (const c of byTab[t]) {
      const hasProj = c.c === "project_id";
      const req = c.nn === "NO" && c.d == null && c.g === "NEVER" && c.i === "NO";
      if (!req && !hasProj) continue;
      if (c.g !== "NEVER" || c.i !== "NO") continue;
      const v = valFor(c, proj); if (v === undefined) return null;
      names.push(`"${c.c}"`); vals.push(v); casts.push(`$${vals.length}::"${c.u}"`);
    }
    if (!names.length) return { sql: `insert into public."${t}" default values`, vals: [] };
    return { sql: `insert into public."${t}" (${names.join(",")}) values (${casts.join(",")})`, vals };
  };
  const seeded = new Set(), hasProj = new Set(tabs.map((t) => t.t).filter((t) => byTab[t]?.some((c) => c.c === "project_id" && c.u === "uuid")));
  // base DESCARTÁVEL: remove CHECKs (não afetam RLS/privilégios) e desliga FKs/gatilhos só durante a semeadura, para maximizar a cobertura
  for (const r of await q("select c.conrelid::regclass::text tb, c.conname from pg_constraint c join pg_namespace n on n.oid=c.connamespace where n.nspname='public' and c.contype='c'")) await db.query(`alter table ${r.tb} drop constraint "${r.conname}"`);
  const motivos = {};
  await db.query("begin"); await db.query("set local session_replication_role = replica"); await db.query("select set_config('app.uid', $1, true)", [uid(U.UA)]); // colunas com DEFAULT auth.uid() exigem um usuário na semeadura
  for (const t of tabs.map((x) => x.t)) {
    if (["profiles", "projects", "project_memberships"].includes(t)) { seeded.add(t); continue; }
    let good = true;
    for (const proj of hasProj.has(t) ? [PA, PB] : [PA]) {
      const r = rowFor(t, proj); if (!r) { good = false; (motivos["tipo de coluna obrigatória não sintetizável"] ??= []).push(t); break; }
      await db.query("savepoint s"); try { await db.query(r.sql, r.vals); await db.query("release savepoint s"); } catch (e) { await db.query("rollback to savepoint s"); good = false; const k = String(e.message).split("\n")[0].slice(0, 90); (motivos[k] ??= []).push(t); break; }
    }
    if (good) seeded.add(t);
  }
  await db.query("commit");
  const withData = []; for (const t of seeded) if ((await q(`select count(*)::int n from public."${t}"`))[0].n > 0) withData.push(t);
  for (const [k, v] of Object.entries(motivos)) console.log(`  não semeada (${v.length}): ${k} — ${v.slice(0, 4).join(", ")}`);
  console.log(`SEMEADURA: ${withData.length}/${tabs.length} tabelas com linhas sintéticas (${hasProj.size} têm project_id)`);
  const naoSemeadas = tabs.map((t) => t.t).filter((t) => !withData.includes(t));
  check("cobertura da semeadura >= 40% das tabelas", withData.length / tabs.length >= 0.4, `${withData.length}/${tabs.length}`);

  // ---- helper: executa como papel/usuário numa transação revertida
  const as = async (role, userN, fn) => {
    await db.query("begin"); try { await db.query(`set local role ${role}`); await db.query(`select set_config('app.uid', $1, true)`, [userN ? uid(userN) : ""]); return await fn(); } finally { await db.query("rollback"); }
  };
  const tryq = async (sql, vals) => { await db.query("savepoint x"); try { const r = await db.query(sql, vals); await db.query("release savepoint x"); return { ok: true, n: r.rowCount ?? r.rows.length, rows: r.rows }; } catch (e) { await db.query("rollback to savepoint x"); return { ok: false, code: e.code, msg: String(e.message).split("\n")[0] }; } };

  // ---- 3. anon: leitura / alteração / exclusão / inserção em TODAS as tabelas semeadas
  const anon = { leu: [], alterou: [], apagou: [], inseriu: [], insInconcl: 0, inconclTabs: [], negadoRLS: 0, negadoGrant: 0 };
  await as("anon", 0, async () => {
    for (const t of withData) {
      const s = await tryq(`select count(*)::int n from public."${t}"`); if (s.ok && s.rows[0].n > 0) anon.leu.push(`${t}(${s.rows[0].n})`);
      const c0 = byTab[t][0].c;
      const u = await tryq(`update public."${t}" set "${c0}" = "${c0}"`); if (u.ok && u.n > 0) anon.alterou.push(`${t}(${u.n})`);
      const d = await tryq(`delete from public."${t}"`); if (d.ok && d.n > 0) anon.apagou.push(`${t}(${d.n})`);
      const r = rowFor(t, PA);
      if (r) { const i = await tryq(r.sql, r.vals); if (i.ok) anon.inseriu.push(t); else if (i.code === "42501") { /rls|row-level|row level/i.test(i.msg) ? anon.negadoRLS++ : anon.negadoGrant++; } else { anon.insInconcl++; anon.inconclTabs.push(t + " [" + i.code + "] " + i.msg.slice(0, 90)); } }
    }
  });
  console.log(`ANON — SELECT com linhas: ${anon.leu.length}; UPDATE efetivo: ${anon.alterou.length}; DELETE efetivo: ${anon.apagou.length}; INSERT efetivo: ${anon.inseriu.length}; INSERT negado por RLS: ${anon.negadoRLS}, por GRANT: ${anon.negadoGrant}, inconclusivo (erro de dados): ${anon.insInconcl}`);
  for (const x of anon.inconclTabs) console.log("  INSERT inconclusivo:", x);
  // as tentativas inconclusivas (BEFORE triggers rodam antes do WITH CHECK da RLS) são resolvidas pelas políticas: nenhuma política de INSERT aplicável a anon/public pode ter WITH CHECK sem auth.uid()/helper
  const insPol = await q("select tablename, policyname, roles, with_check from pg_policies where schemaname='public' and cmd in ('INSERT','ALL') and (roles && array['anon','public']::name[])");
  const frouxas = insPol.filter((p) => !/auth\.uid\(\)|is_project_member|has_project_permission|is_any_project_admin|is_shared_project_admin|project_permission_for|acc_/i.test(p.with_check ?? ""));
  console.log("POLÍTICAS DE INSERT aplicáveis a anon/public:", insPol.length, "| sem auth.uid()/helper no WITH CHECK:", frouxas.map((p) => p.tablename + "." + p.policyname).join(", ") || "nenhuma");
  check("nenhuma política de INSERT aplicável a anon/public tem WITH CHECK sem auth.uid()/helper (resolve as inserções inconclusivas)", frouxas.length === 0, frouxas.map((p) => p.tablename + "." + p.policyname).join(", "));
  check("anon NÃO lê nenhuma linha (H1/P1)", anon.leu.length === 0, anon.leu.join(", "));
  check("anon NÃO altera nenhuma linha (H1/P1)", anon.alterou.length === 0, anon.alterou.join(", "));
  check("anon NÃO apaga nenhuma linha (H1/P1)", anon.apagou.length === 0, anon.apagou.join(", "));
  check("anon NÃO insere em nenhuma tabela (H7/P1)", anon.inseriu.length === 0, anon.inseriu.join(", "));

  // ---- 4. anon com JWT de sub inexistente (P2): mesma coisa
  const ghost = "ffffffff-ffff-4fff-8fff-ffffffffffff"; let ghostLeu = 0;
  await db.query("begin"); try { await db.query("set local role anon"); await db.query("select set_config('app.uid',$1,true)", [ghost]);
    for (const t of withData) { const s = await tryq(`select count(*)::int n from public."${t}"`); if (s.ok && s.rows[0].n > 0) ghostLeu++; } } finally { await db.query("rollback"); }
  check("anon com sub inexistente não lê nenhuma linha (P2)", ghostLeu === 0, String(ghostLeu));

  // ---- 5. isolamento: usuário do projeto B (UB) × linhas do projeto A, em todas as tabelas com project_id
  const iso = { leu: [], alterou: [], apagou: [], inseriu: [], vistoProprio: 0 };
  await as("authenticated", U.UB, async () => {
    for (const t of withData.filter((x) => hasProj.has(x))) {
      const s = await tryq(`select count(*)::int n from public."${t}" where project_id = $1`, [PA]); if (s.ok && s.rows[0].n > 0) iso.leu.push(`${t}(${s.rows[0].n})`);
      const own = await tryq(`select count(*)::int n from public."${t}" where project_id = $1`, [PB]); if (own.ok && own.rows[0].n > 0) iso.vistoProprio++;
      const c0 = byTab[t][0].c;
      const u = await tryq(`update public."${t}" set "${c0}" = "${c0}" where project_id = $1`, [PA]); if (u.ok && u.n > 0) iso.alterou.push(`${t}(${u.n})`);
      const d = await tryq(`delete from public."${t}" where project_id = $1`, [PA]); if (d.ok && d.n > 0) iso.apagou.push(`${t}(${d.n})`);
      const r = rowFor(t, PA); if (r) { const i = await tryq(r.sql, r.vals); if (i.ok) iso.inseriu.push(t); }
    }
  });
  console.log(`ISOLAMENTO (UB, membro só do projeto B, contra o projeto A): lê ${iso.leu.length}; altera ${iso.alterou.length}; apaga ${iso.apagou.length}; insere ${iso.inseriu.length}; tabelas em que UB vê dados do PRÓPRIO projeto: ${iso.vistoProprio}`);
  check("usuário de outro projeto NÃO lê dados do projeto A (H5/P5/P6)", iso.leu.length === 0, iso.leu.join(", "));
  check("usuário de outro projeto NÃO altera o projeto A", iso.alterou.length === 0, iso.alterou.join(", "));
  check("usuário de outro projeto NÃO apaga do projeto A", iso.apagou.length === 0, iso.apagou.join(", "));
  check("usuário de outro projeto NÃO insere no projeto A", iso.inseriu.length === 0, iso.inseriu.join(", "));
  check("controle positivo: o teste distingue acesso legítimo (UB vê o próprio projeto em >= 10 tabelas)", iso.vistoProprio >= 10, String(iso.vistoProprio));

  // ---- 6. funções alcançáveis por anon (H3/H4/P3)
  const anonFn = await q(`select p.proname, p.prosecdef from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prorettype<>'trigger'::regtype and has_function_privilege('anon', p.oid, 'EXECUTE') order by 1`);
  const sd = anonFn.filter((f) => f.prosecdef).map((f) => f.proname);
  console.log(`FUNÇÕES: executáveis por anon (não-trigger) ${anonFn.length}; SECURITY DEFINER entre elas: ${sd.join(", ") || "(nenhuma)"} (produção: has_project_permission, is_any_project_admin, is_project_member, is_shared_project_admin)`);
  const ESPERADAS = ["has_project_permission", "is_any_project_admin", "is_project_member", "is_shared_project_admin"];
  check("o conjunto de SECURITY DEFINER acessíveis a anon não excede os 4 helpers conhecidos (H4)", sd.every((n) => ESPERADAS.includes(n)), sd.filter((n) => !ESPERADAS.includes(n)).join(", "));
  await as("anon", 0, async () => {
    const r1 = await tryq("select public.is_project_member($1) v", [PA]); const r2 = await tryq("select public.has_project_permission($1,'COLABORADOR') v", [PA]);
    const r3 = await tryq("select public.is_any_project_admin() v"); const r4 = await tryq("select public.is_shared_project_admin($1) v", [uid(U.ADMA)]);
    check("helpers executados por anon devolvem false/negado, sem dados", [r1, r2, r3, r4].every((r) => !r.ok || r.rows[0].v === false), JSON.stringify([r1, r2, r3, r4].map((r) => r.ok ? r.rows[0].v : r.code)));
  });
  // oráculo de pertencimento (H3): UB (colaborador do projeto B) pergunta por alvos de outro projeto / inexistente
  const orac = {};
  await as("authenticated", U.UB, async () => {
    orac.alvoOutroProjeto = (await tryq("select public.is_shared_project_admin($1) v", [uid(U.ADMA)])).rows?.[0]?.v;
    orac.alvoInexistente = (await tryq("select public.is_shared_project_admin($1) v", [ghost])).rows?.[0]?.v;
  });
  await as("authenticated", U.ADMA, async () => { orac.admVeColega = (await tryq("select public.is_shared_project_admin($1) v", [uid(U.UA)])).rows?.[0]?.v; orac.admVeOutroProjeto = (await tryq("select public.is_shared_project_admin($1) v", [uid(U.UB)])).rows?.[0]?.v; });
  console.log("ORÁCULO is_shared_project_admin:", JSON.stringify(orac));
  check("is_shared_project_admin não revela alvo de outro projeto nem inexistente (resposta idêntica 'false') (H3/P4)", orac.alvoOutroProjeto === false && orac.alvoInexistente === false && orac.admVeOutroProjeto === false);
  check("controle positivo: administrador enxerga colega do MESMO projeto", orac.admVeColega === true, String(orac.admVeColega));

  // ---- 7. Storage (H6/P7): objeto do projeto A
  await db.query("grant select, insert, update, delete on storage.objects to anon, authenticated; grant select on storage.buckets to anon, authenticated"); // privilégios padrão da plataforma Supabase para o schema storage
  await db.query("insert into storage.buckets (id,name,public) values ('project-documents','project-documents',false) on conflict (id) do nothing");
  await db.query("insert into storage.objects (bucket_id,name,owner) values ('project-documents',$1,$2)", [`${PA}/relatorio.pdf`, uid(U.UA)]);
  const st = {};
  for (const [rotulo, role, n] of [["anon", "anon", 0], ["UB(outro projeto)", "authenticated", U.UB], ["OUT(sem vínculo)", "authenticated", U.OUT], ["UA(membro)", "authenticated", U.UA]])
    await as(role, n, async () => { st[rotulo] = (await tryq("select count(*)::int n from storage.objects where bucket_id='project-documents'")).rows?.[0]?.n ?? "erro"; });
  console.log("STORAGE objetos visíveis:", JSON.stringify(st));
  check("Storage: anon e usuários sem vínculo ao projeto A não veem o objeto (H6/P7)", st.anon === 0 && st["UB(outro projeto)"] === 0 && st["OUT(sem vínculo)"] === 0, JSON.stringify(st));
  check("controle positivo do Storage: membro do projeto A vê o objeto", st["UA(membro)"] === 1, JSON.stringify(st));
  let stIns = "x"; await as("anon", 0, async () => { const r = await tryq("insert into storage.objects (bucket_id,name) values ('project-documents','x/forjado.pdf')"); stIns = r.ok ? "inseriu" : r.code; });
  check("Storage: anon não insere objeto", stIns !== "inseriu", stIns);
  let stIns2 = "x"; await as("authenticated", U.UB, async () => { const r = await tryq("insert into storage.objects (bucket_id,name,owner) values ('project-documents',$1,$2)", [`${PA}/../forjado.pdf`, uid(U.UB)]); stIns2 = r.ok ? "inseriu" : r.code; });
  check("Storage: usuário do projeto B não grava no caminho do projeto A", stIns2 !== "inseriu", stIns2);

  // controle de mutação (na base descartável): numa tabela em que anon TEM GRANT de SELECT, uma política permissiva DEVE ser detectada pelo mesmo método
  const alvo = (await q("select c.relname t from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and has_table_privilege('anon', c.oid, 'SELECT') and c.relname = any($1) order by 1 limit 1", [withData]))[0]?.t;
  await db.query(`create policy zz_mutacao on public."${alvo}" for select to public using (true)`);
  let mut = -1; await as("anon", 0, async () => { mut = (await tryq(`select count(*)::int n from public."${alvo}"`)).rows?.[0]?.n ?? -1; });
  await db.query(`drop policy zz_mutacao on public."${alvo}"`);
  check(`controle de mutação: política permissiva (using true) em ${alvo} é detectada pelo método (anon passa a ler)`, mut > 0, String(mut));
  console.log(`NÃO SEMEADAS (inconclusivas por restrição de dados): ${naoSemeadas.length} — ${naoSemeadas.slice(0, 60).join(", ")}${naoSemeadas.length > 60 ? ", …" : ""}`);
} catch (e) { console.log("FAIL erro inesperado ::", e.stack?.split("\n").slice(0, 4).join(" | ")); fail++; }
finally { await db.end(); await admin.query(`drop database if exists ${dbName} with (force)`); await admin.end(); }
console.log(`RESULTADO: ${ok} passaram, ${fail} falharam (base ${dbName} apagada)`);
process.exit(fail ? 1 : 0);
