// R24 / A16 — diretório corporativo SINTÉTICO: deduplicação, suspensos, domínio, pré-cadastro por seleção, sem concessão de acesso, desligamento. Sem rede/Google.
import { register } from "node:module";
import assert from "node:assert/strict";
register("./ts-module-resolver.mjs", import.meta.url);
const R = await import("../apps/web/lib/directory/reconcile");
let ok = 0, fail = 0; const check = (n, f) => { try { f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", e.message); fail++; } };
const U = (id, email, o = {}) => ({ directoryId: id, email, name: id, suspended: false, ...o });
const users = [U("d1", "Ana@axion.com.br"), U("d1", "ana@axion.com.br"), U("d2", "bia@axion.com.br"), U("d3", "caio@axion.com.br", { suspended: true }), U("d4", "dan@externo.com"), U("d5", "ANA@axion.com.br")];
const profiles = [{ id: "p-bia", email: "bia@axion.com.br" }, { id: "p-orf", email: "orfao@axion.com.br" }];
const rep = R.reconcileDirectory({ users, profiles, domain: "axion.com.br", preRegistered: new Set(["dan@externo.com"]) });
check("R25: duplicata exata funde; e-mail igual com directoryId DIFERENTE vira CONFLITO (não fusão silenciosa): 6 entradas => 5 linhas, 1 fusão, 1 conflito", () => { assert.equal(rep.rows.length, 5); assert.equal(rep.duplicatesMerged, 1); assert.equal(rep.conflicts.length, 1); assert.equal(rep.conflicts[0].kind, "MESMO_EMAIL_DIRECTORY_ID_DIFERENTE"); assert.deepEqual(rep.conflicts[0].directoryIds, ["d1", "d5"]); });
check("reconcilia com os perfis existentes sem duplicar; perfis sem diretório viram órfãos (não excluídos)", () => { assert.equal(rep.matched, 1); assert.equal(rep.rows.find((r) => r.email === "bia@axion.com.br").matchedProfileId, "p-bia"); assert.deepEqual(rep.orphanProfiles, ["p-orf"]); });
check("suspensos e fora do domínio são sinalizados, não removidos", () => { assert.equal(rep.suspended, 1); assert.equal(rep.outsideDomain, 1); assert.equal(rep.rows.length, 5); });
check("nenhuma linha tem acesso concedido nem vem selecionada por padrão", () => assert.ok(rep.rows.every((r) => r.accessGranted === false && r.selected === false)));
check("cinco estados separados são distinguíveis", () => {
  const r = R.reconcileDirectory({ users: [U("a", "a@axion.com.br"), U("b", "b@axion.com.br"), U("c", "c@axion.com.br"), U("d", "d@axion.com.br"), U("e", "e@axion.com.br")], domain: "axion.com.br",
    profiles: [{ id: "pc", email: "c@axion.com.br" }, { id: "pd", email: "d@axion.com.br" }, { id: "pe", email: "e@axion.com.br" }], preRegistered: new Set(["b@axion.com.br"]), projectLinked: new Set(["pd", "pe"]), roleAuthorized: new Set(["pe"]) });
  assert.deepEqual(r.rows.map((x) => x.state), ["ENCONTRADO_NO_DIRETORIO", "PRE_CADASTRADO", "HABILITADO_NO_ACC", "VINCULADO_A_PROJETO", "AUTORIZADO_PARA_FUNCAO"]);
});
check("checkbox: só pré-cadastra quem está no domínio, ativo e sem perfil; nunca concede acesso", () => {
  const clean = R.reconcileDirectory({ users: [U("d1", "ana@axion.com.br"), U("d2", "bia@axion.com.br"), U("d3", "caio@axion.com.br", { suspended: true }), U("d4", "dan@externo.com")], profiles, domain: "axion.com.br" });
  const p = R.planPreRegistration(clean.rows, ["ana@axion.com.br", "BIA@axion.com.br", "caio@axion.com.br", "dan@externo.com", "inexistente@axion.com.br"]);
  assert.deepEqual(p.toPreRegister.map((x) => x.email), ["ana@axion.com.br"]); assert.equal(p.grantsAccess, false);
  assert.deepEqual(p.skipped.map((s) => s.reason).sort(), ["conta suspensa no diretório", "fora do domínio corporativo", "já possui perfil no ACC (sem duplicar)"].sort());
  // com o conflito de identidade, a Ana NÃO é pré-cadastrável até revisão humana
  const q = R.planPreRegistration(rep.rows, ["ana@axion.com.br"]); assert.equal(q.toPreRegister.length, 0); assert.ok(q.skipped.every((x) => /conflito de identidade/.test(x.reason)) && q.skipped.length === 2);
});
check("seleção vazia não pré-cadastra ninguém", () => assert.equal(R.planPreRegistration(rep.rows, []).toPreRegister.length, 0));
check("desligamento: saída de projeto revoga só o vínculo; saída da empresa bloqueia o ACC; ambos proíbem excluir contas/evidências", () => {
  const a = R.offboardingPlan("SAIDA_PROJETO", "prj-1"), b = R.offboardingPlan("SAIDA_EMPRESA");
  assert.match(a.actions[0], /apenas do projeto prj-1/); assert.ok(b.actions.includes("bloquear acesso ao ACC")); for (const x of [a, b]) assert.ok(x.forbidden.includes("excluir conta Google") && x.forbidden.includes("excluir evidências/histórico"));
});
console.log(`\nR24 diretório sintético: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
