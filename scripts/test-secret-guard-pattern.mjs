// AUD-R22-10 — o guard de segredos do CI continua forte: positivos e negativos, padrão inalterado desde antes da correção da fixture, e a fixture
// PEM por concatenação preserva o objetivo do teste do classificador. Sem rede. Valores sintéticos montados em tempo de execução.
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { classifyCredential } from "./lib/credential-classifier.mjs";
let ok = 0, fail = 0; const check = (n, f) => { try { f(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", e.message); fail++; } };
const ci = readFileSync(new URL("../.github/workflows/ci-pr-checks.yml", import.meta.url), "utf8");
const norm = (t) => t.replace(/\r/g, "");
const patLine = norm(ci).split("\n").find((l) => l.trim().startsWith("PAT='"));
const PAT = patLine.trim().slice(5, -1);
const rx = new RegExp(PAT.replaceAll("[:space:]", "\\s").replaceAll("[[\\s]]", "\\s"));
const SKIP = /FALSO|FALSE|FAKE|fict|exemplo|example|@(127\.0\.0\.1|localhost)/i; // mesma allowlist do CI
const detecta = (linha) => rx.test(linha) && !SKIP.test(linha);
const rep = (c, n) => c.repeat(n);

check("positivos: cada família de segredo de alta especificidade é detectada em uma linha comum", () => {
  const casos = ["-----" + "BEGIN PRIVATE KEY-----", "-----" + "BEGIN RSA PRIVATE KEY-----", "sk-" + "ant-" + rep("a", 30), "gh" + "p_" + rep("b", 36), "AKIA" + rep("C", 16),
    "GOCSPX-" + rep("d", 24), "sb_" + "secret_" + rep("e", 24), "sbp_" + rep("1", 40), "xox" + "b-" + rep("2", 12), "postgres" + "://user:senhaforte@db.exemplo.interno:5432/x".replace("exemplo", "host")];
  for (const c of casos) assert.ok(detecta(`const x = "${c}";`), `não detectou ${c.slice(0, 12)}…`);
});
check("a allowlist só dispensa linhas marcadas FAKE/FALSO/exemplo; sem marca continua detectando", () => {
  const v = "sk-" + "ant-" + rep("a", 30);
  assert.ok(detecta(`k = "${v}"`)); assert.ok(!detecta(`const FAKE_KEY = "${v}"`)); assert.ok(!detecta(`// exemplo: ${v}`));
});
check("negativos: texto comum, nomes de variáveis e prefixos curtos NÃO disparam", () => {
  for (const l of ["const role = 'service_role'", "sk-ant- (curto)", "ghp_curto", "sb_secret_", "postgres://localhost:5432/db", "AKIA123", "BEGIN PRIVATE (sem hifens)"]) assert.ok(!detecta(l), l);
});
check("o padrão do guard NÃO foi enfraquecido pela correção 7a97a957 (idêntico ao de 7c0ec40f)", () => {
  const antes = norm(execFileSync("git", ["show", "7c0ec40f:.github/workflows/ci-pr-checks.yml"], { encoding: "utf8" })).split("\n").find((l) => l.trim().startsWith("PAT='"));
  assert.equal(patLine, antes);
  const allow = (t) => norm(t).split("\n").find((l) => l.includes("grep -viE"));
  const antesAllow = allow(execFileSync("git", ["show", "7c0ec40f:.github/workflows/ci-pr-checks.yml"], { encoding: "utf8" }));
  assert.equal(allow(ci), antesAllow);
});
check("fixture PEM por concatenação mantém o objetivo: o valor em tempo de execução é classificado como PRIVATE_KEY_PEM; o literal não está no código-fonte", () => {
  const src = readFileSync(new URL("./test-r10-credencial-e-modos-gmail.mjs", import.meta.url), "utf8");
  assert.ok(!src.includes("-----" + "BEGIN PRIVATE KEY" + "-----\\n") && !new RegExp("-{5}BEGIN PRIVATE KEY-{5}").test(src.replaceAll('"-----" + "BEGIN', "")), "literal PEM voltou ao código-fonte");
  assert.ok(src.includes('"-----" + "BEGIN PRIVATE KEY-----'), "concatenação ausente");
  assert.equal(classifyCredential("-----" + "BEGIN PRIVATE KEY-----\nxx").cls, "PRIVATE_KEY_PEM");
});
check("repositório versionado: 0 ocorrências pelo mesmo comando do CI (este arquivo e o workflow são excluídos como no CI de fixtures)", () => {
  let out = "";
  try { out = execFileSync("git", ["grep", "-nIE", "-e", PAT.replaceAll("[:space:]", "[:space:]"), "--", ".", ":!package-lock.json", ":!.github/workflows/ci-pr-checks.yml", ":!scripts/test-secret-guard-pattern.mjs"], { encoding: "utf8" }); } catch (e) { out = e.stdout?.toString() ?? ""; }
  const hits = out.split("\n").filter((l) => l && !SKIP.test(l));
  assert.deepEqual(hits.map((h) => h.split(":").slice(0, 2).join(":")), []);
});
console.log(`\nGuard de segredos: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
