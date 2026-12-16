// A75 / AUD-R25-50 — política de HTTP 429 e de escritas incertas (scripts/lib/self-healing.mjs). Sem rede, sem banco, relógio injetado.
import assert from "node:assert/strict";
import * as H from "./lib/self-healing.mjs";
let ok = 0, fail = 0; const check = async (n, f) => { try { await f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", String(e.message).split("\n")[0].slice(0, 300)); fail++; } };
const e429 = (ra) => Object.assign(new Error("rate"), { status: 429, ...(ra === undefined ? {} : { headers: { "retry-after": ra } }) });

await check("Retry-After em segundos e em data HTTP é interpretado; ausente/inválido → null", () => {
  assert.equal(H.retryAfterMs(e429("7")), 7000);
  assert.equal(H.retryAfterMs(e429(), 0), null);
  assert.equal(H.retryAfterMs({ status: 429, headers: new Headers({ "Retry-After": "2" }) }), 2000);
  assert.equal(H.retryAfterMs(e429("Wed, 14 Dec 2026 12:00:30 GMT"), Date.parse("2026-12-14T12:00:00Z")), 30000);
  assert.equal(H.retryAfterMs(e429("amanhã")), null);
  assert.equal(H.retryAfterMs(e429("-5")), null);
});
await check("429 SEM Retry-After: não repete (política anterior preservada)", async () => {
  let n = 0; const r = await H.withBoundedRetry(() => { n++; throw e429(); }, { sleep: async () => {} });
  assert.equal(n, 1); assert.equal(r.reason, "NO_RETRY_RATE_LIMIT");
});
await check("429 COM Retry-After pequeno: espera exatamente o informado e tenta de novo; sucesso na 2ª", async () => {
  const sleeps = []; let n = 0;
  const r = await H.withBoundedRetry(() => { n++; if (n === 1) throw e429("3"); return "ok"; }, { sleep: async (ms) => sleeps.push(ms) });
  assert.equal(r.ok, true); assert.deepEqual(sleeps, [3000]); assert.equal(r.attempts, 2);
});
await check("limite: no máximo 2 retentativas por 429; depois desiste com cooldown informado", async () => {
  let n = 0; const sleeps = []; const r = await H.withBoundedRetry(() => { n++; throw e429("1"); }, { sleep: async (ms) => sleeps.push(ms) });
  assert.equal(n, 3); assert.equal(sleeps.length, 2); assert.equal(r.ok, false); assert.equal(r.reason, "NO_RETRY_RATE_LIMIT"); assert.equal(r.cooldownMs, 1000);
});
await check("Retry-After acima do teto (120 s) NÃO é aguardado: desiste e informa cooldown", async () => {
  let n = 0; const r = await H.withBoundedRetry(() => { n++; throw e429("900"); }, { sleep: async () => { throw new Error("não deveria dormir"); } });
  assert.equal(n, 1); assert.equal(r.reason, "NO_RETRY_RATE_LIMIT"); assert.equal(r.cooldownMs, 900000);
});
await check("cooldown compartilhado: após um 429, outro chamador NÃO atinge o serviço até o fim do prazo", async () => {
  let t = 1000; const cd = new H.RateLimitCooldown({ now: () => t }); let calls = 0;
  await H.withBoundedRetry(() => { calls++; throw e429("900"); }, { cooldown: cd, cooldownKey: "gmail", now: () => t, sleep: async () => {} });
  assert.equal(calls, 1);
  const r2 = await H.withBoundedRetry(() => { calls++; return "x"; }, { cooldown: cd, cooldownKey: "gmail", now: () => t });
  assert.equal(calls, 1, "serviço não pode ser chamado durante o cooldown"); assert.equal(r2.reason, "COOLDOWN_ACTIVE"); assert.equal(r2.attempts, 0);
  const outra = await H.withBoundedRetry(() => "y", { cooldown: cd, cooldownKey: "drive" }); assert.equal(outra.ok, true, "cooldown é por chave");
  t += 901_000; const r3 = await H.withBoundedRetry(() => "z", { cooldown: cd, cooldownKey: "gmail", now: () => t }); assert.equal(r3.ok, true, "volta a funcionar depois do prazo");
});
await check("o próprio chamador que respeitou o Retry-After não é bloqueado pelo cooldown que ele mesmo criou", async () => {
  let t = 0; const cd = new H.RateLimitCooldown({ now: () => t }); let n = 0;
  const r = await H.withBoundedRetry(() => { n++; if (n === 1) throw e429("5"); return "ok"; }, { cooldown: cd, now: () => t, sleep: async (ms) => { /* tempo não avança de propósito */ } });
  assert.equal(r.ok, true); assert.equal(n, 2);
});
await check("ESCRITA incerta (timeout / 5xx / conexão resetada / fetch failed) NUNCA é repetida", async () => {
  for (const err of [Object.assign(new Error("x"), { status: 503 }), Object.assign(new Error("x"), { code: "ECONNRESET" }), Object.assign(new Error("fetch failed"), {}), Object.assign(new Error("x"), { code: "ETIMEDOUT" })]) {
    let n = 0; const r = await H.withBoundedRetry(() => { n++; throw err; }, { write: true, sleep: async () => {} });
    assert.equal(n, 1, `repetiu escrita incerta: ${err.status ?? err.code ?? err.message}`); assert.equal(r.reason, "UNCERTAIN_NO_RETRY");
  }
  let m = 0; const t = await H.withBoundedRetry(() => new Promise((res) => setTimeout(res, 100)), { write: true, timeoutMs: 10, sleep: async () => {} }); assert.equal(t.reason, "UNCERTAIN_NO_RETRY");
});
await check("ESCRITA que nem chegou ao servidor (ECONNREFUSED/EAI_AGAIN) pode ser repetida; 429 também (rejeitada antes de processar)", async () => {
  let n = 0; const r = await H.withBoundedRetry(() => { n++; if (n < 3) throw Object.assign(new Error("x"), { code: "ECONNREFUSED" }); return "ok"; }, { write: true, baseMs: 1, sleep: async () => {} });
  assert.equal(r.ok, true); assert.equal(n, 3);
  let k = 0; const r2 = await H.withBoundedRetry(() => { k++; if (k === 1) throw e429("1"); return "ok"; }, { write: true, sleep: async () => {} }); assert.equal(r2.ok, true);
});
await check("LEITURA transitória continua com backoff exponencial (200, 400) — comportamento anterior preservado", async () => {
  const sleeps = []; let n = 0; const r = await H.withBoundedRetry(() => { n++; if (n < 3) throw Object.assign(new Error("b"), { status: 503 }); return "ok"; }, { max: 5, baseMs: 100, sleep: async (ms) => sleeps.push(ms) });
  assert.equal(r.ok, true); assert.deepEqual(sleeps, [200, 400]);
});
await check("UNCERTAIN não é reenviado automaticamente: o resultado devolve o erro original para a reconciliação decidir", async () => {
  const err = Object.assign(new Error("x"), { status: 502 }); const r = await H.withBoundedRetry(() => { throw err; }, { write: true });
  assert.equal(r.error, err); assert.equal(r.ok, false);
});
console.log(`\nA75 429/escrita incerta: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
