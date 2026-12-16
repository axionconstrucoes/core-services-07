// R21 REV.01 (AUD-R21-06/07/08/09) — testes do núcleo A22. Uso: node scripts/test-a22-selection.mjs  (executar no Node 24 para a evidência da REV.01)
import assert from "node:assert/strict";
import { parseA22Args as P, selectAttachments as S, selectionHash, renderSimulation, validateDestination, categorize, A22_MAX_AUTHORIZED, A22_DEFAULT_PROJECT, A22UsageError, revalidateAfterLock } from "./lib/a22-selection.mjs";
let ok = 0, fail = 0;
const check = (n, fn) => { try { fn(); console.log("OK  ", n); ok++; } catch (e) { console.log("FAIL", n, "::", e.message); fail++; } };
const refuses = (args, re) => assert.throws(() => P(args), (e) => e instanceof A22UsageError && re.test(e.message), `esperava recusa de ${JSON.stringify(args)}`);
const row = (id, name, st = "PENDING") => ({ id, original_file_name: name, drive_sync_status: st });

check("simulação sem parâmetros continua válida; --apply legado ilimitado é PROIBIDO (piloto)", () => {
  assert.deepEqual({ ...P([]), controlled: undefined }, { apply: false, only: null, max: null, confirm: null, projectId: A22_DEFAULT_PROJECT, controlled: undefined });
  refuses(["--apply"], /legado ilimitado PROIBIDO/); refuses(["11111111-1111-4111-8111-111111111111", "--apply"], /legado ilimitado PROIBIDO/);
  assert.equal(P(["11111111-1111-4111-8111-111111111111"]).projectId, "11111111-1111-4111-8111-111111111111");
});
check("--max: vazio/zero/negativo/fração/texto/espaço/hex/expoente abortam", () => {
  for (const v of ["", "0", "-1", "1.5", "abc", " 5", "0x10", "1e2", "+3", "5 "]) refuses([`--max=${v}`, "--apply"], /--max|exige um valor|deve ser/);
  refuses(["--max"], /exige um valor/);
});
check("--max acima do limite autorizado aborta; no limite passa", () => {
  refuses([`--max=${A22_MAX_AUTHORIZED + 1}`], /excede o limite autorizado/);
  assert.equal(P([`--max=${A22_MAX_AUTHORIZED}`]).max, A22_MAX_AUTHORIZED); assert.equal(P(["--max=1"]).max, 1);
});
check("--only: qualquer categoria inválida aborta mesmo com válida; vazia/chave em branco/duplicata de flag", () => {
  refuses(["--only=cronograma,erro"], /--only inválido \(erro\)/); refuses(["--only=erro,cronograma"], /erro/); refuses(["--only="], /exige um valor/);
  refuses(["--only=cronograma,"], /vazio/); refuses(["--only=,"], /vazio/); refuses(["--only=Cronograma"], /inválido/); refuses(["--only=cronograma;semanal"], /inválido/);
  assert.deepEqual(P(["--only=cronograma,semanal"]).only, ["cronograma", "semanal"]); assert.deepEqual(P(["--only=cronograma,cronograma"]).only, ["cronograma"]);
});
check("parâmetros desconhecidos/duplicados/conflitantes abortam", () => {
  refuses(["--maxx=3"], /desconhecido/); refuses(["--force"], /desconhecido/); refuses(["--max=3", "--max=4"], /repetido/); refuses(["--only=seguro", "--only=semanal"], /repetido/);
  refuses(["--apply", "--apply"], /repetido/); refuses(["--apply=1"], /não aceita valor/); refuses(["a", "b"], /Mais de um projeto|Projeto inválido/);
  refuses(["não-uuid"], /Projeto inválido/); refuses(["--confirm=abcdef123456"], /só faz sentido com --apply/);
});
check("--apply no modo controlado exige --confirm da MESMA seleção; sem modo controlado, --confirm é recusado", () => {
  refuses(["--only=cronograma", "--apply"], /exige --confirm/); refuses(["--max=2", "--apply"], /exige --confirm/);
  refuses(["--apply", "--confirm=abcdef123456"], /só vale no modo controlado/); refuses(["--only=cronograma", "--apply", "--confirm=XYZ"], /12 hexadecimais/);
  const a = P(["--only=cronograma", "--max=2", "--apply", "--confirm=abcdef123456"]); assert.ok(a.apply && a.controlled && a.confirm === "abcdef123456");
});
const rows = [row("c", "Cronograma_W10.mpp"), row("a", "Relatório Semanal W05.xlsx"), row("b", "foto.jpg"), row("e", "apolice_seguro.pdf"), row("d", "Contrato_Aditivo.pdf"), row("f", "x.mpp", "SYNCED"), row("g", "y.mpp", "FAILED")];
check("seleção determinística: ordem por id, independente da ordem de entrada; só PENDING/FAILED", () => {
  const s1 = S(rows), s2 = S([...rows].reverse());
  assert.deepEqual(s1.selecionados.map((x) => x.id), ["a", "b", "c", "d", "e", "g"]); assert.deepEqual(s2.selecionados.map((x) => x.id), s1.selecionados.map((x) => x.id));
  assert.ok(!s1.selecionados.some((x) => x.id === "f"), "SYNCED nunca é selecionado");
});
check("--only filtra por categoria; --max corta APÓS filtro e ordem; categorias", () => {
  assert.deepEqual(S(rows, { only: ["cronograma"] }).selecionados.map((x) => x.id), ["c", "g"]);
  assert.deepEqual(S(rows, { only: ["cronograma", "semanal"], max: 2 }).selecionados.map((x) => x.id), ["a", "c"]);
  assert.equal(categorize("foto.jpg"), "outro"); assert.equal(categorize("Apólice 2026.pdf"), "seguro");
});
check("limite de tentativas: 3 tentativas bloqueiam o item; não presume deduplicação por conteúdo (nomes iguais, ids distintos = 2 itens)", () => {
  const s = S(rows, { attempts: { c: 3, a: 2 } }); assert.ok(!s.selecionados.some((x) => x.id === "c")); assert.deepEqual(s.bloqueadosPorTentativas.map((x) => x.id), ["c"]); assert.ok(s.selecionados.some((x) => x.id === "a"));
  assert.equal(S([row("1", "igual.pdf"), row("2", "igual.pdf")]).selecionados.length, 2);
});
check("hash da seleção: muda com a seleção/ordem/projeto; simulação não expõe nome do arquivo", () => {
  const sel = S(rows, { only: ["cronograma"] }), h = selectionHash(A22_DEFAULT_PROJECT, sel.selecionados);
  assert.match(h, /^[0-9a-f]{12}$/); assert.notEqual(h, selectionHash(A22_DEFAULT_PROJECT, S(rows).selecionados)); assert.notEqual(h, selectionHash("22222222-2222-4222-8222-222222222222", sel.selecionados));
  const txt = renderSimulation(A22_DEFAULT_PROJECT, S(rows)); assert.ok(txt.includes(`HASH_DA_SELECAO=${selectionHash(A22_DEFAULT_PROJECT, S(rows).selecionados)}`));
  for (const n of ["Cronograma_W10", "Relatório", "apolice", "Contrato_Aditivo", "foto"]) assert.ok(!txt.includes(n), `vazou nome: ${n}`);
  assert.match(txt, /Ordem: id crescente/);
});
check("destino: só o projeto Supabase de produção esperado", () => {
  assert.equal(validateDestination("https://plbcvwostmdmdmrziwmd.supabase.co"), "plbcvwostmdmdmrziwmd.supabase.co");
  for (const u of ["https://outro.supabase.co", "http://127.0.0.1:54321", "https://plbcvwostmdmdmrziwmd.supabase.co.evil.com", "lixo"]) assert.throws(() => validateDestination(u), A22UsageError);
});
check("revalidação após a trava: seleção igual passa; fila alterada (linha nova/status mudou) aborta", () => {
  const rows = [row("a1", "Cronograma W10.xlsx"), row("a2", "Relatório semanal W11.xlsx")];
  const base = { projectId: A22_DEFAULT_PROJECT, rows, attempts: {}, only: ["cronograma", "semanal"], max: 5 };
  const h = selectionHash(A22_DEFAULT_PROJECT, S(rows, { only: base.only, max: base.max, attempts: {}, maxAttempts: 3 }).selecionados);
  assert.equal(revalidateAfterLock({ ...base, confirm: h }).ok, true);
  assert.equal(revalidateAfterLock({ ...base, rows: [...rows, row("a0", "Cronograma W09.xlsx")], confirm: h }).ok, false);
  assert.equal(revalidateAfterLock({ ...base, rows: [row("a1", "Cronograma W10.xlsx", "SYNCED"), rows[1]], confirm: h }).ok, false);
});
console.log(`\nA22 seleção: ${ok} OK, ${fail} falha(s).`); process.exit(fail ? 1 : 0);
