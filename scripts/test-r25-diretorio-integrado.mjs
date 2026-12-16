// R25 / A16 — diretório corporativo INTEGRADO: migration (PGlite), carregador (estados explícitos), conflitos de identidade, pré-cadastro em lote pela
// seleção por checkbox (RPC injetada), garantia de que nada concede acesso e verificações estruturais da ação/tela. Dados sintéticos; sem Google.
import { register } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createLocalDb, as, expectError, migrationsDir } from "./lib/pglite-supabase-stub.mjs";

register("./ts-module-resolver.mjs", import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = (p) => readFileSync(path.join(root, p), "utf8").replace(/\r\n/g, "\n");
const R = await import("../apps/web/lib/directory/reconcile.ts");
const B = await import("../apps/web/lib/directory/preregister-batch.ts");
const L = await import("../apps/web/lib/directory/load-directory.ts");
let ok = 0, fail = 0;
const check = async (n, f) => { try { await f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", String(e.message).split("\n")[0].slice(0, 300)); fail++; } };
const U = (id, email, o = {}) => ({ directoryId: id, email, name: id, suspended: false, ...o });
const MIG = "20261221120000_workspace_directory.sql";

// ---------- migration (PGlite)
const P1 = "00000000-0000-4000-8000-0000000000a1", ADM = "00000000-0000-4000-8000-0000000000b1", COL = "00000000-0000-4000-8000-0000000000b2";
const db = await createLocalDb([MIG]);
await db.exec(`insert into public.profiles(id,name,email) values ('${ADM}','adm','adm@axion.com.br'),('${COL}','col','col@axion.com.br');
  insert into public.projects(id,code,name) values ('${P1}','P1','Proj1');
  insert into public.project_memberships(project_id,user_id,permission,status) values ('${P1}','${ADM}','ADMINISTRADOR','ACTIVE'),('${P1}','${COL}','COLABORADOR','ACTIVE');`);
const insU = (id, email, extra = "") => db.exec(`insert into public.workspace_directory_users(directory_id,primary_email,full_name${extra ? "," + extra.split("=")[0] : ""}) values ('${id}','${email}','${id}'${extra ? "," + extra.split("=")[1] : ""})`);
await check("migration: insere; e-mail e directory_id são únicos (conflito vira erro, não fusão)", async () => {
  await insU("d1", "ana@axion.com.br");
  await expectError(insU("d1", "outra@axion.com.br"), /unique|duplicate/i);
  await expectError(insU("d2", "ana@axion.com.br"), /unique|duplicate/i);
});
await check("migration: e-mail precisa ser minúsculo/sem espaços e ter @", async () => {
  await expectError(insU("d3", "Bia@axion.com.br"), /check|violates/i);
  await expectError(insU("d4", "semarroba"), /check|violates/i);
});
await check("RLS: administrador ativo lê o diretório; colaborador comum NÃO lê; sem usuário não lê", async () => {
  await insU("d5", "bia@axion.com.br");
  const a = await as(db, { role: "authenticated", uid: ADM }, () => db.query("select count(*)::int c from public.workspace_directory_users")); assert.ok(a.rows[0].c >= 2);
  const c = await as(db, { role: "authenticated", uid: COL }, () => db.query("select count(*)::int c from public.workspace_directory_users")); assert.equal(c.rows[0].c, 0);
  const n = await as(db, { role: "authenticated", uid: null }, () => db.query("select count(*)::int c from public.workspace_directory_users")); assert.equal(n.rows[0].c, 0);
});
await check("migration idempotente (reaplicar não duplica políticas)", async () => {
  await db.exec(readFileSync(path.join(migrationsDir, MIG), "utf8"));
  assert.equal((await db.query("select count(*)::int c from pg_policies where tablename='workspace_directory_users'")).rows[0].c, 1);
});

// ---------- conflitos de identidade
await check("conflito: mesmo directoryId com e-mails diferentes é sinalizado e bloqueia pré-cadastro (nenhuma linha escolhida)", () => {
  const r = R.reconcileDirectory({ users: [U("d1", "ana@axion.com.br"), U("d1", "ana.silva@axion.com.br")], profiles: [], domain: "axion.com.br" });
  assert.equal(r.conflicts.length, 2); assert.ok(r.conflicts.every((c) => c.kind === "MESMO_DIRECTORY_ID_EMAIL_DIFERENTE"));
  assert.equal(R.planPreRegistration(r.rows, ["ana@axion.com.br", "ana.silva@axion.com.br"]).toPreRegister.length, 0);
});
await check("conflito: dois perfis do ACC com o mesmo e-mail => PERFIL_AMBIGUO (não escolhe um)", () => {
  const r = R.reconcileDirectory({ users: [U("d1", "ana@axion.com.br")], profiles: [{ id: "p1", email: "ana@axion.com.br" }, { id: "p2", email: "Ana@axion.com.br" }], domain: "axion.com.br" });
  assert.equal(r.rows[0].conflict.kind, "PERFIL_AMBIGUO"); assert.equal(r.rows[0].matchedProfileId, null);
});
await check("perfil já ligado por directoryId prevalece sobre e-mail e não gera conflito", () => {
  const r = R.reconcileDirectory({ users: [U("d1", "ana@axion.com.br")], profiles: [{ id: "p1", email: "ana@axion.com.br", directoryId: "d1" }], domain: "axion.com.br" });
  assert.equal(r.rows[0].matchedProfileId, "p1"); assert.equal(r.conflicts.length, 0);
});

// ---------- carregador
const client = (res) => ({ from: () => { const q = { select: () => q, order: () => q, limit: () => q, then: (ok_) => ok_(res) }; return q; } });
const dirRow = (id, email, o = {}) => ({ directory_id: id, primary_email: email, full_name: id, department: null, job_title: null, suspended: false, source: "SYNTHETIC", last_seen_at: "2026-12-13T00:00:00Z", ...o });
await check("carga: vazio => VAZIO (explicado); módulo ausente => INDISPONIVEL; erro => ERRO; nunca 'sem colaboradores' silencioso", async () => {
  assert.equal((await L.loadDirectory(client({ data: [], error: null }), { domain: "axion.com.br", profiles: [] })).status, "VAZIO");
  assert.equal((await L.loadDirectory(client({ data: null, error: { code: "42P01", message: "x" } }), { domain: "axion.com.br", profiles: [] })).status, "INDISPONIVEL");
  assert.equal((await L.loadDirectory(client({ data: null, error: { code: "XX000", message: "x" } }), { domain: "axion.com.br", profiles: [] })).status, "ERRO");
});
await check("carga: OK reconcilia com perfis e devolve fonte/última leitura", async () => {
  const r = await L.loadDirectory(client({ data: [dirRow("d1", "ana@axion.com.br"), dirRow("d2", "bia@axion.com.br")], error: null }), { domain: "axion.com.br", profiles: [{ id: "p2", email: "bia@axion.com.br" }] });
  assert.equal(r.status, "OK"); assert.equal(r.source, "SYNTHETIC"); assert.equal(r.report.rows.find((x) => x.email === "bia@axion.com.br").state, "HABILITADO_NO_ACC");
});

// ---------- lote
const rep = R.reconcileDirectory({ users: [U("d1", "ana@axion.com.br", { title: "Eng" }), U("d2", "bia@axion.com.br"), U("d3", "caio@axion.com.br", { suspended: true }), U("d4", "dan@externo.com")], profiles: [{ id: "p2", email: "bia@axion.com.br" }], domain: "axion.com.br" });
const mkRpc = (calls, failFor = null) => async (a) => { calls.push(a); return a.p_email === failFor ? { error: { message: "RPC recusou" } } : { error: null }; };
await check("lote: pré-cadastra só quem pode; usa papel/área escolhidos; ignora suspenso/fora do domínio/já no ACC; nada concede acesso", async () => {
  const calls = []; const r = await B.runPreRegistrationBatch({ projectId: P1, rows: rep.rows, selectedEmails: ["ana@axion.com.br", "bia@axion.com.br", "caio@axion.com.br", "dan@externo.com", "fantasma@axion.com.br"], permission: "COLABORADOR", area: "ENGENHARIA", rpc: mkRpc(calls) });
  assert.equal(r.ok, true); assert.equal(r.staged, 1); assert.equal(r.grantsAccess, false); assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { p_project_id: P1, p_email: "ana@axion.com.br", p_name: "d1", p_job_title: "Eng", p_area: "ENGENHARIA", p_permission: "COLABORADOR" });
  assert.equal(r.items.filter((i) => i.outcome === "IGNORADO").length, 4);
});
await check("lote: ADMINISTRADOR, papel vazio, área inválida, seleção vazia e >50 são recusados SEM chamar a RPC", async () => {
  const calls = []; const base = { projectId: P1, rows: rep.rows, selectedEmails: ["ana@axion.com.br"], permission: "COLABORADOR", area: "ENGENHARIA", rpc: mkRpc(calls) };
  for (const o of [{ permission: "ADMINISTRADOR" }, { permission: "" }, { area: "XYZ" }, { selectedEmails: [] }, { selectedEmails: Array.from({ length: 51 }, (_, i) => `u${i}@axion.com.br`) }]) {
    const r = await B.runPreRegistrationBatch({ ...base, ...o }); assert.equal(r.ok, false, JSON.stringify(o)); assert.equal(r.staged, 0);
  }
  assert.equal(calls.length, 0);
});
await check("lote: falha de um item é isolada; os demais seguem; exceção da RPC vira FALHOU", async () => {
  const rows = R.reconcileDirectory({ users: [U("d1", "ana@axion.com.br"), U("d2", "bia@axion.com.br"), U("d3", "caio@axion.com.br")], profiles: [], domain: "axion.com.br" }).rows;
  const calls = []; const rpc = async (a) => { calls.push(a.p_email); if (a.p_email === "bia@axion.com.br") throw new Error("boom"); return a.p_email === "ana@axion.com.br" ? { error: { message: "RPC recusou" } } : { error: null }; };
  const r = await B.runPreRegistrationBatch({ projectId: P1, rows, selectedEmails: rows.map((x) => x.email), permission: "GERENTE", area: "COMERCIAL", rpc });
  assert.deepEqual(r.items.map((i) => i.outcome).sort(), ["FALHOU", "FALHOU", "PREPARADO"]); assert.equal(r.staged, 1); assert.equal(calls.length, 3);
});
await check("lote: idempotente — repetir depois que a pessoa ganhou perfil não chama a RPC de novo", async () => {
  const calls = []; const first = await B.runPreRegistrationBatch({ projectId: P1, rows: rep.rows, selectedEmails: ["ana@axion.com.br"], permission: "COLABORADOR", area: "ENGENHARIA", rpc: mkRpc(calls) }); assert.equal(first.staged, 1);
  const rep2 = R.reconcileDirectory({ users: [U("d1", "ana@axion.com.br")], profiles: [{ id: "p1", email: "ana@axion.com.br" }], domain: "axion.com.br" });
  const again = await B.runPreRegistrationBatch({ projectId: P1, rows: rep2.rows, selectedEmails: ["ana@axion.com.br"], permission: "COLABORADOR", area: "ENGENHARIA", rpc: mkRpc(calls) });
  assert.equal(again.staged, 0); assert.equal(calls.length, 1);
});

// ---------- estrutural (ação/tela)
await check("ação: só ADMINISTRADOR; recarrega o diretório no servidor; usa a RPC oficial; sem service-role/INSERT direto; sem escopo Google", () => {
  const a = src("apps/web/app/[projectId]/usuarios/actions.ts"); const i = a.indexOf("export async function preRegisterDirectorySelectionAction"); assert.ok(i > 0); const body = a.slice(i);
  assert.match(body, /permission !== "ADMINISTRADOR"/); assert.match(body, /loadDirectory\(supabase/); assert.match(body, /directory_stage_preregistration/); assert.doesNotMatch(body.slice(body.indexOf("preRegisterDirectorySelectionAction"), body.indexOf("confirmStagedPreRegistrationAction")), /rpc\("pre_register_project_member"/, "o lote NÃO pode chamar a RPC que cria convite"); assert.match(body, /directory_confirm_staged/);
  assert.ok(!/service_role|serviceRole|\.insert\(/.test(body)); for (const f of ["lib/directory/reconcile.ts", "lib/directory/preregister-batch.ts", "lib/directory/load-directory.ts"]) assert.ok(!/admin\.directory|googleapis|fetch\(/.test(src("apps/web/" + f)), f);
});
await check("tela: checkbox por linha desabilitado para não selecionáveis, 'selecionar todos', pesquisa, filtros, aviso 'não concede acesso', estados em texto", () => {
  const t = src("apps/web/components/users/directory-import-panel.tsx");
  for (const re of [/type="checkbox"/, /disabled=\{!isSelectable\(r\)\}/, /Selecionar todos/, /Pesquisar colaborador/, /não concede acesso/, /Conflito de identidade/, /Conta suspensa no diretório/, /name="permission"/, /name="area"/, /ADMINISTRADOR/]) { if (re.source === "ADMINISTRADOR") assert.ok(!re.test(t.replace(/ADMINISTRADOR não é permitido[^\n]*/, "").replace(/\/\/[^\n]*/g, "")), "papel ADMINISTRADOR não pode ser ofertado"); else assert.match(t, re); }
  assert.ok(src("apps/web/app/[projectId]/usuarios/page.tsx").includes("<DirectoryImportPanel"));
});
console.log(`\nR25 diretório integrado: ${ok} OK, ${fail} falha(s).`);
process.exit(fail ? 1 : 0);
