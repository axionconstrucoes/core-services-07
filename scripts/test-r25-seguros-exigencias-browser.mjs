// R25 REV.04 / A28+A43 — navegador real (Chrome/CDP) da tela de EXIGÊNCIAS de seguro e validação de apólices: papéis (leitura/gerente/administrador), rascunho × confirmada,
// situação documental, validação invalidada, estado vazio, ações individuais e responsividade. Componente REAL; dados SINTÉTICOS; Server Actions em stub (nada toca banco).
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildFixture } from "./lib/browser-harness-build.mjs";
import { chromeAvailable, CHROME, sleep, withBrowser } from "./lib/browser-harness.mjs";
const here = path.dirname(fileURLToPath(import.meta.url));
const FX = path.join(here, "fixtures", "requirements-browser");
if (!chromeAvailable()) { console.log(`SKIP: Chrome não encontrado em "${CHROME}".`); process.exit(process.argv.includes("--require-chrome") ? 2 : 0); }
const OUT = process.env.REQ_BROWSER_OUT ?? path.join(tmpdir(), "acc-req-browser-out"); mkdirSync(OUT, { recursive: true });
const work = mkdtempSync(path.join(tmpdir(), "acc-req-"));
const built = await buildFixture({ outDir: work, entry: path.join(FX, "entry.tsx"), html: readFileSync(path.join(FX, "index.template.html"), "utf8"), fixtureCss: readFileSync(path.join(FX, "fixture.css"), "utf8"),
  stubs: { "next/link": path.join(here, "fixtures", "garantias-browser", "stubs", "next-link.tsx"), "@/app/[projectId]/seguros/actions-requirements": path.join(FX, "actions-stub.ts") } });
console.log(`fixture: ${built.modules} módulos; ausentes: ${built.missing.length ? built.missing.join(", ") : "nenhum"}`);
let passed = 0, failed = 0; const record = (n, ok, ev) => { console.log(`${ok ? "OK  " : "FAIL"} ${n} :: ${ev}`); ok ? passed++ : failed++; };
const ev = (b, s) => b.eval(s);
const btns = `[...document.querySelectorAll('button')].map(x=>x.textContent.trim()).filter(Boolean)`; // ignora o ícone de ajuda (sem texto)
await withBrowser(async (b) => {
  await b.open(built.index, { hash: "#admin", width: 1280, height: 900 }); await sleep(300);
  const a = await ev(b, `({txt:document.body.innerText,btns:${btns},form:!!document.querySelector('[data-testid=requirement-form]')})`);
  record("administrador: vê formulário, 'Confirmar exigência' (só do rascunho), 'Revogar' e validar/revogar validação", a.form && a.btns.filter((x) => x === "Confirmar exigência").length === 1 && a.btns.includes("Revogar") && a.btns.includes("Revogar validação") && a.btns.some((x) => /Validar conteúdo atual|Revalidar/.test(x)), a.btns.join("|").slice(0, 160));
  record("exibe situação documental, a contribuição ao pilar (ALTO_RISCO, não CRITICO) e a razão sem afirmar inexistência de cobertura", /situação documental: Não recebido · pilar SEGUROS: ALTO_RISCO/.test(a.txt) && /Não afirma inexistência/.test(a.txt), "estado=NAO_RECEBIDO");
  record("validação INVALIDADA por alteração material aparece explicitamente; a vigente aparece como validada", /validação INVALIDADA/.test(a.txt) && /validada em 2026-12-01/.test(a.txt), "p1 validada / p2 invalidada");
  record("texto deixa claro: sem exigência confirmada a conformidade é indeterminada e apólice não carregada ≠ descumprimento", /não significam descumprimento/.test(a.txt) && /confirmação humana/.test(a.txt), "aviso presente");
  await b.screenshot(path.join(OUT, "exigencias-admin-1280.png"));
  await ev(b, `[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='Confirmar exigência').closest('form').requestSubmit()`); await sleep(300);
  const c = await ev(b, `window.__calls||[]`);
  record("confirmar envia só o id da exigência escolhida (ação individual)", c.length === 1 && c[0].op === "confirmar" && c[0].requirementId === "r1" && c[0].projectId === "p-sintetico", JSON.stringify(c).slice(0, 140));
  await b.open(built.index, { hash: "#gerente", width: 1280, height: 900 }); await sleep(300);
  const g = await ev(b, `({btns:${btns},form:!!document.querySelector('[data-testid=requirement-form]')})`);
  record("gerente: cadastra e valida, mas NÃO confirma/revoga exigência (só administrador)", g.form && !g.btns.includes("Confirmar exigência") && !g.btns.includes("Revogar") && g.btns.includes("Revogar validação"), g.btns.join("|").slice(0, 140));
  await b.open(built.index, { hash: "#leitura", width: 1280, height: 900 }); await sleep(300);
  const l = await ev(b, `({btns:${btns},form:!!document.querySelector('[data-testid=requirement-form]'),txt:document.body.innerText})`);
  record("leitura: nenhum botão de escrita nem formulário; mensagem de permissão", !l.form && l.btns.length === 0 && /gerentes e administradores/.test(l.txt), `botões=${l.btns.length}`);
  await b.open(built.index, { hash: "#vazio", width: 1280, height: 900 }); await sleep(300);
  const v = await ev(b, `document.body.innerText`);
  record("estado vazio: 'Nenhuma exigência cadastrada… não presume' e 'Nenhuma apólice carregada'", /Nenhuma exigência cadastrada/.test(v) && /não presume/.test(v) && /Nenhuma apólice carregada/.test(v), "ok");
  await b.open(built.index, { hash: "#admin", width: 390, height: 844, mobile: true }); await sleep(300);
  const m = await ev(b, `({sw:document.documentElement.scrollWidth,iw:window.innerWidth})`);
  record("celular 390px: sem rolagem horizontal da página", m.sw <= m.iw + 1, `scrollWidth=${m.sw} innerWidth=${m.iw}`);
  await b.screenshot(path.join(OUT, "exigencias-admin-390.png"));
});
console.log(`\nR25 seguros exigências (navegador): ${passed} OK, ${failed} falha(s).`); process.exit(failed ? 1 : 0);
