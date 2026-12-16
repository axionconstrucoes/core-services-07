// Gera o SQL de aplicação da R17 (wrapper atômico + registro). Uso: node scripts/gen-r17-apply-sql.mjs [saida.sql]   (sem saída => stdout)
import { readFileSync, writeFileSync } from "node:fs";
import { buildR17ApplySql, R17_VERSION, R17_NAME } from "./lib/r17-apply-wrapper.mjs";
const sql = buildR17ApplySql(readFileSync(new URL(`../supabase/migrations/${R17_VERSION}_${R17_NAME}.sql`, import.meta.url), "utf8"));
const out = process.argv[2]; if (out) writeFileSync(out, sql); else process.stdout.write(sql);
