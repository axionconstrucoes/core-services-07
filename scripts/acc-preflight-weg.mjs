// CLI do pré-voo do piloto WEG (SOMENTE LEITURA). Não grava, não envia, não conecta ao banco.
// Uso: node scripts/acc-preflight-weg.mjs --stage=PRE_VOO [--evidence=arquivo.json] [--dns] [--domain=axion.com.br] [--env-file=arquivo.env] [--json]
//  - variáveis: process.env (ou --env-file com NOME=valor; valores NUNCA são impressos);
//  - evidence: snapshot JSON coletado pelo operador (SELECTs read-only, painel Vercel, Actions);
//  - --dns: consulta SPF/DKIM/DMARC/MX (somente leitura).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import dnsp from "node:dns/promises";

register("./ts-module-resolver.mjs", import.meta.url);
const { parseGovernorConfig } = await import("../apps/web/lib/email/alert-send-governor");
const { evaluatePreflight, STAGES } = await import("./lib/preflight-weg.mjs");

const arg = (n, d = null) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const flag = (n) => process.argv.includes(`--${n}`);
const stage = (arg("stage") ?? "PRE_VOO").toUpperCase();
if (!STAGES.includes(stage)) { console.error(`etapa inválida. Use: ${STAGES.join(" | ")}`); process.exit(2); }

let env = { ...process.env };
const envFile = arg("env-file");
if (envFile) for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) { const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line); if (m) env[m[1]] = m[2].replace(/^"|"$/g, ""); }
// --evidence aceita vários arquivos separados por vírgula (ex.: snapshot do operador + saída de acc-verify-remote); mescla de 1 nível.
// Um snapshot do GitHub com status diferente de OK (NOT_RUN/ERROR) NÃO preenche nada: o item continua NOT_RUN no pré-voo.
const snapshot = arg("evidence")
  ? arg("evidence").split(",").map((f) => JSON.parse(readFileSync(f.trim(), "utf8"))).reduce((acc, part) => {
      if (part && part.status && part.status !== "OK") return acc;
      const { status: _s, repositorio: _r, manual: _m, reason: _x, ...rest } = part ?? {};
      for (const [k, v] of Object.entries(rest)) acc[k] = v && typeof v === "object" && !Array.isArray(v) ? { ...(acc[k] ?? {}), ...v } : v;
      return acc;
    }, {})
  : null;

const git = (...a) => { try { return execFileSync("git", a, { encoding: "utf8" }).trim(); } catch { return null; } };
const head = git("rev-parse", "--short=8", "HEAD");
const dirty = (git("status", "--porcelain") ?? "").split("\n").filter(Boolean);
const gitInfo = { head, clean: dirty.length === 0, dirtyCount: dirty.length, publishedContainsHead: (() => { const r = git("branch", "-r", "--contains", "HEAD"); return r === null ? null : r.length > 0; })() };

let dns = null;
if (flag("dns")) {
  const domain = arg("domain", "axion.com.br");
  const txt = async (n) => { try { return (await dnsp.resolveTxt(n)).map((p) => p.join("")); } catch { return []; } };
  const apex = await txt(domain);
  const dmarc = (await txt(`_dmarc.${domain}`)).find((t) => /^v=DMARC1/i.test(t));
  const selectors = (arg("dkim-selectors", "google,selector1,selector2,default,s1")).split(",");
  let dkim = false;
  for (const s of selectors) if ((await txt(`${s}._domainkey.${domain}`)).some((t) => /v=DKIM1|p=/.test(t))) dkim = true;
  let mx = false; try { mx = (await dnsp.resolveMx(domain)).length > 0; } catch { /* sem MX */ }
  dns = { spf: apex.some((t) => /^v=spf1/i.test(t)), dkim, dmarc: Boolean(dmarc), dmarcPolicy: dmarc ? /p=(\w+)/i.exec(dmarc)?.[1] ?? null : null, mx };
}

const report = evaluatePreflight({ stage, env, config: parseGovernorConfig(env), snapshot, git: gitInfo, dns });
if (flag("json")) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`PRÉ-VOO ${stage} — SOMENTE LEITURA (nenhum valor de variável é impresso)`);
  for (const r of report.results) console.log(`${r.status.padEnd(7)} ${r.id.padEnd(6)} ${r.detail}`);
  console.log(`\nResumo: ${JSON.stringify(report.summary)} | ${report.go ? "GO (esta etapa)" : "NO-GO"}`);
}
process.exit(report.summary.FAIL > 0 ? 1 : 0);
