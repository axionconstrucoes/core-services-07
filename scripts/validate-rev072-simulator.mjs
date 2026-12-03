// Valida o simulador do dashboard contra o motor REAL (addTimeUnits) em grade automática de entradas.
import { register } from "node:module";
import { createRequire } from "node:module";
register("./ts-module-resolver.mjs", import.meta.url);
const require = createRequire(import.meta.url);
const simPath = process.argv[2] ?? process.env.ACC_SIMULATOR_JS; if (!simPath) { console.error("Informe o caminho de simulador-prazos.js (argumento ou ACC_SIMULATOR_JS)"); process.exit(2); }
const sim = require(simPath);
const { addTimeUnits, AXION_DEFAULT_BUSINESS_HOURS_CONFIG } = await import("../apps/web/lib/sla/time-units");
let n = 0, bad = 0; const fails = [];
const base = Date.parse("2026-09-07T11:00:00Z"); // grade: 4 semanas, a cada 47 min (cobre noites e fins de semana)
for (let k = 0; k < 28 * 24 * 60 / 47; k++) {
  const start = base + k * 47 * 60000;
  for (const [lv, m] of Object.entries(sim.MATRIX)) {
    const unit = m.unit === "H" ? "BUSINESS_HOURS" : "BUSINESS_DAYS";
    for (const v of [m.assume, m.esc2, m.board]) {
      n++;
      const real = addTimeUnits(new Date(start), v, unit, AXION_DEFAULT_BUSINESS_HOURS_CONFIG).getTime();
      const mine = sim.addHours && (m.unit === "H" ? sim.addHours(start, v) : sim.addDays(start, v));
      if (real !== mine) { bad++; if (fails.length < 5) fails.push({ lv, v, start: new Date(start).toISOString(), real: new Date(real).toISOString(), mine: new Date(mine).toISOString() }); }
    }
  }
}
console.log(`Simulador × motor real: ${n} comparações, ${bad} divergências`);
for (const f of fails) console.log("  DIV", JSON.stringify(f));
process.exit(bad ? 1 : 0);
