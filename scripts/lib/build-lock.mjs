// R25 — exclusão mútua para builds do Next que compartilham o mesmo diretório de saída (.next). Causa registrada na R23/R24: duas regressões no
// mesmo worktree => "Another next build process is already running" (rc=1) sem defeito de código.
// Regras: lock por arquivo (criação exclusiva), PID do dono; dono morto => lock obsoleto removido; dono vivo => ESPERA (nunca encerra processo alheio).
import { openSync, closeSync, writeSync, readFileSync, unlinkSync, existsSync } from "node:fs";

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}
export function readLockOwner(file) {
  try { const j = JSON.parse(readFileSync(file, "utf8")); return { pid: Number(j.pid), startedAt: j.startedAt ?? null, label: j.label ?? null }; } catch { return null; }
}
/** Tenta adquirir. Retorna { acquired, owner, staleRemoved }. Nunca mata processo. */
export function tryAcquire(file, label = "build", { alive = pidAlive } = {}) {
  let staleRemoved = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, "wx");
      writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), label }));
      closeSync(fd);
      return { acquired: true, owner: null, staleRemoved };
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      const owner = readLockOwner(file);
      if (owner && alive(owner.pid)) return { acquired: false, owner, staleRemoved };
      try { unlinkSync(file); staleRemoved = true; } catch { /* outro processo removeu */ }
    }
  }
  return { acquired: false, owner: readLockOwner(file), staleRemoved };
}
export function release(file) {
  const owner = readLockOwner(file);
  if (owner && owner.pid === process.pid && existsSync(file)) { try { unlinkSync(file); } catch { /* já removido */ } return true; }
  return false;
}
/** Espera até `timeoutMs` pelo lock; registra no log quem é o dono. */
export async function acquireWithWait(file, label, { timeoutMs = 20 * 60_000, pollMs = 3000, log = () => {}, alive = pidAlive, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const t0 = Date.now(); let announced = false;
  for (;;) {
    const r = tryAcquire(file, label, { alive });
    if (r.acquired) return { ...r, waitedMs: Date.now() - t0 };
    if (!announced) { log(`lock ocupado por PID ${r.owner?.pid} (${r.owner?.label ?? "?"}, desde ${r.owner?.startedAt ?? "?"}); aguardando sem encerrar o processo`); announced = true; }
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout aguardando o lock (${file}); dono PID ${r.owner?.pid}`);
    await sleep(pollMs);
  }
}
