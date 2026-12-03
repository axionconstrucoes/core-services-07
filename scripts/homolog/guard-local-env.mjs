#!/usr/bin/env node
// REV.07.5 — guarda FAIL-CLOSED do app local de homologação (sem imprimir valores). Aborta (exit 1) se o ambiente apontar para produção,
// tiver integrações reais, provedor de e-mail real ou modo de envio real. Uso: node scripts/homolog/guard-local-env.mjs [--file=apps/web/.env.local]
import { readFileSync } from "node:fs";
import { checkEnvMap, parseDotenv } from "./check-env.mjs";
const f = process.argv.find((a) => a.startsWith("--file="))?.slice(7) ?? "apps/web/.env.local";
const full = parseDotenv(readFileSync(f, "utf8"));
// Segredos de cron SINTÉTICOS locais (prefixo homolog-local-) são permitidos; qualquer outro valor com esses nomes reprova.
const map = Object.fromEntries(Object.entries(full).filter(([k, v]) => !(/^(CRON_SECRET|ACC_RISK_ALERTS_CRON_SECRET)$/.test(k) && String(v).startsWith("homolog-local-"))));
const problems = [];
// chave de serviço é opcional neste modo; se existir, check-env a valida; se ausente, injeta um placeholder só para o restante das regras
const r = checkEnvMap({ SUPABASE_SECRET_KEY: map.SUPABASE_SECRET_KEY || "placeholder-nao-usado", ...map }, { targetRef: "gtadbeaevxglrqkhcwfz" });
problems.push(...r.problems);
if ((map.AXION_EMAIL_PROVIDER ?? "fake").toLowerCase() !== "fake") problems.push("AXION_EMAIL_PROVIDER deve ser 'fake' (ou ausente)");
if (map.ACC_OUTBOUND_MODE !== "pilot") problems.push("ACC_OUTBOUND_MODE deve ser 'pilot'");
if (!map.ACC_EMAIL_CAPTURE_DIR) problems.push("ACC_EMAIL_CAPTURE_DIR ausente (sem caixa de captura)");
for (const k of Object.keys(process.env)) if (/^(GOOGLE_GMAIL|CONSTRUMANAGER|CRON_SECRET|ANTHROPIC_API_KEY|OPENAI_API_KEY|ACC_RISK_ALERTS)/.test(k) && process.env[k]) problems.push(`${k} presente no ambiente do processo (deve estar ausente)`);
console.log(problems.length ? "GUARDA REPROVOU:" : "GUARDA OK: aponta só para o acc-homolog, provedor FAKE, modo piloto, captura ativa, sem integrações reais.");
problems.forEach((p) => console.log("  - " + p));
process.exit(problems.length ? 1 : 0);
