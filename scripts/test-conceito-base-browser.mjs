// R16 — validação em navegador real (Chrome/CDP) do CONCEITO BASE: seis pilares, hover/foco/clique, barras (animada só com processamento), criticidade ≠ processamento,
// reduced-motion, responsividade (6 tamanhos), sem rolagem horizontal. Componente REAL + CSS REAL; dados SINTÉTICOS.  Uso: node scripts/test-conceito-base-browser.mjs [--require-chrome]
import { mkdirSync, mkdtempSync, readFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildFixture } from "./lib/browser-harness-build.mjs";
import { chromeAvailable, CHROME, sleep, withBrowser } from "./lib/browser-harness.mjs";
const here = path.dirname(fileURLToPath(import.meta.url));
const FX = path.join(here, "fixtures", "conceito-base-browser");
if (!chromeAvailable()) { console.log(`SKIP: Chrome não encontrado em "${CHROME}".`); process.exit(process.argv.includes("--require-chrome") ? 2 : 0); }
const OUT = process.env.CB_BROWSER_OUT ?? path.join(tmpdir(), "acc-cb-browser-out"); mkdirSync(OUT, { recursive: true });
const work = mkdtempSync(path.join(tmpdir(), "acc-cb-"));
const built = await buildFixture({ entry: path.join(FX, "entry.tsx"), html: readFileSync(path.join(FX, "index.template.html"), "utf8"), fixtureCss: readFileSync(path.join(FX, "fixture.css"), "utf8"), outDir: work,
  stubs: { "next/link": path.join(here, "fixtures", "garantias-browser", "stubs", "next-link.tsx") } });
copyFileSync(path.join(here, "..", "apps", "web", "public", "branding", "acc-logo-invertido.png"), path.join(work, "logo.png")); // o app serve /branding/...; em file:// a fixture aponta para a cópia
let passed = 0, failed = 0; const record = (n, ok, ev) => { console.log(`${ok ? "OK  " : "FAIL"} ${n} :: ${ev}`); ok ? passed++ : failed++; };
const q = (sel) => `document.querySelector('${sel}')`;
await withBrowser(async (b) => {
  for (const [w, h] of [[1280, 720], [1366, 768], [1920, 1080], [2560, 1440], [768, 1024], [390, 844]]) {
    await b.open(built.index, { hash: "#misto", width: w, height: h, mobile: w < 600 });
    const m = await b.eval(`(()=>{const li=[...document.querySelectorAll('[data-testid^=cb-pilar-]')];const r=li.map(e=>e.getBoundingClientRect());return {n:li.length,hs:document.documentElement.scrollWidth>document.documentElement.clientWidth+1,minW:Math.min(...r.map(x=>x.width)),inView:r.every(x=>x.left>=-1&&x.right<=innerWidth+1),title:!!${q("[data-testid=cb-estrutura-superior]")}&&document.body.innerText.includes('INTELIGÊNCIA CONTRATUAL'),labels:li.map(e=>e.querySelector('a > span.text-center').textContent.trim())}})()`);
    await b.eval(`(()=>{const i=document.querySelector('[data-testid=cb-logo]');i.src='logo.png';return new Promise(r=>{i.complete&&i.naturalWidth?r():i.onload=()=>r()})})()`);
    await b.screenshot(path.join(OUT, `conceito-base-${w}x${h}.png`));
    record(`layout ${w}x${h}`, m.n === 6 && !m.hs && m.inView && m.title && m.minW > 40, `6 pilares=${m.n}, h-scroll=${m.hs}, minW=${Math.round(m.minW)}`);
  }
  await b.open(built.index, { hash: "#misto", width: 1366, height: 768 });
  const labels = await b.eval(`[...document.querySelectorAll('[data-testid^=cb-pilar-]')].map(e=>e.querySelector('a > span.text-center').textContent.trim())`);
  record("seis pilares, em português, na ordem pedida", JSON.stringify(labels) === JSON.stringify(["PRAZO", "CUSTO", "SEGURANÇA", "QUALIDADE", "SEGUROS", "PROCEDIMENTOS DE ENTREGA"]), labels.join(" | "));
  const logo = await b.eval(`(()=>{const i=document.querySelector('[data-testid=cb-logo]');return {alt:i.alt,f:getComputedStyle(i).filter,bg:getComputedStyle(document.body).backgroundColor,cardBg:getComputedStyle(document.querySelector('[data-testid=conceito-base]')).backgroundColor}})()`);
  record("logotipo oficial existente (sem filtro/redesenho; versão branca pendente do proprietário) e fundo = tokens do HUD (sem azul novo)", logo.alt === "ACC" && logo.f === "none" && logo.bg === "rgb(11, 22, 41)", JSON.stringify(logo));
  const css = readFileSync(path.join(work, "fixture.css"), "utf8"); const src = readFileSync(path.join(here, "..", "apps", "web", "components", "conceito-base", "conceito-base.tsx"), "utf8");
  record("nenhum azul novo: o componente só usa #3d8fe0 (token blue-400 do HUD), #0b1629 (--background) e neutros/semáforo", [...new Set(src.match(/#[0-9a-fA-F]{6}/g))].every((c) => ["#3d8fe0", "#0b1629", "#6b7280", "#e5e7eb", "#9ca3af", "#f3f4f6", "#4b5563", "#22c55e", "#eab308", "#f97316", "#ef4444"].includes(c.toLowerCase())), "paleta verificada");
  // hover (mouse) — dispara eventos reais de ponteiro
  const tipHidden = (id) => `${q(`[data-testid=cb-tip-${id}]`)}.hidden`;
  record("tooltip oculto por padrão", (await b.eval(tipHidden("PRAZO"))) === true, "hidden=true");
  await b.eval(`${q("[data-testid=cb-pilar-PRAZO]")}.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}))`); await sleep(80);
  const hov = await b.eval(`({h:${tipHidden("PRAZO")},t:${q("[data-testid=cb-tip-PRAZO]")}.textContent})`);
  record("hover mostra o texto aprovado do PRAZO", hov.h === false && hov.t.startsWith("Monitora cronogramas, marcos contratuais, avanço físico e tendências de atraso"), hov.t.slice(0, 60));
  await b.eval(`${q("[data-testid=cb-pilar-PRAZO]")}.dispatchEvent(new MouseEvent('mouseout',{bubbles:true}))`); await sleep(80);
  // foco de teclado
  await b.eval(`(()=>{const a=${q("[data-testid=cb-pilar-PROCEDIMENTOS] a")};a.focus();a.dispatchEvent(new FocusEvent('focusin',{bubbles:true}));})()`); // headless sem foco de janela: focusin explícito (React onFocus) await sleep(80);
  const foc = await b.eval(`({h:${tipHidden("PROCEDIMENTOS")},t:${q("[data-testid=cb-tip-PROCEDIMENTOS]")}.textContent,desc:${q("[data-testid=cb-pilar-PROCEDIMENTOS] a")}.getAttribute('aria-describedby')===${q("[data-testid=cb-tip-PROCEDIMENTOS]")}.id,role:${q("[data-testid=cb-tip-PROCEDIMENTOS]")}.getAttribute('role')})`);
  record("foco de teclado mostra tooltip (aria-describedby, role=tooltip) com 'dias corridos'", foc.h === false && foc.desc && foc.role === "tooltip" && /dias corridos/.test(foc.t), JSON.stringify({ h: foc.h, d: foc.desc, r: foc.role }));
  await b.eval(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`); await sleep(60);
  record("Esc fecha o tooltip", (await b.eval(tipHidden("PROCEDIMENTOS"))) === true, "fechado");
  // toque/clique (celular): clique abre o tooltip e é link para a visão
  await b.open(built.index, { hash: "#misto", width: 390, height: 844, mobile: true });
  const clk = await b.eval(`(()=>{const a=${q("[data-testid=cb-pilar-SEGUROS] a")};a.addEventListener('click',e=>e.preventDefault());a.click();return {h:${tipHidden("SEGUROS")},href:a.getAttribute('href')}})()`); await sleep(60);
  record("clique/toque abre tooltip e aponta para a visão do pilar", (await b.eval(tipHidden("SEGUROS"))) === false && /SEGUROS/.test(clk.href), clk.href);
  // criticidade x processamento
  await b.open(built.index, { hash: "#misto", width: 1366, height: 768 });
  const st = await b.eval(`(()=>{const Q=(s)=>document.querySelector(s);const g=(id)=>({crit:Q('[data-testid=cb-crit-'+id+']').textContent,mode:Q('[data-testid=cb-barra-'+id+']').dataset.mode,anim:!!Q('[data-testid=cb-anim-'+id+']'),aria:Q('[data-testid=cb-pilar-'+id+'] a').getAttribute('aria-label')});return {PRAZO:g('PRAZO'),CUSTO:g('CUSTO'),SEGURANCA:g('SEGURANCA'),QUALIDADE:g('QUALIDADE'),SEGUROS:g('SEGUROS')}})()`);
  record("pilar CRÍTICO em processamento mantém a indicação crítica (e anima indeterminada)", st.PRAZO.crit === "CRÍTICO" && st.PRAZO.mode === "INDETERMINADA" && st.PRAZO.anim && /CRÍTICO; processando/.test(st.PRAZO.aria), JSON.stringify(st.PRAZO));
  record("sem processamento efetivo: barra parada, sem animação, sem percentual", st.CUSTO.mode === "PARADA" && !st.CUSTO.anim && st.QUALIDADE.mode === "PARADA" && st.SEGUROS.mode === "PARADA", `${st.CUSTO.mode}/${st.QUALIDADE.mode}/${st.SEGUROS.mode}`);
  record("percentual só quando mensurável (42%) — sem animação indeterminada", st.SEGURANCA.mode === "DETERMINADA" && !st.SEGURANCA.anim && /42%/.test(st.SEGURANCA.aria), st.SEGURANCA.aria);
  record("cor não é o único indicador: texto + símbolo por criticidade; cinza = DADOS INSUFICIENTES", st.CUSTO.crit === "ALTO RISCO" && st.QUALIDADE.crit === "NORMAL" && st.SEGUROS.crit === "DADOS INSUFICIENTES" && st.SEGURANCA.crit === "ATENÇÃO", [st.CUSTO.crit, st.QUALIDADE.crit, st.SEGUROS.crit, st.SEGURANCA.crit].join(" | "));
  const fills = await b.eval(`[...document.querySelectorAll('[data-testid^=cb-pilar-] svg circle')].map(c=>c.getAttribute('fill'))`);
  record("cores: vermelho/laranja/amarelo/verde/cinza distintas", new Set(fills).size === 5, fills.join(","));
  // animação real e reduced-motion
  await b.screenshot(path.join(OUT, "conceito-base-estados-1366.png"));
  const an1 = await b.eval(`getComputedStyle(document.querySelector('[data-testid=cb-anim-PRAZO]')).animationName`);
  await b.emulateMedia([{ name: "prefers-reduced-motion", value: "reduce" }]); await sleep(120);
  const an2 = await b.eval(`getComputedStyle(document.querySelector('[data-testid=cb-anim-PRAZO]')).animationName`);
  record("animação ativa normalmente e DESLIGADA com prefers-reduced-motion", an1 === "cb-slide" && an2 === "none", `${an1} -> ${an2}`);
  await b.emulateMedia([]);
  await b.open(built.index, { hash: "#ocioso", width: 1366, height: 768 });
  const idle = await b.eval(`({anim:document.querySelectorAll('[data-testid^=cb-anim-]').length,modes:[...document.querySelectorAll('[data-testid^=cb-barra-]')].map(e=>e.dataset.mode)})`);
  await b.screenshot(path.join(OUT, "conceito-base-ocioso-1366.png"));
  record("nenhuma atividade simulada quando nada processa", idle.anim === 0 && idle.modes.every((m) => m === "PARADA"), JSON.stringify(idle));
  // R18: os seis estados REAIS (PROCESSANDO crítico / CONCLUÍDO / FALHA / AGUARDANDO / NÃO COMPROVADO / OCIOSO)
  await b.open(built.index, { hash: "#estados", width: 1366, height: 768 });
  const es = await b.eval(`(()=>{const o={};for(const id of ['PRAZO','CUSTO','SEGURANCA','QUALIDADE','SEGUROS','PROCEDIMENTOS']){const bar=document.querySelector('[data-testid=cb-barra-'+id+']');o[id]={mode:bar.dataset.mode,anim:!!document.querySelector('[data-testid=cb-anim-'+id+']'),txt:document.querySelector('[data-testid=cb-proc-'+id+']').textContent,crit:document.querySelector('[data-testid=cb-crit-'+id+']').textContent,aria:document.querySelector('[data-testid=cb-pilar-'+id+'] a').getAttribute('aria-label'),now:bar.getAttribute('aria-valuenow')}}return o})()`);
  await b.screenshot(path.join(OUT, "conceito-base-seis-estados-1366.png"));
  // R18 §17: sequência curta (6 quadros, 350 ms) da animação do pilar em PROCESSAMENTO — fixture de TESTE identificada; nenhuma simulação em produção
  for (let i = 0; i < 6; i++) { await b.screenshot(path.join(OUT, `conceito-base-animacao-quadro-${i + 1}.png`)); await sleep(350); }
  record("PROCESSANDO + risco CRÍTICO: anima e mantém CRÍTICO (criticidade independente)", es.PRAZO.mode === "INDETERMINADA" && es.PRAZO.anim && es.PRAZO.crit === "CRÍTICO", JSON.stringify(es.PRAZO));
  record("CONCLUÍDO: estático, com texto, sem percentual inventado", es.CUSTO.mode === "CONCLUIDA" && !es.CUSTO.anim && es.CUSTO.now === null && /concluído/.test(es.CUSTO.txt), es.CUSTO.txt);
  record("FALHA: texto e cor, sem animação", es.SEGURANCA.mode === "FALHA" && !es.SEGURANCA.anim && /FALHA/.test(es.SEGURANCA.txt) && /falha/.test(es.SEGURANCA.aria), es.SEGURANCA.txt);
  record("AGUARDANDO PROCESSAMENTO: fila informada, sem animação (fila não prova execução)", es.QUALIDADE.mode === "AGUARDANDO" && !es.QUALIDADE.anim && /Aguardando processamento — 420/.test(es.QUALIDADE.txt), es.QUALIDADE.txt);
  record("ESTADO NÃO COMPROVADO: distinto de ocioso, sem animação, informa a indisponibilidade", es.SEGUROS.mode === "NAO_COMPROVADO" && !es.SEGUROS.anim && /não comprovado/i.test(es.SEGUROS.txt) && es.SEGUROS.crit === "DADOS INSUFICIENTES", es.SEGUROS.txt);
  record("OCIOSO: parado, sem animação; só PROCESSANDO anima (1 de 6)", es.PROCEDIMENTOS.mode === "PARADA" && (await b.eval(`document.querySelectorAll('[data-testid^=cb-anim-]').length`)) === 1, es.PROCEDIMENTOS.txt);
});
console.log(`\nConceito Base browser: ${passed} OK, ${failed} falha(s). Capturas em ${OUT}`); process.exit(failed ? 1 : 0);
