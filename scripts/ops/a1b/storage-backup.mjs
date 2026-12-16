// A1b — cópia cifrada e INCREMENTAL do Storage (S3 somente leitura). Nunca propaga exclusões; preserva versões anteriores; nomes ofuscados.
// Uso: node storage-backup.mjs [--synthetic <endpoint>]   (sintético: sem DPAPI; frase/chaves por env de ensaio)
import { mkdirSync, existsSync, readFileSync, writeFileSync, createWriteStream, renameSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { spawn } from "node:child_process";
import { S3 } from "./s3.mjs";
import { getSecret, readJson, gpgEncrypt, gpgDecrypt, Meter, ROOT, utcStamp } from "./lib.mjs";
const synthI = process.argv.indexOf("--synthetic"); const synth = synthI > 0;
const cfg = synth ? { endpoint: process.argv[synthI + 1], region: "sa-east-1" } : readJson("storage-s3.json");
const pass = synth ? process.env.ACC_A1B_SYNTH_PASS : getSecret("chave-cripto");
const s3 = new S3({ endpoint: cfg.endpoint, region: cfg.region, accessKeyId: synth ? "ensaio" : getSecret("storage-s3-id"), secret: synth ? "ensaio" : getSecret("storage-s3-secret") });
const outDir = synth ? path.join(ROOT, "RESTORE_TESTS", "_ensaio_sintetico", "STORAGE") : path.join(ROOT, "STORAGE");
const stDir = path.join(outDir, "_estado"); mkdirSync(stDir, { recursive: true });
const invFile = path.join(stDir, "inventario.json.gpg");
const encryptTo = (buf, dest) => new Promise((res, rej) => { const g = gpgEncrypt(pass); const o = createWriteStream(dest); g.stdout.pipe(o); g.stdin.end(buf); o.on("close", res); g.on("error", rej); });
const decryptFile = (f) => new Promise((res) => { const g = gpgDecrypt(pass); const c = []; g.stdout.on("data", (d) => c.push(d)); g.on("close", () => res(Buffer.concat(c))); g.stdin.end(readFileSync(f)); });
const inv = existsSync(invFile) ? JSON.parse((await decryptFile(invFile)).toString("utf8")) : { versao: 1, buckets: {} };
const run = { inicio_utc: new Date().toISOString(), novos: 0, alterados: 0, inalterados: 0, ausentes_na_origem: 0, alterados_durante_copia: 0, erros: 0, bytes_copiados: 0 };
const sha = (s) => createHash("sha256").update(s).digest("hex");
async function copyObject(bucket, o, ent) {
  for (let tentativa = 1; tentativa <= 2; tentativa++) {
    const r = await s3.get(bucket, o.key); if (r.statusCode !== 200) { r.resume(); throw new Error("GET " + r.statusCode); }
    const hdrEtag = (r.headers.etag ?? "").replace(/"/g, ""); const m5 = createHash("md5"), m = new Meter();
    const name = `${sha(bucket + "/" + o.key)}.${(o.etag || sha(o.lastModified)).slice(0, 12)}.gpg`; const dir = path.join(outDir, bucket); mkdirSync(dir, { recursive: true }); const tmp = path.join(dir, name + ".parcial");
    // AUD-R25-66: erros de escrita/gpg NUNCA podem resultar em arquivo promovido (rc do gpg, erro do stream e tamanho em disco verificados)
    const g = gpgEncrypt(pass), out = createWriteStream(tmp, { flags: "w" }); let werr = null; out.on("error", (e) => (werr = e)); g.on("error", (e) => (werr = e)); g.stdin.on("error", (e) => (werr = werr ?? e));
    const gDone = new Promise((x) => g.on("close", (c) => x(c ?? 1))); const oDone = new Promise((x) => out.on("close", x)); g.stdout.pipe(out); let cbytes = 0; g.stdout.on("data", (d) => (cbytes += d.length));
    for await (const c of r) { m.add(c); m5.update(c); if (werr) break; if (!g.stdin.write(c)) await new Promise((x) => g.stdin.once("drain", x)); }
    g.stdin.end(); const gRc = await gDone; await oDone;
    if (werr || gRc !== 0) throw new Error("falha de cifra/escrita (gpg rc=" + gRc + (werr ? "; " + String(werr.code ?? werr.message).slice(0, 40) : "") + ")");
    if (statSync(tmp).size !== cbytes) throw new Error("arquivo cifrado incompleto em disco");
    const done = m.done(); const md5 = m5.digest("hex"); const simples = !o.etag.includes("-");
    const alterou = hdrEtag && o.etag && hdrEtag !== o.etag;
    if (alterou && tentativa === 1) { run.alterados_durante_copia++; o.etag = hdrEtag; continue; }
    if (simples && md5 !== (hdrEtag || o.etag)) throw new Error("MD5 divergente do ETag");
    if (done.bytes !== o.size && !alterou) throw new Error("tamanho divergente");
    renameSync(tmp, path.join(dir, name)); run.bytes_copiados += done.bytes;
    ent.versoes = [...(ent.versoes ?? []), { arquivo: name, etag: o.etag, size: done.bytes, sha256_claro: done.sha256, lastModified: o.lastModified, copiado_em: new Date().toISOString() }];
    ent.atual = name; ent.etag = o.etag; ent.size = o.size; ent.lastModified = o.lastModified; ent.status = "COPIADO"; return;
  }
}
const buckets = await s3.buckets();
for (const b of buckets) {
  const lista = await s3.list(b); const B = (inv.buckets[b] ??= {}); const vistos = new Set();
  for (const o of lista) {
    vistos.add(o.key); const ent = (B[o.key] ??= { key_original: o.key });
    const mudou = !ent.atual || ent.etag !== o.etag || ent.size !== o.size;
    if (!mudou) { run.inalterados++; if (ent.status === "AUSENTE_NA_ORIGEM") ent.status = "COPIADO"; continue; }
    try { const novo = !ent.atual; await copyObject(b, o, ent); novo ? run.novos++ : run.alterados++; } catch (e) { run.erros++; ent.status = "ERRO:" + String(e.message).slice(0, 60); }
  }
  for (const [k, ent] of Object.entries(B)) if (!vistos.has(k) && ent.status !== "AUSENTE_NA_ORIGEM") { ent.status = "AUSENTE_NA_ORIGEM"; ent.ausente_desde = new Date().toISOString(); run.ausentes_na_origem++; }
}
const tot = Object.fromEntries(Object.entries(inv.buckets).map(([b, B]) => [b, { objetos: Object.keys(B).length, copiados: Object.values(B).filter((e) => e.status === "COPIADO").length, bytes: Object.values(B).reduce((s, e) => s + (e.size ?? 0), 0) }]));
run.fim_utc = new Date().toISOString(); run.totais_por_bucket = tot; (inv.execucoes ??= []).push(run);
await encryptTo(Buffer.from(JSON.stringify(inv)), invFile + ".novo"); renameSync(invFile + ".novo", invFile);
writeFileSync(path.join(stDir, `execucao_${utcStamp()}.json`), JSON.stringify(run, null, 1)); // sem caminhos de objetos
console.log(JSON.stringify(run, null, 1));
