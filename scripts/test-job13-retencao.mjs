// Teste LOCAL da retenção do job 13: compara a árvore com a retenção (ACC_JOB13_TREE, padrão HEAD) com o controle sem ela (ACC_JOB13_BASE, padrão b555dee5; exige histórico completo, não roda em checkout raso). Sem rede, sem banco, sem Gmail: Supabase e googleapis são
// dublês em memória e fetch é bloqueado. O ambiente do script é montado SÓ com as chaves do bloco `env` do workflow da cópia,
// como o GitHub Actions faria. Uso (na raiz do repositório): node scripts/test-job13-retencao.mjs
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, symlinkSync, existsSync, unlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const repo = process.cwd();
const BASE = process.env.ACC_JOB13_BASE ?? "b555dee5"; // commit sem a retenção (controle)
const TREE = process.env.ACC_JOB13_TREE ?? "HEAD"; // commit com a retenção (padrão: o checkout atual)
const yaml = createRequire(path.join(repo, "package.json"))("js-yaml");
const root = mkdtempSync(path.join(tmpdir(), "acc-job13-"));

function copia(nome, ref) {
  const dir = path.join(root, nome);
  mkdirSync(dir);
  const tar = path.join(root, `${nome}.tar`);
  execFileSync("git", ["archive", "-o", tar, ref, "package.json", "scripts", "apps/web/lib", "apps/web/package.json", "packages", ".github/workflows"]);
  execFileSync("tar", ["-xf", path.basename(tar), "-C", nome], { cwd: root });
  for (const rel of ["node_modules", "apps/web/node_modules"]) if (existsSync(path.join(repo, rel))) symlinkSync(path.join(repo, rel), path.join(dir, rel), "junction");
  return dir;
}

// ---- dublês ----
const WEG = "00000000-0000-4000-8000-000000000001";
const OUTRO = "00000000-0000-4000-8000-000000000002";
const CAIXA = "respostas@axion.com.br";
const token = (n) => `tokenfalso${n}AAAAAAAAAAAAAAAA`;
const hash = (t) => createHash("sha256").update(t).digest("hex");
const ITEM = { [WEG]: "sla-action-WEG", [OUTRO]: "sla-action-OUTRO" };
const SSMA = "ssma-action-WEG";

const fakeSupabase = `
import { readFileSync, writeFileSync } from "node:fs";
const file = process.env.FAKE_STATE;
const state = JSON.parse(readFileSync(file, "utf8"));
const save = () => writeFileSync(file, JSON.stringify(state));
function builder(table) {
  const q = { table, op: "select", filters: [], payload: null, one: false };
  const run = () => {
    state.ops.push({ table, op: q.op, filters: q.filters, payload: q.payload });
    if (q.op === "insert" || q.op === "upsert") { (state.tables[table] ??= []).push(...[q.payload].flat()); save(); return { data: q.one ? [q.payload].flat()[0] : q.payload, error: null }; }
    let rows = (state.tables[table] ?? []).filter((r) => q.filters.every(([k, col, v]) => !(col in r) || (k === "eq" ? r[col] === v : v.includes(r[col]))));
    save();
    return { data: q.one ? (rows[0] ?? null) : rows, error: null };
  };
  const api = new Proxy({}, { get(_t, p) {
    if (p === "then") return (ok, ko) => Promise.resolve().then(run).then(ok, ko);
    if (p === "insert" || p === "upsert" || p === "update" || p === "delete") return (payload) => { q.op = p; q.payload = payload ?? null; return api; };
    if (p === "eq" || p === "in") return (col, v) => { q.filters.push([p, col, v]); return api; };
    if (p === "single" || p === "maybeSingle") return () => { q.one = true; return api; };
    return () => api;
  } });
  return api;
}
export function createClient() {
  return { from: builder, rpc: async (name, args) => { state.ops.push({ table: "rpc:" + name, op: "rpc", filters: [], payload: args }); save(); return { data: null, error: null }; }, storage: { from: () => ({ upload: async () => ({ error: null }) }) } };
}`;

const fakeGoogle = `
import { readFileSync } from "node:fs";
const gmail = JSON.parse(readFileSync(process.env.FAKE_STATE, "utf8")).gmail;
export const google = {
  auth: { OAuth2: class { setCredentials() {} } },
  gmail: () => ({ users: {
    getProfile: async () => ({ data: { emailAddress: gmail.mailbox } }),
    messages: {
      list: async (a) => { console.log("CONSULTA-GMAIL " + a.q); return { data: { messages: gmail.inbox.map((m) => ({ id: m.id })) } }; },
      get: async ({ id }) => ({ data: [...gmail.inbox, ...Object.values(gmail.threads).flat()].find((m) => m.id === id) ?? {} }),
    },
    threads: { get: async ({ id }) => ({ data: { messages: gmail.threads[id] ?? [] } }) },
  } }),
};`;

writeFileSync(path.join(root, "fake-supabase.mjs"), fakeSupabase);
writeFileSync(path.join(root, "fake-google.mjs"), fakeGoogle);
const alvo = (n) => pathToFileURL(path.join(root, n)).href;
writeFileSync(path.join(root, "hooks.mjs"), `export async function resolve(s, c, next) {
  if (s === "@supabase/supabase-js") return { url: ${JSON.stringify(alvo("fake-supabase.mjs"))}, shortCircuit: true };
  if (s === "googleapis") return { url: ${JSON.stringify(alvo("fake-google.mjs"))}, shortCircuit: true };
  return next(s, c);
}`);
writeFileSync(path.join(root, "preload.mjs"), `import { register } from "node:module";
globalThis.fetch = () => { throw new Error("REDE BLOQUEADA NO TESTE"); };
register(${JSON.stringify(alvo("hooks.mjs"))});`);

const msg = (id, to, from = "colaborador@axion.com.br") => ({ id, threadId: `t-${id}`, payload: { mimeType: "text/plain", headers: [{ name: "From", value: from }, { name: "To", value: to }, { name: "Subject", value: "Re: alerta" }, { name: "Message-ID", value: `<${id}@teste>` }, { name: "Date", value: new Date().toUTCString() }], body: { data: Buffer.from("EM ANDAMENTO").toString("base64url") } } });
const para = (t) => CAIXA.replace("@", `+alerta-${t}@`);

function estadoInicial() {
  const futuro = new Date(Date.now() + 86_400_000).toISOString();
  const cfg = (id) => ({ project_id: id, enabled: true, authorized_tiers: [], client_recipient_domains: [], client_recipient_addresses: [], alert_recipient_user_ids: [], pilot_recipient_allowlist_user_ids: [], pilot_delivery_override_email: null });
  const tok = (t, project_id, subject_kind, subject_id) => ({ token_hash: hash(token(t)), project_id, subject_kind, subject_id, recipient_user_id: null, issued_at: new Date().toISOString(), expires_at: futuro, consumed_by_message_id: null });
  return {
    ops: [],
    tables: {
      project_weekly_schedule_ingestion_configs: [cfg(WEG), cfg(OUTRO)],
      alert_email_conversations: [{ id: "conv-WEG", case_id: "case-WEG", project_id: WEG, provider_thread_id: "thr-WEG" }, { id: "conv-OUTRO", case_id: "case-OUTRO", project_id: OUTRO, provider_thread_id: "thr-OUTRO" }],
      email_reply_tokens: [tok("itemweg", WEG, "SLA_ACTION", ITEM[WEG]), tok("itemoutro", OUTRO, "SLA_ACTION", ITEM[OUTRO]), tok("ssmaweg", WEG, "SSMA_ACTION", SSMA), tok("riscoitemweg", WEG, "RISK_CASE", "case-WEG")],
      alert_email_messages: [{ project_id: WEG, direction: "OUTBOUND", reply_token_hash: hash(token("legadoweg")), conversation_id: "conv-WEG", case_id: "case-WEG" }],
    },
    gmail: { mailbox: CAIXA, threads: { "thr-WEG": [msg("risco-WEG", CAIXA)], "thr-OUTRO": [msg("risco-OUTRO", CAIXA)] }, inbox: [msg("item-WEG", para(token("itemweg"))), msg("item-OUTRO", para(token("itemoutro"))), msg("ssma-WEG", para(token("ssmaweg"))), msg("riscoitem-WEG", para(token("riscoitemweg"))), msg("legado-WEG", para(token("legadoweg")))] },
  };
}

function ambiente(dir, vars, stateFile) {
  const wf = yaml.load(readFileSync(path.join(dir, ".github/workflows/weekly-schedule-email-ingestion.yml"), "utf8"));
  const step = wf.jobs.ingest.steps.find((s) => s.name === "Ingest weekly schedules");
  const env = {};
  for (const [k, v] of Object.entries(step.env)) {
    const m = /^\$\{\{\s*(vars|secrets)\.([A-Z0-9_]+)\s*\}\}$/.exec(String(v));
    if (!m) continue; // NODE_OPTIONS literal: irrelevante aqui
    env[k] = m[1] === "vars" ? (vars[m[2]] ?? "") : k === "ACC_RISK_ALERTS_INBOUND_MAILBOX" ? CAIXA : "valor-falso-de-teste";
  }
  env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.invalid";
  return { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, FAKE_STATE: stateFile, ...env };
}

function rodar(dir, vars, stateFile, direto = {}, modo = ["--apply", "--phase=replies"]) {
  const st = JSON.parse(readFileSync(stateFile, "utf8"));
  st.ops = [];
  writeFileSync(stateFile, JSON.stringify(st));
  const r = spawnSync(process.execPath, ["--import", alvo("preload.mjs"), "scripts/weekly-schedule-email-ingest.mjs", ...modo], { cwd: dir, env: { ...ambiente(dir, vars, stateFile), ...direto }, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`script saiu com ${r.status}: ${r.stderr.slice(-1500)}`);
  const ops = JSON.parse(readFileSync(stateFile, "utf8")).ops;
  const toca = (texto) => ops.some((o) => JSON.stringify([o.filters, o.payload]).includes(texto));
  const risco = (id) => ops.some((o) => o.table.startsWith("alert_email_") && JSON.stringify([o.filters, o.payload]).includes(id));
  return {
    cobertura: { riscoWEG: risco(WEG), itemWEG: toca(ITEM[WEG]), ssmaWEG: toca(SSMA) || ops.some((o) => o.table === "audit_log_entries" && JSON.stringify(o.filters).includes(WEG)), riscoOUTRO: risco(OUTRO), itemOUTRO: toca(ITEM[OUTRO]) },
    capturasRiscoWEG: ops.filter((o) => o.table === "alert_email_messages" && o.op === "insert" && o.payload.project_id === WEG).map((o) => o.payload.provider_message_id).sort().join(","),
    escritas: ops.filter((o) => o.op !== "select").length,
    saida: r.stdout,
  };
}

const novoEstado = (nome) => { const f = path.join(root, `${nome}.json`); writeFileSync(f, JSON.stringify(estadoInicial())); return f; };
const semPatch = copia("sem-patch", BASE);
const comPatch = copia("com-patch", TREE);
const piloto = { ACC_WEEKLY_REPORTS_ENABLED: "true", ACC_PROJECT_PILOT_PROJECT_ID: WEG, ACC_PROJECT_PILOT_SENDER: "crm@axion.com.br" };
const retido = { ...piloto, ACC_REPLIES_HOLD_PROJECT_IDS: WEG };
const TUDO = { riscoWEG: true, itemWEG: true, ssmaWEG: true, riscoOUTRO: true, itemOUTRO: true };
const SO_OUTRO = { riscoWEG: false, itemWEG: false, ssmaWEG: false, riscoOUTRO: true, itemOUTRO: true };

let ok = 0, falhas = 0;
function caso(nome, fn) { try { const r = fn(); ok += 1; console.log(`OK   ${nome}\n     ${JSON.stringify(r.cobertura)}`); } catch (e) { falhas += 1; console.log(`FAIL ${nome}\n     ${e.message}`); } }
const igual = (r, esperado) => { if (JSON.stringify(r.cobertura) !== JSON.stringify(esperado)) throw new Error(`obtido ${JSON.stringify(r.cobertura)}`); return r; };

caso("1 sem patch, sem retenção: as três fases processam a WEG (linha de base)", () => igual(rodar(semPatch, piloto, novoEstado("a")), TUDO));
caso("2 sem patch, variável criada: não chega ao script, tudo continua processando (defeito)", () => igual(rodar(semPatch, retido, novoEstado("b")), TUDO));
caso("2b sem patch, variável entregue direto ao script (só o workflow corrigido): SSMA da WEG escapa", () => igual(rodar(semPatch, piloto, novoEstado("g"), { ACC_REPLIES_HOLD_PROJECT_IDS: WEG }), { ...SO_OUTRO, ssmaWEG: true }));
const CAMINHOS_RISCO = "legado-WEG,risco-WEG,riscoitem-WEG"; // Reply-To legado, thread e token por item
const capturou = (r, esperado) => { if (r.capturasRiscoWEG !== esperado) throw new Error(`capturas de risco WEG: "${r.capturasRiscoWEG}"`); return r; };
const temLinha = (r, linha, deve) => { if (r.saida.includes(linha) !== deve) throw new Error(`log ${deve ? "sem" : "com"} "${linha}"`); return r; };
const LINHA_RISCO = "Respostas retidas por contenção seletiva em 1 projeto(s)";
const LINHA_SSMA = "Respostas SSMA retidas por contenção seletiva";
const estado = novoEstado("c");
caso("3 com patch e retenção: WEG parada nas três fases, outro projeto segue", () => {
  const r = capturou(igual(rodar(comPatch, retido, estado), SO_OUTRO), "");
  for (const linha of ["Respostas retidas por contenção seletiva em 1 projeto(s)", "Respostas SSMA retidas por contenção seletiva"]) if (!r.saida.includes(linha)) throw new Error(`log sem "${linha}"`);
  return r;
});
caso("4 com patch, retenção removida sobre o MESMO estado: WEG volta e a resposta retida é capturada", () => {
  const r = igual(rodar(comPatch, piloto, estado), TUDO);
  return capturou(r, CAMINHOS_RISCO);
});
caso("5 com patch, sem retenção: igual à linha de base (três caminhos de risco)", () => capturou(igual(rodar(comPatch, piloto, novoEstado("d")), TUDO), CAMINHOS_RISCO));
caso("6 com patch, os dois projetos retidos: nada de risco/item; SSMA parada", () => igual(rodar(comPatch, { ...piloto, ACC_REPLIES_HOLD_PROJECT_IDS: `${WEG},${OUTRO}` }, novoEstado("e")), { riscoWEG: false, itemWEG: false, ssmaWEG: false, riscoOUTRO: false, itemOUTRO: false }));
caso("7 com patch, id digitado errado: NÃO retém (falha aberta, só avisa no log)", () => {
  const r = igual(rodar(comPatch, { ...piloto, ACC_REPLIES_HOLD_PROJECT_IDS: "WEG" }, novoEstado("f")), TUDO);
  if (!r.saida.includes("valor(es) inválido(s)")) throw new Error("sem aviso no log");
  return r;
});

const DRY = ["--phase=replies", "--replies-dry-run"]; // como o workflow chama a fase replies-dry-run (sem --apply)
caso("8 modo replies-dry-run com retenção: não grava, não lê a WEG e NÃO imprime a linha SSMA (não serve de prova)", () => {
  const r = rodar(comPatch, retido, novoEstado("h"), {}, DRY);
  if (r.escritas !== 0) throw new Error(`dry-run gravou ${r.escritas}`);
  return temLinha(temLinha(capturou(r, ""), LINHA_RISCO, true), LINHA_SSMA, false);
});
caso("9 WEG fora da ingestão semanal: SSMA retida, mas a linha de risco/item não aparece", () => {
  const f = novoEstado("i");
  const st = JSON.parse(readFileSync(f, "utf8"));
  st.tables.project_weekly_schedule_ingestion_configs = st.tables.project_weekly_schedule_ingestion_configs.filter((c) => c.project_id !== WEG);
  writeFileSync(f, JSON.stringify(st));
  return temLinha(temLinha(rodar(comPatch, retido, f), LINHA_RISCO, false), LINHA_SSMA, true);
});
caso("10 as três buscas por endereço usam newer_than:30d (retenção maior que 30 dias deixa mensagem fora da busca)", () => {
  const r = rodar(comPatch, piloto, novoEstado("j"));
  const consultas = r.saida.split("\n").filter((l) => l.startsWith("CONSULTA-GMAIL "));
  if (consultas.length < 3 || !consultas.every((l) => l.includes("newer_than:30d"))) throw new Error(`consultas: ${consultas.join(" | ")}`);
  return r;
});

// Remove só os atalhos para o node_modules real, para que apagar a pasta temporária nunca alcance as dependências.
for (const dir of [semPatch, comPatch]) for (const rel of ["node_modules", "apps/web/node_modules"]) if (existsSync(path.join(dir, rel))) unlinkSync(path.join(dir, rel));
console.log(`\njob 13 retenção (base ${BASE}): ${ok} OK, ${falhas} FAIL | cópias em ${root}`);
process.exit(falhas ? 1 : 0);
