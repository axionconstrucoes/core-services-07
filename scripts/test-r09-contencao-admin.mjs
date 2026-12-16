// R09 — Procedimento administrativo da janela dinâmica: simulação por padrão, confirmação textual, escopo obrigatório, leitura de volta.
// Sem rede, sem banco real: cliente em memória. Uso: node scripts/test-r09-contencao-admin.mjs
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const { planControl, applyControl, expectedConfirmation } = await import("./lib/alert-control-admin.mjs");
const here = path.dirname(fileURLToPath(import.meta.url));
let passed = 0, failed = 0;
async function check(id, fn) { try { await fn(); passed += 1; console.log(`OK   ${id}`); } catch (e) { failed += 1; console.log(`FAIL ${id}\n     ${e instanceof Error ? e.message : e}`); } }
const assert = (c, m = "asserção falhou") => { if (!c) throw new Error(m); };
const throwsWith = async (fn, re) => { try { await fn(); } catch (e) { if (!re.test(e.message)) throw new Error(`mensagem inesperada: ${e.message}`); return; } throw new Error("deveria lançar"); };

const P = "00000000-0000-4000-8000-0000000000aa";
const base = { projectId: P, actor: "operador", reason: "janela do piloto", minutes: 15, sources: ["RISCO"], types: ["RISK_PILOT_SINGLE"] };

function fakeClient({ failInsert = false, failSelect = false } = {}) {
  const table = [];
  return {
    table,
    from() {
      const f = [];
      const b = {
        select() { return b; }, eq(c, v) { f.push((r) => r[c] === v); return b; }, gte(c, v) { f.push((r) => new Date(r[c]) >= new Date(v)); return b; }, order() { return b; },
        limit() { return Promise.resolve(failSelect ? { data: null, error: { message: "x" } } : { data: table.filter((r) => f.every((x) => x(r))), error: null }); },
        insert(row) { if (failInsert) return Promise.resolve({ error: { message: "x" } }); table.push({ ...row, occurred_at: new Date().toISOString() }); return Promise.resolve({ error: null }); },
      };
      return b;
    },
  };
}

await check("R09A-1 abertura exige escopo explícito (fonte e tipo), duração ≤ 60 min, responsável e motivo", () => {
  for (const bad of [{ sources: undefined }, { types: [] }, { minutes: 61 }, { minutes: 0 }, { actor: " " }, { reason: "" }, { projectId: "nao-uuid" }]) {
    let threw = false;
    try { planControl({ op: "open", ...base, ...bad }); } catch { threw = true; }
    assert(threw, `deveria recusar ${JSON.stringify(bad)}`);
  }
  const e = planControl({ op: "open", ...base });
  assert(e.detail.state === "OPEN" && e.detail.policyVersion === 1 && e.detail.sources[0] === "RISCO" && e.detail.types[0] === "RISK_PILOT_SINGLE");
});
await check("R09A-2 gravar exige a confirmação textual exata (inclui o projeto); sem ela nada é gravado", async () => {
  const c = fakeClient();
  const entry = planControl({ op: "open", ...base });
  await throwsWith(() => applyControl({ client: c, entry, op: "open", confirm: undefined }), /confirmação/);
  await throwsWith(() => applyControl({ client: c, entry, op: "open", confirm: "ABRIR-JANELA:outro-projeto" }), /confirmação/);
  await throwsWith(() => applyControl({ client: c, entry, op: "open", confirm: expectedConfirmation("close", P) }), /confirmação/);
  assert(c.table.length === 0, "nada gravado sem confirmação");
});
await check("R09A-3 abrir: grava em audit_log_entries (SYSTEM, ALERT_CONTROL), lê de volta e CONFIRMA que o estado efetivo é aberto", async () => {
  const c = fakeClient();
  const entry = planControl({ op: "open", ...base });
  const r = await applyControl({ client: c, entry, op: "open", confirm: expectedConfirmation("open", P) });
  assert(r.written && r.verified && r.effective.allow === true);
  assert(c.table.length === 1 && c.table[0].entity_type === "ALERT_CONTROL" && c.table[0].actor_type === "SYSTEM" && c.table[0].project_id === P);
  assert(!JSON.stringify(c.table).match(/secret|token|password/i), "nenhum segredo no registro");
});
await check("R09A-4 fechar depois de abrir: o estado efetivo lido de volta é CLOSED (desarme confirmado)", async () => {
  const c = fakeClient();
  await applyControl({ client: c, entry: planControl({ op: "open", ...base }), op: "open", confirm: expectedConfirmation("open", P) });
  await new Promise((r) => setTimeout(r, 15)); // instantes distintos: igualdade de horário é tratada como ambígua (bloqueio)
  const r = await applyControl({ client: c, entry: planControl({ op: "close", projectId: P, actor: "operador", reason: "fim da janela" }), op: "close", confirm: expectedConfirmation("close", P) });
  assert(r.verified === true && r.effective.code === "CLOSED", JSON.stringify(r.effective));
});
await check("R09A-5 falha de gravação ou de leitura de verificação: erro explícito, nunca 'aplicado' presumido", async () => {
  const entry = planControl({ op: "open", ...base });
  await throwsWith(() => applyControl({ client: fakeClient({ failInsert: true }), entry, op: "open", confirm: expectedConfirmation("open", P) }), /falha ao gravar/);
  await throwsWith(() => applyControl({ client: fakeClient({ failSelect: true }), entry, op: "open", confirm: expectedConfirmation("open", P) }), /INCERTA/);
});
await check("R09A-6 CLI: padrão é SIMULAÇÃO (exit 0, não conecta); --apply sem credenciais no ambiente falha SEM imprimir valores", () => {
  const cli = path.join(here, "acc-alert-control.mjs");
  const args = ["open", `--project=${P}`, "--actor=operador", "--reason=teste", "--minutes=10", "--sources=RISCO", "--types=RISK_PILOT_SINGLE"];
  const sim = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env: { PATH: process.env.PATH } });
  assert(sim.status === 0 && /SIMULACAO/.test(sim.stdout) && /nada foi gravado/.test(sim.stdout), sim.stdout + sim.stderr);
  const apply = spawnSync(process.execPath, [cli, ...args, "--apply"], { encoding: "utf8", env: { PATH: process.env.PATH } });
  assert(apply.status === 2 && /variáveis ausentes/.test(apply.stderr), apply.stderr);
  const noScope = spawnSync(process.execPath, [cli, "open", `--project=${P}`, "--actor=a", "--reason=b", "--minutes=5"], { encoding: "utf8", env: { PATH: process.env.PATH } });
  assert(noScope.status === 2, "sem escopo deve recusar");
});

console.log("");
console.log(`R09 contenção (administração): ${passed} OK, ${failed} FAIL`);
if (failed > 0) process.exit(1);
