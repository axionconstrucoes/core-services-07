// Integração Gmail por caixa × circuit breaker do HTTP 429 (incidente 01/12/2026).
// Garante que nenhum processo individual contorna o estado persistente da caixa e que a cota compartilhada para todas.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (name) => readFileSync(path.join(here, name), "utf8").replace(/\r\n/g, "\n");
let passed = 0;
let failed = 0;
function check(name, fn) {
  try { fn(); console.log(`OK   ${name}`); passed += 1; } catch (e) { console.log(`FAIL ${name}\n     ${String(e.message).split("\n")[0]}`); failed += 1; }
}

const sync = read("gmail-inbound-sync.mjs");
const orch = read("gmail-multi-mailbox-sync.mjs");

check("sync por caixa: estado persistente lido ANTES de qualquer chamada ao Gmail (getProfile)", () => {
  const gate = sync.indexOf("await readMailboxState(");
  const profile = sync.indexOf("getProfile");
  assert.ok(gate > 0 && profile > 0 && gate < profile);
});
check("sync por caixa: 429 nunca é repetido (retryConfig do gaxios + lista de retentativa sem 429)", () => {
  assert.match(sync, /retryConfig: GMAIL_RETRY_CONFIG/);
  assert.match(sync, /isGmailRateLimitError\(error\)\s*\n?\s*\? false/);
  assert.doesNotMatch(sync, /\[403, 429, 500/);
});
check("sync por caixa: log público usa o endereço mascarado no bloqueio e na recuperação", () => {
  const block = sync.slice(sync.indexOf("const mailboxState = await readMailboxState"), sync.indexOf("let gmailStop"));
  assert.ok(block.includes("${shown}"));
  assert.ok(!block.includes("${mailbox}"), "endereço real em log público");
  assert.match(block, /formatBlockedMessage\(mailboxState, shown\)/);
});
check("sync por caixa: modo por caixa preservado (perímetro, aceite individual, cursor da caixa)", () => {
  assert.match(sync, /ACC_GMAIL_PER_MAILBOX/);
  assert.match(sync, /ACEITE_INDIVIDUAL_PENDENTE_OU_AUSENTE/);
  assert.match(sync, /resolvePerMailboxWindow/);
});
check("orquestrador: consulta o estado da caixa antes de iniciar cada processo (sem contornar o breaker)", () => {
  assert.match(orch, /from "\.\/lib\/gmail-rate-limit\.mjs"/);
  const gate = orch.indexOf("const gate = await readMailboxState", orch.indexOf("// 5) Uma execução isolada por caixa autorizada."));
  const child = orch.indexOf('runChild("gmail-inbound-sync.mjs", [PROJECT_ID, "--apply"], env, shown)', gate);
  assert.ok(gate > 0 && child > gate, "gate=" + gate + " child=" + child);
});
check("orquestrador: cota compartilhada ('*') interrompe as demais caixas, antes e depois do processo", () => {
  assert.equal((orch.match(/scope === "\*"/g) ?? []).length >= 3, true);
  assert.match(orch, /Cota compartilhada bloqueada/);
});
check("orquestrador: falha permanente não é mascarada (entra em failures)", () => {
  assert.match(orch, /FALHA_AUTENTICACAO, MAILBOX_STATES\.FALHA_OPERACIONAL\]\.includes\(gate\.state\)\) failures\.push/);
});
check("orquestrador: comparação de metadados também respeita o breaker, usa retryConfig e grava a recusa uma vez", () => {
  assert.match(orch, /google\.gmail\(\{ version: "v1", auth, retryConfig: GMAIL_RETRY_CONFIG \}\)/);
  assert.match(orch, /recordMailboxFailure\(\{ supabase, projectId: PROJECT_ID, mailbox, error, operation: "messages\.list\(compare\)"/);
  const gate = orch.indexOf("const gate = await readMailboxState", orch.indexOf("if (COMPARE)"));
  const list = orch.indexOf("gmail.users.messages.list");
  assert.ok(gate > 0 && gate < list);
});
check("execução sequencial: uma caixa por vez (concorrência controlada), sem Promise.all sobre os processos", () => {
  const loop = orch.slice(orch.indexOf("// 5) Uma execução isolada por caixa autorizada."));
  assert.ok(!/Promise\.all/.test(loop));
});

console.log("");
console.log(`RESULTADO: ${passed} passaram, ${failed} falharam`);
process.exit(failed ? 1 : 0);
