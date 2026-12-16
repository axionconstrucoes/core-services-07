// A71 (R25 REV.06) — listagem do acervo da Timeline: paginação, contagem, modo sem palavra-chave,
// isolamento por projeto, autenticação, URL assinada e caixa de participantes preservada.
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { register } from "node:module";
register("./ts-module-resolver.mjs", import.meta.url);
const { paginate, countByKind, isListingMode, ARCHIVE_PAGE_SIZE } = await import("../apps/web/lib/timeline-search/archive-listing");

let passed = 0, failed = 0;
const check = (name, fn) => { try { fn(); passed++; console.log(`OK   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message}`); } };
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

const items = Array.from({ length: 60 }, (_, i) => ({ id: i, kind: i % 3 === 0 ? "EMAIL" : "DOCUMENTO" }));
check("paginação: 60 itens, página 1 tem 25 e 3 páginas", () => { const s = paginate(items, 1); assert.equal(s.items.length, ARCHIVE_PAGE_SIZE); assert.equal(s.totalPages, 3); assert.equal(s.total, 60); });
check("paginação: última página tem o resto (10) e não repete itens", () => { const a = paginate(items, 3); assert.equal(a.items.length, 10); assert.equal(a.items[0].id, 50); });
check("paginação: página fora do intervalo é saneada", () => { assert.equal(paginate(items, 99).page, 3); assert.equal(paginate(items, -4).page, 1); assert.equal(paginate(items, NaN).page, 1); });
check("paginação: lista vazia → 1 página, 0 itens", () => { const s = paginate([], 1); assert.equal(s.totalPages, 1); assert.equal(s.items.length, 0); });
check("união das páginas = lista completa, sem duplicata", () => { const ids = [1, 2, 3].flatMap((p) => paginate(items, p).items.map((i) => i.id)); assert.equal(new Set(ids).size, 60); });
check("contagem por categoria soma o total", () => { const c = countByKind(items); assert.equal(c.EMAIL + c.DOCUMENTO, 60); assert.equal(c.EMAIL, 20); });
check("modo listagem só sem palavra-chave E com listAll", () => { assert.equal(isListingMode("", true), true); assert.equal(isListingMode("  ", true), true); assert.equal(isListingMode("contrato", true), false); assert.equal(isListingMode("", false), false); });

const act = read("apps/web/app/[projectId]/timeline/timeline-search-actions.ts");
check("ação exige usuário autenticado", () => assert.match(act, /auth\.getUser\(\)[\s\S]{0,200}Usuário não autenticado/));
check("toda consulta por projeto filtra project_id (isolamento) ou é derivada de ids do projeto", () => {
  const direct = ["emails", "email_attachments", "documents", "construmanager_documents", "diario_de_obra_reports", "weekly_report_sheets", "contract_events"];
  for (const t of direct) assert.match(act, new RegExp(`from\\("${t}"\\)[\\s\\S]{0,400}?\\.eq\\("project_id", input\\.projectId\\)`), t);
  for (const t of ["document_versions", "event_categories", "event_notes", "document_extractions"]) assert.match(act, new RegExp(`from\\("${t}"\\)[\\s\\S]{0,300}?\\.in\\(`), t);
});
check("modo listagem não lista o texto integral extraído", () => assert.match(act, /listing \? \[\] : latestExtractionByVersion/));
check("e-mails fora do escopo do projeto não entram (IN_SCOPE)", () => assert.match(act, /project_scope_status", "IN_SCOPE"/));
check("documentos excluídos logicamente não entram (deleted_at)", () => assert.match(act, /\.is\("deleted_at", null\)/));

const ver = read("apps/web/app/[projectId]/documentos/versoes/[documentVersionId]/page.tsx");
check("abrir documento usa URL assinada de curta duração (300 s)", () => assert.match(ver, /createSignedUrl\(selectedFile\.storage_path, 300\)/));
check("baixar documento usa URL assinada", () => assert.match(read("apps/web/components/documents/document-download-button.tsx"), /createSignedUrl\(/));
const filt = read("apps/web/components/timeline/timeline-filters.tsx");
check("caixa de participantes preservada na Timeline", () => { assert.match(filt, /planejamento\.timeline\.filtro-participantes/); assert.match(filt, /participants\.map\(/); });
const cli = read("apps/web/components/timeline/timeline-page-client.tsx");
check("botão de listagem do acervo e paginação ligados", () => { assert.match(cli, /timeline-listar-acervo/); assert.match(cli, /listAll,\s*\n\s*\}\);/); assert.match(read("apps/web/components/timeline/timeline-archive-results.tsx"), /acervo-paginacao/); });
check("busca por palavra-chave continua exigindo termo quando listAll=false", () => assert.match(act, /!query && !listing/));

console.log(`\n${passed} OK, ${failed} FALHA`);
process.exit(failed ? 1 : 0);
