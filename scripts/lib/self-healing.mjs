// R25 REV.05 / A54+A58+A59 — self-healing determinístico (L0, sem IA): recuperação de locks/processamentos residuais, execuções PREPARING abandonadas, cursor inválido,
// retentativa limitada com backoff, circuit breaker e timeout. Idempotente, com auditoria devolvida ao chamador, sem apagar dado e sem suprimir alerta legítimo.
// A persistência é injetada (`store`): `createSqlStore(db)` (PostgreSQL/PGlite — testes de integração local) e `createSupabaseStore(client)` (PostgREST — scripts operacionais).

export const DEFAULTS = Object.freeze({ staleProcessingMs: 45 * 60_000, maxRecoveries: 3, preparingAbandonedMs: 6 * 3_600_000 });
export const RECOVERY_MARK = "STALE_LOCK_RECOVERED";

/** Política de retentativa (REV.06/A75): transitórios (rede/timeout/5xx) com backoff exponencial limitado; 4xx/validação NÃO são repetidos;
 *  429 só é repetido se vier Retry-After <= teto, limitado a poucas vezes e com cooldown compartilhado; ESCRITA (write:true) com resultado INCERTO
 *  (timeout, conexão resetada, 5xx, fetch failed) NUNCA é repetida — quem decide é a reconciliação, não a retentativa. */
const TRANSIENT_CODES = ["ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT", "ABORT_TIMEOUT"];
const NOT_SENT_CODES = ["ECONNREFUSED", "EAI_AGAIN"]; // a requisição nem chegou ao servidor: seguro repetir mesmo escrita
export function retryAfterMs(err, nowMs = Date.now()) {
  const h = err?.headers ?? err?.response?.headers;
  const raw = err?.retryAfter ?? (typeof h?.get === "function" ? h.get("retry-after") : (h?.["retry-after"] ?? h?.["Retry-After"]));
  if (raw === undefined || raw === null || raw === "") return null;
  const n = Number(raw);
  if (Number.isFinite(n)) return n >= 0 ? Math.round(n * 1000) : null;
  const t = Date.parse(String(raw));
  return Number.isFinite(t) ? Math.max(0, t - nowMs) : null;
}
export function classifyError(err, { write = false } = {}) {
  const status = Number(err?.status ?? err?.statusCode ?? err?.response?.status ?? NaN);
  const code = String(err?.code ?? "");
  if (status === 429) return "RATE_LIMIT";
  if (status >= 400 && status < 500) return "NO_RETRY_CLIENT";
  const transient = status >= 500 || TRANSIENT_CODES.includes(code) || /timeout|timed out|network|fetch failed/i.test(String(err?.message ?? ""));
  if (!transient) return "NO_RETRY_UNKNOWN";
  if (write && !NOT_SENT_CODES.includes(code)) return "UNCERTAIN"; // escrita pode ter sido aplicada
  return "RETRY";
}
/** Cooldown por chave (ex.: host/API): enquanto ativo, nenhuma chamada é feita — evita martelar um serviço que pediu para esperar. */
export class RateLimitCooldown {
  constructor({ now = () => Date.now() } = {}) { this.now = now; this.until = new Map(); }
  set(key, ms) { this.until.set(key, this.now() + ms); }
  remainingMs(key) { return Math.max(0, (this.until.get(key) ?? 0) - this.now()); }
  active(key) { return this.remainingMs(key) > 0; }
}
export function planRetry({ attempt, max = 3, baseMs = 1000, capMs = 60_000 }) {
  if (attempt >= max) return { retry: false, delayMs: 0, reason: "EXHAUSTED" };
  return { retry: true, delayMs: Math.min(capMs, baseMs * 2 ** attempt), reason: "BACKOFF" };
}
export async function withBoundedRetry(fn, { max = 3, baseMs = 1000, capMs = 60_000, timeoutMs = 0, write = false, maxRateLimitRetries = 2, maxRetryAfterMs = 120_000, cooldown = null, cooldownKey = "default", now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), onAttempt = () => {} } = {}) {
  let attempt = 0, rlRetries = 0, resuming = false;
  for (;;) {
    if (!resuming && cooldown?.active(cooldownKey)) { onAttempt({ attempt, ok: false, kind: "RATE_LIMIT", reason: "COOLDOWN_ACTIVE" }); return { ok: false, error: null, attempts: attempt, reason: "COOLDOWN_ACTIVE", cooldownMs: cooldown.remainingMs(cooldownKey) }; }
    resuming = false;
    try {
      const p = fn(attempt);
      const out = timeoutMs ? await Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error("timeout"), { code: "ABORT_TIMEOUT" })), timeoutMs))]) : await p;
      onAttempt({ attempt, ok: true }); return { ok: true, value: out, attempts: attempt + 1 };
    } catch (e) {
      const kind = classifyError(e, { write }); let plan;
      if (kind === "RATE_LIMIT") {
        const ra = retryAfterMs(e, now());
        if (ra !== null) cooldown?.set(cooldownKey, ra);
        plan = ra !== null && ra <= maxRetryAfterMs && rlRetries < maxRateLimitRetries
          ? (rlRetries += 1, { retry: true, delayMs: ra, reason: "RETRY_AFTER" })
          : { retry: false, delayMs: 0, reason: "NO_RETRY_RATE_LIMIT", cooldownMs: ra };
      } else if (kind === "UNCERTAIN") plan = { retry: false, delayMs: 0, reason: "UNCERTAIN_NO_RETRY" };
      else plan = kind === "RETRY" ? planRetry({ attempt: attempt + 1, max, baseMs, capMs }) : { retry: false, delayMs: 0, reason: kind };
      onAttempt({ attempt, ok: false, kind, reason: plan.reason });
      if (!plan.retry) return { ok: false, error: e, attempts: attempt + 1, reason: plan.reason, ...(plan.cooldownMs != null ? { cooldownMs: plan.cooldownMs } : {}) };
      await sleep(plan.delayMs); attempt += 1; resuming = plan.reason === "RETRY_AFTER"; // a própria espera cumpre o cooldown; ele continua valendo para OUTROS chamadores
    }
  }
}

/** Circuit breaker: abre após `threshold` falhas consecutivas; meio-aberto depois de `cooldownMs` (1 tentativa de prova). */
export class CircuitBreaker {
  constructor({ threshold = 3, cooldownMs = 5 * 60_000, now = () => Date.now() } = {}) { Object.assign(this, { threshold, cooldownMs, now, failures: 0, openedAt: null }); }
  get state() { if (this.openedAt === null) return "CLOSED"; return this.now() - this.openedAt >= this.cooldownMs ? "HALF_OPEN" : "OPEN"; }
  allow() { return this.state !== "OPEN"; }
  success() { this.failures = 0; this.openedAt = null; }
  failure() { this.failures += 1; if (this.failures >= this.threshold || this.state === "HALF_OPEN") this.openedAt = this.now(); }
}

/** Cursor de coleta: inválido/futuro/anterior ao piso NUNCA avança a coleta (evita perder dado); recua ao último ponto confirmado (floor) e audita. */
export function validateCursor({ cursor, floor, now = new Date() }) {
  const f = new Date(floor); if (Number.isNaN(f.getTime())) throw new Error("floor inválido: a coleta não pode determinar um ponto seguro");
  const c = cursor === null || cursor === undefined || cursor === "" ? null : new Date(cursor);
  if (c === null) return { cursor: f.toISOString(), valid: false, reason: "CURSOR_AUSENTE", action: "RECUAR_AO_PISO" };
  if (Number.isNaN(c.getTime())) return { cursor: f.toISOString(), valid: false, reason: "CURSOR_INVALIDO", action: "RECUAR_AO_PISO" };
  if (c.getTime() > new Date(now).getTime() + 5 * 60_000) return { cursor: f.toISOString(), valid: false, reason: "CURSOR_NO_FUTURO", action: "RECUAR_AO_PISO" };
  if (c.getTime() < f.getTime()) return { cursor: f.toISOString(), valid: false, reason: "CURSOR_ANTERIOR_AO_PISO", action: "AVANCAR_AO_PISO" };
  return { cursor: c.toISOString(), valid: true, reason: "OK", action: "MANTER" };
}

/** Processamento residual: versão PROCESSING cuja extração mais recente (PROCESSING) está parada há mais de `staleMs` => worker morreu. Volta a AWAITING_PROCESSING até `maxRecoveries`; depois FAILED (esgotado, escalonável). */
export async function recoverStaleProcessing(store, { now = new Date(), staleMs = DEFAULTS.staleProcessingMs, maxRecoveries = DEFAULTS.maxRecoveries, apply = true } = {}) {
  const audit = []; const cutoff = new Date(new Date(now).getTime() - staleMs).toISOString();
  for (const v of await store.listProcessingVersions()) {
    if (v.lastActivityAt && v.lastActivityAt > cutoff) { audit.push({ id: v.id, action: "SKIP_ATIVO", lastActivityAt: v.lastActivityAt }); continue; }   // worker vivo
    const done = v.recoveries ?? 0;
    const exhausted = done >= maxRecoveries;
    audit.push({ id: v.id, action: exhausted ? "FAILED_ESGOTADO" : "REENFILEIRADO", recoveries: done + (exhausted ? 0 : 1), lastActivityAt: v.lastActivityAt });
    if (apply) await store.recoverVersion(v.id, { exhausted, now: new Date(now).toISOString(), message: exhausted ? `${RECOVERY_MARK} #${done + 1} (ESGOTADO após ${done}): intervenção humana` : `${RECOVERY_MARK} #${done + 1}: worker interrompido; reenfileirado` });
  }
  return { audit, escalate: audit.filter((a) => a.action === "FAILED_ESGOTADO").map((a) => a.id) };
}

/** Execução de coleta PREPARING abandonada (sem worker que a conclua): FAILED com motivo explícito, nunca apagada. */
export async function recoverAbandonedPreparing(store, { now = new Date(), olderThanMs = DEFAULTS.preparingAbandonedMs, apply = true } = {}) {
  const cutoff = new Date(new Date(now).getTime() - olderThanMs).toISOString(); const audit = [];
  for (const r of await store.listPreparingRuns()) {
    if (r.startedAt > cutoff) { audit.push({ id: r.id, action: "SKIP_RECENTE" }); continue; }
    audit.push({ id: r.id, action: "MARCADA_ABANDONADA", startedAt: r.startedAt });
    if (apply) await store.abandonRun(r.id, { now: new Date(now).toISOString(), message: "ABANDONED_PREPARING: execução sem worker; encerrada por política determinística (histórico preservado)" });
  }
  return { audit };
}

// ---------------------------------------------------------------- adapters
export function createSqlStore(db) {
  const q = async (s, p) => (await db.query(s, p)).rows;
  return {
    async listProcessingVersions() {
      return (await q(`select v.id, (select max(e.started_at) from public.document_extractions e where e.document_version_id = v.id)::text as last_activity,
                              (select count(*)::int from public.document_extractions e where e.document_version_id = v.id and e.error_message like '${RECOVERY_MARK}%') as recoveries
                         from public.document_versions v where v.processing_status = 'PROCESSING' order by v.uploaded_at`))
        .map((r) => ({ id: r.id, lastActivityAt: r.last_activity ? new Date(r.last_activity).toISOString() : null, recoveries: r.recoveries }));
    },
    /** REV.06/A75: UMA instrução atômica. A reivindicação (UPDATE condicional em PROCESSING) serializa recuperadores concorrentes no lock da linha:
     *  quem perde reavalia o predicado, não encontra mais PROCESSING e nada grava (sem marca duplicada, sem sobrescrever PROCESSED do worker). */
    async recoverVersion(id, { exhausted, now, message }) {
      await q(`with claim as (
                 update public.document_versions set processing_status = $2, processing_error = $3 where id = $1 and processing_status = 'PROCESSING' returning id),
               failed as (
                 update public.document_extractions set status = 'FAILED', error_message = $3, completed_at = $4::timestamptz
                  where document_version_id = $1 and status = 'PROCESSING' and exists (select 1 from claim) returning id)
               insert into public.document_extractions (document_version_id, extractor, extractor_version, status, error_message, started_at, completed_at)
               select $1, 'self-healing', '1', 'FAILED', $3, $4::timestamptz, $4::timestamptz from claim where not exists (select 1 from failed)`,
        [id, exhausted ? "FAILED" : "AWAITING_PROCESSING", message, now]);
    },
    async listPreparingRuns() { return (await q(`select id, started_at::text from public.project_email_ingestion_sync_runs where status = 'PREPARING' order by started_at`)).map((r) => ({ id: r.id, startedAt: new Date(r.started_at).toISOString() })); },
    async abandonRun(id, { now, message }) { await q(`update public.project_email_ingestion_sync_runs set status = 'FAILED', error_message = $2, completed_at = $3 where id = $1 and status = 'PREPARING'`, [id, message, now]); },
  };
}

export function createSupabaseStore(sb) {
  const must = ({ data, error }) => { if (error) throw error; return data; };
  return {
    async listProcessingVersions() {
      const versions = must(await sb.from("document_versions").select("id").eq("processing_status", "PROCESSING").order("uploaded_at", { ascending: true }));
      const out = [];
      for (const v of versions ?? []) {
        const ex = must(await sb.from("document_extractions").select("started_at,error_message").eq("document_version_id", v.id));
        out.push({ id: v.id, lastActivityAt: (ex ?? []).map((e) => new Date(e.started_at).toISOString()).sort().at(-1) ?? null, recoveries: (ex ?? []).filter((e) => String(e.error_message ?? "").startsWith(RECOVERY_MARK)).length });
      }
      return out;
    },
    async recoverVersion(id, { exhausted, now, message }) {
      // reivindicação primeiro (UPDATE condicional): só o vencedor marca; PostgREST não tem transação multi-instrução.
      const claimed = must(await sb.from("document_versions").update({ processing_status: exhausted ? "FAILED" : "AWAITING_PROCESSING", processing_error: message }).eq("id", id).eq("processing_status", "PROCESSING").select("id"));
      if (!(claimed ?? []).length) return;
      const upd = must(await sb.from("document_extractions").update({ status: "FAILED", error_message: message, completed_at: now }).eq("document_version_id", id).eq("status", "PROCESSING").select("id"));
      if (!(upd ?? []).length) must(await sb.from("document_extractions").insert({ document_version_id: id, extractor: "self-healing", extractor_version: "1", status: "FAILED", error_message: message, started_at: now, completed_at: now }));
    },
    async listPreparingRuns() { return (must(await sb.from("project_email_ingestion_sync_runs").select("id,started_at").eq("status", "PREPARING").order("started_at", { ascending: true })) ?? []).map((r) => ({ id: r.id, startedAt: new Date(r.started_at).toISOString() })); },
    async abandonRun(id, { now, message }) { must(await sb.from("project_email_ingestion_sync_runs").update({ status: "FAILED", error_message: message, completed_at: now }).eq("id", id).eq("status", "PREPARING")); },
  };
}

// ---------------------------------------------------------------- R25 REV.06 / CORE FREEZE: recuperação SOMENTE LEITURA por padrão
/** A execução real (--apply) exige AUTORIZAÇÃO EXPRESSA: variável de ambiente com a frase abaixo (nunca presente em workflow) e execução manual. */
export const APPLY_AUTH_ENV = "ACC_RECOVERY_APPLY_AUTHORIZED";
export const APPLY_AUTH_VALUE = "AUTORIZADO-PELO-PROPRIETARIO";
/** Resolve o modo do CLI. Padrão = SIMULAÇÃO. "--apply" só vale com a frase de autorização E fora de execuções agendadas/automáticas; senão lança APPLY_NAO_AUTORIZADO (nunca "degrada" para gravar). */
export function resolveRecoveryMode({ argv = [], env = {} } = {}) {
  if (!argv.includes("--apply")) return { apply: false, reason: "SIMULACAO_PADRAO" };
  const refuse = (why) => Object.assign(new Error(`APPLY_NAO_AUTORIZADO: ${why}`), { code: "APPLY_NAO_AUTORIZADO" });
  if (env[APPLY_AUTH_ENV] !== APPLY_AUTH_VALUE) throw refuse(`defina ${APPLY_AUTH_ENV}=${APPLY_AUTH_VALUE} somente com autorização específica do proprietário`);
  const ev = env.GITHUB_EVENT_NAME;
  if (ev && ev !== "workflow_dispatch") throw refuse(`execução automática (${ev}) nunca grava`);
  return { apply: true, reason: "AUTORIZADO" };
}
/** Cliente supabase-js que RECUSA qualquer escrita (insert/update/upsert/delete/rpc): garante que a simulação não grava, mesmo com a chave de serviço. */
export function readOnlySupabase(client) {
  const WRITE = new Set(["insert", "update", "upsert", "delete"]);
  const refuse = (op) => { throw Object.assign(new Error(`SIMULACAO_SOMENTE_LEITURA: operação de escrita bloqueada (${op})`), { code: "SIMULACAO_SOMENTE_LEITURA" }); };
  return new Proxy(client, { get(t, p) {
    if (p === "rpc") return () => refuse("rpc");
    if (p === "from") return (table) => new Proxy(t.from(table), { get(b, q) { if (WRITE.has(q)) return () => refuse(`${q} em ${table}`); const v = b[q]; return typeof v === "function" ? v.bind(b) : v; } });
    const v = t[p]; return typeof v === "function" ? v.bind(t) : v;
  } });
}
