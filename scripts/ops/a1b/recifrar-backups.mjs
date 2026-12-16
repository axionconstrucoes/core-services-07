// A1b / P0 — recifragem LOCAL dos backups (troca da frase-senha). PREPARADO; so executa com --executar e autorizacao do proprietario.
// Nunca altera/remove a origem. Escreve em DESTINO novo (ou vazio), .INCOMPLETO -> renomeia so apos verificar SHA256 do conteudo decifrado.
// Frases: ambas via DPAPI (getSecret). A nova (--nova, ex.: chave-cripto-nova) deve ser criada ANTES pelo proprietario; este script nao a cria nem a mostra.
// Nao acessa producao. Nao substitui chave-cripto.dpapi. Uso: node recifrar-backups.mjs --origem D --destino D2 [--antiga chave-cripto] [--nova chave-cripto-nova] [--executar]
import { readdirSync, statSync, mkdirSync, existsSync, createReadStream, createWriteStream, renameSync, writeFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto"; import path from "node:path"; import { fileURLToPath } from "node:url";
import { getSecret, gpgDecrypt, gpgEncrypt } from "./lib.mjs";
const sha = (f) => new Promise((res, rej) => { const h = createHash("sha256"); createReadStream(f).on("data", (b) => h.update(b)).on("end", () => res(h.digest("hex"))).on("error", rej); });
function lista(d, base = d, out = []) { for (const e of readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) lista(p, base, out); else out.push(path.relative(base, p)); } return out; }
/** Decifra src com a frase antiga e cifra com a nova em dst. Retorna hashes do claro (leitura 1 e releitura da copia nova). */
export async function recifrarArquivo(antiga, nova, src, dst) {
  const tmp = dst + ".INCOMPLETO"; mkdirSync(path.dirname(dst), { recursive: true });
  const fim = (p) => new Promise((r) => p.on("close", (c) => r(c)));
  const dec = gpgDecrypt(antiga), enc = gpgEncrypt(nova); const h1 = createHash("sha256"); let n1 = 0;
  const w = createWriteStream(tmp), wFim = new Promise((r) => w.on("close", r)); const dcP = fim(dec), ecP = fim(enc);
  enc.stdout.pipe(w); enc.stdin.on("error", () => {}); dec.stdin.on("error", () => {});
  dec.stdout.on("data", (b) => { h1.update(b); n1 += b.length; enc.stdin.write(b); }); dec.stdout.on("end", () => enc.stdin.end());
  createReadStream(src).pipe(dec.stdin);
  const [dc, ec] = await Promise.all([dcP, ecP]); await wFim;
  if (dc !== 0 || ec !== 0) { rmSync(tmp, { force: true }); throw new Error("gpg falhou (frase antiga errada ou arquivo invalido)"); }
  const dv = gpgDecrypt(nova), h2 = createHash("sha256"); let n2 = 0; const vP = fim(dv); dv.stdin.on("error", () => {});
  dv.stdout.on("data", (b) => { h2.update(b); n2 += b.length; }); createReadStream(tmp).pipe(dv.stdin);
  const vc = await vP; const c1 = h1.digest("hex"), c2 = h2.digest("hex");
  if (vc !== 0 || c1 !== c2 || n1 !== n2) { rmSync(tmp, { force: true }); throw new Error("verificacao do arquivo novo falhou (hash do claro divergente)"); }
  renameSync(tmp, dst); return { sha256_claro: c1, bytes_claro: n1, sha256_cifrado_novo: await sha(dst) };
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
  const o = arg("--origem"), d = arg("--destino"), exec = process.argv.includes("--executar");
  if (!o || !d || !existsSync(o)) { console.error("ERRO: --origem existente e --destino obrigatorios."); process.exit(2); }
  if (path.resolve(o) === path.resolve(d) || path.resolve(d).startsWith(path.resolve(o) + path.sep)) { console.error("ERRO: destino nao pode ser a origem nem estar dentro dela."); process.exit(2); }
  if (existsSync(d) && readdirSync(d).length) { console.error("ERRO: destino precisa estar vazio/inexistente (nao sobrescreve)."); process.exit(2); }
  const arqs = lista(o); const gpgs = arqs.filter((a) => a.endsWith(".gpg")); const outros = arqs.filter((a) => !a.endsWith(".gpg") && !a.endsWith(".INCOMPLETO"));
  console.log(JSON.stringify({ modo: exec ? "EXECUTAR" : "SIMULACAO", arquivos_gpg: gpgs.length, bytes_gpg: gpgs.reduce((s, a) => s + statSync(path.join(o, a)).size, 0), copiados_sem_cifra_nova: outros.length }));
  if (!exec) process.exit(0);
  const antiga = getSecret(arg("--antiga", "chave-cripto")), nova = getSecret(arg("--nova", "chave-cripto-nova"));
  if (antiga === nova) { console.error("ERRO: a frase nova e igual a antiga."); process.exit(2); }
  const man = []; let falhas = 0;
  for (const a of gpgs) { try { man.push({ arquivo: a, ...(await recifrarArquivo(antiga, nova, path.join(o, a), path.join(d, a))) }); } catch (e) { falhas++; man.push({ arquivo: a, erro: e.message }); } }
  for (const a of outros) { mkdirSync(path.dirname(path.join(d, a)), { recursive: true }); await new Promise((r, j) => createReadStream(path.join(o, a)).pipe(createWriteStream(path.join(d, a))).on("close", r).on("error", j)); }
  writeFileSync(path.join(d, "RECIFRAGEM_MANIFESTO.json"), JSON.stringify({ gerado_em: new Date().toISOString(), falhas, itens: man }, null, 1));
  console.log(JSON.stringify({ concluido: true, falhas })); process.exit(falhas ? 1 : 0);
}
