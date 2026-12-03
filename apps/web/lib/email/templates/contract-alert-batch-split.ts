// REV.07.4 — divisão de e-mails de lote por tamanho. Puro (sem I/O). Limites (PROPOSTA, a ratificar): 8 ocorrências E 80 KB de HTML
// FINAL renderizado (cabeçalho, logotipo, rodapé, botões e conteúdo), o que ocorrer primeiro. O tamanho é MEDIDO no HTML renderizado,
// nunca estimado pela quantidade. Nenhuma ocorrência é perdida; a mais crítica vem primeiro (nunca espera a formação de lote);
// uma ocorrência isolada acima do limite é apresentada em versão resumida com link seguro para os detalhes.

import {
  buildContractAlertBatchEmail,
  type ContractAlertBatchEmail,
  type ContractAlertBatchEmailInput,
  type ContractAlertBatchEmailItem,
} from "./contract-alert-batch-template";

export const BATCH_MAX_ITEMS = 8;
export const BATCH_MAX_HTML_BYTES = 80 * 1024;

export interface BatchPart {
  partIndex: number;
  partCount: number;
  items: ContractAlertBatchEmailItem[];
  summarizedEventIds: string[];
  email: ContractAlertBatchEmail;
  htmlBytes: number;
}

const SEVERITY_ORDER: Record<string, number> = { CRITICA: 0, ALTA: 1, MEDIA: 2, BAIXA: 3 };
const bytes = (s: string) => Buffer.byteLength(s, "utf8");

/** Versão resumida: sem texto de cláusula/evidências longas; o link do evento (seguro) leva aos detalhes. */
export function summarizeBatchItem(item: ContractAlertBatchEmailItem): ContractAlertBatchEmailItem {
  const desc = item.riskDescription.length > 280 ? `${item.riskDescription.slice(0, 277)}…` : item.riskDescription;
  return { ...item, riskDescription: `${desc} (resumo — veja os detalhes no ACC)`, clauseText: null, evidence: [] };
}

function render(input: ContractAlertBatchEmailInput, items: ContractAlertBatchEmailItem[]): ContractAlertBatchEmail {
  return buildContractAlertBatchEmail({ ...input, items });
}

function labelPart(email: ContractAlertBatchEmail, i: number, n: number): ContractAlertBatchEmail {
  if (n <= 1) return email;
  const tag = `PARTE ${i} DE ${n}`;
  const banner = `<p style="margin:0 0 12px;padding:8px 12px;background:#fff3cd;color:#664d03;font:bold 13px Arial,sans-serif">${tag} — os alertas desta mensagem são independentes; todos os botões estão disponíveis em cada parte.</p>`;
  const html = /<body[^>]*>/i.test(email.html) ? email.html.replace(/(<body[^>]*>)/i, `$1${banner}`) : banner + email.html;
  return { subject: `${email.subject} — ${tag}`, html, text: `${tag}\n\n${email.text}` };
}

export function splitContractAlertBatchEmail(
  input: ContractAlertBatchEmailInput,
  limits: { maxItems?: number; maxHtmlBytes?: number } = {}
): BatchPart[] {
  const maxItems = limits.maxItems ?? BATCH_MAX_ITEMS;
  const maxBytes = limits.maxHtmlBytes ?? BATCH_MAX_HTML_BYTES;
  // Mais crítico primeiro (estável): um alerta crítico nunca fica para uma parte posterior por causa do agrupamento.
  const ordered = input.items.map((it, idx) => ({ it, idx })).sort((a, b) => (SEVERITY_ORDER[a.it.severity] - SEVERITY_ORDER[b.it.severity]) || a.idx - b.idx).map((x) => x.it);

  const groups: { items: ContractAlertBatchEmailItem[]; summarized: string[] }[] = [];
  let current: { items: ContractAlertBatchEmailItem[]; summarized: string[] } = { items: [], summarized: [] };
  for (const original of ordered) {
    let candidate = original;
    let wasSummarized = false;
    const fits = (items: ContractAlertBatchEmailItem[]) => bytes(render(input, items).html) <= maxBytes;
    if (current.items.length < maxItems && fits([...current.items, candidate])) { current.items.push(candidate); continue; }
    if (current.items.length > 0) { groups.push(current); current = { items: [], summarized: [] }; }
    if (!fits([candidate])) { candidate = summarizeBatchItem(original); wasSummarized = true; }
    current.items.push(candidate);
    if (wasSummarized) current.summarized.push(original.eventId);
  }
  if (current.items.length > 0) groups.push(current);

  const n = groups.length;
  return groups.map((g, i) => {
    const email = labelPart(render(input, g.items), i + 1, n);
    return { partIndex: i + 1, partCount: n, items: g.items, summarizedEventIds: g.summarized, email, htmlBytes: bytes(email.html) };
  });
}
