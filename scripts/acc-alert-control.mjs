// CLI administrativa da janela operacional dinâmica. PADRÃO = SIMULAÇÃO (não grava, não conecta).
// Uso:
//   node scripts/acc-alert-control.mjs open  --project=<uuid> --actor=<nome> --reason="<motivo>" --minutes=15 --sources=RISCO --types=RISK_PILOT_SINGLE
//   node scripts/acc-alert-control.mjs close --project=<uuid> --actor=<nome> --reason="<motivo>"
// Gravar de verdade (SOMENTE com autorização expressa do operador): acrescentar --apply, definir ACC_CONTROL_APPLY_CONFIRM com o texto
// que a simulação imprime e ter NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SECRET_KEY no ambiente. Nenhum valor secreto é impresso.
import { planControl, applyControl, expectedConfirmation } from "./lib/alert-control-admin.mjs";

const [op, ...rest] = process.argv.slice(2);
const arg = (n) => rest.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const flag = (n) => rest.includes(`--${n}`);
const list = (v) => (v ? v.split(",").map((x) => x.trim()).filter(Boolean) : undefined);

let entry;
try {
  entry = planControl({ op, projectId: arg("project"), actor: arg("actor"), reason: arg("reason"), minutes: arg("minutes"), sources: list(arg("sources")), types: list(arg("types")) });
} catch (e) {
  console.error(`ERRO: ${e.message}`);
  process.exit(2);
}
console.log(JSON.stringify({ modo: flag("apply") ? "APLICAR" : "SIMULACAO", operacao: op, registro: entry, confirmacao_exigida: expectedConfirmation(op, entry.projectId) }, null, 2));
if (!flag("apply")) {
  console.log("\nSimulação: nada foi gravado. Para aplicar é preciso --apply, a confirmação textual e autorização expressa do operador.");
  process.exit(0);
}
const missing = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SECRET_KEY"].filter((k) => !process.env[k]);
if (missing.length) {
  console.error(`ERRO: variáveis ausentes no ambiente: ${missing.join(", ")} (valores nunca são impressos)`);
  process.exit(2);
}
const { createClient } = await import("@supabase/supabase-js");
const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } });
try {
  const r = await applyControl({ client, entry, op, confirm: process.env.ACC_CONTROL_APPLY_CONFIRM });
  console.log(JSON.stringify({ gravado: r.written, verificado: r.verified, efetivo: r.effective, registro: r.entityId }, null, 2));
  process.exit(r.verified ? 0 : 1);
} catch (e) {
  console.error(`ERRO: ${e.message}`);
  process.exit(1);
}
