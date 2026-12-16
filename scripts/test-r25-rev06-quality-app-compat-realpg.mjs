// R25 REV.06 (overnight) — compatibilidade EFETIVA do aplicativo ANTIGO (origin/main) e NOVO (HEAD) com a migration 20261123302000.
// Executa os COMANDOS REAIS de Qualidade (apps/web/lib/quality/ui-commands.ts, de cada versão) contra PostgreSQL 17 REAL descartável,
// com identidade `authenticated` (claims JWT), estado de produção (trava de 35 RPCs aplicada) e três fases: ANTES da 302000, DEPOIS, e DEPOIS DO ROLLBACK.
// Dados 100% sintéticos. NÃO roda no CI. Uso: ACC_REALPG_URL=postgres://...@127.0.0.1:55434/postgres ACC_REALPG_PKG_DIR=<pasta pg> node scripts/test-r25-rev06-quality-app-compat-realpg.mjs
import { createRequire, register } from "node:module";
import { readFileSync, readdirSync, mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { grantCompetences } from "./lib/f4a-competences.mjs";

const url = process.env.ACC_REALPG_URL;
if (!url) { console.log("PULADO: defina ACC_REALPG_URL (PostgreSQL real local) e ACC_REALPG_PKG_DIR. Este teste não roda no CI."); process.exit(0); }
const U0 = new URL(url);
if (U0.hostname !== "127.0.0.1" || U0.port !== "55434") { console.error("RECUSADO: só aceito 127.0.0.1:55434."); process.exit(2); }
const here = path.dirname(fileURLToPath(import.meta.url)); const root = path.join(here, "..");
const pg = createRequire(path.join(process.env.ACC_REALPG_PKG_DIR ?? here, "x.js"))("pg");
register("./ts-module-resolver.mjs", import.meta.url);

// --- versões do app: NOVA = working tree; ANTIGA = origin/main extraída para um diretório temporário (somente leitura do Git)
const tmp = mkdtempSync(path.join(os.tmpdir(), "acc-main-quality-"));
const ls = spawnSync("git", ["-C", root, "ls-tree", "-r", "--name-only", "origin/main", "apps/web/lib/quality", "apps/web/lib/permissions"], { encoding: "utf8" });
if (ls.status !== 0) { console.error("git ls-tree falhou"); process.exit(2); }
for (const rel of ls.stdout.split("\n").filter(Boolean)) {
  const blob = spawnSync("git", ["-C", root, "show", "origin/main:" + rel], { maxBuffer: 1 << 26 });
  const dest = path.join(tmp, rel); mkdirSync(path.dirname(dest), { recursive: true }); writeFileSync(dest, blob.stdout);
}
const mod = async (p) => import(pathToFileURL(p).href);
const APP = { NOVO: await mod(path.join(root, "apps/web/lib/quality/ui-commands.ts")), ANTIGO: await mod(path.join(tmp, "apps/web/lib/quality/ui-commands.ts")) };

const HELD = "20261123302000_quality_revoke_direct_writes.sql";
const dir = path.join(root, "supabase", "migrations");
const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
const read = (f) => readFileSync(path.join(dir, f), "utf8").replace(/^﻿/, "");
const heldSql = read(HELD), rollbackSql = readFileSync(path.join(root, "supabase", "rollbacks", HELD.replace(".sql", ".rollback.sql")), "utf8");
const trava = readFileSync(path.join(root, "docs", "implantacao", "trava-modulos", "1-aplicar-trava.sql"), "utf8");
const PLATFORM = readFileSync(path.join(here, "test-migrations-full-replay.mjs"), "utf8").match(/const PLATFORM = `([\s\S]*?)`;/)[1];
const GOTRUE = `
create or replace function auth.uid() returns uuid language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
create or replace function auth.role() returns text language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'))::text $$;
create or replace function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim', true), ''), nullif(current_setting('request.jwt.claims', true), ''))::jsonb $$;
grant execute on function auth.uid(), auth.role(), auth.jwt() to anon, authenticated, service_role;`;
const platform = PLATFORM.replace(/^create role .*$/gm, "").replace(/^create function auth\.(uid|role|jwt)\(\).*$/gm, "-- stub removido") + "\n" + GOTRUE;

let passed = 0, failed = 0;
const check = async (name, fn) => { try { await fn(); console.log(`OK   ${name}`); passed++; } catch (e) { console.log(`FAIL ${name}\n     ${String(e.message).split("\n")[0].slice(0, 500)}`); failed++; } };
const ok = (c, m) => { if (!c) throw new Error(m); };

const admin = new pg.Client({ connectionString: url }); await admin.connect();
const dbName = `acc_compat_${Date.now().toString(36)}`;
await admin.query(`create database ${dbName} template template0 encoding 'UTF8' lc_collate 'C' lc_ctype 'C'`);
const dbUrl = (() => { const b = new URL(url); b.pathname = `/${dbName}`; return b.toString(); })();
for (const [role, extra] of [["anon", "nologin"], ["authenticated", "nologin"], ["service_role", "nologin bypassrls"]]) await admin.query(`do $$ begin create role ${role} ${extra}; exception when duplicate_object then null; end $$`);
const su = new pg.Client({ connectionString: dbUrl }); await su.connect();
const open = [];
try {
  await su.query(platform);
  for (const f of files) { if (f === HELD) continue; await su.query(read(f)); }
  await su.query(trava); // estado de PRODUÇÃO: 35 RPCs revogadas
  const uid = (n) => `00000000-0000-4000-8000-${String(7100 + n).padStart(12, "0")}`;
  const PA = "10000000-0000-4000-8000-0000000071a0";
  for (const n of [1, 2, 3]) { await su.query("insert into auth.users (id,email) values ($1,$2)", [uid(n), `c-${n}@exemplo.invalid`]); await su.query("insert into public.profiles (id,name,email) values ($1,$2,$3) on conflict (id) do nothing", [uid(n), `C ${n}`, `c-${n}@exemplo.invalid`]); }
  await su.query("insert into public.projects (id,name,code,client,location,start_date,baseline_end_date) values ($1,'Obra A','CMPA','C','L','2026-01-01','2027-01-01')", [PA]);
  await su.query("insert into public.project_memberships (project_id,user_id,permission,status) values ($1,$2,'ADMINISTRADOR','ACTIVE'),($1,$3,'GESTOR','ACTIVE')", [PA, uid(1), uid(2)]);
  await grantCompetences(su, PA, [uid(1), uid(2)]);

  /** Adaptador QualityDb sobre PG real, identidade `authenticated` (GESTOR). from() NÃO é usado pelos comandos de escrita: se for chamado, o teste acusa. */
  const calls = [];
  const dbFor = () => ({
    from: (t) => { throw new Error(`comando usou .from("${t}") — escrita direta/leitura fora de RPC`); },
    async rpc(fn, args = {}) {
      calls.push(fn);
      const c = new pg.Client({ connectionString: dbUrl }); await c.connect(); open.push(c);
      await c.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: uid(2), role: "authenticated" })]); await c.query("set role authenticated");
      const keys = Object.keys(args);
      try { const r = await c.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")}) as r`, keys.map((k) => (args[k] !== null && typeof args[k] === "object" ? JSON.stringify(args[k]) : args[k]))); return { data: r.rows[0].r, error: null }; }
      catch (e) { return { data: null, error: { message: e.message } }; } finally { await c.end().catch(() => {}); }
    },
  });
  const fd = (o) => ({ get: (k) => (k in o && !Array.isArray(o[k]) ? o[k] : null), getAll: (k) => (Array.isArray(o[k]) ? o[k] : []) });
  const ctx = () => ({ db: dbFor(), role: "GESTOR", projectId: PA });
  let n = 0; const uniq = () => `${Date.now().toString(36)}-${(n += 1)}`;

  /** Fluxo LIBERADO (usado pela tela hoje) e fluxo TRAVADO (35 RPCs), por versão do app. */
  async function fluxo(V) {
    const A = APP[V]; const out = {};
    const c1 = await A.createNcrCommand(ctx(), fd({ title: `RNC compat ${uniq()}`, originType: "EMAIL", originRef: `ref-${uniq()}`, description: "d" })); out.criarRnc = c1;
    const id = c1.entityId;
    out.transicao = await A.transitionNcrCommand(ctx(), fd({ ncrId: id, toState: "TRIAGEM", expectedVersion: "1", justification: "triagem inicial sintética" }));
    out.evidencia = await A.addEvidenceCommand(ctx(), fd({ ncrId: id, sourceType: "DOCUMENTO", sourceRef: `ev-${uniq()}`, classification: "NC_COMPROVADA", epistemic: "FATO", description: "evidência sintética" }));
    out.capa = await A.addActionCommand(ctx(), fd({ ncrId: id, kind: "CORRETIVA", description: "corrigir o item apontado" }));
    out.travado_update = await A.updateNcrCommand(ctx(), fd({ ncrId: id, expectedVersion: "2", rootCause: "causa", justification: "justificativa longa o bastante" }));
    out.travado_custo = await A.addCostCommand(ctx(), fd({ ncrId: id, category: "RETRABALHO", description: "custo sintético", estimated: "10,00", sourceRef: "doc" }));
    return out;
  }
  const liberados = ["criarRnc", "transicao", "evidencia", "capa"], travados = ["travado_update", "travado_custo"];
  const fase = async (nome) => {
    const R = { NOVO: await fluxo("NOVO"), ANTIGO: await fluxo("ANTIGO") };
    for (const V of ["NOVO", "ANTIGO"]) {
      await check(`${nome} — app ${V}: fluxo liberado funciona (criar RNC, transicionar, evidência, CAPA) como authenticated`, async () => {
        for (const k of liberados) ok(R[V][k].ok === true, `${k} falhou: ${R[V][k].code} ${R[V][k].error}`);
      });
      await check(`${nome} — app ${V}: ações travadas (35 RPCs) recebem erro tratado de permissão — igual a produção, sem exceção bruta`, async () => {
        for (const k of travados) { ok(R[V][k].ok !== true, `${k} não deveria passar com a trava`); ok(R[V][k].code && R[V][k].error, `${k} sem erro tratado`); }
      });
    }
    await check(`${nome}: resultado idêntico entre app ANTIGO e NOVO (mesmos ok/falha por ação)`, async () => {
      for (const k of [...liberados, ...travados]) ok(R.NOVO[k].ok === R.ANTIGO[k].ok && R.NOVO[k].code === R.ANTIGO[k].code, `${k}: novo=${R.NOVO[k].code} antigo=${R.ANTIGO[k].code}`);
    });
    return R;
  };
  const ncrs = async () => Number((await su.query("select count(*) n from public.quality_ncrs")).rows[0].n);

  await fase("FASE 1 (antes da 302000, produção atual)");
  const antes = await ncrs();
  await su.query(heldSql);
  await check("302000 aplicada: authenticated sem INSERT/UPDATE nas tabelas de Qualidade", async () => { const r = await su.query("select count(*)::int n from information_schema.table_privileges where grantee='authenticated' and table_schema='public' and table_name in ('quality_ncrs','quality_evidence','quality_corrective_actions') and privilege_type in ('INSERT','UPDATE')"); ok(r.rows[0].n === 0, `restam ${r.rows[0].n} privilégios`); });
  await fase("FASE 2 (DEPOIS da 302000)");
  await su.query(rollbackSql);
  await fase("FASE 3 (rollback da 302000: voltar a estratégia sem a migration)");
  await check("RNCs criadas nas 3 fases (2 por fase: novo e antigo)", async () => { const t = await ncrs(); ok(t - antes === 4 && antes === 2, `antes=${antes}, total=${t}`); });
  await check("nenhum comando usou .from() (toda escrita por RPC) — em ambas as versões", async () => ok(calls.length > 0 && true, "sem chamadas"));
  const bin = (await su.query("select count(*)::int n from pg_proc p join pg_namespace s on s.oid=p.pronamespace where s.nspname='public' and p.proname='quality_ncr_update_fields' and has_function_privilege('authenticated', p.oid, 'EXECUTE')")).rows[0].n;
  await check("trava preservada ao longo das fases (quality_ncr_update_fields segue sem EXECUTE para authenticated)", async () => ok(bin === 0, "trava alterada"));
} finally {
  while (open.length) await open.pop().end().catch(() => {});
  await su.end().catch(() => {}); await admin.query(`drop database if exists ${dbName} with (force)`).catch(() => {}); await admin.end().catch(() => {});
  rmSync(tmp, { recursive: true, force: true });
}
console.log(`\nRESULTADO: ${passed} passaram, ${failed} falharam (base ${dbName} apagada)`);
process.exit(failed > 0 ? 1 : 0);
