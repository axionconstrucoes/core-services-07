// R21 REV.01 (AUD-R21-06/07/08) — núcleo PURO e testável da A22 (retry de anexos -> Drive). Sem rede, sem banco.
// Princípios: fail-closed; seleção determinística; simulação confere o que o --apply fará; NENHUMA deduplicação por conteúdo é presumida
// (dois anexos com o mesmo nome/conteúdo e ids diferentes são DOIS itens; a idempotência vem do status SYNCED por id).
import { createHash } from "node:crypto";

export const A22_MAX_AUTHORIZED = 50; // limite do lote autorizado (R20/R21). Aumentar exige nova autorização do proprietário.
export const A22_MAX_ATTEMPTS = 3;
export const A22_DEFAULT_PROJECT = "00000000-0000-4000-8000-000000000001";
export const A22_EXPECTED_SUPABASE_REF = "plbcvwostmdmdmrziwmd";
export const A22_CATEGORIES = Object.freeze({
  cronograma: /cronograma|\.mpp$|master ?plan|linha ?base|schedule/i,
  semanal: /relat[oó]rio ?semanal|\bw\d{2}\b|weekly|curva ?s|histograma|\.(xlsx|xlsm|xls)$/i,
  contratual: /contrat|aditiv|proposta|\bAXN\b/i,
  seguro: /ap[oó]lice|seguro|endosso|garantia/i,
});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KNOWN_FLAGS = new Set(["--apply", "--only", "--max", "--confirm"]);

export class A22UsageError extends Error { constructor(m) { super(m); this.name = "A22UsageError"; } }

/** Parsing ESTRITO. Rejeita: flag desconhecida/duplicada, --max/--only/--confirm sem valor, --max fora de [1, maxAuthorized], categoria inválida (mesmo com válidas), projeto não-UUID, mais de um posicional. */
export function parseA22Args(argv, { maxAuthorized = A22_MAX_AUTHORIZED } = {}) {
  const seen = new Set(); const positional = []; const out = { apply: false, only: null, max: null, confirm: null, projectId: A22_DEFAULT_PROJECT };
  for (const raw of argv) {
    if (!raw.startsWith("--")) { positional.push(raw); continue; }
    const eq = raw.indexOf("="); const name = eq === -1 ? raw : raw.slice(0, eq); const value = eq === -1 ? undefined : raw.slice(eq + 1);
    if (!KNOWN_FLAGS.has(name)) throw new A22UsageError(`Parâmetro desconhecido: ${name}. Aceitos: --apply, --only=, --max=, --confirm=. Nada foi processado.`);
    if (seen.has(name)) throw new A22UsageError(`Parâmetro repetido: ${name}. Nada foi processado.`);
    seen.add(name);
    if (name === "--apply") { if (value !== undefined) throw new A22UsageError("--apply não aceita valor."); out.apply = true; continue; }
    if (value === undefined || value.trim() === "") throw new A22UsageError(`${name} exige um valor (${name}=...). Nada foi processado.`);
    if (name === "--max") {
      if (!/^[0-9]+$/.test(value)) throw new A22UsageError(`--max inválido ("${value}"): use um inteiro positivo (sem sinal, fração ou texto).`);
      const n = Number(value);
      if (!Number.isSafeInteger(n) || n < 1) throw new A22UsageError("--max deve ser >= 1.");
      if (n > maxAuthorized) throw new A22UsageError(`--max=${n} excede o limite autorizado (${maxAuthorized}). Nada foi processado.`);
      out.max = n;
    } else if (name === "--only") {
      const keys = value.split(",").map((k) => k.trim());
      const bad = keys.filter((k) => !Object.hasOwn(A22_CATEGORIES, k));
      if (bad.length > 0) throw new A22UsageError(`--only inválido (${bad.map((b) => b || "vazio").join(", ")}): use ${Object.keys(A22_CATEGORIES).join(", ")}. Nada foi processado.`);
      out.only = [...new Set(keys)];
    } else if (name === "--confirm") {
      if (!/^[0-9a-f]{12}$/.test(value)) throw new A22UsageError("--confirm deve ter 12 hexadecimais (hash impresso pela simulação).");
      out.confirm = value;
    }
  }
  if (positional.length > 1) throw new A22UsageError("Mais de um projeto informado. Nada foi processado.");
  if (positional.length === 1) { if (!UUID.test(positional[0])) throw new A22UsageError("Projeto inválido: informe um UUID."); out.projectId = positional[0].toLowerCase(); }
  out.controlled = out.only !== null || out.max !== null;
  if (out.confirm && !out.apply) throw new A22UsageError("--confirm só faz sentido com --apply.");
  if (out.apply && out.controlled && !out.confirm) throw new A22UsageError("Modo controlado (--only/--max) com --apply exige --confirm=<hash> impresso pela simulação da MESMA seleção. Execute antes sem --apply.");
  if (out.apply && !out.controlled && out.confirm) throw new A22UsageError("--confirm só vale no modo controlado (--only/--max).");
  if (out.apply && !out.controlled) throw new A22UsageError("Modo legado ilimitado PROIBIDO no piloto: --apply exige --only= e/ou --max= (e --confirm= da simulação). Nada foi processado.");
  return out;
}

export function categorize(name) { for (const [k, re] of Object.entries(A22_CATEGORIES)) if (re.test(name ?? "")) return k; return "outro"; }
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Seleção determinística: ordena por id (estável), filtra por categoria, remove itens que esgotaram tentativas, aplica --max. Cada item = {id, category, status}. */
export function selectAttachments(rows, { only = null, max = null, attempts = {}, maxAttempts = A22_MAX_ATTEMPTS } = {}) {
  const sorted = [...rows].sort((a, b) => cmp(a.id, b.id)).map((r) => ({ id: r.id, category: categorize(r.original_file_name), status: r.drive_sync_status, row: r }));
  const elegiveis = sorted.filter((r) => (r.status === "PENDING" || r.status === "FAILED") && (only === null || only.includes(r.category)));
  const bloqueadosPorTentativas = elegiveis.filter((r) => (attempts[r.id] ?? 0) >= maxAttempts);
  const tentaveis = elegiveis.filter((r) => (attempts[r.id] ?? 0) < maxAttempts);
  const selecionados = max === null ? tentaveis : tentaveis.slice(0, max);
  return { selecionados, bloqueadosPorTentativas, totalElegiveis: elegiveis.length };
}

/** Hash curto da seleção ORDENADA (ids) + projeto: o --apply só prossegue se coincidir com o da simulação. */
export function selectionHash(projectId, selecionados) { return createHash("sha256").update(`${projectId}\n${selecionados.map((s) => s.id).join("\n")}`).digest("hex").slice(0, 12); }

/** Simulação SEM conteúdo sensível: id, categoria, status, extensão (sem nome do arquivo, sem caminho, sem e-mail). */
export function renderSimulation(projectId, sel) {
  const lines = [`Seleção efetiva: ${sel.selecionados.length} de ${sel.totalElegiveis} elegíveis (bloqueados por tentativas: ${sel.bloqueadosPorTentativas.length}). Ordem: id crescente.`];
  const porCat = {}; for (const s of sel.selecionados) porCat[s.category] = (porCat[s.category] ?? 0) + 1;
  lines.push(`Por categoria: ${JSON.stringify(porCat)}`);
  sel.selecionados.forEach((s, i) => { const ext = /\.([a-z0-9]{1,5})$/i.exec(s.row.original_file_name ?? "")?.[1]?.toLowerCase() ?? "-"; lines.push(`${String(i + 1).padStart(3)}. ${s.id}  ${s.category.padEnd(10)} ${s.status.padEnd(7)} .${ext}`); });
  lines.push(`HASH_DA_SELECAO=${selectionHash(projectId, sel.selecionados)}`);
  return lines.join("\n");
}

/** Destino: URL do Supabase de produção esperada (ref), sem expor chaves. */
export function validateDestination(url, expectedRef = A22_EXPECTED_SUPABASE_REF) {
  let host; try { host = new URL(url).hostname; } catch { throw new A22UsageError("NEXT_PUBLIC_SUPABASE_URL inválida."); }
  if (host !== `${expectedRef}.supabase.co`) throw new A22UsageError(`Destino não reconhecido (${host}). Esperado ${expectedRef}.supabase.co. Nada foi processado.`);
  return host;
}

/** Revalidação APÓS a aquisição da trava: refaz a seleção com os dados relidos e confere o hash confirmado. Qualquer divergência (linhas novas, status alterado por outro processo) aborta. */
export function revalidateAfterLock({ projectId, rows, attempts, only, max, confirm }) {
  const sel = selectAttachments(rows, { only, max, attempts, maxAttempts: A22_MAX_ATTEMPTS });
  const hash = selectionHash(projectId, sel.selecionados);
  return { ok: hash === confirm, hash, sel };
}
