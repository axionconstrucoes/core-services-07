// R10 — Classifica o TIPO de uma credencial a partir do formato, SEM nunca devolver, imprimir ou gravar o valor.
// Devolve só: classe, rótulo do provedor, procedimento de revogação (id em docs/homologacao/r10/ACC_R10_BLOQUEIOS.md §B) e um
// fingerprint curto (sha256 truncado a 8 hex — não reversível) para conferir "é a mesma" sem expor. Determinístico, sem rede, sem IA.
import { createHash } from "node:crypto";

const RULES = [
  { cls: "GITHUB_TOKEN", rx: /^(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}$|^github_pat_[A-Za-z0-9_]{40,}$/, provider: "GitHub", revoke: "REV-GH" },
  { cls: "GOOGLE_OAUTH_REFRESH_TOKEN", rx: /^1\/\/[A-Za-z0-9_\-]{30,}$/, provider: "Google (OAuth refresh token)", revoke: "REV-GOOGLE-OAUTH" },
  { cls: "GOOGLE_OAUTH_ACCESS_TOKEN", rx: /^ya29\.[A-Za-z0-9_\-.]{30,}$/, provider: "Google (OAuth access token, expira em ~1 h)", revoke: "REV-GOOGLE-OAUTH" },
  { cls: "GOOGLE_OAUTH_CLIENT_SECRET", rx: /^GOCSPX-[A-Za-z0-9_\-]{20,}$/, provider: "Google (client secret OAuth)", revoke: "REV-GOOGLE-CLIENT" },
  { cls: "GOOGLE_API_KEY", rx: /^AIza[0-9A-Za-z_\-]{35}$/, provider: "Google (chave de API)", revoke: "REV-GOOGLE-APIKEY" },
  { cls: "SUPABASE_SECRET_KEY", rx: /^sb_secret_[A-Za-z0-9_\-]{20,}$/, provider: "Supabase (secret key)", revoke: "REV-SUPABASE" },
  { cls: "SUPABASE_PUBLISHABLE_KEY", rx: /^sb_publishable_[A-Za-z0-9_\-]{20,}$/, provider: "Supabase (publishable key — pública por desenho)", revoke: "REV-SUPABASE" },
  { cls: "ANTHROPIC_API_KEY", rx: /^sk-ant-[A-Za-z0-9_\-]{30,}$/, provider: "Anthropic", revoke: "REV-LLM" },
  { cls: "OPENAI_API_KEY", rx: /^sk-(proj-)?[A-Za-z0-9_\-]{32,}$/, provider: "OpenAI", revoke: "REV-LLM" },
  { cls: "VERCEL_TOKEN", rx: /^(vcp|vca|vci)_[A-Za-z0-9]{20,}$/, provider: "Vercel", revoke: "REV-VERCEL" },
  { cls: "PRIVATE_KEY_PEM", rx: /^-----BEGIN [A-Z ]*PRIVATE KEY-----/, provider: "Chave privada (conta de serviço/SSH)", revoke: "REV-PRIVATE-KEY" },
];

/** JWT: só decodifica o PAYLOAD para reconhecer papel/projeto Supabase; nada do conteúdo é devolvido além de role/iss/ref booleanos. */
function classifyJwt(value) {
  const parts = value.split(".");
  if (parts.length !== 3 || !/^eyJ/.test(parts[0])) return null;
  let payload = null;
  try { payload = JSON.parse(Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")); } catch { /* opaco */ }
  const role = typeof payload?.role === "string" ? payload.role : null;
  const iss = typeof payload?.iss === "string" ? payload.iss : "";
  if (role === "service_role") return { cls: "SUPABASE_SERVICE_ROLE_JWT", provider: "Supabase (service_role — ACESSO TOTAL, ignora RLS)", revoke: "REV-SUPABASE", critical: true };
  if (role === "anon" || role === "authenticated") return { cls: "SUPABASE_ANON_JWT", provider: "Supabase (anon/authenticated — público por desenho)", revoke: "REV-SUPABASE" };
  if (/supabase/i.test(iss)) return { cls: "SUPABASE_JWT_OTHER", provider: "Supabase (JWT)", revoke: "REV-SUPABASE" };
  return { cls: "JWT_UNKNOWN", provider: "JWT de origem não reconhecida", revoke: "REV-UNKNOWN" };
}

export function fingerprint(value) {
  return createHash("sha256").update(String(value)).digest("hex").slice(0, 8);
}

/** @returns {{cls:string, provider:string, revoke:string, critical:boolean, fingerprint:string, length:number}} — nunca o valor. */
export function classifyCredential(raw) {
  const value = String(raw ?? "").trim();
  if (!value) return { cls: "EMPTY", provider: "-", revoke: "-", critical: false, fingerprint: "-", length: 0 };
  const jwt = classifyJwt(value);
  const hit = jwt ?? RULES.find((r) => r.rx.test(value)) ?? { cls: "UNKNOWN", provider: "formato não reconhecido (pode ser segredo próprio: CRON_SECRET, senha SMTP, token de API de terceiro)", revoke: "REV-UNKNOWN" };
  return { cls: hit.cls, provider: hit.provider, revoke: hit.revoke, critical: Boolean(hit.critical) || ["GITHUB_TOKEN", "GOOGLE_OAUTH_REFRESH_TOKEN", "GOOGLE_OAUTH_CLIENT_SECRET", "SUPABASE_SECRET_KEY", "PRIVATE_KEY_PEM", "VERCEL_TOKEN", "ANTHROPIC_API_KEY", "OPENAI_API_KEY"].includes(hit.cls), fingerprint: fingerprint(value), length: value.length };
}
