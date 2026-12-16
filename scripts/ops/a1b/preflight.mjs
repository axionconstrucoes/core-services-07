// A1b preflight (SOMENTE LEITURA): round-trip de cifra com a frase real em dados sintéticos + conexão ao banco (select).
import { spawn } from "node:child_process";
import { randomBytes, createHash } from "node:crypto";
import { getSecret, readJson, dockerPg, gpgEncrypt, gpgDecrypt, Meter, sanitize, tlsEnv } from "./lib.mjs";
const pass = getSecret("chave-cripto"); const dbpw = getSecret("db-senha"); const c = readJson("db-conexao.json");
const out = {};
// 1) round-trip (sintético) com a frase real; saída do cifrado fica só em memória
const data = randomBytes(2 * 1024 * 1024); const want = createHash("sha256").update(data).digest("hex");
const enc = gpgEncrypt(pass); const chunks = []; enc.stdout.on("data", (d) => chunks.push(d));
enc.stdin.end(data); await new Promise((r) => enc.on("close", r));
const cipher = Buffer.concat(chunks);
const dec = gpgDecrypt(pass); const m = new Meter(); dec.stdout.on("data", (d) => m.add(d)); dec.stdin.write(cipher); dec.stdin.end(); await new Promise((r) => dec.on("close", r));
out.cifra_roundtrip_ok = m.done().sha256 === want; out.cifra_tamanho_cifrado = cipher.length;
// 2) conexão somente leitura
const sql = "select current_user, split_part(version(),' ',2) ver, to_char(now() at time zone 'utc','YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') utc, pg_database_size(current_database()) bytes, (select count(*) from supabase_migrations.schema_migrations) migrations, current_setting('server_version') sv, (select rolbypassrls from pg_roles where rolname=current_user) bypassrls";
const p = dockerPg(`psql -X -A -t -F '|' -h ${c.host} -p ${c.port} -U ${c.user} -d ${c.dbname} -c "${sql}"`, { password: dbpw, extraEnv: [...tlsEnv(c).env, "PGOPTIONS=-c default_transaction_read_only=on"], mount: tlsEnv(c).mount, name: "acc-a1b-preflight" });
let so = "", se = ""; p.stdout.on("data", (d) => so += d); p.stderr.on("data", (d) => se += d); p.stdin.end();
const rc = await new Promise((r) => p.on("close", r));
out.db_rc = rc; out.db = sanitize(so.trim(), [dbpw]); if (rc) out.db_erro = sanitize(se.trim(), [dbpw, pass]).slice(0, 300);
console.log(JSON.stringify(out, null, 1));
