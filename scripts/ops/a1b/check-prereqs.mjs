// Verifica pré-requisitos A1b SEM imprimir segredos (apenas metadados: existência, comprimento, igualdade entre segredos, formato do endpoint).
import { existsSync } from "node:fs"; import path from "node:path";
import { getSecret, readJson, HOME_DIR, tlsEnv } from "./lib.mjs";
const r = []; const add = (n, ok, d) => { r.push({ item: n, ok, detalhe: d }); };
const names = ["chave-cripto", "db-senha", "storage-s3-id", "storage-s3-secret"]; const v = {};
for (const n of names) { if (!existsSync(path.join(HOME_DIR, n + ".dpapi"))) { add(n, false, "ausente"); continue; } try { v[n] = getSecret(n); add(n, true, `comprimento=${v[n].length}`); } catch { add(n, false, "ilegível (DPAPI)"); } }
if (v["chave-cripto"]) add("frase forte (≥ 24 caracteres)", v["chave-cripto"].length >= 24, `comprimento=${v["chave-cripto"].length}`);
const vals = Object.values(v); add("segredos distintos entre si", new Set(vals).size === vals.length, vals.length ? "comparação por igualdade (valores não exibidos)" : "n/a");
for (const n of names) if (v[n] && /[\r\n]|^\s|\s$|Set-Location|Get-Clipboard|\$dir/.test(v[n])) add(n + " sem quebras/lixo", false, "contém quebra de linha, espaço nas pontas ou texto de comando");
try { const c = readJson("db-conexao.json"); add("db-conexao.json", /pooler\.supabase\.com$/.test(c.host) && +c.port === 5432 && /^postgres\.[a-z0-9]{20}$/.test(c.user), `host=${c.host} porta=${c.port} usuario_formato_ok=${/^postgres\.[a-z0-9]{20}$/.test(c.user)}`); } catch { add("db-conexao.json", false, "ausente/ilegível"); }
try { const s = readJson("storage-s3.json"); const ok = /^https:\/\/[a-z0-9]{20}\.(storage\.)?supabase\.co\/storage\/v1\/s3$/.test(s.endpoint); add("storage-s3.json", ok, ok ? "endpoint no formato esperado" : "endpoint fora do formato https://<ref>.supabase.co/storage/v1/s3"); } catch { add("storage-s3.json", false, "ausente/ilegível"); }
try { tlsEnv(readJson("db-conexao.json")); add("TLS verify-full + CA (supabase-ca.crt válida, não expirada)", true, "CA presente e sslmode=verify-full"); } catch (e) { add("TLS verify-full + CA (supabase-ca.crt)", false, String(e.message).slice(0, 160)); }
for (const x of r) console.log((x.ok ? "OK    " : "FALHA ") + x.item + " — " + x.detalhe);
process.exit(r.every((x) => x.ok) ? 0 : 1);
