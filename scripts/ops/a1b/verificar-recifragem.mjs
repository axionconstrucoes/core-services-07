// A1b / P0 — valida a arvore recifrada contra evidencias INDEPENDENTES ja aprovadas (inventario do Storage e manifesto do dump). Local; sem producao.
// Decifra apenas em memoria (hash em fluxo); nunca grava claro. Nunca imprime frases. Uso:
//   node verificar-recifragem.mjs --origem D --nova D2 [--copia D3]    (--copia: confere que a 2a copia fisica e byte a byte igual a nova)
import { readFileSync, existsSync, readdirSync, statSync, createReadStream } from "node:fs"; import path from "node:path"; import { createHash } from "node:crypto";
import { getSecret, gpgDecrypt } from "./lib.mjs";
const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const O = arg("--origem"), N = arg("--nova"), C = arg("--copia"); if (!O || !N) { console.error("uso: --origem --nova [--copia]"); process.exit(2); }
const antiga = getSecret("chave-cripto"), nova = getSecret("chave-cripto-nova");
const fim = (p) => new Promise((r) => p.on("close", (c) => r(c)));
async function claro(f, frase) { const d = gpgDecrypt(frase), h = createHash("sha256"); let n = 0, buf = []; const c = fim(d); d.stdin.on("error", () => {}); d.stdout.on("data", (b) => { h.update(b); n += b.length; }); d.stdout.on("error", () => {}); createReadStream(f).pipe(d.stdin); const rc = await c; return { rc, sha: h.digest("hex"), n }; }
async function claroBuf(f, frase) { const d = gpgDecrypt(frase), ch = []; const c = fim(d); d.stdin.on("error", () => {}); d.stdout.on("data", (b) => ch.push(b)); createReadStream(f).pipe(d.stdin); const rc = await c; if (rc) throw new Error("falha ao abrir"); return Buffer.concat(ch); }
const sha = (f) => new Promise((res, rej) => { const h = createHash("sha256"); createReadStream(f).on("data", (b) => h.update(b)).on("end", () => res(h.digest("hex"))).on("error", rej); });
const lista = (d, base = d, o = []) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); e.isDirectory() ? lista(p, base, o) : o.push(path.relative(base, p).replaceAll("\\", "/")); } return o; };
const R = { falhas: [], contagens: {} }; const F = (m) => R.falhas.push(m);
const man = JSON.parse(readFileSync(path.join(N, "RECIFRAGEM_MANIFESTO.json"), "utf8")); const porArq = new Map(man.itens.map((i) => [i.arquivo.replaceAll("\\", "/"), i]));
const SINT = "RESTORE_TESTS/_ensaio_sintetico/"; // ensaios de 15/12 com frase SINTETICA: nao pertencem a frase real; copiados byte a byte
const errosReais = man.itens.filter((i) => i.erro && !i.arquivo.replaceAll("\\", "/").startsWith(SINT)); const sintOrig = lista(O).filter((a) => a.startsWith(SINT));
const gOrig = lista(O).filter((a) => a.endsWith(".gpg") && !a.startsWith(SINT)), gNova = lista(N).filter((a) => a.endsWith(".gpg") && !a.startsWith(SINT));
let sintIg = 0; for (const a of sintOrig) if (existsSync(path.join(N, a)) && (await sha(path.join(O, a))) === (await sha(path.join(N, a)))) sintIg++;
R.contagens = { gpg_origem: gOrig.length, gpg_nova: gNova.length, manifesto_itens: man.itens.length, manifesto_falhas: man.falhas, falhas_reais: errosReais.length, sinteticos_origem: sintOrig.length, sinteticos_identicos: sintIg };
if (errosReais.length) F("manifesto com falhas em arquivos reais"); if (sintIg !== sintOrig.length) F("sinteticos nao copiados identicos"); if (gOrig.length !== gNova.length || gOrig.some((a) => !porArq.get(a)?.sha256_claro)) F("conjunto de arquivos .gpg diverge da origem/manifesto");
// 1) inventario do Storage (decifrado so em memoria com a NOVA frase) x hash do claro de cada objeto
const inv = JSON.parse((await claroBuf(path.join(N, "STORAGE/_estado/inventario.json.gpg"), nova)).toString("utf8")); let st = 0, stOk = 0;
for (const [b, B] of Object.entries(inv.buckets)) for (const [k, e] of Object.entries(B)) { const v = e.versoes?.at(-1); if (e.status !== "COPIADO" || !v) continue; st++; const it = porArq.get(`STORAGE/${b}/${v.arquivo}`); if (it && it.sha256_claro === v.sha256_claro && it.bytes_claro === v.size) stOk++; }
R.contagens.storage_inventario = st; R.contagens.storage_hash_igual_ao_inventario = stOk; if (st !== stOk || st === 0) F("hash do claro do Storage diverge do inventario");
// 2) dump x manifesto do dump
const dm = JSON.parse(readFileSync(lista(O).filter((a) => a.startsWith("DATABASE/") && a.endsWith(".manifest.json")).map((a) => path.join(O, a))[0], "utf8")); const di = [...porArq].find(([a]) => a.startsWith("DATABASE/") && a.endsWith(".dump.gpg"))?.[1];
R.contagens.dump_hash_igual_ao_manifesto = di?.sha256_claro === dm.sha256_dump_claro_em_fluxo && di?.bytes_claro === dm.bytes_dump_claro_em_fluxo; if (!R.contagens.dump_hash_igual_ao_manifesto) F("dump diverge do manifesto");
// 3) arquivos nao cifrados: iguais byte a byte
const nOrig = lista(O).filter((a) => !a.endsWith(".gpg")), nNova = lista(N).filter((a) => !a.endsWith(".gpg") && a !== "RECIFRAGEM_MANIFESTO.json" && !a.startsWith(SINT)); let pl = 0;
for (const a of nOrig.filter((x) => !x.startsWith(SINT))) { if (existsSync(path.join(N, a)) && (await sha(path.join(O, a))) === (await sha(path.join(N, a)))) pl++; }
R.contagens.nao_cifrados = { origem: nOrig.filter((x) => !x.startsWith(SINT)).length, nova: nNova.length, iguais: pl }; if (pl !== nNova.length || nNova.length !== nOrig.filter((x) => !x.startsWith(SINT)).length) F("arquivos nao cifrados divergem");
// 4) chaves: a ANTIGA nao abre a nova; a NOVA nao abre a origem; amostra de abertura
const am = [gNova[0], gNova[Math.floor(gNova.length / 2)], gNova.at(-1)]; let neg = 0;
for (const a of am) { if ((await claro(path.join(N, a), antiga)).rc !== 0 && (await claro(path.join(O, a), nova)).rc !== 0) neg++; } R.contagens.chaves_cruzadas_negadas = `${neg}/${am.length}`; if (neg !== am.length) F("chaves cruzadas abrem arquivos");
// 5) reabertura integral (nova frase) — confirma cada arquivo pelo hash do manifesto
let ab = 0; for (const a of gNova) { const r = await claro(path.join(N, a), nova); if (r.rc === 0 && r.sha === porArq.get(a)?.sha256_claro) ab++; } R.contagens.reabertura_integral_ok = `${ab}/${gNova.length}`; if (ab !== gNova.length) F("reabertura integral falhou");
// 6) segunda copia fisica (opcional): bytes identicos
if (C) { const a1 = lista(N), a2 = lista(C); let ig = 0; for (const a of a1) if (a2.includes(a) && (await sha(path.join(N, a))) === (await sha(path.join(C, a)))) ig++; R.contagens.copia_fisica = { arquivos_nova: a1.length, arquivos_copia: a2.length, identicos: ig }; if (ig !== a1.length || a1.length !== a2.length) F("copia fisica diverge"); }
R.veredito = R.falhas.length ? "REPROVADO" : "APROVADO"; console.log(JSON.stringify(R, null, 1)); process.exit(R.falhas.length ? 1 : 0);
