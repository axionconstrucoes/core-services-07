// N18 (R25 REV.06) — evidência VISUAL e medida da identidade: sidebar VINHO real (AppSidebar + CSS real do app) em Chrome.
// Mede a cor computada do <aside> e a compara com o token --brand-sidebar; verifica grade, texto branco e contraste. Uso: node scripts/test-r25-rev06-brand-identity-browser.mjs [--require-chrome]  BI_BROWSER_OUT=<dir>
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildFixture } from "./lib/browser-harness-build.mjs";
import { chromeAvailable, CHROME, withBrowser } from "./lib/browser-harness.mjs";
const here = path.dirname(fileURLToPath(import.meta.url));
const FX = path.join(here, "fixtures", "help-browser");
if (!chromeAvailable()) { console.log(`SKIP: Chrome não encontrado em "${CHROME}".`); process.exit(process.argv.includes("--require-chrome") ? 2 : 0); }
const OUT = process.env.BI_BROWSER_OUT ?? path.join(tmpdir(), "acc-bi-browser-out"); mkdirSync(OUT, { recursive: true });
const built = await buildFixture({ entry: path.join(FX, "entry.tsx"), html: readFileSync(path.join(FX, "index.template.html"), "utf8"), fixtureCss: readFileSync(path.join(FX, "fixture.css"), "utf8"), outDir: mkdtempSync(path.join(tmpdir(), "acc-bi-fixture-")),
  stubs: { "next/link": path.join(FX, "stubs", "next-link.tsx"), "next/navigation": path.join(FX, "stubs", "next-navigation.ts") } });
let passed = 0, failed = 0; const record = (n, ok, ev) => { console.log(`${ok ? "OK  " : "FAIL"} ${n} :: ${ev}`); ok ? passed++ : failed++; };
const probe = `(()=>{const a=document.querySelector('aside'); if(!a) return null; const cs=getComputedStyle(a);
 const ref=document.createElement('div'); ref.style.background='var(--brand-sidebar)'; document.body.appendChild(ref); const refBg=getComputedStyle(ref).backgroundColor; ref.remove();
 const cv=document.createElement("canvas"); cv.width=cv.height=1; const cx=cv.getContext("2d", {colorSpace:"srgb"}); const rgb=(s)=>{cx.clearRect(0,0,1,1); cx.fillStyle="#000"; cx.fillStyle=s; cx.fillRect(0,0,1,1); return Array.from(cx.getImageData(0,0,1,1).data).slice(0,3);}; const lin=(v)=>{v/=255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4)}; const L=(c)=>0.2126*lin(c[0])+0.7152*lin(c[1])+0.0722*lin(c[2]);
 const bg=rgb(cs.backgroundColor), fg=rgb(cs.color); const hi=Math.max(L(bg),L(fg)), lo=Math.min(L(bg),L(fg));
 return {bg:cs.backgroundColor, refBg, fg:cs.color, grid:cs.backgroundImage.includes('linear-gradient'), ratio:(hi+0.05)/(lo+0.05), red:bg[0]>bg[1]*2 && bg[0]>bg[2]*2, items:a.querySelectorAll('nav a').length}})()`;
await withBrowser(async (b) => {
  for (const [w, h, mob, tag] of [[1280, 800, false, "desktop"], [390, 844, true, "celular"]]) {
    await b.open(built.index, { hash: "#sidebar", width: w, height: h, mobile: mob });
    const p = await b.eval(probe); await b.screenshot(path.join(OUT, `sidebar-vinho-${tag}.png`));
    record(`sidebar ${tag}: fundo = token --brand-sidebar (vinho), grade, texto branco`, !!p && p.bg === p.refBg && p.red && p.grid && p.ratio >= 7 && p.items >= 8, p ? `fundo ${p.bg} (token ${p.refBg}); grade ${p.grid}; contraste ${p.ratio.toFixed(1)}:1; ${p.items} itens` : "aside ausente");
  }
});
console.log(`\nIdentidade (navegador): ${passed} OK, ${failed} falha(s).`); process.exit(failed ? 1 : 0);
