// R11 — Executor determinístico de regressão: roda comandos em sequência, grava log bruto por comando, código de saída, duração e
// contagens "RESULTADO: N passaram, M falharam". Não para na primeira falha. Sucesso global = todos exit 0. Nada de rede/IA real.
// Uso: node scripts/r11-regression.mjs <pasta-saida>
import { spawnSync, execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
const outDir = path.resolve(process.argv[2] ?? "regression-out");
mkdirSync(outDir, { recursive: true });
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const steps = [
  ["tsc", "node", ["node_modules/typescript/bin/tsc", "--noEmit", "-p", "apps/web"]],
  ["lint", npm, ["run", "lint"]],
  ["web-unit", npm, ["test"]],
  ["scripts-list", "node", ["scripts/run-test-list.mjs", "--keep-going"]],
  ["alerts", npm, ["run", "test:alerts"]],
  ["alert-sim", npm, ["run", "test:alert-sim"]],
  ["email", npm, ["run", "test:email"]],
  ["ssma", npm, ["run", "test:ssma"]],
  ["build", npm, ["run", "build"]],
].filter(([n]) => !process.env.R11_ONLY || process.env.R11_ONLY.split(",").includes(n));
const git = (a) => { try { return execSync(`git ${a}`, { encoding: "utf8" }).trim(); } catch { return null; } };
const meta = { at: new Date().toISOString(), commit: git("rev-parse HEAD"), branch: git("rev-parse --abbrev-ref HEAD"), dirty: !!git("status --porcelain"),
  node: process.version, npm: execSync(`${npm} -v`, { encoding: "utf8", shell: true }).trim(), os: `${os.platform()} ${os.release()}`, cpus: os.cpus().length, ram_gb: Math.round(os.totalmem() / 2 ** 30), ci_node: "24" };
const results = [];
for (const [name, cmd, args] of steps) {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { encoding: "utf8", shell: process.platform === "win32", maxBuffer: 256 * 1024 * 1024, timeout: 40 * 60_000, env: { ...process.env, CI: "1", NEXT_TELEMETRY_DISABLED: "1" } });
  const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
  writeFileSync(path.join(outDir, `${name}.log`), out);
  const tallies = [...out.matchAll(/RESULTADO:\s*(\d+)\s+passaram,\s*(\d+)\s+falharam/g)].map((m) => [Number(m[1]), Number(m[2])]);
  const node = /ℹ tests (\d+)[\s\S]*?ℹ pass (\d+)[\s\S]*?ℹ fail (\d+)/.exec(out);
  const row = { name, cmd: `${cmd} ${args.join(" ")}`, exit: r.status, signal: r.signal ?? null, timedOut: r.error?.code === "ETIMEDOUT", seconds: Math.round((Date.now() - t0) / 1000),
    suites_com_resultado: tallies.length, verificacoes_passaram: tallies.reduce((a, t) => a + t[0], 0), verificacoes_falharam: tallies.reduce((a, t) => a + t[1], 0),
    node_test: node ? { tests: +node[1], pass: +node[2], fail: +node[3] } : null, warnings: (out.match(/\bwarn(ing)?\b/gi) ?? []).length, status: r.status === 0 ? "PASS" : "FAIL" };
  results.push(row);
  console.log(`${row.status} ${name} exit=${row.exit} ${row.seconds}s suites=${row.suites_com_resultado} ok=${row.verificacoes_passaram} falhas=${row.verificacoes_falharam}`);
  writeFileSync(path.join(outDir, "summary.json"), JSON.stringify({ meta, results }, null, 2) + "\n");
}
const bad = results.filter((r) => r.exit !== 0);
console.log(`REGRESSAO: ${results.length - bad.length}/${results.length} comandos OK; falhas: ${bad.map((b) => b.name).join(",") || "nenhuma"}`);
process.exit(bad.length ? 1 : 0);
