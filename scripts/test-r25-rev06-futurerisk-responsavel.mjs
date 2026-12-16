// A76 (AUD-R25-51 / AUD-R25-55) — responsável do risco futuro carregado sem inventar ninguém, isolado por projeto, e sem confundir campo exibido com execução.
import assert from "node:assert/strict";
import * as await_fs from "node:fs";
import { readFileSync } from "node:fs";
import { register } from "node:module";
register("./ts-module-resolver.mjs", import.meta.url);
const { resolveRequirementResponsible: R, collectResponsibleRefs } = await import("../apps/web/lib/insurance-ui/requirement-responsible");
const { loadInsuranceRequirements } = await import("../apps/web/lib/insurance-ui/load-requirements");
let ok = 0, fail = 0; const check = async (n, f) => { try { await f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", String(e.message).split("\n")[0].slice(0, 300)); fail++; } };
const src = { activeMemberNames: { u1: "Ana Souza", u2: "Bruno Lima" }, areaResponsibleUserId: { JURIDICO: "u2", FINANCEIRO: null, ENGENHARIA: "uFora" } };

await check("usuário nomeado e membro ativo → nome", () => assert.deepEqual(R({ responsible_user_id: "u1" }, src), { responsible: "Ana Souza", basis: "USUARIO_CONFIRMADO" }));
await check("usuário que NÃO é membro ativo deste projeto → nunca aparece (null, USUARIO_FORA_DO_PROJETO)", () => assert.deepEqual(R({ responsible_user_id: "uOutroProjeto" }, src), { responsible: null, basis: "USUARIO_FORA_DO_PROJETO" }));
await check("área com responsável direto ativo → nome + área", () => assert.deepEqual(R({ responsible_area: "JURIDICO" }, src), { responsible: "Bruno Lima (responsável da área JURIDICO)", basis: "AREA_SLA" }));
await check("área sem responsável cadastrado, ou cujo responsável não é membro ativo → null (não definido)", () => { assert.equal(R({ responsible_area: "FINANCEIRO" }, src).responsible, null); assert.equal(R({ responsible_area: "ENGENHARIA" }, src).responsible, null); assert.equal(R({ responsible_area: "INEXISTENTE" }, src).basis, "AREA_SEM_RESPONSAVEL"); });
await check("sem fonte → null / NAO_DEFINIDO; strings vazias e tipos errados são ignorados", () => { for (const p of [null, undefined, {}, { responsible_user_id: "  " }, { responsible_user_id: 7 }]) assert.deepEqual(R(p, src), { responsible: null, basis: "NAO_DEFINIDO" }); });
await check("usuário nomeado prevalece sobre a área", () => assert.equal(R({ responsible_user_id: "u1", responsible_area: "JURIDICO" }, src).responsible, "Ana Souza"));
await check("collectResponsibleRefs coleta ids/áreas distintos", () => assert.deepEqual(collectResponsibleRefs([{ responsible_user_id: "a" }, { responsible_user_id: "a", responsible_area: "X" }, null]), { userIds: ["a"], areas: ["X"] }));

// Loader com cliente simulado: exigência confirmada com responsible_area e com usuário de outro projeto.
const P = "p-1";
const tables = {
  insurance_requirements: [
    { id: "r1", project_id: P, modality: "RC_GERAL", clause_ref: "10.1", source_ref: "contrato", source_document_id: null, required_amount: null, required_params: { responsible_area: "JURIDICO" }, status: "CONFIRMADA" },
    { id: "r2", project_id: P, modality: "RISCOS_ENGENHARIA", clause_ref: "10.2", source_ref: "contrato", source_document_id: null, required_amount: null, required_params: { responsible_user_id: "uOutroProjeto" }, status: "CONFIRMADA" },
    { id: "r3", project_id: P, modality: "RC_CRUZADA", clause_ref: "10.3", source_ref: "contrato", source_document_id: null, required_amount: null, required_params: null, status: "CONFIRMADA" },
  ],
  project_memberships: [{ user_id: "u2", status: "ACTIVE", profiles: { name: "Bruno Lima" } }],
  sla_area_responsibles: [{ area: "JURIDICO", responsible_direct_user_id: "u2", project_id: P }, { area: "JURIDICO", responsible_direct_user_id: "uAlheio", project_id: "p-2" }],
};
const chain = (rows) => { const api = { select: () => api, eq: () => api, in: () => api, order: () => api, limit: () => api, then: (res) => res({ data: rows, error: null }) }; return api; };
const client = { from: (t) => chain(tables[t] ?? []), rpc: () => Promise.resolve({ data: [], error: null }) };
await check("loader: responsável da área resolvido; usuário de outro projeto fica não definido; sem fonte não é inventado; área de OUTRO projeto é ignorada", async () => {
  const load = await loadInsuranceRequirements(client, P);
  assert.equal(load.status, "OK");
  const by = Object.fromEntries(load.requirements.map((r) => [r.id, r.responsible ?? null]));
  assert.equal(by.r1, "Bruno Lima (responsável da área JURIDICO)"); assert.equal(by.r2, null); assert.equal(by.r3, null);
});
await check("loader: falha ao consultar membros não derruba a carga nem inventa responsável", async () => {
  const bad = { from: (t) => t === "project_memberships" ? { select: () => ({ eq: () => ({ eq: () => Promise.resolve({ data: null, error: { message: "x" } }) }) }) } : chain(tables[t] ?? []), rpc: () => Promise.resolve({ data: [], error: null }) };
  const load = await loadInsuranceRequirements(bad, P); assert.equal(load.status, "OK"); assert.ok(load.requirements.every((r) => !r.responsible));
});
await check("UI deixa explícito que datas de reavaliação/escalonamento NÃO são execução automática (AUD-R25-55)", () => {
  const ui = readFileSync(new URL("../apps/web/components/insurance/requirements-manager.tsx", import.meta.url), "utf8");
  assert.match(ui, /future-risk-execucao-/); assert.match(ui, /NÃO reavalia nem escala sozinho/);
});
await check("AUD-R25-55 (fato verificável): NENHUM workflow nem script operacional (exceto testes/bench) consome o risco futuro de seguros — não há monitoramento agendado", () => {
  const { readdirSync } = await_fs;
  const wf = new URL("../.github/workflows/", import.meta.url), sc = new URL("./", import.meta.url);
  const hits = [];
  for (const f of readdirSync(wf)) if (/futureRisk|assessProjectInsurance/.test(readFileSync(new URL(f, wf), "utf8"))) hits.push(".github/workflows/" + f);
  for (const f of readdirSync(sc)) if (/\.mjs$/.test(f) && !/^(test-|bench-)/.test(f) && /futureRisk|assessProjectInsurance/.test(readFileSync(new URL(f, sc), "utf8"))) hits.push("scripts/" + f);
  assert.deepEqual(hits, []);
});
console.log(`\nA76 responsável do risco futuro: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
