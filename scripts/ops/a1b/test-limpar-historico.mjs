// Teste sintetico: frase FALSA em DPAPI temporario; historico FALSO. Nada real.
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs"; import { tmpdir } from "node:os"; import path from "node:path"; import { spawnSync } from "node:child_process"; import { randomBytes } from "node:crypto";
const d = mkdtempSync(path.join(tmpdir(), "lh-")); const fx = randomBytes(16).toString("hex") + "Zq"; const out = []; let f = 0; const ok = (c, m) => { out.push((c ? "OK   " : "FAIL ") + m); if (!c) f++; };
const dp = path.join(d, "f.dpapi"); spawnSync("powershell", ["-NoProfile", "-Command", "ConvertTo-SecureString $env:FX -AsPlainText -Force | ConvertFrom-SecureString | Set-Content -LiteralPath $env:DP -Encoding ASCII"], { env: { ...process.env, FX: fx, DP: dp } });
const H = path.join(d, "h.txt"); writeFileSync(H, ["Get-Date", `$k='${fx}'`, "git status", `echo ${fx} x`].join("\r\n"));
const run = (...a) => spawnSync("node", [path.resolve("limpar-historico-frase.mjs"), "--dpapi", dp, ...a], { encoding: "utf8" });
const s = run("--historico", H); ok(s.status === 10 && JSON.parse(s.stdout).numeros_das_linhas.join() === "2,4", "simulacao acusa linhas 2 e 4 e nao altera"); ok(readFileSync(H, "utf8").includes(fx), "simulacao nao modificou o historico");
const a = run("--historico", H, "--aplicar"); const c = readFileSync(H, "utf8"); ok(a.status === 0 && !c.includes(fx) && c.includes("git status") && c.includes("Get-Date") && c.includes("\r\n"), "aplicar remove so as linhas com a frase e preserva as demais e o fim de linha");
ok(!(s.stdout + s.stderr + a.stdout + a.stderr).includes(fx), "a frase nunca aparece na saida");
writeFileSync(path.join(d, "t.jsonl"), "x " + fx); ok(run("--varrer", d).status === 10, "varredura acusa arquivo com a frase (so conta)");
rmSync(d, { recursive: true, force: true }); console.log(out.join("\n")); console.log(f ? f + " FALHA(S)" : out.length + " OK"); process.exit(f ? 1 : 0);
