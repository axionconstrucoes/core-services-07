// A71/A78 (R25 REV.06) — listagem do acervo da Timeline em Chrome real: componente REAL (TimelineArchiveResults), dados SINTÉTICOS.
// Valida contagem, 25 itens por página, paginação (Próxima/Anterior), contagem por categoria e ausência de rolagem horizontal; salva capturas.
// Uso: node scripts/test-r25-rev06-timeline-acervo-browser.mjs [--require-chrome]   TL_BROWSER_OUT=<dir>
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildFixture } from "./lib/browser-harness-build.mjs";
import { chromeAvailable, CHROME, withBrowser, sleep } from "./lib/browser-harness.mjs";
const here = path.dirname(fileURLToPath(import.meta.url));
const FX = path.join(here, "fixtures", "timeline-acervo-browser");
if (!chromeAvailable()) { console.log(`SKIP: Chrome não encontrado em "${CHROME}".`); process.exit(process.argv.includes("--require-chrome") ? 2 : 0); }
const OUT = process.env.TL_BROWSER_OUT ?? path.join(tmpdir(), "acc-tl-acervo-out"); mkdirSync(OUT, { recursive: true });
const built = await buildFixture({ entry: path.join(FX, "entry.tsx"), html: readFileSync(path.join(FX, "index.template.html"), "utf8"), fixtureCss: readFileSync(path.join(FX, "fixture.css"), "utf8"), outDir: mkdtempSync(path.join(tmpdir(), "acc-tla-fixture-")),
  stubs: { "next/link": path.join(here, "fixtures", "garantias-browser", "stubs", "next-link.tsx") } });
let passed = 0, failed = 0; const record = (n, ok, ev) => { console.log(`${ok ? "OK  " : "FAIL"} ${n} :: ${ev}`); ok ? passed++ : failed++; };
const probe = `(()=>{const li=document.querySelectorAll('ol > li').length; const nav=document.querySelector('[data-testid="acervo-paginacao"]'); const cat=document.querySelector('[data-testid="acervo-contagem-categoria"]');
 return {li, nav:nav?nav.innerText.replace(/\\s+/g,' '):null, cat:cat?cat.innerText:null, head:(document.body.innerText.match(/Acervo documental\\s*—\\s*\\d+\\s*itens/)||[null])[0], first:document.querySelector('ol > li p')?.innerText, hscroll:document.documentElement.scrollWidth>document.documentElement.clientWidth+1}})()`;
const clickBtn = (label) => `(()=>{const b=[...document.querySelectorAll('nav button')].find(x=>x.innerText.trim()==='${label}'); if(!b||b.disabled) return false; b.click(); return true})()`;
await withBrowser(async (b) => {
  for (const [w, h] of [[1366, 768], [390, 844]]) {
    await b.open(built.index, { hash: "#acervo", width: w, height: h, mobile: w < 600 });
    const p1 = await b.eval(probe); await b.screenshot(path.join(OUT, `acervo-pagina1-${w}x${h}.png`));
    record(`página 1 ${w}x${h}`, p1.li === 25 && /Página 1 de 3 · 60 itens/.test(p1.nav ?? "") && /Acervo documental\s*—\s*60\s*itens/.test(p1.head ?? "") && p1.first === "Item sintético 1" && !p1.hscroll, `${p1.li} itens; "${p1.nav}"; "${p1.head}"; hscroll ${p1.hscroll}`);
    if (w === 1366) {
      record("contagem por categoria soma 60", (p1.cat ?? "").split(" · ").reduce((a, x) => a + Number(x.split(": ")[1]), 0) === 60, p1.cat);
      await b.eval(clickBtn("Próxima")); await sleep(150); const p2 = await b.eval(probe); await b.screenshot(path.join(OUT, `acervo-pagina2-${w}x${h}.png`));
      record("Próxima → página 2 (itens 26–50)", p2.li === 25 && p2.first === "Item sintético 26" && /Página 2 de 3/.test(p2.nav), `${p2.li} itens; primeiro "${p2.first}"`);
      await b.eval(clickBtn("Próxima")); await sleep(150); const p3 = await b.eval(probe);
      record("última página tem o resto (10) e Próxima fica desabilitada", p3.li === 10 && /Página 3 de 3/.test(p3.nav) && (await b.eval(clickBtn("Próxima"))) === false, `${p3.li} itens`);
      await b.eval(clickBtn("Anterior")); await sleep(150); const p2b = await b.eval(probe); record("Anterior volta à página 2", /Página 2 de 3/.test(p2b.nav) && p2b.first === "Item sintético 26", p2b.nav);
    }
  }
});
console.log(`\nTimeline acervo (navegador): ${passed} OK, ${failed} falha(s).`); process.exit(failed ? 1 : 0);
