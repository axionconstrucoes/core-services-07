// R25 REV.05 / A54 — recupera processamentos residuais (PROCESSING parado) e execuções PREPARING abandonadas. SIMULAÇÃO (somente leitura) por padrão. `--apply` só grava com autorização expressa (ver resolveRecoveryMode); nunca em execução agendada.
// Escreve somente status/mensagem (nunca apaga). Usa SUPABASE_SECRET_KEY no servidor/workflow. Código de saída 3 se houver versão esgotada (escalonar).
import { createClient } from "@supabase/supabase-js";
import { createSupabaseStore, recoverStaleProcessing, recoverAbandonedPreparing, resolveRecoveryMode, readOnlySupabase } from "./lib/self-healing.mjs";
let apply;
try { ({ apply } = resolveRecoveryMode({ argv: process.argv, env: process.env })); } catch (e) { console.error(e.message); process.exit(4); }
const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SECRET_KEY;
if (!url || !key) { console.error("Credenciais do Supabase ausentes."); process.exit(2); }
const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const store = createSupabaseStore(apply ? client : readOnlySupabase(client));
const a = await recoverStaleProcessing(store, { apply });
const b = process.argv.includes("--preparing") ? await recoverAbandonedPreparing(store, { apply }) : { audit: [] };
console.log(JSON.stringify({ modo: apply ? "APLICADO" : "SIMULACAO", processamento: a.audit, preparing: b.audit }, null, 2));
process.exit(a.escalate.length ? 3 : 0);
