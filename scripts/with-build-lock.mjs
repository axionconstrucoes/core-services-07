// Uso: node scripts/with-build-lock.mjs [--lock=<arquivo>] [--timeout-min=N] -- <comando> [args...]
// Executa o comando sob exclusão mútua (ex.: `node scripts/with-build-lock.mjs -- npm run build`). Desde a R25 o `npm run build` da raiz já passa por este wrapper (package.json); construir direto em apps/web (`next build`) contorna a trava e não é um caminho oficial.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { acquireWithWait, release } from "./lib/build-lock.mjs";

const argv = process.argv.slice(2);
const sep = argv.indexOf("--");
const opts = sep >= 0 ? argv.slice(0, sep) : [];
const cmd = sep >= 0 ? argv.slice(sep + 1) : [];
if (cmd.length === 0) { console.error("uso: with-build-lock.mjs [--lock=f] [--timeout-min=N] -- <comando>"); process.exit(2); }
const lockFile = (opts.find((o) => o.startsWith("--lock=")) ?? "").slice(7) || path.join(process.cwd(), "apps", "web", ".next-build.lock");
const timeoutMin = Number((opts.find((o) => o.startsWith("--timeout-min=")) ?? "").slice(14)) || 20;
// Reentrância: um wrapper filho (ex.: `with-build-lock -- npm run build`, cujo script da raiz também usa o wrapper) herda o lock do pai e NÃO tenta adquiri-lo de novo
// (senão travaria contra o próprio pai). A variável só vale para o MESMO arquivo de lock e só existe dentro do processo que realmente o detém.
if (process.env.ACC_BUILD_LOCK_HELD === lockFile && existsSync(lockFile)) {
  console.log("[build-lock] lock já mantido pelo processo pai; reutilizando");
  const nested = spawn(cmd[0], cmd.slice(1), { stdio: "inherit", shell: process.platform === "win32" && /^(npm|npx|pnpm|yarn)(\.cmd)?$/i.test(cmd[0]) });
  nested.on("exit", (code) => process.exit(code ?? 1));
} else {
const r = await acquireWithWait(lockFile, cmd.join(" ").slice(0, 80), { timeoutMs: timeoutMin * 60_000, log: (m) => console.log(`[build-lock] ${m}`) });
console.log(`[build-lock] adquirido${r.staleRemoved ? " (lock obsoleto removido)" : ""} após ${r.waitedMs} ms`);
const done = () => release(lockFile);
process.on("exit", done);
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { done(); process.exit(130); });
const child = spawn(cmd[0], cmd.slice(1), { stdio: "inherit", env: { ...process.env, ACC_BUILD_LOCK_HELD: lockFile }, shell: process.platform === "win32" && /^(npm|npx|pnpm|yarn)(\.cmd)?$/i.test(cmd[0]) });
child.on("exit", (code) => { done(); process.exit(code ?? 1); });
}
