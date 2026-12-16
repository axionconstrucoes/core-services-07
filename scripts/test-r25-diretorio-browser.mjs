// R25 — navegador real (Chrome/CDP) do painel do DIRETÓRIO: listagem, pesquisa, filtros, checkbox individual/múltiplo, "selecionar todos", estados (suspenso, conflito,
// já no ACC, fora do domínio), preparar com papel/área, lista de preparados com confirmação INDIVIDUAL, estados vazio/indisponível e responsividade.
// Componente REAL + CSS REAL; dados SINTÉTICOS; Server Actions substituídas por stub (nada toca banco). Uso: node scripts/test-r25-diretorio-browser.mjs [--require-chrome]
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildFixture } from "./lib/browser-harness-build.mjs";
import { chromeAvailable, CHROME, sleep, withBrowser } from "./lib/browser-harness.mjs";
const here = path.dirname(fileURLToPath(import.meta.url));
const FX = path.join(here, "fixtures", "directory-browser");
if (!chromeAvailable()) { console.log(`SKIP: Chrome não encontrado em "${CHROME}".`); process.exit(process.argv.includes("--require-chrome") ? 2 : 0); }
const OUT = process.env.DIR_BROWSER_OUT ?? path.join(tmpdir(), "acc-dir-browser-out"); mkdirSync(OUT, { recursive: true });
const work = mkdtempSync(path.join(tmpdir(), "acc-dir-"));
const built = await buildFixture({ outDir: work, entry: path.join(FX, "entry.tsx"), html: readFileSync(path.join(FX, "index.template.html"), "utf8"), fixtureCss: readFileSync(path.join(FX, "fixture.css"), "utf8"),
  stubs: { "next/link": path.join(here, "fixtures", "garantias-browser", "stubs", "next-link.tsx"), "@/app/[projectId]/usuarios/actions": path.join(FX, "actions-stub.ts") } });
let passed = 0, failed = 0; const record = (n, ok, ev) => { console.log(`${ok ? "OK  " : "FAIL"} ${n} :: ${ev}`); ok ? passed++ : failed++; };
const ev = (b, s) => b.eval(s);
await withBrowser(async (b) => {
  await b.open(built.index, { hash: "#cheio", width: 1280, height: 900 });
  await sleep(300);
  const base = await ev(b, `(()=>{const rows=[...document.querySelectorAll('tbody tr')];return {n:rows.length,txt:document.body.innerText,boxes:[...document.querySelectorAll('tbody input[type=checkbox]')].map(c=>({d:c.disabled,l:c.getAttribute('aria-label')}))}})()`);
  record("filtro padrão 'Selecionáveis' lista só quem pode ser selecionado (4 de 8)", base.n === 4 && base.boxes.every((x) => !x.d), `linhas=${base.n}`);
  record("texto informa que selecionar NÃO concede acesso e que preparar só registra a proposta", /não concede acesso/.test(base.txt) && /Preparar/.test(base.txt) && /confirma individualmente/.test(base.txt), "aviso presente");
  await b.screenshot(path.join(OUT, "diretorio-selecionaveis-1280.png"));
  await ev(b, `(()=>{const s=document.querySelector('#dir-filtro');const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;set.call(s,'TODOS');s.dispatchEvent(new Event('change',{bubbles:true}))})()`); await sleep(150);
  const all = await ev(b, `(()=>{const rows=[...document.querySelectorAll('tbody tr')];return {n:rows.length,txt:rows.map(r=>r.innerText).join('|'),dis:[...document.querySelectorAll('tbody input[type=checkbox]')].filter(c=>c.disabled).length}})()`);
  record("filtro 'Todos': 8 linhas; suspensa/conflito/já no ACC/externo ficam SEM caixa habilitada e com texto de situação", all.n === 8 && all.dis === 4 && /Conta suspensa/.test(all.txt) && /Conflito de identidade/.test(all.txt) && /Habilitado no ACC/.test(all.txt) && /Fora do domínio/.test(all.txt), `linhas=${all.n}, desabilitadas=${all.dis}`);
  await b.screenshot(path.join(OUT, "diretorio-todos-estados-1280.png"));
  await ev(b, `(()=>{const s=document.querySelector('#dir-filtro');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,'SELECIONAVEIS');s.dispatchEvent(new Event('change',{bubbles:true}));const q=document.querySelector('#dir-q');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(q,'financeiro');q.dispatchEvent(new Event('input',{bubbles:true}))})()`); await sleep(150);
  const srch = await ev(b, `[...document.querySelectorAll('tbody tr')].map(r=>r.innerText)`);
  record("pesquisa por departamento filtra a lista (1 resultado: Carla)", srch.length === 1 && /Carla/.test(srch[0]), JSON.stringify(srch).slice(0, 80));
  await ev(b, `(()=>{const q=document.querySelector('#dir-q');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(q,'');q.dispatchEvent(new Event('input',{bubbles:true}))})()`); await sleep(120);
  // seleção individual e múltipla (cliques reais)
  const cb = async (i) => { const r = await ev(b, `(()=>{const c=document.querySelectorAll('tbody input[type=checkbox]')[${i}];const r=c.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`); await b.click(r.x, r.y); await sleep(80); };
  await cb(0); await cb(2);
  const sel = await ev(b, `({btn:[...document.querySelectorAll('button[type=submit]')].map(x=>x.textContent).join('|'),hidden:[...document.querySelectorAll('input[type=hidden][name=email]')].map(i=>i.value)})`);
  record("seleção múltipla por cliques reais: botão mostra o total e os e-mails vão em campos ocultos", /Preparar selecionados \(2\)/.test(sel.btn) && sel.hidden.length === 2, JSON.stringify(sel).slice(0, 140));
  await ev(b, `(()=>{const a=document.querySelector('thead input[type=checkbox]');a.click()})()`); await sleep(100);
  const sa = await ev(b, `document.querySelectorAll('input[type=hidden][name=email]').length`);
  record("'selecionar todos' marca todos os selecionáveis visíveis (4)", sa === 4, `selecionados=${sa}`);
  // preparar: precisa de papel e área
  const needs = await ev(b, `({p:document.querySelector('#dir-papel').required,a:document.querySelector('#dir-area').required,opts:[...document.querySelector('#dir-papel').options].map(o=>o.value).filter(Boolean)})`);
  record("papel e área são obrigatórios; ADMINISTRADOR não é oferecido em lote (só Colaborador/Gerente)", needs.p && needs.a && JSON.stringify(needs.opts) === JSON.stringify(["COLABORADOR", "GERENTE"]), JSON.stringify(needs.opts));
  await ev(b, `(()=>{const set=(el,v)=>{Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(el,v);el.dispatchEvent(new Event('change',{bubbles:true}))};set(document.querySelector('#dir-papel'),'COLABORADOR');set(document.querySelector('#dir-area'),'ENGENHARIA');document.querySelector('form').requestSubmit()})()`); await sleep(500);
  const res = await ev(b, `({calls:window.__calls||[],list:[...document.querySelectorAll('[aria-label="Resultado da preparação"] li')].map(l=>l.innerText)})`);
  record("preparar envia papel/área escolhidos e mostra 'preparado (aguarda confirmação individual; nenhum acesso concedido)'", res.calls.length === 1 && res.calls[0].op === "preparar" && res.calls[0].permission === "COLABORADOR" && res.calls[0].area === "ENGENHARIA" && res.list.length === 4 && res.list.every((t) => /aguarda confirmação individual/.test(t)), JSON.stringify(res.calls[0]).slice(0, 160));
  await b.screenshot(path.join(OUT, "diretorio-preparado-1280.png"));
  // lista de preparados: confirmação individual
  await b.open(built.index, { hash: "#preparados", width: 1280, height: 900 }); await sleep(300);
  const st = await ev(b, `(()=>{const s=document.querySelector('[data-testid=directory-staged]');return s?{txt:s.innerText,btns:[...s.querySelectorAll('button')].map(x=>x.textContent)}:null})()`);
  record("lista 'Preparados' mostra a pessoa com papel/área e botões Confirmar/Cancelar POR PESSOA", !!st && /Ana Sintetica/.test(st.txt) && /COLABORADOR/.test(st.txt) && st.btns.includes("Confirmar pré-cadastro") && st.btns.includes("Cancelar"), JSON.stringify(st).slice(0, 120));
  await b.screenshot(path.join(OUT, "diretorio-lista-preparados-1280.png"));
  await ev(b, `(()=>{[...document.querySelectorAll('[data-testid=directory-staged] button')].find(x=>x.textContent==='Confirmar pré-cadastro').closest('form').requestSubmit()})()`); await sleep(400);
  const cf = await ev(b, `window.__calls||[]`);
  record("confirmar chama a ação INDIVIDUAL com o id da preparação (uma chamada, uma pessoa)", cf.length === 1 && cf[0].op === "confirmar" && cf[0].stagedId === "st-1", JSON.stringify(cf));
  // estados vazio / indisponível
  for (const [h, re] of [["#vazio", /Diretório vazio/], ["#indisponivel", /não implantado/]]) {
    await b.open(built.index, { hash: h, width: 1280, height: 700 }); await sleep(250);
    const t = await ev(b, `[document.querySelector('[data-testid=directory-status]')?.innerText ?? '', document.querySelectorAll('tbody tr').length, /sem colaboradores/i.test(document.body.innerText)]`);
    record(`estado ${h.slice(1)} é EXPLICADO (nunca 'sem colaboradores' silencioso)`, re.test(t[0]) && t[1] === 0 && t[2] === false, t[0]);
  }
  // responsividade
  for (const [w, h] of [[1920, 1080], [1366, 768], [768, 1024], [390, 844]]) {
    await b.open(built.index, { hash: "#cheio", width: w, height: h, mobile: w < 600 }); await sleep(250);
    const m = await ev(b, `({hs:document.documentElement.scrollWidth>document.documentElement.clientWidth+1,btn:!!document.querySelector('form button[type=submit]')})`);
    await b.screenshot(path.join(OUT, `diretorio-${w}x${h}.png`));
    record(`responsivo ${w}x${h}: sem rolagem horizontal da página (a tabela rola dentro do cartão) e botão de ação presente`, !m.hs && m.btn, JSON.stringify(m));
  }
});
console.log(`\nR25 diretório browser: ${passed} OK, ${failed} falha(s). Capturas em ${OUT}`); process.exit(failed ? 1 : 0);
