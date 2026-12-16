// R12 / A6 — Resume relatórios agregados DMARC (rua) de uma PASTA local: quem enviou e-mail "como" o domínio, volume e alinhamento SPF/DKIM.
// Somente leitura, sem rede, sem dependências. Aceita .xml e .xml.gz (para .zip: Expand-Archive antes). NÃO lê o corpo de e-mails.
// Uso:  node scripts/dmarc-report-summary.mjs <pasta> [--json]
import { readdirSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Limites defensivos (relatórios reais têm KBs): descompressão e quantidade de arquivos.
const MAX_XML_BYTES = 20 * 1024 * 1024, MAX_FILES = 2000;
const tag = (s, t) => (new RegExp(`<${t}>([\\s\\S]*?)</${t}>`).exec(s) ?? [])[1]?.trim() ?? "";
const tags = (s, t) => [...s.matchAll(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`, "g"))].map((m) => m[1]);

/** @param {string} xml @returns {{org:string, domain:string, begin:number, end:number, rows:Array<object>}} */
export function parseDmarcReport(xml) {
  const meta = tag(xml, "report_metadata"), pol = tag(xml, "policy_published");
  const rows = tags(xml, "record").map((r) => {
    const row = tag(r, "row"), pe = tag(row, "policy_evaluated"), id = tag(r, "identifiers"), auth = tag(r, "auth_results");
    return {
      ip: tag(row, "source_ip"), count: Number(tag(row, "count")) || 0, disposition: tag(pe, "disposition"),
      dkimAligned: tag(pe, "dkim") === "pass", spfAligned: tag(pe, "spf") === "pass",
      headerFrom: tag(id, "header_from"), envelopeFrom: tag(id, "envelope_from"),
      dkimDomains: tags(auth, "dkim").map((d) => `${tag(d, "domain")}:${tag(d, "result")}`),
      spfDomains: tags(auth, "spf").map((d) => `${tag(d, "domain")}:${tag(d, "result")}`),
    };
  });
  return { reportId: tag(meta, "report_id"), org: tag(meta, "org_name"), domain: tag(pol, "domain"), begin: Number(tag(tag(meta, "date_range"), "begin")) || 0, end: Number(tag(tag(meta, "date_range"), "end")) || 0, rows };
}

/** Agrega por IP de origem. Classificação é só descritiva: o humano decide quem é legítimo. */
export function dedupeReports(reports) {
  // O mesmo relatório pode chegar duas vezes (reenvio/zip duplicado): chave = org + report_id (sem id => mantém).
  const seen = new Set(); const out = []; let dup = 0;
  for (const r of reports) { const k = r.reportId ? `${r.org}|${r.reportId}` : null; if (k && seen.has(k)) { dup += 1; continue; } if (k) seen.add(k); out.push(r); }
  return { reports: out, duplicates: dup };
}

export function summarize(reports) {
  const by = new Map();
  for (const rep of reports) for (const r of rep.rows) {
    const k = r.ip || "(sem ip)";
    const e = by.get(k) ?? { ip: k, mensagens: 0, spfAlinhado: 0, dkimAlinhado: 0, dmarcPass: 0, reportadoPor: new Set(), headerFrom: new Set(), envelopeFrom: new Set(), dkimDomains: new Set(), dispositions: new Set() };
    e.mensagens += r.count; if (r.spfAligned) e.spfAlinhado += r.count; if (r.dkimAligned) e.dkimAlinhado += r.count; if (r.spfAligned || r.dkimAligned) e.dmarcPass += r.count;
    e.reportadoPor.add(rep.org); e.headerFrom.add(r.headerFrom); if (r.envelopeFrom) e.envelopeFrom.add(r.envelopeFrom); r.dkimDomains.forEach((d) => e.dkimDomains.add(d)); e.dispositions.add(r.disposition);
    by.set(k, e);
  }
  return [...by.values()].map((e) => ({ ...e, reportadoPor: [...e.reportadoPor], headerFrom: [...e.headerFrom], envelopeFrom: [...e.envelopeFrom], dkimDomains: [...e.dkimDomains], dispositions: [...e.dispositions],
    // DMARC passa quando SPF OU DKIM está ALINHADO ao domínio do From (RFC 7489) — por mensagem, não pela soma por IP.
    situacao: e.dmarcPass === e.mensagens ? (e.spfAlinhado === e.mensagens && e.dkimAlinhado === e.mensagens ? "DMARC-PASS (SPF e DKIM alinhados)" : "DMARC-PASS (só um mecanismo alinhado: frágil se faltar o outro, p.ex. SPF quebra em encaminhamento)") : e.dmarcPass === 0 ? "DMARC-FALHA (nenhum mecanismo alinhado: remetente legítimo sem SPF/DKIM do domínio, ou falsificação — investigar)" : "DMARC-PARCIAL (parte das mensagens falha)" }))
  .sort((a, b) => b.mensagens - a.mensagens);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir) { console.error("uso: node scripts/dmarc-report-summary.mjs <pasta com .xml/.xml.gz> [--json]"); process.exit(2); }
  const reports = [];
  const files = readdirSync(dir); if (files.length > MAX_FILES) { console.error(`pasta com ${files.length} arquivos (> ${MAX_FILES}): reduza o período`); process.exit(2); }
  for (const f of files) {
    try {
      if (/\.xml\.gz$/i.test(f)) reports.push(parseDmarcReport(gunzipSync(readFileSync(path.join(dir, f)), { maxOutputLength: MAX_XML_BYTES }).toString("utf8")));
      else if (/\.xml$/i.test(f)) reports.push(parseDmarcReport(readFileSync(path.join(dir, f), "utf8")));
    } catch (e) { console.error(`ignorado ${f}: ${e.message}`); }
  }
  const { reports: uniq, duplicates } = dedupeReports(reports); if (duplicates) console.error(`${duplicates} relatório(s) duplicado(s) ignorado(s)`);
  const sum = summarize(uniq);
  if (process.argv.includes("--json")) console.log(JSON.stringify({ relatorios: uniq.length, origens: sum }, null, 2));
  else {
    console.log(`Relatórios: ${uniq.length} | origens distintas: ${sum.length} | mensagens: ${sum.reduce((s, x) => s + x.mensagens, 0)}`);
    for (const x of sum) console.log(`${String(x.mensagens).padStart(6)} msg | ${x.ip.padEnd(40)} | ${x.situacao.split(" ")[0].padEnd(13)} | SPF ${x.spfAlinhado}/${x.mensagens} DKIM ${x.dkimAlinhado}/${x.mensagens} | por ${x.reportadoPor.join(",")} | DKIM: ${x.dkimDomains.join(",") || "-"}`);
    console.log("\nAtenção: relatórios agregados NÃO são um inventário completo (só receptores que reportam; amostra de dias). Complete com a lista de serviços conhecida pela TI.\nPróximo passo (humano): para CADA ip, identificar o serviço (DNS reverso / dono do ip) e marcar LEGÍTIMO ou DESCONHECIDO. Só os legítimos entram no SPF.");
  }
}
