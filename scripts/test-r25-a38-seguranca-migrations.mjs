// R25 REV.04 / A38 — auditoria ESTÁTICA de segurança das migrations R25 (100000..132000): search_path fixo em SECURITY DEFINER, privilégios (sem anon/public),
// RLS em tabelas novas, checagem de autorização nas RPCs com project_id, ausência de segredo literal. Testes negativos dinâmicos: test-r25-realpg.mjs (RLS/RBAC em PG real).
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";
const dir = new URL("../supabase/migrations/", import.meta.url);
const files = readdirSync(dir).filter((f) => /^202612211\d{5}_/.test(f)).sort();
let ok = 0, fail = 0; const check = (n, f) => { try { f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", e.message); fail++; } };
const src = Object.fromEntries(files.map((f) => [f, readFileSync(new URL(f, dir), "utf8")]));
const fnRe = /create\s+(?:or\s+replace\s+)?function\s+(public\.[a-z0-9_]+)\s*\(([\s\S]*?)\)\s*returns[\s\S]*?\$[a-z_]*\$([\s\S]*?)\$[a-z_]*\$\s*;/gi;
const funcs = [];
for (const [f, s] of Object.entries(src)) { let m; fnRe.lastIndex = 0; while ((m = fnRe.exec(s))) { const head = m[0].slice(0, m[0].indexOf("$")); funcs.push({ f, name: m[1], args: m[2], body: m[3], head, secdef: /security\s+definer/i.test(head), hasPath: /set\s+search_path/i.test(head) }); } }
check("migrations R25 encontradas e funções analisadas", () => { assert.ok(files.length >= 6, files.join()); assert.ok(funcs.length >= 10, String(funcs.length)); });
check("todo SECURITY DEFINER fixa search_path", () => { const bad = funcs.filter((x) => x.secdef && !x.hasPath).map((x) => x.name); assert.deepEqual(bad, []); });
check("nenhum grant a anon/public; execução só para authenticated/service_role", () => { for (const [f, s] of Object.entries(src)) { assert.ok(!/grant\s+[^;]*\bto\s+(anon|public)\b/i.test(s), `${f}: grant a anon/public`); } });
check("toda função SECURITY DEFINER tem revoke de public/anon no mesmo arquivo", () => {
  const bad = funcs.filter((x) => x.secdef && !new RegExp(`revoke\\s+[^;]*${x.name.replace(".", "\\.")}[^;]*from\\s+[^;]*(public|anon)`, "i").test(src[x.f]) && !new RegExp(`revoke\\s+all\\s+on\\s+function\\s+${x.name.replace(".", "\\.")}`, "i").test(src[x.f])).map((x) => x.name);
  assert.deepEqual(bad, []);
});
check("toda tabela nova em public habilita RLS", () => {
  for (const [f, s] of Object.entries(src)) for (const m of s.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(public\.[a-z0-9_]+)/gi)) { const t = m[1].split(".")[1]; const direct = new RegExp(`alter\\s+table\\s+${m[1].replace(".", "\\.")}\\s+enable\\s+row\\s+level\\s+security`, "i").test(s);
    const loop = new RegExp(`array\\[[^\\]]*'${t}'[^\\]]*\\][\\s\\S]{0,200}enable row level security`, "i").test(s); assert.ok(direct || loop, `${f}: ${m[1]} sem RLS`); }
});
check("RPCs autenticadas com p_project_id/p_id checam autorização (acesso/permissão/membership/auth.uid) ou são exclusivas de service_role", () => {
  const internal = (x) => new RegExp(`revoke\\s+[^;]*${x.name.replace(".", "\\.")}[^;]*from\\s+[^;]*authenticated`, "i").test(src[x.f]); // internas: nem authenticated executa
  const bad = funcs.filter((x) => x.secdef && !internal(x) && /p_project_id|p_policy_id|p_id\b|p_batch_id|p_suggestion_id|p_staged/i.test(x.args) && !/(insurance_access|has_project_permission|project_memberships|auth\.uid\(\)|auth\.role\(\)|service_role|workspace_|_access\()/i.test(x.body)).map((x) => x.name);
  assert.deepEqual(bad, []);
});
check("sem segredo literal (chave/token/senha) nas migrations R25", () => { for (const [f, s] of Object.entries(src)) assert.ok(!/(sk-[a-z0-9_-]{16,}|eyJ[a-zA-Z0-9_-]{20,}\.|password\s*=\s*'[^']+'|api[_-]?key\s*=\s*'[^']+')/i.test(s), `${f}: possível segredo`); });
check("funções de hash/conteúdo da validação não são executáveis por authenticated/anon", () => { const s = src["20261221132000_insurance_requirement_write_paths.sql"]; assert.match(s, /revoke[^;]*insurance_policy_content_hash[^;]*from[^;]*(authenticated|public)/i); });
console.log(`\nR25 A38 segurança estática das migrations: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
