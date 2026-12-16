// R14 (AUD-03) — a consulta A11 roda dentro de BEGIN READ ONLY e uma escrita na mesma transação é recusada (prova da proteção). PGlite local.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const sql = readFileSync(new URL("../docs/homologacao/r12/sql/a11-producao-metadados-somente-leitura.sql", import.meta.url), "utf8");
let ok = 0, fail = 0; const check = async (n, f) => { try { await f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", e.message); fail++; } };
const db = new PGlite();
for (const r of ["anon", "authenticated", "service_role"]) await db.exec(`create role ${r} nologin`);
await db.exec("create table public.t (id int)");
await check("A11 é um único SELECT (sem DML/DDL/CALL/DO)", () => { const body = sql.replace(/--.*$/gm, "").trim().replace(/;\s*$/, ""); assert.ok(!/;/.test(body), "mais de uma instrução"); assert.match(body, /^(with|select)\b/i); assert.doesNotMatch(body, /\b(insert|update|delete|truncate|drop|alter|create|grant|revoke|call|do)\b\s/i); });
await check("A11 executa dentro de BEGIN READ ONLY e devolve JSON", async () => { await db.exec("begin read only"); const r = await db.query(sql.replace(/;\s*$/, "")); await db.exec("rollback"); assert.ok(JSON.stringify(r.rows[0]).length > 500); });
await check("controle: com BEGIN READ ONLY uma escrita é RECUSADA", async () => { await db.exec("begin read only"); let err = null; try { await db.exec("insert into public.t values (1)"); } catch (e) { err = e; } await db.exec("rollback"); assert.ok(err && /read-only/i.test(String(err.message))); });
console.log(`\nA11 read-only: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
