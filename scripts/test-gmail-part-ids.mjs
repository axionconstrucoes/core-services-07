// Idempotência e deduplicação por partId estável (email_attachments.gmail_part_ids). 100% em memória: sem rede,
// sem Supabase real, sem Gmail. Reproduz o caso de produção: 2 partes "image.png" idênticas na MESMA mensagem
// (assinatura não única) que baixavam de novo a cada ciclo de 15 min.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { register } from "node:module";

register("./ts-module-resolver.mjs", import.meta.url);
const { ingestEmailAttachmentsForMessage } = await import("../apps/web/lib/email/attachments/ingest-email-attachments");

let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`OK   ${name}`); }
  catch (e) { failed += 1; console.log(`FAIL ${name}\n     ${e.message}`); }
}

function fakeDb(rows, { withColumn = true } = {}) {
  const store = { rows, updates: [], inserts: [] };
  const api = {
    store,
    storage: { from: () => ({ upload: async () => ({ error: null }) }) },
    from(table) {
      if (table === "audit_log_entries") return { insert: async () => ({ error: null }) };
      assert.equal(table, "email_attachments");
      const f = [], cont = [];
      let mode = "select", payload = null;
      const match = (r) => f.every(([k, v]) => r[k] === v) && cont.every(([k, v]) => (r[k] ?? []).some?.((x) => v.includes(x)));
      const b = {
        select() { return b; },
        eq(k, v) { f.push([k, v]); return b; },
        contains(k, v) { cont.push([k, v]); return b; },
        order() { return b; }, limit() { return b; },
        insert(p) { store.inserts.push(p); mode = "insert"; payload = p; return b; },
        update(p) { mode = "update"; payload = p; return b; },
        single() { const row = { id: `new-${store.inserts.length}`, created_at: "2026-12-04T00:00:00Z", ...payload }; store.rows.push(row); return Promise.resolve({ data: row, error: null }); },
        maybeSingle() { const r = store.rows.find(match); return Promise.resolve({ data: r ? { ...r, gmail_part_ids: r.gmail_part_ids ?? [] } : null, error: null }); },
        then(resolve) {
          if (mode === "update") {
            for (const r of store.rows.filter(match)) { Object.assign(r, payload); store.updates.push({ id: r.id, ...payload }); }
            return resolve({ data: null, error: null });
          }
          if (cont.length && !withColumn) return resolve({ data: null, error: { code: "42703", message: 'column "gmail_part_ids" does not exist' } });
          resolve({ data: store.rows.filter(match), error: null });
        },
      };
      return b;
    },
  };
  return api;
}

const bytes = Buffer.from("logo-assinatura");
const sha = createHash("sha256").update(bytes).digest("hex");
const row = (o = {}) => ({
  id: "att-1", project_id: "p", email_id: "e1", gmail_message_id: "g1", gmail_thread_id: null, gmail_attachment_id: "antigo",
  original_file_name: "image.png", mime_type: "image/jpeg", file_size_bytes: bytes.length, sha256_hash: sha,
  storage_bucket: "project-documents", storage_path: "x", received_at: "2026-11-20T10:00:00Z", drive_file_id: null,
  drive_sync_status: null, created_at: "2026-11-20T10:05:00Z", gmail_part_ids: [], ...o,
});
const base = { projectId: "p", emailId: "e1", gmailMessageId: "g1", gmailThreadId: null, receivedAt: "2026-11-20T10:00:00Z" };
const part = (att, partId) => ({ gmailAttachmentId: att, originalFileName: "image.png", mimeType: "image/jpeg", declaredSizeBytes: bytes.length, gmailPartId: partId });
const run = (db, parts, counter) => ingestEmailAttachmentsForMessage(db, { ...base, parts, downloadAttachmentBytes: async () => { counter.n += 1; return bytes; } });

await check("1º ciclo após o deploy: partes repetidas baixam, não duplicam, e o partId é gravado (autocura)", async () => {
  const db = fakeDb([row()]), c = { n: 0 };
  const r = await run(db, [part("a1", "0.1"), part("a2", "0.2")], c);
  assert.equal(c.n, 2);
  assert.deepEqual(r.map((x) => x.status), ["ALREADY_INGESTED", "ALREADY_INGESTED"]);
  assert.equal(db.store.inserts.length, 0, "nenhum registro novo");
  assert.deepEqual(db.store.rows[0].gmail_part_ids.sort(), ["0.1", "0.2"]);
});

await check("2º ciclo: ZERO downloads (partId conhecido), mesmo com attachmentId novo e assinatura repetida", async () => {
  const db = fakeDb([row({ gmail_part_ids: ["0.1", "0.2"] })]), c = { n: 0 };
  const r = await run(db, [part("b1", "0.1"), part("b2", "0.2")], c);
  assert.equal(c.n, 0);
  assert.deepEqual(r.map((x) => x.status), ["ALREADY_INGESTED", "ALREADY_INGESTED"]);
  assert.equal(db.store.inserts.length, 0);
  assert.equal(db.store.updates.length, 0, "sem escrita desnecessária");
});

await check("parte NOVA (partId desconhecido) com mesmos metadados continua sendo baixada e comparada por SHA-256", async () => {
  const db = fakeDb([row({ gmail_part_ids: ["0.1"] })]), c = { n: 0 };
  await run(db, [part("c1", "0.1"), part("c2", "0.9")], c);
  assert.equal(c.n, 1, "só a parte desconhecida baixa");
});

await check("documento DISTINTO com mesmos metadados: partId novo não é descartado (conteúdo diferente é inserido)", async () => {
  const db = fakeDb([row({ gmail_part_ids: ["0.1"] })]);
  let n = 0;
  const other = Buffer.from("outro-conteudo-maior"); // outro SHA-256 e outro tamanho
  const r = await ingestEmailAttachmentsForMessage(db, { ...base, parts: [{ ...part("d1", "0.2"), declaredSizeBytes: other.length }], downloadAttachmentBytes: async () => { n += 1; return other; } });
  assert.equal(n, 1);
  assert.equal(r[0].status, "INGESTED");
  assert.equal(db.store.inserts.length, 1);
});

await check("outra mensagem com o MESMO partId não é confundida (escopo por e-mail e gmail_message_id)", async () => {
  const db = fakeDb([row({ gmail_part_ids: ["0.1"], gmail_message_id: "g-outra", email_id: "e-outro" })]), c = { n: 0 };
  await run(db, [part("e1", "0.1")], c);
  assert.equal(c.n, 1);
});

await check("parte sem partId: comportamento anterior (sem atalho por partId)", async () => {
  const db = fakeDb([row({ gmail_part_ids: ["0.1"] })]), c = { n: 0 };
  await run(db, [part("f1", undefined), part("f2", undefined)], c);
  assert.equal(c.n, 2);
});

await check("banco SEM a coluna (migration pendente): erro 42703 vira 'sem atalho', nada quebra e nada duplica", async () => {
  const db = fakeDb([row({ gmail_part_ids: undefined })], { withColumn: false }), c = { n: 0 };
  const r = await run(db, [part("g1", "0.1"), part("g2", "0.2")], c);
  assert.equal(c.n, 2);
  assert.deepEqual(r.map((x) => x.status), ["ALREADY_INGESTED", "ALREADY_INGESTED"]);
  assert.equal(db.store.inserts.length, 0);
});

await check("migration idempotente, aditiva e sem alterar RLS/dados; rollback correspondente", () => {
  const up = readFileSync("supabase/proposals/gmail-part-ids/20261217110000_email_attachments_gmail_part_ids.sql", "utf8");
  assert.match(up, /add column if not exists gmail_part_ids text\[\] not null default '\{\}'/i);
  assert.match(up, /create index if not exists email_attachments_gmail_part_ids_gin/i);
  assert.doesNotMatch(up, /\b(drop|delete|truncate|disable row level security|update\s+public\.email_attachments)\b/i);
  const down = readFileSync("supabase/proposals/gmail-part-ids/20261217110000_email_attachments_gmail_part_ids.rollback.sql", "utf8");
  assert.match(down, /drop index if exists/i);
});

console.log(`\nRESULTADO: ${passed} passaram, ${failed} falharam`);
process.exit(failed > 0 ? 1 : 0);
