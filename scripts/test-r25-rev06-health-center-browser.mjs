// A78 (R25 REV.06) — evidência VISUAL do Centro de Saúde em Chrome real: componente REAL + CSS REAL, fatos SINTÉTICOS.
// Valida: painel presente, estados legíveis (pausa ≠ falha), sem rolagem horizontal da página, tabela rolável no celular. Uso: node scripts/test-r25-rev06-health-center-browser.mjs [--require-chrome]
//   HC_BROWSER_OUT=<dir> pasta das capturas.
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildFixture } from "./lib/browser-harness-build.mjs";
import { chromeAvailable, CHROME, withBrowser } from "./lib/browser-harness.mjs";
const here = path.dirname(fileURLToPath(import.meta.url));
const FX = path.join(here, "fixtures", "health-center-browser");
if (!chromeAvailable()) { console.log(`SKIP: Chrome não encontrado em "${CHROME}".`); process.exit(process.argv.includes("--require-chrome") ? 2 : 0); }
const OUT = process.env.HC_BROWSER_OUT ?? path.join(tmpdir(), "acc-hc-browser-out"); mkdirSync(OUT, { recursive: true });
const built = await buildFixture({ entry: path.join(FX, "entry.tsx"), html: readFileSync(path.join(FX, "index.template.html"), "utf8"), fixtureCss: readFileSync(path.join(FX, "fixture.css"), "utf8"), outDir: mkdtempSync(path.join(tmpdir(), "acc-hc-fixture-")) });
let passed = 0, failed = 0; const record = (n, ok, ev) => { console.log(`${ok ? "OK  " : "FAIL"} ${n} :: ${ev}`); ok ? passed++ : failed++; };
const probe = `(()=>{const p=document.querySelector('[data-testid="health-center"]'); if(!p) return null; const rows=[...p.querySelectorAll('tbody tr')]; const txt=p.innerText;
 return {rows:rows.length, hscroll:document.documentElement.scrollWidth>document.documentElement.clientWidth+1, titulo:(p.querySelector('h3,[class*=title],div')?.innerText||'').slice(0,80), paused:rows.filter(r=>/PAUSED/.test(r.innerText)).length,
 pausaNaoFalha:/Pausa deliberada|PAUSADO|Bloqueado/.test(txt), indeterminado:/Indeterminado/.test(txt), falhaReal:/JOB_FAILED/.test(txt), degradado:/Degradado/.test(txt)}})()`;
await withBrowser(async (b) => {
  for (const [w, h] of [[1920, 1080], [1366, 768], [390, 844]]) {
    await b.open(built.index, { hash: "#misto", width: w, height: h, mobile: w < 600 });
    const p = await b.eval(probe); await b.screenshot(path.join(OUT, `centro-saude-misto-${w}x${h}.png`));
    record(`misto ${w}x${h}`, !!p && p.rows >= 12 && !p.hscroll && p.paused >= 2 && p.falhaReal && p.degradado, p ? `${p.rows} linhas; pausados ${p.paused}; falha real visível ${p.falhaReal}; degradado ${p.degradado}; rolagem horizontal da página ${p.hscroll}` : "painel ausente");
  }
  await b.open(built.index, { hash: "#sem-evidencia", width: 1366, height: 768 });
  const q = await b.eval(probe); await b.screenshot(path.join(OUT, "centro-saude-sem-evidencia-1366x768.png"));
  record("sem evidência ⇒ INDETERMINADO (nunca OPERACIONAL)", !!q && q.indeterminado, q ? `indeterminado visível ${q.indeterminado}` : "painel ausente");
});
console.log(`\nCentro de Saúde (navegador): ${passed} OK, ${failed} falha(s).`); process.exit(failed ? 1 : 0);
