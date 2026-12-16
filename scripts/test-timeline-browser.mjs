// R14 — validação VISUAL em navegador real (Chrome headless/CDP) da caixa "Participantes (e-mail)" da Timeline e dos tons dos faróis.
// Componentes REAIS + CSS REAL; dados SINTÉTICOS; sem rede/login. Uso: node scripts/test-timeline-browser.mjs [--require-chrome]
//   TL_BROWSER_OUT=<dir> pasta das capturas (padrão: tmp).
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildFixture } from "./lib/browser-harness-build.mjs";
import { chromeAvailable, CHROME, withBrowser } from "./lib/browser-harness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const FX = path.join(here, "fixtures", "timeline-browser");
if (!chromeAvailable()) { console.log(`SKIP: Chrome não encontrado em "${CHROME}".`); process.exit(process.argv.includes("--require-chrome") ? 2 : 0); }
const OUT = process.env.TL_BROWSER_OUT ?? path.join(tmpdir(), "acc-tl-browser-out");
mkdirSync(OUT, { recursive: true });
const built = await buildFixture({ entry: path.join(FX, "entry.tsx"), html: readFileSync(path.join(FX, "index.template.html"), "utf8"), fixtureCss: readFileSync(path.join(FX, "fixture.css"), "utf8"), outDir: mkdtempSync(path.join(tmpdir(), "acc-tl-fixture-")) });
let passed = 0, failed = 0;
const record = (n, ok, ev) => { console.log(`${ok ? "OK  " : "FAIL"} ${n} :: ${ev}`); ok ? passed++ : failed++; };
const SIZES = [[1280, 720], [1366, 768], [1920, 1080], [2560, 1440], [768, 900], [390, 844]];
const probe = `(()=>{const fs=[...document.querySelectorAll('fieldset')].find(f=>f.querySelector('legend')?.textContent.includes('Participantes'));
 if(!fs) return null; const list=fs.querySelector('div.overflow-y-auto'); const grid=fs.parentElement; const r=(e)=>{const b=e.getBoundingClientRect();return {t:b.top,b:b.bottom,h:b.height,l:b.left,r:b.right}};
 const sibs=[...grid.children].filter(c=>c!==fs).map(c=>r(c).b); const f=r(fs), l=r(list);
 const items=[...list.querySelectorAll('label')]; const vis=items.filter(i=>{const b=i.getBoundingClientRect();return b.bottom<=l.b+1&&b.top>=l.t-1}).length;
 return {fs:f,list:l,gridB:r(grid).b,maxSibB:Math.max(...sibs,0),scrollable:list.scrollHeight>list.clientHeight+1,items:items.length,vis,docH:document.documentElement.scrollHeight,hscroll:document.documentElement.scrollWidth>document.documentElement.clientWidth,todos:!!fs.querySelector('input[type=checkbox]')}})()`;
await withBrowser(async (b) => {
  for (const [w, h] of SIZES) {
    for (const sc of ["tl-40", "tl-3", "tl-0"]) {
      await b.open(built.index, { hash: `#${sc}`, width: w, height: h, mobile: w < 600 });
      const p = await b.eval(probe);
      if (sc === "tl-40" || (sc === "tl-3" && w === 1366)) await b.screenshot(path.join(OUT, `participantes-${sc}-${w}x${h}.png`));
      if (!p) { record(`${sc} ${w}x${h}`, false, "fieldset não encontrado"); continue; }
      const lg = w >= 1024;
      const noOverlapNoGrowth = lg ? Math.abs(p.list.b - p.fs.b) <= 1 && p.fs.b <= p.gridB + 1 && p.fs.b <= p.maxSibB + 1 : p.list.h <= 256 + 1;
      const noOverflowX = !p.hscroll;
      const scrollOk = sc === "tl-40" ? p.scrollable && p.vis >= 3 : true;
      record(`${sc} ${w}x${h}`, noOverlapNoGrowth && noOverflowX && scrollOk && (!lg || p.list.h >= 100), `lista ${Math.round(p.list.h)}px (${p.vis}/${p.items} itens visíveis, rolagem ${p.scrollable}); base lista=${Math.round(p.list.b)} base grupo=${Math.round(p.fs.b)} base maior irmão=${Math.round(p.maxSibB)}; sem rolagem horizontal=${noOverflowX}`);
    }
  }
  await b.open(built.index, { hash: "#beacons", width: 1280, height: 400 });
  await b.screenshot(path.join(OUT, "farois-tons.png"));
  const tones = await b.eval(`[...document.querySelectorAll("span.inline-flex.w-fit")].map(e=>({t:e.textContent.trim(),bg:getComputedStyle(e).backgroundColor}))`);
  const bgs = new Set(tones.map((t) => t.bg));
  record("farois: 5 tons distintos + legado sem tom (vermelho) renderizados com ícone/texto", tones.length === 6 && bgs.size === 5 && tones.every((t) => /[✓…!✕?]/.test(t.t)), JSON.stringify(tones.map((t) => t.t)));
});
console.log(`\nTimeline browser: ${passed} OK, ${failed} falha(s). Capturas em ${OUT}`);
process.exit(failed ? 1 : 0);
