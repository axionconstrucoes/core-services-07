// R25 — PostgreSQL REAL local (descartável, 127.0.0.1:55434): replay de TODAS as migrations (inclui as 5 aditivas da R25) e verificação adversarial de
// (A) seis pilares, (B) preparação/confirmação do pré-cadastro SEM ativação antecipada, (C) escrita governada de exigências/validações de seguro,
// (D) ciclo de vida das sugestões de revisão (A23), (E) RLS/isolamento entre projetos e (F) rollbacks R25 após uso. Dados 100% sintéticos. NÃO roda no CI.
// Uso: ACC_REALPG_URL=postgres://...@127.0.0.1:55434/postgres ACC_REALPG_PKG_DIR=<pasta com node_modules/pg> node scripts/test-r25-realpg.mjs  (sem URL: PULADO)
import { createRequire } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const url = process.env.ACC_REALPG_URL;
if (!url) { console.log("PULADO: defina ACC_REALPG_URL (PostgreSQL real local) e ACC_REALPG_PKG_DIR. Este teste não roda no CI."); process.exit(0); }
const U0 = new URL(url);
if (U0.hostname !== "127.0.0.1" || U0.port !== "55434") { console.error("RECUSADO: só aceito 127.0.0.1:55434 (PostgreSQL local de homologação)."); process.exit(2); }
const here = path.dirname(fileURLToPath(import.meta.url));
const pg = createRequire(path.join(process.env.ACC_REALPG_PKG_DIR ?? here, "x.js"))("pg");
const dir = path.join(here, "..", "supabase", "migrations");
const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
const rbDir = path.join(here, "..", "supabase", "rollbacks");
const PLATFORM = readFileSync(path.join(here, "test-migrations-full-replay.mjs"), "utf8").match(/const PLATFORM = `([\s\S]*?)`;/)[1];
const GOTRUE = `
create or replace function auth.uid() returns uuid language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
create or replace function auth.role() returns text language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'))::text $$;
create or replace function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim', true), ''), nullif(current_setting('request.jwt.claims', true), ''))::jsonb $$;
grant execute on function auth.uid(), auth.role(), auth.jwt() to anon, authenticated, service_role;`;
const platform = PLATFORM.replace(/^create role .*$/gm, "").replace(/^create function auth\.(uid|role|jwt)\(\).*$/gm, "-- stub removido") + "\n" + GOTRUE;

let passed = 0, failed = 0;
const open = [];
async function check(name, fn) {
  try { await fn(); console.log(`OK   ${name}`); passed += 1; }
  catch (e) { console.log(`FAIL ${name}\n     ${String(e.message).split("\n")[0].slice(0, 400)}`); failed += 1; }
  finally { while (open.length) await open.pop().end().catch(() => {}); }
}
const ok = (c, m) => { if (!c) throw new Error(m); };
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: esperado ${JSON.stringify(b)}, obtido ${JSON.stringify(a)}`); };
async function rejects(promise, pattern, label) {
  try { await promise; } catch (e) { ok(pattern.test(e.message), `${label}: erro inesperado: ${e.message}`); return; }
  throw new Error(`${label}: esperava erro ${pattern}, mas a operação passou`);
}

const admin = new pg.Client({ connectionString: url });
await admin.connect();
const version = (await admin.query("show server_version")).rows[0].server_version;
const dbName = `acc_r25_${Date.now().toString(36)}`;
await admin.query(`create database ${dbName} template template0 encoding 'UTF8' lc_collate 'C' lc_ctype 'C'`);
const dbUrl = (() => { const b = new URL(url); b.pathname = `/${dbName}`; return b.toString(); })();
for (const [role, extra] of [["anon", "nologin"], ["authenticated", "nologin"], ["service_role", "nologin bypassrls"]]) {
  await admin.query(`do $$ begin create role ${role} ${extra}; exception when duplicate_object then null; end $$`);
}
const su = new pg.Client({ connectionString: dbUrl });
await su.connect();
try {
  await su.query(platform);
  for (const f of files) {
    try { await su.query(readFileSync(path.join(dir, f), "utf8").replace(/^﻿/, "")); }
    catch (e) { console.log(`FAIL replay ${f}: ${e.message.split("\n")[0]}`); throw e; }
  }
  console.log(`PostgreSQL ${version}: ${files.length} migrations aplicadas — base ${dbName}`);

  const uid = (n) => `00000000-0000-4000-8000-${String(2500 + n).padStart(12, "0")}`;
  const PA = "10000000-0000-4000-8000-000000002500", PB = "10000000-0000-4000-8000-000000002501";
  const U = { ADM: 1, GER: 2, COL: 3, ADMB: 4, OUT: 5 };
  for (const n of Object.values(U)) {
    await su.query("insert into auth.users (id,email) values ($1,$2)", [uid(n), `r25-${n}@axion.com.br`]);
    await su.query("insert into public.profiles (id,name,email) values ($1,$2,$3) on conflict (id) do nothing", [uid(n), `R25 ${n}`, `r25-${n}@axion.com.br`]);
  }
  await su.query("insert into public.projects (id,name,code,client,location,start_date,baseline_end_date) values ($1,'Obra A','R25A','C','L','2026-01-01','2027-01-01'),($2,'Obra B','R25B','C','L','2026-01-01','2027-01-01')", [PA, PB]);
  const mem = (p, n, perm) => su.query("insert into public.project_memberships (project_id,user_id,permission,status) values ($1,$2,$3,'ACTIVE')", [p, uid(n), perm]);
  await mem(PA, U.ADM, "ADMINISTRADOR"); await mem(PA, U.GER, "GERENTE"); await mem(PA, U.COL, "COLABORADOR"); await mem(PB, U.ADMB, "ADMINISTRADOR");
  async function as(n, role = "authenticated") {
    const c = new pg.Client({ connectionString: dbUrl }); await c.connect(); open.push(c);
    await c.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify(n == null ? { role } : { sub: uid(n), role })]);
    await c.query(`set role ${role}`); return c;
  }
  const count = async (sql, p = []) => Number((await su.query(sql, p)).rows[0].n);

  // ------------------------------------------------------------------ A) seis pilares
  await check("A1) constraint de pilares do sinal de e-mail aceita os SEIS e recusa JURIDICO (catálogo real)", async () => {
    const def = (await su.query("select pg_get_constraintdef(c.oid) d from pg_constraint c where conrelid='public.email_risk_signals'::regclass and conname='email_risk_signals_pillar_six_check'")).rows[0]?.d ?? "";
    for (const p of ["PRAZO", "CUSTO", "SEGURANCA", "QUALIDADE", "SEGUROS", "PROCEDIMENTOS_ENTREGA"]) ok(def.includes(`'${p}'`), `falta ${p}`);
    ok(!def.includes("JURIDICO"), "JURIDICO não é pilar");
    eq(await count("select count(*)::int n from pg_constraint where conrelid='public.email_risk_signals'::regclass and conname='email_risk_signals_pillar_four_check'"), 0, "constraint antiga removida");
  });

  // ------------------------------------------------------------------ B) pré-cadastro sem ativação antecipada
  await check("B1) PREPARAR não cria convite, não cria vínculo, não altera perfil (nenhum privilégio concedido)", async () => {
    const a = await as(U.ADM);
    const inv0 = await count("select count(*)::int n from public.project_member_invitations"), mem0 = await count("select count(*)::int n from public.project_memberships");
    const r = await a.query("select public.directory_stage_preregistration($1,'nova.pessoa@axion.com.br','Nova Pessoa','Eng','ENGENHARIA','COLABORADOR') id", [PA]);
    ok(r.rows[0].id, "sem id");
    eq(await count("select count(*)::int n from public.project_member_invitations"), inv0, "convites inalterados");
    eq(await count("select count(*)::int n from public.project_memberships"), mem0, "vínculos inalterados");
    eq(await count("select count(*)::int n from public.workspace_directory_staged where status='PREPARADO'"), 1, "uma preparação aberta");
  });
  await check("B2) preparar duas vezes é idempotente (uma só preparação aberta); papel ADMINISTRADOR/LEITURA e área inválida recusados", async () => {
    const a = await as(U.ADM);
    await a.query("select public.directory_stage_preregistration($1,'nova.pessoa@axion.com.br','Nova Pessoa 2','Eng','COMERCIAL','GERENTE')", [PA]);
    eq(await count("select count(*)::int n from public.workspace_directory_staged where email='nova.pessoa@axion.com.br' and status='PREPARADO'"), 1, "uma aberta");
    eq((await su.query("select proposed_permission p from public.workspace_directory_staged where email='nova.pessoa@axion.com.br'")).rows[0].p, "GERENTE", "atualizou proposta");
    for (const perm of ["ADMINISTRADOR", "LEITURA", "GESTOR"]) await rejects(a.query("select public.directory_stage_preregistration($1,'x1@axion.com.br','X','t','ENGENHARIA',$2)", [PA, perm]), /não permitido em lote/i, `papel ${perm}`);
    await rejects(a.query("select public.directory_stage_preregistration($1,'x2@axion.com.br','X','t','AREA_INVENTADA','COLABORADOR')", [PA]), /Área inválida/i, "área");
    await rejects(a.query("select public.directory_stage_preregistration($1,'x3@externo.com','X','t','ENGENHARIA','COLABORADOR')", [PA]), /@axion\.com\.br/i, "domínio");
    await rejects(a.query("select public.directory_stage_preregistration($1,'r25-3@axion.com.br','X','t','ENGENHARIA','COLABORADOR')", [PA]), /JA_TEM_PERFIL/i, "perfil existente");
  });
  await check("B3) quem não é ADMINISTRADOR do projeto (gerente, colaborador, admin de OUTRO projeto, sem vínculo, anon) NÃO prepara nem confirma", async () => {
    const id = (await su.query("select id from public.workspace_directory_staged where email='nova.pessoa@axion.com.br'")).rows[0].id;
    for (const n of [U.GER, U.COL, U.ADMB, U.OUT]) {
      const c = await as(n);
      await rejects(c.query("select public.directory_stage_preregistration($1,'y@axion.com.br','Y','t','ENGENHARIA','COLABORADOR')", [PA]), /administradores/i, `preparar ${n}`);
      await rejects(c.query("select public.directory_confirm_staged($1)", [id]), /administradores/i, `confirmar ${n}`);
      await rejects(c.query("select public.directory_cancel_staged($1)", [id]), /administradores/i, `cancelar ${n}`);
      eq((await c.query("select count(*)::int n from public.workspace_directory_staged")).rows[0].n, 0, `RLS: ${n} não enxerga preparações`);
    }
    const an = await as(null, "anon");
    await rejects(an.query("select public.directory_confirm_staged($1)", [id]), /permission denied/i, "anon");
  });
  await check("B4) CONFIRMAR (uma pessoa, ação explícita) cria somente o convite PENDING; ainda NÃO há vínculo/perfil; reconfirmar é recusado", async () => {
    const a = await as(U.ADM);
    const id = (await su.query("select id from public.workspace_directory_staged where email='nova.pessoa@axion.com.br' and status='PREPARADO'")).rows[0].id;
    const mem0 = await count("select count(*)::int n from public.project_memberships");
    await a.query("select public.directory_confirm_staged($1)", [id]);
    const inv = (await su.query("select status, permission, area from public.project_member_invitations where email='nova.pessoa@axion.com.br' and project_id=$1", [PA])).rows[0];
    eq([inv.status, inv.permission], ["PENDING", "GERENTE"], "convite pendente");
    eq(await count("select count(*)::int n from public.project_memberships"), mem0, "nenhum vínculo criado");
    eq(await count("select count(*)::int n from public.profiles where lower(email)='nova.pessoa@axion.com.br'"), 0, "nenhum perfil criado");
    await rejects(a.query("select public.directory_confirm_staged($1)", [id]), /PREPARACAO_NAO_ABERTA/, "reconfirmar");
    eq((await su.query("select status from public.workspace_directory_staged where id=$1", [id])).rows[0].status, "CONFIRMADO", "status");
  });
  await check("B5) cancelar preparação não cria convite; RLS do diretório: administrador lê, colaborador não", async () => {
    const a = await as(U.ADM);
    const id = (await a.query("select public.directory_stage_preregistration($1,'cancelar@axion.com.br','C','t','ENGENHARIA','COLABORADOR') id", [PA])).rows[0].id;
    await a.query("select public.directory_cancel_staged($1)", [id]);
    eq(await count("select count(*)::int n from public.project_member_invitations where email='cancelar@axion.com.br'"), 0, "sem convite");
    await su.query("insert into public.workspace_directory_users (directory_id,primary_email,full_name) values ('d-r25','dir@axion.com.br','Dir')");
    eq((await a.query("select count(*)::int n from public.workspace_directory_users")).rows[0].n, 1, "admin lê");
    const col = await as(U.COL); eq((await col.query("select count(*)::int n from public.workspace_directory_users")).rows[0].n, 0, "colaborador não lê");
  });

  // ------------------------------------------------------------------ C) seguros: escrita governada
  const reqArgs = (clause = "Cl. 12.1", ref = "Contrato p.12") => [PA, "SEGURO_GARANTIA_EXECUTANTE", clause, null, ref, 100000, null, null, "2026-01-10", null, null, null, null, null];
  const SAVE = "select public.insurance_requirement_save($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) id";
  let reqId;
  await check("C1) gerente cadastra RASCUNHO com cláusula e fonte; colaborador/outro projeto/sem vínculo não; sem cláusula ou sem fonte é recusado", async () => {
    const g = await as(U.GER);
    reqId = (await g.query(SAVE, reqArgs())).rows[0].id;
    eq((await su.query("select status from public.insurance_requirements where id=$1", [reqId])).rows[0].status, "RASCUNHO", "rascunho");
    for (const n of [U.COL, U.ADMB, U.OUT]) await rejects((await as(n)).query(SAVE, reqArgs()), /gerentes\/administradores/i, `cadastro ${n}`);
    await rejects(g.query(SAVE, reqArgs("   ")), /CLAUSULA_OBRIGATORIA/, "sem cláusula");
    await rejects(g.query(SAVE, reqArgs("Cl. 9", "  ")), /FONTE_OBRIGATORIA/, "sem fonte");
    await rejects(g.query("insert into public.insurance_requirements (project_id,modality,clause_ref,source_ref) values ($1,'RC_GERAL','c','s')", [PA]), /permission denied/i, "insert direto");
  });
  await check("C2) rascunho NÃO conta (loader só lê CONFIRMADA); só ADMINISTRADOR confirma; gerente é recusado", async () => {
    const g = await as(U.GER); await rejects(g.query("select public.insurance_requirement_confirm($1)", [reqId]), /administradores/i, "gerente confirma");
    const a = await as(U.ADM);
    eq((await a.query("select count(*)::int n from public.insurance_requirements where status='CONFIRMADA'")).rows[0].n, 0, "nenhuma confirmada ainda");
    eq((await a.query("select public.insurance_requirement_confirm($1) r", [reqId])).rows[0].r, "CONFIRMADA", "confirmou");
    const row = (await su.query("select confirmed_by, confirmed_at from public.insurance_requirements where id=$1", [reqId])).rows[0];
    eq(row.confirmed_by, uid(U.ADM), "confirmador"); ok(row.confirmed_at, "data");
    await rejects(a.query("select public.insurance_requirement_confirm($1)", [reqId]), /EXIGENCIA_NAO_RASCUNHO/, "reconfirmar");
  });
  await check("C3) exigência CONFIRMADA não é sobrescrita; revogar exige ADMINISTRADOR e motivo; após revogar permite nova versão", async () => {
    const g = await as(U.GER); await rejects(g.query(SAVE, reqArgs()), /EXIGENCIA_CONFIRMADA/, "sobrescrever confirmada");
    await rejects(g.query("select public.insurance_requirement_revoke($1,'motivo longo')", [reqId]), /administradores/i, "gerente revoga");
    const a = await as(U.ADM);
    await rejects(a.query("select public.insurance_requirement_revoke($1,'x')", [reqId]), /Motivo/i, "sem motivo");
    await a.query("select public.insurance_requirement_revoke($1,'cláusula substituída por aditivo')", [reqId]);
    const nv = (await g.query(SAVE, reqArgs("Cl. 12.1", "Aditivo 1 p.3"))).rows[0].id; ok(nv !== reqId, "nova versão");
  });
  await check("C4) validação de apólice: gerente valida; colaborador/outro projeto não; revalidar revoga a anterior; apólice de outro projeto inacessível", async () => {
    const pol = (await su.query("insert into public.insurance_policies (project_id,modality,insurer_name,source_ref,status) values ($1,'RC_GERAL','Seg','ref','VIGENTE') returning id", [PA])).rows[0].id;
    const g = await as(U.GER);
    const v1 = (await g.query("select public.insurance_policy_validate($1,'conferida') id", [pol])).rows[0].id;
    await rejects((await as(U.COL)).query("select public.insurance_policy_validate($1,'x')", [pol]), /gerentes\/administradores/i, "colaborador");
    await rejects((await as(U.ADMB)).query("select public.insurance_policy_validate($1,'x')", [pol]), /gerentes\/administradores/i, "outro projeto");
    const v2 = (await g.query("select public.insurance_policy_validate($1,'reconferida') id", [pol])).rows[0].id;
    eq(await count("select count(*)::int n from public.insurance_policy_validations where policy_id=$1 and revoked_at is null", [pol]), 1, "só uma vigente");
    eq((await su.query("select revoked_at is not null r from public.insurance_policy_validations where id=$1", [v1])).rows[0].r, true, "anterior revogada");
    await g.query("select public.insurance_policy_validation_revoke($1)", [v2]);
    await rejects(g.query("select public.insurance_policy_validation_revoke($1)", [v2]), /VALIDACAO_JA_REVOGADA/, "dupla revogação");
  });
  const docOf = async (project, title = "Doc sintético") => (await su.query("insert into public.documents (project_id,kind,title) values ($1,'ESPECIFICACAO',$2) returning id", [project, title])).rows[0].id;
  const mkPolicy = async (project, extra = {}) => (await su.query("insert into public.insurance_policies (project_id,modality,insurer_name,source_ref,status,coverage_start,coverage_end,max_amount) values ($1,$2,'Seg Sintética','apólice sintética de teste',$3,'2026-01-10','2027-01-09',$4) returning id", [project, extra.modality ?? "RC_GERAL", extra.status ?? "VIGENTE", extra.amount ?? 100000])).rows[0].id;
  await check("C6) validação VERSIONADA: grava hash/versão/parâmetros aprovados; alteração MATERIAL da apólice invalida (is_current=false) e exige nova validação", async () => {
    const pol = await mkPolicy(PA); const g = await as(U.GER);
    const vid = (await g.query("select public.insurance_policy_validate($1,'conferida') id", [pol])).rows[0].id;
    const row = (await su.query("select content_hash, policy_version_no, approved_params from public.insurance_policy_validations where id=$1", [vid])).rows[0];
    ok(/^[0-9a-f]{64}$/.test(row.content_hash), "hash sha256"); eq(row.approved_params.amount, 100000, "parâmetro aprovado");
    const st1 = (await g.query("select * from public.insurance_policy_validations_status($1) where policy_id=$2", [PA, pol])).rows[0]; eq(st1.is_current, true, "atual");
    await su.query("update public.insurance_policies set max_amount=50000 where id=$1", [pol]);
    const st2 = (await g.query("select * from public.insurance_policy_validations_status($1) where policy_id=$2", [PA, pol])).rows[0]; eq(st2.is_current, false, "alteração material invalida");
    await g.query("select public.insurance_policy_validate($1,'revalidada')", [pol]);
    eq((await g.query("select is_current from public.insurance_policy_validations_status($1) where policy_id=$2", [PA, pol])).rows[0].is_current, true, "nova validação vale");
    await su.query("insert into public.insurance_policy_clauses (project_id,policy_id,kind,title,source_ref) values ($1,$2,'COBERTURA','Danos materiais','apólice p.2')", [PA, pol]);
    eq((await g.query("select is_current from public.insurance_policy_validations_status($1) where policy_id=$2", [PA, pol])).rows[0].is_current, false, "nova cobertura também invalida");
  });
  await check("C7) concorrência: 6 validações simultâneas da mesma apólice => exatamente UMA ativa; histórico preservado", async () => {
    const pol = await mkPolicy(PA); const cs = await Promise.all(Array.from({ length: 6 }, () => as(U.GER)));
    const rs = await Promise.allSettled(cs.map((c) => c.query("select public.insurance_policy_validate($1,'corrida')", [pol])));
    ok(rs.every((r) => r.status === "fulfilled"), `falhas: ${rs.filter((r) => r.status === "rejected").map((r) => r.reason.message).join(";")}`);
    eq(await count("select count(*)::int n from public.insurance_policy_validations where policy_id=$1 and revoked_at is null", [pol]), 1, "uma ativa");
    eq(await count("select count(*)::int n from public.insurance_policy_validations where policy_id=$1", [pol]), 6, "histórico");
    await rejects(su.query("insert into public.insurance_policy_validations (project_id,policy_id,validated_by) values ($1,$2,$3)", [PA, pol, uid(U.GER)]), /one_active|duplicate key/i, "segunda ativa direta");
  });
  await check("C8) integridade projeto×apólice×documento: FK composta, documento de outro projeto e apólice não validável", async () => {
    const pol = await mkPolicy(PA);
    await rejects(su.query("insert into public.insurance_policy_validations (project_id,policy_id,validated_by) values ($1,$2,$3)", [PB, pol, uid(U.ADMB)]), /foreign key|policy_project_fk/i, "validação com projeto trocado");
    const docB = await docOf(PB);
    await rejects(su.query("insert into public.insurance_policies (project_id,modality,insurer_name,source_document_id) values ($1,'RC_GERAL','x',$2)", [PA, docB]), /DOCUMENTO_DE_OUTRO_PROJETO/, "apólice com documento de outro projeto");
    await rejects(su.query("insert into public.insurance_requirements (project_id,modality,clause_ref,source_document_id) values ($1,'RC_GERAL','Cl. X',$2)", [PA, docB]), /DOCUMENTO_DE_OUTRO_PROJETO/, "exigência com documento de outro projeto");
    const docA = await docOf(PA); await su.query("insert into public.insurance_requirements (project_id,modality,clause_ref,source_document_id) values ($1,'RC_GERAL','Cl. Y',$2)", [PA, docA]);
    const rasc = await mkPolicy(PA, { status: "RASCUNHO" }); await rejects((await as(U.GER)).query("select public.insurance_policy_validate($1,'x')", [rasc]), /APOLICE_NAO_VALIDAVEL/, "rascunho");
    await rejects((await as(U.ADMB)).query("select * from public.insurance_policy_validations_status($1)", [PA]), /Sem acesso/, "status de outro projeto");
  });
  await check("C5) isolamento: usuário de OUTRO projeto não lê exigências nem validações", async () => {
    const b = await as(U.ADMB);
    eq((await b.query("select count(*)::int n from public.insurance_requirements")).rows[0].n, 0, "exigências");
    eq((await b.query("select count(*)::int n from public.insurance_policy_validations")).rows[0].n, 0, "validações");
    ok((await (await as(U.GER)).query("select count(*)::int n from public.insurance_requirements")).rows[0].n >= 1, "gerente de PA lê as suas");
  });

  // ------------------------------------------------------------------ D) sugestões de revisão (A23)
  const H = (c) => c.repeat(64);
let seq = 0;
  let sheetId;
  const mkSheet = async (data, status = "HUMAN_VALIDATED") => {
    const em = (await su.query("insert into public.emails (project_id, from_address, to_address, subject, sent_at, snippet) values ($1,'a@b.com','obra@axion.com.br','rel', now(),'s') returning id", [PA])).rows[0].id;
    const at = (await su.query(`insert into public.email_attachments (project_id,email_id,gmail_message_id,gmail_thread_id,gmail_attachment_id,original_file_name,mime_type,file_size_bytes,sha256_hash,storage_bucket,storage_path,received_at)
      values ($1,$2,'m','t','a','rel.xlsx','application/vnd.ms-excel',10,$3,'b',$4, now()) returning id`, [PA, em, (++seq).toString(16).padStart(64, "0"), `p/${seq}.xlsx`])).rows[0].id;
    const wb = (await su.query(`insert into public.weekly_report_workbooks (project_id,email_id,email_attachment_id,file_sha256,file_name,mime_type,file_size_bytes,detected_format,extraction_method,status)
      values ($1,$2,$3,$4,'rel.xlsx','application/vnd.ms-excel',10,'XLSX','x','EXTRACTED') returning id`, [PA, em, at, H("a")])).rows[0].id;
    return (await su.query(`insert into public.weekly_report_sheets (workbook_id,project_id,category,status,extraction_method,data,expert_id,alerts)
      values ($1,$2,'CURVA_S',$3,'human',$4::jsonb,'planning-director','[{"code":"REVIEW_SUGGESTION_PENDING","severity":"WARNING"},{"code":"OUTRO","severity":"INFO"}]'::jsonb) returning id`, [wb, PA, status, JSON.stringify(data)])).rows[0].id;
  };
  const reg = (c, sid, h, data) => c.query("select * from public.weekly_review_suggestion_register($1,$2,$3::jsonb,$4)", [sid, h, JSON.stringify(data), ["avanco"]]);
  await check("D1) registrar é idempotente (mesma leitura = mesma sugestão ATIVA); só service_role executa (authenticated/anon não)", async () => {
    sheetId = await mkSheet({ avanco: 10 });
    const sv = await as(null, "service_role");
    const a = (await reg(sv, sheetId, H("b"), { avanco: 20 })).rows[0]; const b = (await reg(sv, sheetId, H("b"), { avanco: 20 })).rows[0];
    eq([a.status, b.status, a.id === b.id], ["ATIVA", "ATIVA", true], "idempotente");
    eq(await count("select count(*)::int n from public.weekly_report_review_suggestions where sheet_id=$1", [sheetId]), 1, "uma linha");
    await rejects(reg(await as(U.ADM), sheetId, H("c"), { avanco: 30 }), /permission denied/i, "authenticated");
    await rejects(reg(await as(null, "anon"), sheetId, H("c"), { avanco: 30 }), /permission denied/i, "anon");
  });
  await check("D2) nova leitura diferente SUBSTITUI a ativa (histórico preservado); valor validado nunca muda sozinho", async () => {
    const sv = await as(null, "service_role");
    const r = (await reg(sv, sheetId, H("c"), { avanco: 30 })).rows[0]; eq(r.status, "ATIVA", "nova ativa");
    eq(await count("select count(*)::int n from public.weekly_report_review_suggestions where sheet_id=$1 and status='ATIVA'", [sheetId]), 1, "só uma ativa");
    eq(await count("select count(*)::int n from public.weekly_report_review_suggestions where sheet_id=$1 and status='SUBSTITUIDA'", [sheetId]), 1, "uma substituída");
    eq((await su.query("select data from public.weekly_report_sheets where id=$1", [sheetId])).rows[0].data, { avanco: 10 }, "validado intacto");
  });
  await check("D3) leitura igual ao validado RESOLVE a ativa; só abas HUMAN_VALIDATED recebem sugestão", async () => {
    const sv = await as(null, "service_role");
    await reg(sv, sheetId, H("d"), { avanco: 10 });
    eq(await count("select count(*)::int n from public.weekly_report_review_suggestions where sheet_id=$1 and status='ATIVA'", [sheetId]), 0, "nenhuma ativa");
    eq(await count("select count(*)::int n from public.weekly_report_review_suggestions where sheet_id=$1 and status='RESOLVIDA'", [sheetId]), 1, "resolvida");
    const s2 = await mkSheet({ x: 1 }, "EXTRACTED"); await rejects(reg(sv, s2, H("e"), { x: 2 }), /SHEET_NOT_VALIDATED/, "aba não validada");
  });
  await check("D4) REJEITAR exige gerente+ e motivo; persiste decisão, remove o alerta e NÃO reabre quando a mesma leitura reaparece", async () => {
    const sv = await as(null, "service_role"); const s = await mkSheet({ v: 1 });
    const id = (await reg(sv, s, H("f"), { v: 2 })).rows[0].id;
    await rejects((await as(U.COL)).query("select public.weekly_review_suggestion_decide($1,'REJEITAR','motivo longo')", [id]), /gerentes/i, "colaborador");
    await rejects((await as(U.ADMB)).query("select public.weekly_review_suggestion_decide($1,'REJEITAR','motivo longo')", [id]), /gerentes/i, "outro projeto");
    const g = await as(U.GER);
    await rejects(g.query("select public.weekly_review_suggestion_decide($1,'REJEITAR','x')", [id]), /Motivo/i, "sem motivo");
    eq((await g.query("select public.weekly_review_suggestion_decide($1,'REJEITAR','leitura nova está errada') r", [id])).rows[0].r, "REJEITADA", "rejeitada");
    const row = (await su.query("select status, decided_by, decision_note from public.weekly_report_review_suggestions where id=$1", [id])).rows[0];
    eq([row.status, row.decided_by], ["REJEITADA", uid(U.GER)], "persistido");
    const alerts = (await su.query("select alerts from public.weekly_report_sheets where id=$1", [s])).rows[0].alerts; eq(alerts.map((a) => a.code), ["OUTRO"], "alerta removido, outros preservados");
    const again = (await reg(sv, s, H("f"), { v: 2 })).rows[0]; eq(again.status, "REJEITADA", "não reabre");
    await rejects(g.query("select public.weekly_review_suggestion_decide($1,'ACEITAR',null)", [id]), /SUGESTAO_NAO_ATIVA/, "decidir de novo");
    ok(await count("select count(*)::int n from public.weekly_report_review_suggestion_events where suggestion_id=$1", [id]) >= 2, "histórico (criada+rejeitada)");
    eq((await su.query("select data from public.weekly_report_sheets where id=$1", [s])).rows[0].data, { v: 1 }, "valor validado preservado");
  });
  await check("D5) ACEITAR atualiza o valor validado com autoria, remove o alerta e registra histórico", async () => {
    const sv = await as(null, "service_role"); const s = await mkSheet({ v: 1 });
    const id = (await reg(sv, s, H("1"), { v: 5 })).rows[0].id;
    const a = await as(U.ADM); eq((await a.query("select public.weekly_review_suggestion_decide($1,'ACEITAR','confere com o relatório') r", [id])).rows[0].r, "ACEITA", "aceita");
    const sh = (await su.query("select data, mapped_by_user_id, alerts from public.weekly_report_sheets where id=$1", [s])).rows[0];
    eq([sh.data, sh.mapped_by_user_id], [{ v: 5 }, uid(U.ADM)], "valor e autoria"); eq(sh.alerts.map((x) => x.code), ["OUTRO"], "alerta removido");
    eq((await reg(sv, s, H("1"), { v: 5 })).rows.length, 0, "leitura agora igual ao validado: nada a sugerir");
  });
  await check("D6) valor validado mudou depois da sugestão => decidir INVALIDA (não aplica dado velho)", async () => {
    const sv = await as(null, "service_role"); const s = await mkSheet({ v: 1 });
    const id = (await reg(sv, s, H("2"), { v: 7 })).rows[0].id;
    await su.query("update public.weekly_report_sheets set data='{\"v\": 99}'::jsonb where id=$1", [s]);
    eq((await (await as(U.ADM)).query("select public.weekly_review_suggestion_decide($1,'ACEITAR',null) r", [id])).rows[0].r, "INVALIDADA", "invalidada");
    eq((await su.query("select data from public.weekly_report_sheets where id=$1", [s])).rows[0].data, { v: 99 }, "dado não sobrescrito");
  });
  await check("D7) concorrência: 5 registros simultâneos da mesma leitura => 1 sugestão ativa (sem duplicata)", async () => {
    const s = await mkSheet({ v: 1 });
    const cs = await Promise.all(Array.from({ length: 5 }, () => as(null, "service_role")));
    const rs = await Promise.allSettled(cs.map((c) => reg(c, s, H("3"), { v: 8 })));
    ok(rs.every((r) => r.status === "fulfilled"), `falhas: ${rs.filter((r) => r.status === "rejected").map((r) => r.reason.message).join(";")}`);
    eq(await count("select count(*)::int n from public.weekly_report_review_suggestions where sheet_id=$1", [s]), 1, "uma linha");
  });
  await check("D8) isolamento: usuário de outro projeto não lê sugestões nem histórico", async () => {
    const b = await as(U.ADMB);
    eq((await b.query("select count(*)::int n from public.weekly_report_review_suggestions")).rows[0].n, 0, "sugestões");
    eq((await b.query("select count(*)::int n from public.weekly_report_review_suggestion_events")).rows[0].n, 0, "eventos");
    ok((await (await as(U.COL)).query("select count(*)::int n from public.weekly_report_review_suggestions")).rows[0].n > 0, "membro de PA lê");
  });

  // ------------------------------------------------------------------ E) funções SECURITY DEFINER das migrations R25
  await check("E1) toda função R25 é SECURITY DEFINER com search_path fixo e não é executável por anon/public", async () => {
    const names = ["directory_stage_preregistration", "directory_confirm_staged", "directory_cancel_staged", "weekly_review_suggestion_register", "weekly_review_suggestion_decide",
      "insurance_requirement_save", "insurance_requirement_confirm", "insurance_requirement_revoke", "insurance_policy_validate", "insurance_policy_validation_revoke"];
    const f = (await su.query(`select p.proname, p.prosecdef, p.proconfig,
        has_function_privilege('anon', p.oid, 'execute') anon_x, has_function_privilege('public', p.oid, 'execute') pub_x
      from pg_proc p where p.pronamespace='public'::regnamespace and p.proname = any($1)`, [names])).rows;
    eq(f.length, names.length, "todas existem");
    for (const r of f) { ok(r.prosecdef, `${r.proname} sem security definer`); ok(JSON.stringify(r.proconfig).includes("search_path="), `${r.proname} sem search_path`); ok(!r.anon_x && !r.pub_x, `${r.proname} executável por anon/public`); }
  });

  // ------------------------------------------------------------------ F) rollbacks R25 após uso
  await check("F1) rollbacks R25 RECUSAM com dados (ROLLBACK_BLOCKED) e não apagam nada", async () => {
    for (const f of ["20261221100000_insurance_requirements", "20261221120000_workspace_directory", "20261221130000_directory_staging", "20261221131000_weekly_review_suggestions", "20261221132000_insurance_requirement_write_paths"]) {
      const c = new pg.Client({ connectionString: dbUrl }); await c.connect(); open.push(c);
      await rejects(c.query(readFileSync(path.join(rbDir, `${f}.rollback.sql`), "utf8")), /ROLLBACK_BLOCKED/, f);
      await c.query("rollback").catch(() => {});
    }
    ok(await count("select count(*)::int n from public.insurance_requirements") >= 1 && await count("select count(*)::int n from public.workspace_directory_users") >= 1, "dados preservados");
  });
} finally {
  for (const c of open) await c.end().catch(() => {});
  await su.end().catch(() => {});
  await admin.query(`drop database if exists ${dbName} with (force)`).catch(() => {});
  await admin.end().catch(() => {});
}
console.log(`\nRESULTADO: ${passed} passaram, ${failed} falharam (base ${dbName} apagada)`);
process.exit(failed > 0 ? 1 : 0);
