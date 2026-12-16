// ACC-R06 — fuso America/Sao_Paulo (previsão de conclusão e expediente do SLA) e visibilidade das linhas UNCERTAIN.
// Puro: funções reais, sem rede, sem banco, sem e-mail. Não altera regra de negócio nem critério de SLA: só PROVA o comportamento atual.
//
// Fuso: o MESMO conjunto de verificações roda em subprocessos com TZ do servidor = UTC, America/Sao_Paulo, America/New_York, Asia/Tokyo e
// Pacific/Kiritimati (UTC+14). Resultado idêntico em todos => nada depende do fuso da máquina (Vercel roda em UTC).
// Requisitos rastreados: R06-FUSO-1..8 (previsão), R06-SLA-1..6 (expediente 08–18, fim de semana), R06-UNC-1..5 (visibilidade UNCERTAIN).
//
// Uso: node --import ./scripts/lib/block-live-ai.mjs scripts/test-r06-fuso-e-uncertain.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { register } from "node:module";
import { fileURLToPath } from "node:url";

const ZONES = ["UTC", "America/Sao_Paulo", "America/New_York", "Asia/Tokyo", "Pacific/Kiritimati"];

if (!process.env.R06_TZ_CHILD) {
  let failedZones = 0;
  for (const tz of ZONES) {
    const r = spawnSync(process.execPath, ["--import", "./scripts/lib/block-live-ai.mjs", fileURLToPath(import.meta.url)], {
      env: { ...process.env, TZ: tz, R06_TZ_CHILD: tz },
      encoding: "utf8",
    });
    const last = (r.stdout || "").trim().split("\n").pop();
    console.log(`TZ=${tz.padEnd(20)} exit=${r.status} :: ${last}`);
    if (r.status !== 0) {
      failedZones += 1;
      console.log((r.stdout || "") + (r.stderr || ""));
    }
  }
  console.log(`\n${ZONES.length - failedZones}/${ZONES.length} fusos de servidor OK, ${failedZones} FAIL`);
  process.exit(failedZones ? 1 : 0);
}

register("./ts-module-resolver.mjs", import.meta.url);
register(
  "data:text/javascript," +
    encodeURIComponent('export async function resolve(s,c,n){ if(s==="server-only") return {url:"data:text/javascript,export{}",shortCircuit:true}; return n(s,c); }')
);
const F = await import("../apps/web/lib/risk-alerts/forecast");
const T = await import("../apps/web/lib/sla/time-units");
const EP = await import("../apps/web/lib/dashboard/email-pipeline-stages");
const { getDashboardOperationalFacts } = await import("../apps/web/lib/dashboard/get-dashboard-operational-facts");

let passed = 0;
let failed = 0;
function check(id, name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  OK   [${id}] ${name}`);
  } catch (e) {
    failed += 1;
    console.log(`  FAIL [${id}] ${name}\n       ${String(e.message).split("\n")[0]}`);
  }
}
const iso = (d) => d.toISOString();
const REF = "2026-12-14T12:00:00.000Z"; // segunda 09:00 BRT

// ------------------------------------------------------------------------------------------------ previsão (fuso de Brasília)
check("R06-FUSO-1", "dd/mm/aaaa hh:mm é horário de Brasília (UTC-3), qualquer que seja o fuso do servidor", () => {
  const p = F.parseForecastInput("15/12/2026 14:30", REF);
  assert.equal(p.status, "VALID");
  assert.equal(p.iso, "2026-12-15T17:30:00.000Z");
  assert.equal(F.parseForecastInput("2026-12-15T14:30", REF).iso, "2026-12-15T17:30:00.000Z");
  assert.equal(F.parseForecastInput("15/12/2026 14h30", REF).iso, "2026-12-15T17:30:00.000Z");
});
check("R06-FUSO-2", "data sem hora = 23:59 de Brasília (02:59Z do dia seguinte); ALTO/CRÍTICO exige horário", () => {
  const p = F.parseForecastInput("15/12/2026", REF);
  assert.equal(p.iso, "2026-12-16T02:59:00.000Z");
  assert.equal(p.hasTime, false);
  assert.deepEqual(F.applyForecastPrecision(p, "TRACKED").reason, "TIME_REQUIRED");
  assert.equal(F.applyForecastPrecision(p, "RECORD_ONLY").status, "VALID");
});
check("R06-FUSO-3", "sem horário de verão: janeiro e julho têm o mesmo deslocamento -03:00", () => {
  assert.equal(F.parseForecastInput("15/01/2027 10:00", REF).iso, "2027-01-15T13:00:00.000Z");
  assert.equal(F.parseForecastInput("15/07/2027 10:00", REF).iso, "2027-07-15T13:00:00.000Z");
});
check("R06-FUSO-4", "datas impossíveis são rejeitadas (31/02, 31/04, 29/02 em ano comum); 29/02/2028 é válido", () => {
  for (const bad of ["31/02/2027 10:00", "31/04/2027 10:00", "29/02/2027 10:00", "00/01/2027 10:00", "15/13/2027 10:00", "15/12/2026 24:00", "15/12/2026 10:60"]) {
    assert.equal(F.parseForecastInput(bad, REF).status, "INVALID", bad);
  }
  assert.equal(F.parseForecastInput("29/02/2028 10:00", REF).iso, "2028-02-29T13:00:00.000Z");
});
check("R06-FUSO-5", "limite do passado: igual à referência vale; 1 minuto antes é PAST", () => {
  const ref = "2026-12-15T17:30:00.000Z";
  assert.equal(F.parseForecastInput("15/12/2026 14:30", ref).status, "VALID");
  const past = F.parseForecastInput("15/12/2026 14:29", ref);
  assert.equal(past.status, "INVALID");
  assert.equal(past.reason, "PAST");
});
check("R06-FUSO-6", "virada de ano: 22:30 de 31/12 em Brasília já é 01/01 em UTC; o ano da data sem ano continua 2026", () => {
  const ref = "2027-01-01T01:30:00.000Z"; // 31/12/2026 22:30 BRT
  const p = F.extractForecastFromText("Em andamento. Conclusão prevista para 31/12 às 23h", ref);
  assert.equal(p.status, "VALID");
  assert.equal(p.iso, "2027-01-01T02:00:00.000Z");
});
check("R06-FUSO-7", "data sem ano já passada há mais de 30 dias refere-se ao próximo ano (até 05/01 em dezembro)", () => {
  const p = F.extractForecastFromText("Prazo de conclusão até 05/01 às 10h", "2026-12-20T12:00:00.000Z");
  assert.equal(p.status, "VALID");
  assert.equal(p.iso, "2027-01-05T13:00:00.000Z");
});
check("R06-FUSO-8", "duas datas distintas na resposta => AMBIGUOUS (nunca escolhe)", () => {
  const p = F.extractForecastFromText("Conclusão prevista para 20/12/2026 às 10h e prazo 22/12/2026 às 10h", REF);
  assert.equal(p.status, "INVALID");
  assert.equal(p.reason, "AMBIGUOUS");
});

// ------------------------------------------------------------------------------------------------ expediente do SLA (08–18 BRT, fim de semana)
const at = (s) => new Date(s);
check("R06-SLA-1", "sexta 17:30 BRT + 1 hora útil => segunda 08:30 BRT", () => {
  assert.equal(iso(T.addBusinessHours(at("2026-12-11T20:30:00Z"), 1)), "2026-12-14T11:30:00.000Z");
});
check("R06-SLA-2", "sábado (BRT) + 1 hora útil => segunda 09:00 BRT", () => {
  assert.equal(iso(T.addBusinessHours(at("2026-12-12T15:00:00Z"), 1)), "2026-12-14T12:00:00.000Z");
});
check("R06-SLA-3", "segunda 07:59 BRT + 1h => 09:00 BRT; exatamente 18:00 BRT + 1h => terça 09:00 BRT", () => {
  assert.equal(iso(T.addBusinessHours(at("2026-12-14T10:59:00Z"), 1)), "2026-12-14T12:00:00.000Z");
  assert.equal(iso(T.addBusinessHours(at("2026-12-14T21:00:00Z"), 1)), "2026-12-15T12:00:00.000Z");
});
check("R06-SLA-4", "dia diferente em UTC e em BRT: sexta 22:00 BRT (sábado 01:00Z) é fora do expediente => segunda 09:00 BRT", () => {
  assert.equal(iso(T.addBusinessHours(at("2026-12-12T01:00:00Z"), 1)), "2026-12-14T12:00:00.000Z");
  // segunda 23:00 BRT (terça 02:00Z) => terça 09:00 BRT, e não quarta
  assert.equal(iso(T.addBusinessHours(at("2026-12-15T02:00:00Z"), 1)), "2026-12-15T12:00:00.000Z");
});
check("R06-SLA-5", "1 dia útil a partir de sexta 14:00 BRT => segunda 14:00 BRT; CALENDAR_DAYS e CLOCK_HOURS ignoram o expediente", () => {
  assert.equal(iso(T.addBusinessDays(at("2026-12-11T17:00:00Z"), 1)), "2026-12-14T17:00:00.000Z");
  assert.equal(iso(T.addTimeUnits(at("2026-12-11T17:00:00Z"), 1, "CALENDAR_DAYS")), "2026-12-12T17:00:00.000Z");
  assert.equal(iso(T.addTimeUnits(at("2026-12-11T17:00:00Z"), 5, "CLOCK_HOURS")), "2026-12-11T22:00:00.000Z");
});
check("R06-SLA-6", "expediente 08–18 tem 10h: segunda 08:00 BRT + 10h => segunda 18:00 BRT (fim inclusivo); + 11h => terça 09:00 BRT", () => {
  assert.equal(iso(T.addBusinessHours(at("2026-12-14T11:00:00Z"), 10)), "2026-12-14T21:00:00.000Z");
  assert.equal(iso(T.addBusinessHours(at("2026-12-14T11:00:00Z"), 11)), "2026-12-15T12:00:00.000Z");
});

// ------------------------------------------------------------------------------------------------ visibilidade de linhas UNCERTAIN
const base = { serviceStatus: "CONECTADO", ingestionEnabled: true, lastSuccessfulSyncAt: "2026-12-10T10:00:00Z", enabledMailboxes: 2, individualCollectionsEnabled: 1, individualCollectionsTotal: 2, persistedEmails: 10, latestEmailAt: "2026-12-10T10:00:00Z", emailReplyOrigins: 0 };
const sending = (f) => EP.resolveEmailPipelineStages({ ...base, ...f }).stages.find((s) => s.key === "SENDING");

check("R06-UNC-1", "UNCERTAIN aparece no estágio de envio com a instrução 'verificar Enviados' e o estágio fica em ATENCAO", () => {
  const s = sending({ outbox: { sent: 7, suppressed: 28, pending: 0, failed: 1, skipped: 1 }, uncertainOutbox: 1 });
  assert.equal(s.state, "ATENCAO");
  assert.match(s.detail, /1 com resultado incerto — verificar Enviados antes de reenviar/);
});
check("R06-UNC-2", "sem UNCERTAIN o texto não muda (compatibilidade); FAILED comum continua ATENCAO sem a mensagem de incerteza", () => {
  const a = sending({ outbox: { sent: 3, suppressed: 0, pending: 0, failed: 1, skipped: 0 } });
  assert.equal(a.state, "ATENCAO");
  assert.doesNotMatch(a.detail, /incerto/);
  const b = sending({ outbox: { sent: 3, suppressed: 0, pending: 0, failed: 0, skipped: 0 }, uncertainOutbox: 0 });
  assert.equal(b.state, "OK");
});
check("R06-UNC-3", "UNCERTAIN nunca vira OK: com envios SENT e 1 incerta, o resumo continua ATENCAO", () => {
  assert.notEqual(sending({ outbox: { sent: 99, suppressed: 0, pending: 0, failed: 1, skipped: 0 }, uncertainOutbox: 1 }).state, "OK");
});

function fakeClient(rows) {
  const calls = [];
  return {
    calls,
    from(table) {
      const q = { table, ops: [] };
      calls.push(q);
      const b = {
        select(cols) { q.ops.push(`select:${cols}`); return b; },
        eq(c, v) { q.ops.push(`eq:${c}=${v}`); return b; },
        is() { return b; }, order() { return b; }, limit() { return b; },
        maybeSingle() { return Promise.resolve({ data: null, error: null }); },
        then(res, rej) { return Promise.resolve({ data: table === "risk_alert_outbox" ? rows : [], error: null, count: 0 }).then(res, rej); },
      };
      for (const w of ["insert", "update", "upsert", "delete", "rpc"]) b[w] = () => { throw new Error(`escrita proibida: ${w}`); };
      return b;
    },
    rpc() { throw new Error("rpc proibida"); },
  };
}
const asyncChecks = [];
function checkAsync(id, name, fn) { asyncChecks.push([id, name, fn]); }

checkAsync("R06-UNC-4", "leitor conta somente FAILED+UNCERTAIN como incertas (subconjunto de failed); só select; falha de leitura => null", async () => {
  const rows = [
    { status: "SENT", origin: "AUTOMATIC", failure_class: null },
    { status: "FAILED", origin: "AUTOMATIC", failure_class: "UNCERTAIN" },
    { status: "FAILED", origin: "AUTOMATIC", failure_class: "PERMANENT" },
    { status: "FAILED", origin: "AUTOMATIC", failure_class: "EXHAUSTED" },
    { status: "PENDING", origin: "AUTOMATIC", failure_class: "UNCERTAIN" }, // PENDING nunca conta como incerta terminal
  ];
  const client = fakeClient(rows);
  const f = await getDashboardOperationalFacts(client, "P1", { isAdmin: true });
  assert.equal(f.outbox.failed, 3);
  assert.equal(f.uncertainOutbox, 1);
  const ob = client.calls.find((c) => c.table === "risk_alert_outbox");
  assert.ok(ob.ops.some((o) => /^select:.*failure_class/.test(o)) && ob.ops.includes("eq:project_id=P1"));
});
checkAsync("R06-UNC-5", "migrations/código: UNCERTAIN é terminal e a reivindicação só aceita linha nunca reivindicada (sem reenvio automático)", async () => {
  const { readFileSync } = await import("node:fs");
  const out = readFileSync(new URL("../apps/web/lib/email/outbound-delivery.ts", import.meta.url), "utf8");
  assert.match(out, /failure === "PERMANENT" \|\| failure === "UNCERTAIN"\) return \{ failureClass: failure, terminal: true \}/);
  const store = readFileSync(new URL("../apps/web/lib/risk-alerts/supabase-store.ts", import.meta.url), "utf8");
  assert.match(store, /failure_class: "UNCERTAIN"/);
  assert.match(store, /claimed_at/);
});

for (const [id, name, fn] of asyncChecks) {
  try { await fn(); passed += 1; console.log(`  OK   [${id}] ${name}`); } catch (e) { failed += 1; console.log(`  FAIL [${id}] ${name}\n       ${String(e.message).split("\n")[0]}`); }
}
console.log(`\n${passed} OK, ${failed} FAIL (TZ=${process.env.R06_TZ_CHILD})`);
if (failed) process.exit(1);
