#!/usr/bin/env node
// REV.07.5 — gera (fora do repositório) um snippet Playwright que injeta a sessão de um usuário SINTÉTICO do acc-homolog nos cookies do app local.
// Os tokens vão direto para o arquivo de saída (nunca impressos). Uso: node make-playwright-login.mjs <A|B|C> <saida.js> [urlDestino]
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
const [who, out, dest] = process.argv.slice(2);
const users = JSON.parse(readFileSync(path.join(process.env.HOMOLOG_SECRETS_DIR ?? "", ".synthetic-users.json"), "utf8"));
const emails = { A: "jwt-teste-membro@homolog.invalid", B: "jwt-teste-membro-5dfbe414@homolog.invalid", C: "jwt-teste-sem-vinculo@homolog.invalid" };
const ref = "gtadbeaevxglrqkhcwfz";
const r = await fetch(`https://${ref}.supabase.co/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: "sb_publishable_2afc9OVUE1bnGkn7aV6CNw_z_cRI9oo", "Content-Type": "application/json" }, body: JSON.stringify({ email: emails[who], password: users[who].password }) });
const session = await r.json();
if (!session.access_token) { console.log("login sintético falhou HTTP", r.status); process.exit(1); }
const value = "base64-" + Buffer.from(JSON.stringify(session)).toString("base64url");
const chunks = []; for (let i = 0; i < value.length; i += 3180) chunks.push(value.slice(i, i + 3180));
const name = `sb-${ref}-auth-token`;
const cookies = chunks.map((c, i) => ({ name: chunks.length === 1 ? name : `${name}.${i}`, value: c, domain: "localhost", path: "/", httpOnly: false, secure: false, sameSite: "Lax" }));
writeFileSync(out, `async (page) => { await page.context().clearCookies(); await page.context().addCookies(${JSON.stringify(cookies)}); const resp = await page.goto(${JSON.stringify(dest ?? "http://localhost:3000/")}); return { http: resp.status(), url: page.url(), title: await page.title() }; }`);
console.log(`snippet gerado para o usuário sintético ${who} (${chunks.length} cookie(s); tokens não exibidos)`);
