#!/usr/bin/env node
// REV.07.5 — valida a conexão do app local com o acc-homolog SEM imprimir nenhum valor secreto.
// 1) check-env (nomes, coerência, ref não operacional); 2) chamada REST com a chave secreta (somente status HTTP);
// 3) confirma que o banco é o de homologação (projeto sentinela sintético existe); 4) com --prepare, copia o dotenv para apps/web/.env.local (gitignored).
// Uso: HOMOLOG_TARGET_REF=<ref> node scripts/homolog/validate-connection.mjs --file=<dotenv fora do repo> [--prepare]
import { readFileSync, existsSync, writeFileSync, copyFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkEnvMap, parseDotenv } from "./check-env.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const file = process.argv.find((a) => a.startsWith("--file="))?.slice(7);
const prepare = process.argv.includes("--prepare");
const targetRef = process.env.HOMOLOG_TARGET_REF ?? "gtadbeaevxglrqkhcwfz";
const fail = (m, code = 1) => { console.log(`FALHA: ${m}`); process.exit(code); };

if (!file || !existsSync(file)) fail("informe --file=<dotenv de homologação (fora do repositório)>", 2);
const map = parseDotenv(readFileSync(file, "utf8"));
if (!map.SUPABASE_SECRET_KEY) fail("SUPABASE_SECRET_KEY ainda está vazia no arquivo (cole a chave secreta do acc-homolog e salve).", 3);
const env = checkEnvMap(map, { targetRef });
if (!env.ok) { env.problems.forEach((p) => console.log(`  - ${p}`)); fail("check-env reprovou."); }
console.log("check-env: OK");

const base = map.NEXT_PUBLIC_SUPABASE_URL.replace(/\/$/, "");
const key = map.SUPABASE_SECRET_KEY;
// A chave nunca é impressa. Se for JWT legado, só o papel e o ref (não secretos) são conferidos.
if (key.split(".").length === 3) {
  try { const p = JSON.parse(Buffer.from(key.split(".")[1], "base64url").toString("utf8")); if (p.ref && p.ref !== targetRef) fail(`a chave pertence a OUTRO projeto (ref ${p.ref}).`); if (p.role && p.role !== "service_role") fail(`a chave tem papel '${p.role}', esperado service_role.`); } catch { /* formato novo (sb_secret_) segue */ }
}
async function rest(p) { const r = await fetch(`${base}/rest/v1/${p}`, { headers: { apikey: key, Authorization: `Bearer ${key}` } }); return { status: r.status, body: r.ok ? await r.json() : null }; }
let res;
try { res = await rest("projects?select=code&code=eq.HOMOLOG-SENTINELA&limit=1"); } catch (e) { fail(`sem rede/DNS: ${e.message}`); }
console.log(`REST (service role) HTTP ${res.status}`);
if (res.status === 401 || res.status === 403) fail("chave rejeitada pelo acc-homolog.");
if (res.status !== 200) fail(`resposta inesperada (HTTP ${res.status}).`);
if (!Array.isArray(res.body) || res.body.length !== 1) fail("o banco não contém o projeto sentinela HOMOLOG-SENTINELA: NÃO é o acc-homolog esperado. Abortado.");
console.log("banco confirmado: contém o projeto sintético HOMOLOG-SENTINELA (acc-homolog).");

if (prepare) {
  const dest = path.resolve(here, "..", "..", "apps", "web", ".env.local");
  if (existsSync(dest)) { const cur = parseDotenv(readFileSync(dest, "utf8")); if (!String(cur.NEXT_PUBLIC_SUPABASE_URL ?? "").includes(targetRef)) fail("apps/web/.env.local já existe e NÃO aponta para o acc-homolog: não foi sobrescrito."); }
  copyFileSync(file, dest);
  console.log("apps/web/.env.local preparado (arquivo ignorado pelo Git).");
}
console.log("CONEXÃO VALIDADA (nenhum segredo exibido).");
