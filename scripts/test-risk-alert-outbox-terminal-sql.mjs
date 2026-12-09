// Estado FINAL da outbox de alertas quando a leitura prévia de markFailed falha (e quando o aceite do provedor não é gravado):
// store REAL (supabase-store.ts) sobre PostgreSQL descartável (PGlite) com TODAS as migrations do repositório (tabela, constraints
// e gatilho de entrega reais) e o CICLO REAL (runRiskAlertCycle). Sem governador: nenhuma deduplicação temporária participa do
// resultado. Sem rede, sem banco real, sem e-mail.
//
// Uso: node scripts/test-risk-alert-outbox-terminal-sql.mjs
import net from "node:net";
import { readFileSync, readdirSync } from "node:fs";
import { register } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const leaked = Object.keys(process.env).filter((k) => /^(SUPABASE_|NEXT_PUBLIC_SUPABASE|GOOGLE_(?!GMAIL_INBOUND_MAILBOX$)|ANTHROPIC_API_KEY|ELEVENLABS_|CRON_SECRET|ACC_RISK_ALERTS_|ACC_ALERT_)/.test(k));
if (leaked.length > 0) {
  console.error(`ABORTADO: credenciais/variáveis no ambiente (${leaked.join(", ")}). Rode com ambiente limpo.`);
  process.exit(2);
}
globalThis.fetch = async () => {
  throw new Error("NETWORK_BLOCKED");
};
net.Socket.prototype.connect = function blockedConnect() {
  throw new Error("NETWORK_BLOCKED");
};
process.env.ACC_WEEKLY_REPORTS_ENABLED = "true";
process.env.AXION_APP_BASE_URL = "https://acc-simulacao.invalid";
process.env.GOOGLE_GMAIL_INBOUND_MAILBOX = "crm@axion.com.br";
register("./ts-module-resolver.mjs", import.meta.url);
register("./lib/weg-alert-sim/hooks.mjs", import.meta.url);

const { runRiskAlertCycle } = await import("../apps/web/lib/risk-alerts/run-risk-alert-cycle");
const { createSupabaseRiskAlertStore } = await import("../apps/web/lib/risk-alerts/supabase-store");
const { FakeEmailProvider } = await import("../apps/web/lib/email/fake-email-provider");
const { EmailSendError } = await import("../apps/web/lib/email/email-provider");
const { classifyGmailSendError, formatGmailSendDiagnostic } = await import("../apps/web/lib/email/gmail-send-error");
const { createInMemoryRiskAlertStore } = await import("./lib/weg-alert-sim/in-memory-risk-alert-store.mjs");

// ------------------------------------------------------------------ banco descartável (mesmo stub de test-migrations-full-replay.mjs)
const PLATFORM = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}'::jsonb);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('app.uid', true), '')::uuid $$;
create function auth.role() returns text language sql stable as $$ select coalesce(nullif(current_setting('app.role', true), ''), 'anon') $$;
create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
create schema storage;
create table storage.buckets (id text primary key, name text, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text, owner uuid, metadata jsonb, created_at timestamptz default now());
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql immutable as $$ select string_to_array(name, '/') $$;
create schema if not exists extensions;
grant usage on schema public, auth, storage to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
`;
const here = path.dirname(fileURLToPath(import.meta.url));
const migrations = path.join(here, "..", "supabase", "migrations");
const db = new PGlite();
await db.exec(PLATFORM);
for (const file of readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort()) {
  await db.exec(readFileSync(path.join(migrations, file), "utf8").replace(/^﻿/, "").replace(/create extension if not exists pgcrypto[^;]*;/gi, ""));
}
// Só as chaves estrangeiras saem (o restante do mundo fica em memória); checks, únicos e o gatilho de entrega continuam valendo.
await db.exec(`do $$ declare c record; begin
  for c in select conname, conrelid::regclass as t from pg_constraint where contype = 'f' and conrelid in ('public.risk_alert_outbox'::regclass, 'public.audit_log_entries'::regclass)
  loop execute format('alter table %s drop constraint %I', c.t, c.conname); end loop;
end $$;`);

/** Falhas injetadas: read = leitura prévia de markFailed; acceptWrite = gravação do aceite; writes = qualquer UPDATE na outbox. */
const fault = { read: false, acceptWrite: false, writes: false };
let ledgerClock = new Date().toISOString();

/** Forma mínima do supabase-js sobre o PGlite (só o que os métodos reais usados aqui chamam). */
const client = {
  from(table) {
    const q = { cols: "*", patch: null, where: [], order: "", limit: "" };
    const filter = (build) => (q.where.push(build), api);
    const compare = (op) => (c, v) => filter((p) => (p.push(v), `${c} ${op} $${p.length}`));
    const run = async (sql, params) => {
      try {
        return { data: (await db.query(sql, params)).rows, error: null };
      } catch (error) {
        return { data: null, error: { message: String(error.message) } };
      }
    };
    const exec = async () => {
      const params = [];
      const where = () => (q.where.length ? ` where ${q.where.map((build) => build(params)).join(" and ")}` : "");
      if (q.patch) {
        if (table === "risk_alert_outbox" && (fault.writes || (fault.acceptWrite && q.patch.status === "SENT"))) return { data: null, error: { message: "escrita indisponível (injetada)" } };
        const set = Object.entries(q.patch).map(([k, v]) => (params.push(v), `${k} = $${params.length}`)).join(", ");
        return run(`update public.${table} set ${set}${where()} returning *`, params);
      }
      const filters = where();
      return run(`select ${q.cols} from public.${table}${filters}${q.order}${q.limit}`, params);
    };
    const write = (row, conflict) => {
      const full = table === "audit_log_entries" ? { ...row, occurred_at: ledgerClock } : row;
      const cols = Object.keys(full).filter((c) => full[c] !== undefined);
      return run(`insert into public.${table} (${cols.join(",")}) values (${cols.map((_, i) => `$${i + 1}`).join(",")})${conflict}`, cols.map((c) => full[c]));
    };
    const api = {
      select(cols) { if (!q.patch) q.cols = cols; return api; },
      update(patch) { q.patch = patch; return api; },
      insert: (row) => write(row, ""),
      upsert: (row, options) => write(row, ` on conflict (${options.onConflict}) do nothing`),
      eq: compare("="), neq: compare("<>"), lt: compare("<"), gte: compare(">="), like: compare("like"),
      in: (c, values) => filter((p) => (p.push(values), `${c} = any($${p.length})`)),
      or(expression) {
        const m = /^claimed_at\.is\.null,claimed_at\.lt\.(.+)$/.exec(expression);
        if (!m) throw new Error(`filtro não suportado: ${expression}`);
        return filter((p) => (p.push(m[1]), `(claimed_at is null or claimed_at < $${p.length})`));
      },
      is: (c) => filter(() => `${c} is null`),
      order(c) { q.order = ` order by ${c}`; return api; },
      limit(n) { q.limit = ` limit ${Number(n)}`; return api; },
      async maybeSingle() {
        if (table === "risk_alert_outbox" && fault.read && q.cols.includes("payload_summary")) return { data: null, error: { message: "leitura indisponível (injetada)" } };
        const r = await exec();
        return { data: r.data?.[0] ?? null, error: r.error };
      },
      then(resolve, reject) { return exec().then(resolve, reject); },
    };
    return api;
  },
};
const real = createSupabaseRiskAlertStore(client);

// ------------------------------------------------------------------ mundo do ciclo: 1 caso crítico => 1 e-mail
const PROJECT_ID = "00000000-0000-4000-8000-000000000001";
const CRM = "crm@axion.com.br";
const U = { RESP: "a1111111-0000-4000-8000-000000000011", GESTOR: "b2222222-0000-4000-8000-000000000012", DIR: "c3333333-0000-4000-8000-000000000013" };
const EMAIL = { [U.RESP]: "reynaldo@axion.com.br", [U.GESTOR]: "jaime.ramos@axion.com.br", [U.DIR]: "carlos.evandro@axion.com.br" };
const T0 = "2026-11-04T13:00:00.000Z";
const plusMin = (iso, m) => new Date(new Date(iso).getTime() + m * 60_000).toISOString();
const rule = (riskLevel, timeUnit) => ({
  id: `rule-${riskLevel}`, projectId: PROJECT_ID, riskLevel, area: null, timeUnit, assumeDeadlineValue: 1, respondDeadlineValue: null,
  completeDeadlineValue: null, escalation2AfterValue: 1, boardAfterValue: 1, notifyByEmail: true, requiresAcknowledgmentConfirmation: true,
  requiresDelayJustification: true, isDefault: false, active: true,
});
let worldSeq = 0;
function makeWorld() {
  const tag = (worldSeq += 1);
  const world = {
    projectId: PROJECT_ID,
    projectName: "[ENSAIO] Obra fictícia",
    config: {
      enabled: true, riskAlertsEnabled: true, pilotRecipientAllowlistUserIds: Object.values(U), senderDomain: "axion.com.br",
      severityMap: { MISSING_WEEKLY_SCHEDULE: "HIGH", MISSING_WEEKLY_REPORT_WORKBOOK: "HIGH", MISSING_S_CURVE: "MEDIUM" },
      pilotProjectConfirmedAt: T0, pilotDeliveryOverrideEmail: null,
    },
    matrixRules: [rule("LOW", "BUSINESS_DAYS"), rule("MEDIUM", "BUSINESS_DAYS"), rule("HIGH", "CLOCK_HOURS"), rule("CRITICAL", "CLOCK_HOURS")],
    areaResponsibles: [{
      id: "resp-ens", projectId: PROJECT_ID, area: "PLANEJAMENTO", responsibleDirectUserId: U.RESP, responsibleDirectInvitationId: null, responsibleDirectName: null,
      secondaryResponsibleUserId: null, secondaryResponsibleInvitationId: null, secondaryResponsibleName: null, escalation1UserId: U.GESTOR,
      escalation1InvitationId: null, escalation1Name: null, escalation2UserId: null, escalation2Name: null, boardUserId: U.DIR, boardInvitationId: null,
      boardName: null, updatedAt: T0,
    }],
    settings: null,
    recipients: new Map(Object.values(U).map((id) => [id, { userId: id, name: `Pessoa ${id.slice(-2)}`, email: EMAIL[id], membershipStatus: "ACTIVE" }])),
    senderMailbox: CRM,
    replyMailbox: CRM,
    sourceCases: [{
      sourceType: "SCHEDULE_COMPARISON", sourceId: `ens-${tag}`, area: "PLANEJAMENTO", riskLevel: "CRITICAL", title: "[ENSAIO] Risco crítico fictício",
      summary: "Desvio fictício.", impact: "Impacto fictício.", recommendation: "Ação fictícia.", fingerprint: `fp-${tag}`,
      originPath: "documentos?tab=registro-email", closed: false, reference: `ENS-${tag}`,
    }],
    legacyNoClaim: false,
  };
  const memory = createInMemoryRiskAlertStore(world);
  const outbox = ["enqueue", "listPendingRows", "loadOutboxRetryInfo", "claimOutbox", "markSent", "markFailed", "markSkipped"];
  return { world, store: { ...memory, ...Object.fromEntries(outbox.map((name) => [name, real[name]])) } };
}

/** Provedor simulado (transporte). `onFirstCall` roda com a linha já reivindicada, no instante da primeira chamada. */
function countingProvider(outcome, onFirstCall) {
  const calls = [];
  const fake = new FakeEmailProvider();
  return {
    calls,
    async send(input) {
      calls.push(input.governance?.dedupKey);
      if (calls.length === 1) await onFirstCall?.(input.governance?.dedupKey);
      // "busy-once": 429 na 1ª chamada (recusada sem aceitar), aceita depois.
      if (outcome === "accept" || (outcome === "busy-once" && calls.length > 1)) return fake.send(input);
      const http = (status, reason) => ({ response: { status, data: { error: { errors: [{ reason }] } }, headers: {} } });
      const transport = outcome === "timeout" ? { code: "ETIMEDOUT" } : outcome === "refused" ? http(403, "forbidden") : http(429, "rateLimitExceeded");
      const diagnostic = classifyGmailSendError(transport);
      throw new EmailSendError(`GmailEmailProvider: falha ao enviar via Gmail API. ${formatGmailSendDiagnostic(diagnostic)}`, { ...diagnostic });
    },
  };
}

async function withEnv(vars, fn) {
  const saved = { ...process.env };
  Object.assign(process.env, { ACC_PROJECT_PILOT_PROJECT_ID: PROJECT_ID, ACC_PROJECT_PILOT_SENDER: CRM, AXION_EMAIL_PROVIDER: "fake", ACC_OUTBOUND_MODE: "pilot", ACC_PILOT_RECIPIENT: CRM, ...vars });
  delete process.env.ACC_EMAIL_ONLY_RECIPIENT;
  try {
    return await fn();
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}
const expert = { answer: async () => ({ answerText: "Resposta simulada.", confidence: 0.5, requiresHumanReview: true }) };
const cycle = async (w, provider, nowIso) => {
  w.store.setClock(nowIso);
  ledgerClock = nowIso;
  return runRiskAlertCycle({ now: new Date(nowIso), store: w.store, provider, expert, dryRun: false });
};
const rowOf = async (key) => (await db.query("select id,status,failure_class,attempt_count,claimed_at,payload_summary,sent_at,provider_message_id,last_error from public.risk_alert_outbox where idempotency_key = $1", [key])).rows[0];
const markPayload = (key) => db.query(`update public.risk_alert_outbox set payload_summary = payload_summary || '{"marca":"original","governorBlocks":[{"attempt":0,"reason":"KILL_SWITCH"}]}'::jsonb where idempotency_key = $1`, [key]);
async function reset() {
  Object.assign(fault, { read: false, acceptWrite: false, writes: false });
  await db.exec("delete from public.risk_alert_outbox");
}

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await reset();
    await withEnv({}, fn);
    passed += 1;
    console.log(`OK   ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error instanceof Error ? error.message : error}`);
  }
}
const assert = (c, m = "asserção falhou") => {
  if (!c) throw new Error(m);
};

// ------------------------------------------------------------------ cenários
/** Envia no ciclo real com as falhas indicadas, avança além do lease com o banco recuperado e roda o ciclo de novo. */
async function terminalScenario(outcome, faults, expectedClass) {
  const w = makeWorld();
  let before = null;
  const provider = countingProvider(outcome, async (key) => {
    await markPayload(key);
    before = await rowOf(key);
    Object.assign(fault, faults);
  });
  await cycle(w, provider, T0);
  const key = provider.calls[0];
  assert(provider.calls.length === 1 && before?.attempt_count === 1 && before.claimed_at, `1ª passada: ${provider.calls.length} chamada(s)`);
  const after = await rowOf(key);
  assert(after.status === "FAILED" && after.failure_class === expectedClass, `estado ${after.status}/${after.failure_class}`);
  assert(after.attempt_count === 1 && after.claimed_at === null && after.last_error, `contador ${after.attempt_count}`);
  assert(JSON.stringify(after.payload_summary) === JSON.stringify(before.payload_summary) && after.payload_summary.marca === "original", "payload_summary alterado");
  Object.assign(fault, { read: false, acceptWrite: false, writes: false });
  await cycle(w, provider, plusMin(T0, 11));
  assert(provider.calls.filter((k) => k === key).length === 1, `reenviado: ${provider.calls.filter((k) => k === key).length} chamadas`);
  assert((await rowOf(key)).status === "FAILED", "linha mudou no 2º ciclo");
}

await check("timeout (classificador real do Gmail) com a leitura falhando: FAILED/UNCERTAIN, contador e payload intactos, 1 chamada após o lease", () =>
  terminalScenario("timeout", { read: true }, "UNCERTAIN"));
await check("recusa definitiva com a leitura falhando: FAILED/PERMANENT, contador e payload intactos, 1 chamada após o lease", () =>
  terminalScenario("refused", { read: true }, "PERMANENT"));
await check("provedor aceita e a gravação do aceite falha: FAILED/UNCERTAIN, 1 chamada após o lease", () =>
  terminalScenario("accept", { acceptWrite: true }, "UNCERTAIN"));
await check("provedor aceita, a gravação do aceite E a leitura falham: FAILED/UNCERTAIN, 1 chamada após o lease", () =>
  terminalScenario("accept", { acceptWrite: true, read: true }, "UNCERTAIN"));

await check("linha SENT nunca regride, com a leitura falhando (UNCERTAIN e PERMANENT)", async () => {
  const w = makeWorld();
  const provider = countingProvider("accept");
  await cycle(w, provider, T0);
  const key = provider.calls[0];
  const sent = await rowOf(key);
  assert(sent.status === "SENT", sent.status);
  fault.read = true;
  for (const failureClass of ["UNCERTAIN", "PERMANENT"]) {
    await w.store.markFailed(sent.id, "tarde demais", { attemptAlreadyClaimed: true, failureClass });
    assert(JSON.stringify(await rowOf(key)) === JSON.stringify(sent), `linha SENT alterada (${failureClass})`);
  }
});

await check("falha RECUPERÁVEL (429) com a leitura falhando: erro, linha liberada, contador e payload intactos; a retentativa continua valendo", async () => {
  const w = makeWorld();
  let before = null;
  const provider = countingProvider("busy-once", async (key) => {
    await markPayload(key);
    before = await rowOf(key);
    fault.read = true;
  });
  const outcome = await cycle(w, provider, T0).then(() => "ok", (error) => String(error.message));
  assert(/Falha ao ler a linha/.test(outcome), `ciclo: ${outcome}`);
  const key = provider.calls[0];
  const after = await rowOf(key);
  assert(after.status === "PENDING" && after.claimed_at === null && after.attempt_count === 1 && after.failure_class === "RETRYABLE", `${after.status}/${after.failure_class}`);
  assert(JSON.stringify(after.payload_summary) === JSON.stringify(before.payload_summary), "payload_summary alterado");
  fault.read = false;
  await cycle(w, provider, plusMin(T0, 11));
  assert(provider.calls.filter((k) => k === key).length === 2 && (await rowOf(key)).status === "SENT", `chamadas ${provider.calls.length}`);
});

// Nenhuma escrita na outbox depois da reivindicação: não há como saber o desfecho => nunca reenviar (inclusive a falha recuperável).
for (const [name, outcome] of [["provedor aceita", "accept"], ["timeout incerto", "timeout"], ["falha recuperável (429)", "busy-once"]]) {
  await check(`${name} e NENHUMA escrita funciona: após o prazo a linha vira FAILED/UNCERTAIN, sem 2ª chamada (+11 min e +25 h)`, async () => {
    const w = makeWorld();
    const provider = countingProvider(outcome, () => { fault.writes = true; });
    await cycle(w, provider, T0).catch(() => undefined);
    const key = provider.calls[0];
    fault.writes = false;
    for (const min of [11, 25 * 60]) await cycle(w, provider, plusMin(T0, min));
    const after = await rowOf(key);
    assert(provider.calls.filter((k) => k === key).length === 1, `chamadas ${provider.calls.filter((k) => k === key).length}`);
    assert(after.status === "FAILED" && after.failure_class === "UNCERTAIN" && after.attempt_count === 1, `${after.status}/${after.failure_class}`);
  });
}

console.log(`\n${passed} verificações OK, ${failed} falha(s).`);
await db.close();
process.exit(failed ? 1 : 0);
