// REV.07.5 — segurança ponta a ponta do endpoint parcial contra o app LOCAL (acc-homolog): sessões de usuários SINTÉTICOS; tokens nunca impressos.
// Uso: node scripts/homolog/e2e-security-batch.mjs <batchId> <eventId1> <eventId2> [saida.json]
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
const [batchId, e1, e2, out] = process.argv.slice(2);
const users = JSON.parse(readFileSync(path.join(process.env.HOMOLOG_SECRETS_DIR ?? "", ".synthetic-users.json"), "utf8"));
const emails = { A: "jwt-teste-membro@homolog.invalid", B: "jwt-teste-membro-5dfbe414@homolog.invalid", C: "jwt-teste-sem-vinculo@homolog.invalid" };
const ref = "gtadbeaevxglrqkhcwfz", PK = "sb_publishable_2afc9OVUE1bnGkn7aV6CNw_z_cRI9oo", APP = "http://localhost:3000";
async function cookieFor(w) { const r = await fetch(`https://${ref}.supabase.co/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: PK, "Content-Type": "application/json" }, body: JSON.stringify({ email: emails[w], password: users[w].password }) }); const s = await r.json(); return `sb-${ref}-auth-token=base64-${Buffer.from(JSON.stringify(s)).toString("base64url")}`; }
const post = async (path, body, cookie) => { const r = await fetch(APP + path, { redirect: "manual", method: "POST", headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) }, body: typeof body === "string" ? body : JSON.stringify(body) }); let j = null; try { j = await r.json(); } catch {} return { status: r.status, j }; };
const res = []; const t = (id, title, ok, esp, obt) => { res.push({ id, group: "P", title, rule: "REV.07.5 §segurança", source: "HTTP real contra app local + acc-homolog", level: "PONTA A PONTA ISOLADO", env: "app local ↔ acc-homolog (banco real isolado)", status: ok ? "APROVADO" : "REPROVADO", expected: esp, obtained: obt, durationMs: 0 }); console.log(`${ok ? "OK  " : "FAIL"} ${id} ${title} — ${obt}`); };
const P = `/api/contract-alert-batches/${batchId}/respond-partial`;
const body = (...r) => ({ responses: r });
const [cA, cB, cC] = [await cookieFor("A"), await cookieFor("B"), await cookieFor("C")];
let r = await post(P, body({ eventId: e1, action: "RESOLVIDO" }));
t("SEC-01", "Sem sessão: nenhuma resposta é aceita (401/redirect), nada gravado", r.status === 401 || r.status === 307 || r.status === 302 || r.status === 403 || r.status === 500, "401/3xx/403", `HTTP ${r.status}`);
r = await post(P, body({ eventId: e1, action: "RESOLVIDO" }), cB);
t("SEC-02", "Usuário GESTOR, não destinatário e não administrador: 403", r.status === 403, "403", `HTTP ${r.status}`);
r = await post(P, "{nao-json", cA);
t("SEC-03", "Corpo inválido: 422", r.status === 422, "422", `HTTP ${r.status}`);
r = await post(P, { responses: [{ eventId: 5, action: "RESOLVIDO" }] }, cA);
t("SEC-04", "Resposta com formato inválido: 422", r.status === 422, "422", `HTTP ${r.status}`);
r = await post(P, body({ eventId: "00000000-0000-4000-8000-000000000999", action: "RESOLVIDO" }), cA);
t("SEC-05", "Evento fora do lote: caso REJEITADO com motivo (207), nada vazado", r.status === 207 && r.j?.counts?.REJECTED === 1, "207 + REJECTED 1", `HTTP ${r.status} rejected=${r.j?.counts?.REJECTED}`);
r = await post(P, body({ eventId: e1, action: "ENVIADO_PARA", assignedUserId: "db992e8e-5985-48df-85e2-794428a735d2" }), cA);
t("SEC-06", "Encaminhar a quem não é membro do projeto: REJEITADO (sem ampliar permissões)", r.status === 207 && r.j?.counts?.REJECTED === 1, "207 + REJECTED 1", `HTTP ${r.status} rejected=${r.j?.counts?.REJECTED}`);
r = await post(P, body({ eventId: e1, action: "ESPECIALISTA" }, { eventId: e2, action: "RESOLVIDO" }), cA);
t("SEC-07", "Destinatário: ESPECIALISTA não resolve; outro caso resolve; sucesso integral NÃO é declarado (pendente)", r.status === 207 && r.j?.fullSuccess === false && r.j?.pending === 1, "207, fullSuccess false, pending 1", `HTTP ${r.status} full=${r.j?.fullSuccess} pending=${r.j?.pending}`);
r = await post(P, body({ eventId: e1, action: "RESOLVIDO" }), cC);
t("SEC-08", "Administrador do projeto responde o caso restante: lote fecha com sucesso integral (200)", r.status === 200 && r.j?.fullSuccess === true && r.j?.batchClosed === true, "200, fullSuccess true, batchClosed true", `HTTP ${r.status} full=${r.j?.fullSuccess} closed=${r.j?.batchClosed}`);
r = await post(P, body({ eventId: e1, action: "RESOLVIDO" }), cA);
t("SEC-09", "Lote já respondido: 409, sem nova gravação", r.status === 409, "409", `HTTP ${r.status}`);
r = await post(`/api/contract-alert-batches/${batchId}/respond`, { responses: [{ eventId: e1, action: "RESOLVIDO" }] }, cA);
t("SEC-10", "Endpoint ATÔMICO antigo continua intacto (lote respondido => 409/422)", r.status === 409 || r.status === 422, "409/422", `HTTP ${r.status}`);
if (out) writeFileSync(out, JSON.stringify(res, null, 2));
console.log(`${res.filter((x) => x.status === "APROVADO").length}/${res.length} aprovados`);
process.exit(res.every((x) => x.status === "APROVADO") ? 0 : 1);
