// Verificação remota SOMENTE LEITURA do GitHub Actions para o pré-voo do piloto WEG (R09).
// Uso: node scripts/acc-verify-remote.mjs [--out=snapshot-github.json]
// Credencial (opcional): GITHUB_TOKEN ou GH_TOKEN no ambiente. Sem ela, o resultado é NOT_RUN com os comandos manuais equivalentes.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { collectGithubSnapshot, parseRepo } from "./lib/remote-readonly.mjs";

const out = process.argv.slice(2).find((a) => a.startsWith("--out="))?.slice(6);
let remote = "";
try { remote = execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8" }).trim(); } catch { /* sem remoto */ }
const repo = parseRepo(remote);
const result = await collectGithubSnapshot({ token: process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "", owner: repo?.owner, repo: repo?.repo });
const text = JSON.stringify({ repositorio: repo ? `${repo.owner}/${repo.repo}` : null, ...result }, null, 2);
console.log(text);
if (out) writeFileSync(out, text);
process.exit(result.status === "OK" ? 0 : result.status === "NOT_RUN" ? 3 : 1);
