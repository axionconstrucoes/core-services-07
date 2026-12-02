// Testes do estado por caixa / circuit breaker do Gmail (incidente de 01/12/2026: HTTP 429 rateLimitExceeded em todas
// as execuções do Gmail Inbound Sync). Sem Gmail, Supabase ou rede reais: erros são GaxiosError REAIS e o banco é
// simulado em memória (o "banco" sobrevive entre "processos" = chamadas independentes, como no GitHub Actions).
//
// Uso: node scripts/test-gmail-rate-limit.mjs

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GaxiosError } from "gaxios";
import {
  DASHBOARD_MESSAGES,
  DEFAULT_BACKOFF_MS,
  GMAIL_RETRY_CONFIG,
  MAILBOX_STATES,
  MAX_BACKOFF_MS,
  MAX_EXPONENTIAL_BACKOFF_MS,
  RATE_LIMIT_ACTION,
  RECOVERED_ACTION,
  SAFETY_MARGIN_MS,
  SHARED_SCOPE,
  classifyGmailError,
  computeNextAttempt,
  computeRetryAfter,
  exponentialBackoffMs,
  formatBrasilia,
  isGmailRateLimitError,
  readMailboxState,
  readRateLimitGate,
  recordMailboxFailure,
  recordMailboxRecovery,
} from "./lib/gmail-rate-limit.mjs";
import { computeExitCode, processMessageRows } from "./lib/gmail-ata-processing.mjs";

register("./ts-module-resolver.mjs", import.meta.url);
const { ingestEmailAttachmentsForMessage } = await import("../apps/web/lib/email/attachments/ingest-email-attachments");

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (relative) => readFileSync(path.join(here, "..", relative), "utf8");

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`OK   ${name}`);
    passed += 1;
  } catch (error) {
    console.log(`FAIL ${name}`);
    console.log(`     ${error.message}`);
    failed += 1;
  }
}

function gaxiosError(status, message, reason, headers = {}, oauthError = null) {
  const data = oauthError
    ? { error: oauthError, error_description: "Token has been expired or revoked." }
    : { error: { code: status, message, errors: reason ? [{ message, domain: "usageLimits", reason }] : [] } };
  const config = { url: "https://gmail.googleapis.com/gmail/v1/users/me/profile", responseType: "json" };
  const error = new GaxiosError(message, config, { status, data, headers, config, statusText: "" });
  if (reason) error.errors = [{ message, domain: "usageLimits", reason }];
  return error;
}

const NOW = new Date("2026-12-01T14:17:24.432Z");
const MIN = 60 * 1000;
const REAL_429 = gaxiosError(429, "User-rate limit exceeded.  Retry after 2026-12-01T14:32:24.432Z", "rateLimitExceeded");
const NO_JITTER = () => 0;

// ---------------------------------------------------------------- classificação (401, 403, 429, 5xx, timeout)
await check("classifica 429, 403 de cota, cota compartilhada, 401/invalid_grant, 403 de permissão, 5xx, timeout", () => {
  assert.equal(classifyGmailError(REAL_429), "RATE_LIMIT");
  assert.equal(classifyGmailError(gaxiosError(403, "User Rate Limit Exceeded", "userRateLimitExceeded")), "RATE_LIMIT");
  assert.equal(classifyGmailError(gaxiosError(403, "Daily Limit Exceeded", "dailyLimitExceeded")), "SHARED_QUOTA");
  assert.equal(classifyGmailError(gaxiosError(429, "Quota exceeded", "quotaExceeded")), "SHARED_QUOTA");
  assert.equal(classifyGmailError(gaxiosError(401, "Invalid Credentials", "authError")), "AUTH");
  assert.equal(classifyGmailError(gaxiosError(400, "invalid_grant", null, {}, "invalid_grant")), "AUTH");
  assert.equal(classifyGmailError(gaxiosError(403, "Insufficient Permission", "insufficientPermissions")), "PERMISSION");
  assert.equal(classifyGmailError(gaxiosError(503, "Backend Error", "backendError")), "SERVER");
  assert.equal(classifyGmailError(Object.assign(new Error("socket"), { code: "ETIMEDOUT" })), "TIMEOUT");
  assert.equal(classifyGmailError(Object.assign(new Error("aborted"), { name: "AbortError" })), "TIMEOUT");
  assert.equal(isGmailRateLimitError(gaxiosError(403, "Insufficient Permission", "insufficientPermissions")), false);
  assert.equal(isGmailRateLimitError(gaxiosError(404, "Not Found")), false);
});

// ---------------------------------------------------------------- horário de nova tentativa
await check("horário no corpo do erro (formato real de 01/12) + margem de 2 min", () => {
  assert.equal(computeRetryAfter(REAL_429, NOW).toISOString(),
    new Date(Date.parse("2026-12-01T14:32:24.432Z") + SAFETY_MARGIN_MS).toISOString());
});

await check("Retry-After em segundos", () => {
  const error = gaxiosError(429, "Too Many Requests", "rateLimitExceeded", { "retry-after": "1800" });
  const { nextAttemptAt, googleRetryAfter } = computeNextAttempt(error, { now: NOW, random: NO_JITTER });
  assert.equal(googleRetryAfter.getTime(), NOW.getTime() + 1800_000);
  assert.equal(nextAttemptAt.getTime(), NOW.getTime() + 1800_000 + SAFETY_MARGIN_MS);
});

await check("Retry-After como data HTTP", () => {
  const error = gaxiosError(429, "Too Many Requests", "rateLimitExceeded", { "retry-after": "Tue, 01 Dec 2026 15:00:00 GMT" });
  const { nextAttemptAt } = computeNextAttempt(error, { now: NOW, random: NO_JITTER });
  assert.equal(nextAttemptAt.toISOString(), new Date(Date.parse("2026-12-01T15:00:00Z") + SAFETY_MARGIN_MS).toISOString());
});

await check("vale o MAIOR entre o Google e o backoff exponencial; o teto de 24 h nunca antecipa o horário do Google", () => {
  // 4ª falha consecutiva: backoff 2 h > Google (15 min).
  const { nextAttemptAt } = computeNextAttempt(REAL_429, { now: NOW, consecutiveFailures: 4, random: NO_JITTER });
  assert.equal(nextAttemptAt.getTime(), NOW.getTime() + 120 * MIN);
  const far = gaxiosError(429, "User-rate limit exceeded.  Retry after 2027-06-01T00:00:00.000Z", "rateLimitExceeded");
  assert.equal(computeNextAttempt(far, { now: NOW, random: NO_JITTER }).nextAttemptAt.getTime(), Date.parse("2027-06-01T00:00:00.000Z") + SAFETY_MARGIN_MS);
  // Backoff calculado sozinho continua limitado a 24 h.
  const noHint = gaxiosError(429, "Too Many Requests", "rateLimitExceeded");
  assert.ok(computeNextAttempt(noHint, { now: NOW, consecutiveFailures: 30, random: () => 1 }).nextAttemptAt.getTime() <= NOW.getTime() + MAX_BACKOFF_MS);
});

await check("backoff exponencial limitado (15, 30, 60, 120, 240, 360, 360 min) e jitter de até +20%", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 9].map((n) => exponentialBackoffMs(n, NO_JITTER) / MIN), [15, 30, 60, 120, 240, 360, 360]);
  assert.equal(exponentialBackoffMs(1, () => 1), DEFAULT_BACKOFF_MS * 1.2);
  assert.ok(exponentialBackoffMs(20, () => 1) <= MAX_EXPONENTIAL_BACKOFF_MS * 1.2);
});

await check("gaxios não repete mais 429 sozinho (só 408 e 5xx)", () => {
  const covers = (status) => GMAIL_RETRY_CONFIG.statusCodesToRetry.some(([min, max]) => status >= min && status <= max);
  assert.equal(covers(429), false);
  assert.equal(covers(503), true);
  assert.equal(covers(408), true);
});

// ---------------------------------------------------------------- banco simulado (persistente entre "processos")
function fakeDb() {
  const audit = [];
  const cards = [];
  let clock = 0;
  return {
    audit,
    cards,
    client() {
      return {
        from(table) {
          const filters = [];
          const builder = {
            select() { return builder; },
            eq(column, value) { filters.push((row) => row[column] === value); return builder; },
            in(column, values) { filters.push((row) => values.includes(row[column])); return builder; },
            order() { return builder; },
            limit(n) {
              const rows = audit.filter((row) => filters.every((f) => f(row)))
                .sort((a, b) => b.created_at.localeCompare(a.created_at));
              return Promise.resolve({ data: rows.slice(0, n), error: null });
            },
            insert(row) {
              assert.equal(table, "audit_log_entries");
              clock += 1;
              audit.push({ ...row, created_at: row.__at ?? new Date(Date.parse("2026-12-01T00:00:00Z") + clock * 1000).toISOString() });
              return Promise.resolve({ error: null });
            },
            update(values) {
              assert.equal(table, "project_integrations");
              return { eq: () => ({ eq: () => { cards.push(values); return Promise.resolve({ error: null }); } }) };
            },
          };
          return builder;
        },
      };
    },
  };
}
// Insere com horário controlado (o created_at real vem do banco).
async function failAt(db, at, error, mailbox = "caixa@example.test") {
  const supabase = db.client();
  const before = db.audit.length;
  const result = await recordMailboxFailure({
    supabase, projectId: "p", mailbox, error, operation: "gmail.users.getProfile", now: at, random: NO_JITTER,
  });
  db.audit[before].created_at = at.toISOString();
  return result;
}
const state = (db, at, mailbox = "caixa@example.test") =>
  readMailboxState({ supabase: db.client(), projectId: "p", mailbox, now: at });

await check("persistência entre processos: a falha gravada por uma execução bloqueia a execução seguinte", async () => {
  const db = fakeDb();
  await failAt(db, NOW, REAL_429);
  const next = await state(db, new Date(NOW.getTime() + 14 * MIN)); // "outro processo", 14 min depois
  assert.equal(next.blocked, true);
  assert.equal(next.state, MAILBOX_STATES.LIMITADO_TEMPORARIAMENTE);
  assert.equal(next.consecutiveFailures, 1);
  assert.equal(next.lastHttpStatus, 429);
  assert.equal(next.lastReason, "rateLimitExceeded");
});

await check("reinicialização do workflow: depois do horário permitido a caixa entra EM RECUPERAÇÃO (tentativa liberada)", async () => {
  const db = fakeDb();
  const failure = await failAt(db, NOW, REAL_429);
  const after = await state(db, new Date(failure.nextAttemptAt.getTime() + 1));
  assert.equal(after.blocked, false);
  assert.equal(after.state, MAILBOX_STATES.EM_RECUPERACAO);
});

await check("falhas consecutivas: contagem acumula, estado AGUARDANDO RETRY e espera cresce", async () => {
  const db = fakeDb();
  const first = await failAt(db, NOW, REAL_429);
  const t2 = new Date(first.nextAttemptAt.getTime() + MIN);
  const second = await failAt(db, t2, gaxiosError(429, "Too Many Requests", "rateLimitExceeded"));
  assert.equal(second.consecutiveFailures, 2);
  assert.equal(second.state, MAILBOX_STATES.AGUARDANDO_RETRY);
  assert.equal(second.nextAttemptAt.getTime() - t2.getTime(), 30 * MIN);
  const s = await state(db, new Date(t2.getTime() + MIN));
  assert.equal(s.state, MAILBOX_STATES.AGUARDANDO_RETRY);
  assert.equal(s.consecutiveFailures, 2);
});

await check("recuperação automática: sucesso fecha o circuito, zera a contagem e volta a OPERACIONAL", async () => {
  const db = fakeDb();
  const failure = await failAt(db, NOW, REAL_429);
  const t = new Date(failure.nextAttemptAt.getTime() + MIN);
  const previous = await state(db, t);
  assert.equal(await recordMailboxRecovery({ supabase: db.client(), projectId: "p", mailbox: "caixa@example.test", previous, now: t }), true);
  db.audit.at(-1).created_at = t.toISOString();
  const s = await state(db, new Date(t.getTime() + MIN));
  assert.equal(s.state, MAILBOX_STATES.OPERACIONAL);
  assert.equal(s.consecutiveFailures, 0);
  assert.equal(db.audit.at(-1).action, RECOVERED_ACTION);
  // Sem falha anterior, sucesso não grava nada (execuções normais não poluem a auditoria).
  assert.equal(await recordMailboxRecovery({ supabase: db.client(), projectId: "p", mailbox: "caixa@example.test", previous: s, now: t }), false);
});

await check("múltiplas caixas: o bloqueio de uma não interrompe as demais", async () => {
  const db = fakeDb();
  await failAt(db, NOW, REAL_429, "reynaldo@example.test");
  assert.equal((await state(db, NOW, "reynaldo@example.test")).blocked, true);
  assert.equal((await state(db, NOW, "jaime@example.test")).blocked, false);
});

await check("limitação compartilhada do projeto Google bloqueia TODAS as caixas", async () => {
  const db = fakeDb();
  await failAt(db, NOW, gaxiosError(403, "Daily Limit Exceeded", "dailyLimitExceeded"), "reynaldo@example.test");
  assert.equal(db.audit[0].entity_id, SHARED_SCOPE);
  for (const mailbox of ["reynaldo@example.test", "jaime@example.test"]) {
    const s = await state(db, new Date(NOW.getTime() + MIN), mailbox);
    assert.equal(s.blocked, true, mailbox);
    assert.equal(s.scope, SHARED_SCOPE);
  }
});

await check("autenticação: FALHA DE AUTENTICAÇÃO (ERRO no painel); permissão: FALHA OPERACIONAL", async () => {
  const db = fakeDb();
  const auth = await failAt(db, NOW, gaxiosError(400, "invalid_grant", null, {}, "invalid_grant"));
  assert.equal(auth.state, MAILBOX_STATES.FALHA_AUTENTICACAO);
  assert.equal(db.cards.at(-1).status, "ERRO");
  assert.equal(db.cards.at(-1).last_connection_error, DASHBOARD_MESSAGES.AUTH);
  const db2 = fakeDb();
  const perm = await failAt(db2, NOW, gaxiosError(403, "Insufficient Permission", "insufficientPermissions"));
  assert.equal(perm.state, MAILBOX_STATES.FALHA_OPERACIONAL);
});

await check("painel: 429 mostra a mensagem exigida, ATENCAO, horários em Brasília e contagem", async () => {
  const db = fakeDb();
  await failAt(db, NOW, REAL_429);
  const card = db.cards.at(-1);
  assert.equal(card.status, "ATENCAO");
  assert.equal(card.last_connection_error, "GMAIL TEMPORARIAMENTE LIMITADO PELO GOOGLE — RETOMADA AUTOMÁTICA PROGRAMADA.");
  assert.match(card.detail, /Última tentativa 01\/12\/2026 — 11:17/);
  assert.match(card.detail, /próxima tentativa permitida 01\/12\/2026 — 11:34 \(Brasília\)/);
  assert.match(card.detail, /1 falha\(s\) consecutiva\(s\)/);
  assert.equal(formatBrasilia(new Date("2026-12-01T03:05:00Z")), "01/12/2026 — 00:05");
});

await check("supressão de notificações repetitivas: mesmo incidente => mesma impressão digital da supervisão", async () => {
  // Reproduz a impressão digital da rota system-health: source_type|status|mensagem (minúsculas).
  const fingerprint = (card) => createHash("sha256").update(`EMAIL|${card.status}|${card.last_connection_error.toLocaleLowerCase("pt-BR")}`).digest("hex");
  const db = fakeDb();
  const first = await failAt(db, NOW, REAL_429);
  await failAt(db, new Date(first.nextAttemptAt.getTime() + MIN), REAL_429);
  await failAt(db, new Date(first.nextAttemptAt.getTime() + 60 * MIN), REAL_429);
  const prints = new Set(db.cards.map(fingerprint));
  assert.equal(prints.size, 1, "três tentativas do mesmo incidente => uma notificação");
  assert.notEqual(db.cards[0].detail, db.cards[2].detail, "o detalhe (horários/contagem) continua sendo atualizado");
  // Agravamento relevante (passa a ser falha de autenticação) gera nova notificação.
  await failAt(db, new Date(NOW.getTime() + 5 * 60 * MIN), gaxiosError(401, "Invalid Credentials", "authError"));
  assert.equal(new Set(db.cards.map(fingerprint)).size, 2);
});

await check("registro do estado: SYSTEM, append-only, só metadados (sem token, sem corpo de e-mail)", async () => {
  const db = fakeDb();
  await failAt(db, NOW, REAL_429);
  const row = db.audit[0];
  assert.equal(row.actor_type, "SYSTEM");
  assert.equal(row.action, RATE_LIMIT_ACTION);
  const detail = JSON.parse(row.detail);
  for (const key of ["state", "kind", "httpStatus", "reasons", "operation", "lastAttemptAt", "googleRetryAfter", "nextAttemptAt", "consecutiveFailures"]) {
    assert.ok(key in detail, key);
  }
  assert.doesNotMatch(row.detail, /token|secret|Bearer/i);
});

await check("compatibilidade: readRateLimitGate continua devolvendo blocked/retryAfter", async () => {
  const db = fakeDb();
  await failAt(db, NOW, REAL_429);
  const gate = await readRateLimitGate({ supabase: db.client(), projectId: "p", mailbox: "caixa@example.test", now: NOW });
  assert.equal(gate.blocked, true);
  assert.ok(gate.retryAfter instanceof Date);
});

await check("detalhe ilegível não bloqueia (a próxima recusa grava um registro novo)", async () => {
  const db = fakeDb();
  db.audit.push({ project_id: "p", action: RATE_LIMIT_ACTION, entity_type: "GMAIL_MAILBOX", entity_id: "caixa@example.test", detail: "x", created_at: NOW.toISOString() });
  assert.equal((await state(db, NOW)).blocked, false);
});

// ---------------------------------------------------------------- worker de anexos: para na primeira recusa
function workerEnv({ messageErrors = {}, attachmentErrors = {} }) {
  const calls = { messagesGet: 0, attachmentsGet: 0 };
  const gmail = {
    users: {
      messages: {
        get: async ({ id }) => {
          calls.messagesGet += 1;
          if (messageErrors[id]) throw messageErrors[id];
          return { data: { threadId: "t", payload: { parts: [
            { filename: "Cronograma.mpp", attachmentId: `a1-${id}` },
            { filename: "Relatorio.xlsx", attachmentId: `a2-${id}` },
            { filename: "Ata Semanal.pdf", attachmentId: `a3-${id}` },
          ] } } };
        },
        attachments: {
          get: async ({ id }) => {
            calls.attachmentsGet += 1;
            if (attachmentErrors[id]) throw attachmentErrors[id];
            return { data: { data: "YWJj" } };
          },
        },
      },
    },
  };
  const ingest = async ({ parts, downloadAttachmentBytes }) => {
    const results = [];
    for (const part of parts) {
      try {
        await downloadAttachmentBytes(part);
        results.push({ status: "INGESTED", attachment: { id: part.gmailAttachmentId, originalFileName: part.originalFileName } });
      } catch (error) {
        results.push({ status: "FAILED", gmailAttachmentId: part.gmailAttachmentId, originalFileName: part.originalFileName, error: error.message });
      }
    }
    return results;
  };
  const rows = ["m1", "m2", "m3"].map((id) => ({
    id, provider_message_id: id, provider_thread_id: null, sent_at: "2026-11-20T10:00:00Z", subject: "s", from_address: "plan@example.test",
  }));
  const run = () => processMessageRows({
    rows, planningEmails: new Set(["plan@example.test"]), gmail, ingest, link: async () => {},
    collectParts: (payload) => payload.parts.map((p) => ({
      gmailAttachmentId: p.attachmentId, originalFileName: p.filename, mimeType: "application/octet-stream", declaredSizeBytes: 3,
    })),
    decodeBase64Url: (v) => Buffer.from(v, "base64"), isMeetingMinutes: (n) => /ata/i.test(n),
    projectId: "p", mailbox: "caixa@example.test", log: () => {}, warn: () => {}, error: () => {},
  });
  return { calls, run };
}

await check("worker: 429 em messages.get => nenhuma outra chamada; rateLimit no resumo; saída 1", async () => {
  const { calls, run } = workerEnv({ messageErrors: { m1: REAL_429 } });
  const summary = await run();
  assert.equal(calls.messagesGet, 1);
  assert.equal(calls.attachmentsGet, 0);
  assert.equal(summary.rateLimit.operation, "gmail.messages.get");
  assert.equal(computeExitCode(summary), 1);
});

await check("worker: 429 em attachments.get => para no mesmo anexo (sem demais anexos/mensagens)", async () => {
  const { calls, run } = workerEnv({ attachmentErrors: { "a2-m1": REAL_429 } });
  const summary = await run();
  assert.equal(calls.messagesGet, 1);
  assert.equal(calls.attachmentsGet, 2);
  assert.equal(summary.rateLimit.operation, "gmail.attachments.get");
  assert.equal(summary.failures, 1);
  assert.equal(summary.attachmentsDownloaded, 2);
});

await check("worker: 5xx não é tratado como cota (comportamento anterior preservado)", async () => {
  const { calls, run } = workerEnv({ messageErrors: { m1: gaxiosError(503, "Backend Error", "backendError") } });
  const summary = await run();
  assert.equal(summary.rateLimit, undefined);
  assert.equal(calls.messagesGet, 3);
  assert.equal(summary.failures, 1);
});

await check("worker: sem recusa, todas as mensagens processadas como antes", async () => {
  const { calls, run } = workerEnv({});
  const summary = await run();
  assert.equal(calls.messagesGet, 3);
  assert.equal(calls.attachmentsGet, 9);
  assert.equal(summary.processed, 3);
  assert.equal(computeExitCode(summary), 0);
});

// ---------------------------------------------------------------- deduplicação ANTES do download (sem duplicidade)
function fakeAttachmentsSupabase(existingRows) {
  const queries = [];
  return {
    queries,
    from(table) {
      assert.equal(table, "email_attachments");
      const filters = {};
      const builder = {
        select() { return builder; },
        eq(column, value) { filters[column] = value; return builder; },
        order() { return builder; },
        limit() { return builder; },
        then(resolve) {
          queries.push({ ...filters, __list: true });
          resolve({ data: existingRows.filter((row) => Object.entries(filters).every(([k, v]) => row[k] === v)), error: null });
        },
        maybeSingle() {
          queries.push({ ...filters });
          const match = existingRows.find((row) => Object.entries(filters).every(([k, v]) => row[k] === v));
          return Promise.resolve({ data: match ?? null, error: null });
        },
      };
      return builder;
    },
  };
}
const existingRow = (overrides) => ({
  id: "att-db-1", project_id: "p", email_id: "e1", gmail_message_id: "g1", gmail_thread_id: null,
  gmail_attachment_id: "id-antigo", original_file_name: "Cronograma W47.mpp", mime_type: "application/vnd.ms-project",
  file_size_bytes: 1_048_576, sha256_hash: "h", storage_bucket: "project-documents", storage_path: "x",
  received_at: "2026-11-20T10:00:00Z", drive_file_id: null, drive_sync_status: null, created_at: "2026-11-20T10:05:00Z",
  ...overrides,
});
const baseInput = { projectId: "p", emailId: "e1", gmailMessageId: "g1", gmailThreadId: null, receivedAt: "2026-11-20T10:00:00Z" };

await check("anexo já ingerido com attachmentId novo: reconhecido SEM download e sem duplicar", async () => {
  let downloads = 0;
  const results = await ingestEmailAttachmentsForMessage(fakeAttachmentsSupabase([existingRow()]), {
    ...baseInput,
    parts: [{ gmailAttachmentId: "id-novo", originalFileName: "Cronograma W47.mpp", mimeType: "application/vnd.ms-project", declaredSizeBytes: 1_048_576 }],
    downloadAttachmentBytes: async () => { downloads += 1; return Buffer.from("x"); },
  });
  assert.equal(downloads, 0);
  assert.equal(results[0].status, "ALREADY_INGESTED");
  assert.equal(results[0].attachment.id, "att-db-1");
});

await check("assinatura ambígua na mensagem: mantém download + SHA-256 (sem atalho)", async () => {
  const bytes = Buffer.from("conteudo");
  const sha = createHash("sha256").update(bytes).digest("hex");
  let downloads = 0;
  const supabase = fakeAttachmentsSupabase([existingRow({ sha256_hash: sha, file_size_bytes: bytes.length })]);
  const part = (id) => ({ gmailAttachmentId: id, originalFileName: "Cronograma W47.mpp", mimeType: "application/vnd.ms-project", declaredSizeBytes: bytes.length });
  const results = await ingestEmailAttachmentsForMessage(supabase, {
    ...baseInput, parts: [part("x1"), part("x2")],
    downloadAttachmentBytes: async () => { downloads += 1; return bytes; },
  });
  assert.equal(downloads, 2);
  assert.deepEqual(results.map((r) => r.status), ["ALREADY_INGESTED", "ALREADY_INGESTED"]);
  assert.equal(supabase.queries.some((q) => "original_file_name" in q), false);
});

await check("documentos DISTINTOS com mesmo nome/tipo/tamanho na mesma mensagem: ambos baixados, nenhum descartado", async () => {
  const a = Buffer.from("conteudo-A"), b = Buffer.from("conteudo-B"); // mesmo tamanho, conteúdos diferentes
  const shaA = createHash("sha256").update(a).digest("hex");
  let downloads = 0;
  const supabase = fakeAttachmentsSupabase([existingRow({ sha256_hash: shaA, file_size_bytes: a.length })]);
  const part = (id) => ({ gmailAttachmentId: id, originalFileName: "Cronograma W47.mpp", mimeType: "application/vnd.ms-project", declaredSizeBytes: a.length });
  const results = await ingestEmailAttachmentsForMessage(supabase, {
    ...baseInput, parts: [part("p1"), part("p2")],
    downloadAttachmentBytes: async (p) => { downloads += 1; return p.gmailAttachmentId === "p1" ? a : b; },
  });
  assert.equal(downloads, 2);
  assert.equal(results[0].status, "ALREADY_INGESTED"); // A já existia (mesmo SHA-256)
  assert.notEqual(results[1].status, "ALREADY_INGESTED"); // B é outro conteúdo: segue para gravação, nunca descartado
});

await check("assinatura única, mas registros existentes com conteúdos DIFERENTES: não presume, baixa", async () => {
  let downloads = 0;
  const supabase = fakeAttachmentsSupabase([existingRow({ id: "x1", sha256_hash: "h1" }), existingRow({ id: "x2", sha256_hash: "h2" })]);
  await ingestEmailAttachmentsForMessage(supabase, {
    ...baseInput,
    parts: [{ gmailAttachmentId: "id-novo", originalFileName: "Cronograma W47.mpp", mimeType: "application/vnd.ms-project", declaredSizeBytes: 1_048_576 }],
    downloadAttachmentBytes: async () => { downloads += 1; throw new Error("parar aqui"); },
  });
  assert.equal(downloads, 1);
});

await check("registro de OUTRA mensagem do Gmail com mesmos metadados: não serve de prova, baixa", async () => {
  let downloads = 0;
  const supabase = fakeAttachmentsSupabase([existingRow({ gmail_message_id: "outra-mensagem" })]);
  await ingestEmailAttachmentsForMessage(supabase, {
    ...baseInput,
    parts: [{ gmailAttachmentId: "id-novo", originalFileName: "Cronograma W47.mpp", mimeType: "application/vnd.ms-project", declaredSizeBytes: 1_048_576 }],
    downloadAttachmentBytes: async () => { downloads += 1; throw new Error("parar aqui"); },
  });
  assert.equal(downloads, 1);
});

await check("anexo novo de fato (tamanho diferente): baixa normalmente", async () => {
  let downloads = 0;
  await ingestEmailAttachmentsForMessage(fakeAttachmentsSupabase([existingRow()]), {
    ...baseInput,
    parts: [{ gmailAttachmentId: "id-novo", originalFileName: "Cronograma W47.mpp", mimeType: "application/vnd.ms-project", declaredSizeBytes: 2_000_000 }],
    downloadAttachmentBytes: async () => { downloads += 1; throw new Error("parar aqui"); },
  });
  assert.equal(downloads, 1);
});

// ---------------------------------------------------------------- contrato dos scripts reais
const sync = read("scripts/gmail-inbound-sync.mjs");
await check("sync: estado da caixa lido antes de qualquer chamada; todas as chamadas passam por gmailCall", () => {
  const stateAt = sync.indexOf("readMailboxState({");
  assert.ok(stateAt > 0 && sync.indexOf("gmail.users.getProfile") > stateAt);
  assert.match(sync, /gmailCall\("gmail\.users\.getProfile"/);
  assert.match(sync, /gmailCall\("gmail\.users\.messages\.list"/);
  assert.match(sync, /gmailCall\("gmail\.users\.messages\.get", \(\) => getMessage\(gmail, id\)\)/);
  assert.match(sync, /retryConfig: GMAIL_RETRY_CONFIG/);
  assert.doesNotMatch(sync, /\[403, 429, 500, 502, 503, 504\]/);
});

await check("sync: pausa esperada sai 0; falha de autenticação/operacional bloqueada continua saindo 1 (não mascara)", () => {
  assert.match(sync, /if \(permanent\) \{[\s\S]*?process\.exit\(1\);[\s\S]*?\}\s*\/\/ Pausa esperada[\s\S]*?process\.exit\(0\);/);
});

await check("preservação do cursor: a falha encerra ANTES da gravação de last_sync_at; recuperação só depois dela", () => {
  const cursorAt = sync.search(/last_sync_at:\s*completedAt/);
  const fetchAt = sync.indexOf('gmailCall("gmail.users.messages.get"');
  const recoveryAt = sync.indexOf("recordMailboxRecovery({");
  assert.ok(cursorAt > fetchAt, "cursor só é gravado depois de todas as chamadas ao Gmail");
  assert.ok(recoveryAt > cursorAt, "recuperação só depois do cursor e do painel");
  assert.match(sync, /process\.exit\(1\);/);
  assert.match(sync, /last_connection_error:\s*null/);
});

await check("recuperação de mensagens acumuladas: a janela parte do cursor salvo (com sobreposição), não de 'agora'", () => {
  assert.match(sync, /new Date\(config\.last_sync_at\)/);
  assert.match(sync, /after:\$\{afterEpoch\}/);
});

await check("agendadores concorrentes: grupo de concorrência sem cancelamento e reserva do GitHub só sem o pg_cron", () => {
  const workflow = read(".github/workflows/gmail-inbound-sync.yml");
  assert.match(workflow, /concurrency:\s*\n\s*group: gmail-inbound-sync\s*\n\s*cancel-in-progress: false/);
  assert.match(workflow, /github\.event_name != 'schedule' \|\| vars\.ACC_SCHEDULER_PG_CRON_ENABLED != 'true'/);
});

await check("worker: estado lido antes da autenticação; grava o estado ao parar por cota", () => {
  const worker = read("scripts/gmail-ata-ingestion-worker.mjs");
  assert.ok(worker.indexOf("readRateLimitGate({") > 0 && worker.indexOf("new google.auth.OAuth2(") > worker.indexOf("readRateLimitGate({"));
  assert.match(worker, /if \(summary\.rateLimit\) \{[\s\S]*recordRateLimitGate\(/);
});

await check("supervisão: Diretoria com cópia ao CRM, sem a Carla, um e-mail por incidente", () => {
  const route = read("apps/web/app/api/cron/system-health/route.ts");
  // Destinatário: Reynaldo. CRM em cópia obrigatória: ou listado na rota (antes da #250) ou pelo perfil do piloto (#250),
  // nunca nos dois (evita e-mail duplicado ao CRM).
  const listed = route.includes('ADMIN_RECIPIENTS = ["reynaldo@axion.com.br", "crm@axion.com.br"]');
  const only = route.includes('ADMIN_RECIPIENTS = ["reynaldo@axion.com.br"]');
  assert.ok(listed !== only, "ADMIN_RECIPIENTS deve ser reynaldo (+crm só se o perfil do piloto não o incluir)");
  if (only) {
    const profile = read("apps/web/lib/email/project-pilot-profile.ts");
    assert.match(profile, /ACC_PILOT_INSTITUTIONAL_ADDRESS = "crm@axion.com.br"/);
  }
  assert.doesNotMatch(route, /carla@/);
  assert.match(route, /fingerprint/);
});

const { applyProjectPilotProfile, WEG_PROJECT_ID } = await import("../apps/web/lib/email/project-pilot-profile");
await check("destinatários: UM envio à Diretoria (reynaldo) e UMA cópia ao CRM; CRM nunca é destinatário próprio; sem Bcc", () => {
  const route = read("apps/web/app/api/cron/system-health/route.ts");
  const match = route.match(/ADMIN_RECIPIENTS = \[([^\]]*)\]/);
  assert.ok(match, "ADMIN_RECIPIENTS não encontrado");
  const recipients = match[1].split(",").map((s) => s.trim().replace(/"/g, "")).filter(Boolean);
  assert.ok(recipients.includes("reynaldo@axion.com.br"));
  assert.ok(!recipients.some((r) => r.includes("carla")));
  const env = { ACC_PROJECT_PILOT_PROJECT_ID: WEG_PROJECT_ID, ACC_PROJECT_PILOT_SENDER: "crm@axion.com.br" };
  // Cada destinatário lógico vira uma mensagem; o perfil do piloto adiciona o CRM em Cc. Conta o que o CRM recebe.
  let crmCopies = 0;
  let crmAsTo = 0;
  for (const to of recipients) {
    if (to === "crm@axion.com.br") { crmAsTo += 1; continue; } // o perfil proíbe/duplicaria; contado para falhar o teste
    const routed = applyProjectPilotProfile({ to, subject: "s", text: "t", pilot: { projectId: WEG_PROJECT_ID } }, env);
    assert.equal(routed.to, to);
    assert.deepEqual(routed.cc, ["crm@axion.com.br"]);
    assert.equal(routed.input.bcc, undefined);
    crmCopies += routed.cc.length;
  }
  assert.equal(recipients.filter((r) => r === "reynaldo@axion.com.br").length, 1, "um único envio à Diretoria");
  assert.equal(crmAsTo, 0, "CRM não pode ser destinatário lógico: receberia a cópia e um envio próprio");
  assert.equal(crmCopies, 1, "exatamente uma cópia ao CRM");
});

const { resolveEmailIntegrationDisplayStatus } = await import("../apps/web/lib/ui/resolve-integration-display-status");
await check("painel: com falha vigente o e-mail NÃO aparece como Ativo; após recuperação volta a Ativo", () => {
  const base = { configEnabled: true, hasEmailAccount: true, hasClientDomain: true, accountStatus: "CONNECTED" };
  assert.equal(resolveEmailIntegrationDisplayStatus(base), "CONECTADO");
  assert.equal(resolveEmailIntegrationDisplayStatus({ ...base, syncHealth: { status: "ATENCAO", lastConnectionError: DASHBOARD_MESSAGES.RATE_LIMIT } }), "ATENCAO");
  assert.equal(resolveEmailIntegrationDisplayStatus({ ...base, syncHealth: { status: "ERRO", lastConnectionError: DASHBOARD_MESSAGES.AUTH } }), "ERRO");
  assert.equal(resolveEmailIntegrationDisplayStatus({ ...base, syncHealth: { status: "CONECTADO", lastConnectionError: null } }), "CONECTADO");
  const card = read("apps/web/components/integrations/email-integration-card.tsx");
  assert.match(card, /timeZone: "America\/Sao_Paulo"/);
  assert.match(card, /activeFailure\.lastConnectionError/);
});

console.log("");
console.log(`RESULTADO: ${passed} passaram, ${failed} falharam`);
process.exit(failed > 0 ? 1 : 0);
