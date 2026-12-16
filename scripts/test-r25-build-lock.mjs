// R25 — exclusão mútua de builds: aquisição exclusiva, dono vivo => espera (não mata), dono morto => lock obsoleto removido, liberação só pelo dono,
// e serialização REAL de dois processos concorrentes. Sem rede.
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tryAcquire, release, acquireWithWait, pidAlive } from "./lib/build-lock.mjs";

let ok = 0, fail = 0;
const check = async (n, f) => { try { await f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", e.message); fail++; } };
const dir = mkdtempSync(path.join(tmpdir(), "acc-lock-"));
const here = path.dirname(fileURLToPath(import.meta.url));

await check("adquire; segunda tentativa com dono vivo é recusada e identifica o dono (sem encerrá-lo)", () => {
  const f = path.join(dir, "a.lock"); const a = tryAcquire(f, "x"); assert.equal(a.acquired, true);
  const b = tryAcquire(f, "y"); assert.equal(b.acquired, false); assert.equal(b.owner.pid, process.pid); assert.ok(pidAlive(process.pid));
  assert.equal(release(f), true); assert.equal(existsSync(f), false);
});
await check("dono morto => lock obsoleto removido e adquirido", () => {
  const f = path.join(dir, "b.lock"); writeFileSync(f, JSON.stringify({ pid: 999999, startedAt: "2026-01-01", label: "morto" }));
  const r = tryAcquire(f, "novo", { alive: () => false }); assert.equal(r.acquired, true); assert.equal(r.staleRemoved, true); release(f);
});
await check("arquivo de lock corrompido é tratado como obsoleto", () => {
  const f = path.join(dir, "c.lock"); writeFileSync(f, "lixo{{"); const r = tryAcquire(f, "n"); assert.equal(r.acquired, true); release(f);
});
await check("liberação só pelo dono (outro PID não apaga o lock)", () => {
  const f = path.join(dir, "d.lock"); writeFileSync(f, JSON.stringify({ pid: process.pid + 1, label: "outro" })); assert.equal(release(f), false); assert.equal(existsSync(f), true);
});
await check("acquireWithWait espera o dono liberar e depois adquire; timeout quando o dono não libera", async () => {
  const f = path.join(dir, "e.lock"); tryAcquire(f, "dono"); let polls = 0;
  const p = acquireWithWait(f, "esperando", { pollMs: 5, timeoutMs: 2000, sleep: async (ms) => { polls++; if (polls === 3) release(f); await new Promise((r) => setTimeout(r, ms)); } });
  const r = await p; assert.equal(r.acquired, true); assert.ok(polls >= 3); release(f);
  tryAcquire(f, "dono2"); await assert.rejects(acquireWithWait(f, "t", { pollMs: 5, timeoutMs: 30 }), /timeout/); release(f);
});
await check("dois processos reais concorrentes são SERIALIZADOS (nenhuma sobreposição de execução)", async () => {
  const f = path.join(dir, "f.lock"); const log = path.join(dir, "log.txt"); writeFileSync(log, "");
  const script = `const fs=require("fs");const l=process.argv[1];const id=process.argv[2];fs.appendFileSync(l,"start "+id+"\\n");setTimeout(()=>{fs.appendFileSync(l,"end "+id+"\\n")},700)`;
  const mk = (id) => new Promise((res) => { const c = spawn(process.execPath, [path.join(here, "with-build-lock.mjs"), `--lock=${f}`, "--timeout-min=1", "--", process.execPath, "-e", script, log, id], { stdio: "ignore" }); c.on("exit", (code) => res(code)); });
  const codes = await Promise.all([mk("A"), mk("B")]);
  assert.deepEqual(codes, [0, 0]);
  const lines = readFileSync(log, "utf8").trim().split("\n");
  assert.equal(lines.length, 4); assert.ok(/^start (A|B)$/.test(lines[0]) && /^end (A|B)$/.test(lines[1]) && /^start (A|B)$/.test(lines[2]) && /^end (A|B)$/.test(lines[3]), lines.join(" | "));
  assert.equal(lines[0].split(" ")[1], lines[1].split(" ")[1]); assert.equal(existsSync(f), false, "lock liberado");
});
await check("caminho oficial: `npm run build` da raiz passa pelo wrapper de trava (não contorna em silêncio)", () => {
  const pkg = JSON.parse(readFileSync(path.join(here, "..", "package.json"), "utf8"));
  assert.match(pkg.scripts.build, /scripts\/with-build-lock\.mjs/); assert.match(pkg.scripts.build, /npm run build --workspace=apps\/web/);
});
await check("lock ocupado por processo vivo: o wrapper ESPERA e falha por timeout sem executar o comando nem encerrar o dono", async () => {
  const f = path.join(dir, "g.lock"); tryAcquire(f, "dono-vivo"); const marker = path.join(dir, "executou.txt");
  const code = await new Promise((res) => { const c = spawn(process.execPath, [path.join(here, "with-build-lock.mjs"), `--lock=${f}`, "--timeout-min=0.02", "--", process.execPath, "-e", `require("fs").writeFileSync(${JSON.stringify(marker)},"x")`], { stdio: "ignore" }); c.on("exit", res); });
  assert.notEqual(code, 0); assert.equal(existsSync(marker), false, "comando não pode executar sem o lock"); assert.equal(pidAlive(process.pid), true); assert.equal(release(f), true);
});
await check("reutilização de PID: lock de PID que não é mais o dono (processo morto) é recuperado", () => {
  const f = path.join(dir, "h.lock"); writeFileSync(f, JSON.stringify({ pid: 2147480000, startedAt: "2026-01-01", label: "pid-reciclado" }));
  const r = tryAcquire(f, "novo"); assert.equal(r.acquired, true); assert.equal(r.staleRemoved, true); release(f);
});
await check("reentrância: wrapper dentro de wrapper (ex.: regressão chama o wrapper e o build da raiz também) NÃO trava contra o próprio pai e o lock é liberado ao fim", async () => {
  const f = path.join(dir, "n.lock"); const w = path.join(here, "with-build-lock.mjs"); const marker = path.join(dir, "aninhado.txt");
  const inner = JSON.stringify([w, `--lock=${f}`, "--timeout-min=0.05", "--", process.execPath, "-e", `require("fs").writeFileSync(${JSON.stringify(marker)},"ok")`]);
  const code = await new Promise((res) => { const c = spawn(process.execPath, [w, `--lock=${f}`, "--timeout-min=0.05", "--", process.execPath, "-e", `const r=require("child_process").spawnSync(process.execPath,${inner},{stdio:"inherit"});process.exit(r.status)`], { stdio: "ignore" }); c.on("exit", res); });
  assert.equal(code, 0); assert.equal(readFileSync(marker, "utf8"), "ok"); assert.equal(existsSync(f), false, "lock liberado ao fim");
});
console.log(`\nR25 build-lock: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
