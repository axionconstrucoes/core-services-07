// Cliente S3 mínimo (SigV4, path-style) SOMENTE LEITURA: ListBuckets, ListObjectsV2, GetObject. Sem dependências.
import { createHash, createHmac } from "node:crypto";
import http from "node:http"; import https from "node:https";
const sha = (s) => createHash("sha256").update(s).digest("hex");
const hmac = (k, s) => createHmac("sha256", k).update(s).digest();
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
export function sign({ method, host, path, query = {}, region, accessKeyId, secret, now = new Date(), service = "s3" }) {
  const amz = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z"), day = amz.slice(0, 8);
  const cq = Object.keys(query).sort().map((k) => `${enc(k)}=${enc(query[k])}`).join("&");
  const payload = sha("");
  const headers = { host, "x-amz-content-sha256": payload, "x-amz-date": amz };
  const names = Object.keys(headers).sort(); const ch = names.map((n) => `${n}:${headers[n]}\n`).join(""), sh = names.join(";");
  const cpath = path.split("/").map((p) => enc(decodeURIComponent(p))).join("/");
  const creq = [method, cpath, cq, ch, sh, payload].join("\n");
  const scope = `${day}/${region}/${service}/aws4_request`;
  const sts = ["AWS4-HMAC-SHA256", amz, scope, sha(creq)].join("\n");
  const key = hmac(hmac(hmac(hmac("AWS4" + secret, day), region), service), "aws4_request");
  const sig = createHmac("sha256", key).update(sts).digest("hex");
  return { headers: { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${sh}, Signature=${sig}` }, canonical: creq, stringToSign: sts, signature: sig, cq };
}
export class S3 {
  constructor({ endpoint, region, accessKeyId, secret }) { this.u = new URL(endpoint); this.region = region; this.id = accessKeyId; this.secret = secret; }
  req(path, query = {}) {
    const base = this.u.pathname.replace(/\/$/, ""); const full = base + path;
    const s = sign({ method: "GET", host: this.u.host, path: full, query, region: this.region, accessKeyId: this.id, secret: this.secret });
    const lib = this.u.protocol === "https:" ? https : http;
    return new Promise((res, rej) => { const r = lib.request({ hostname: this.u.hostname, port: this.u.port || undefined, path: full + (s.cq ? "?" + s.cq : ""), method: "GET", headers: s.headers }, res); r.on("error", rej); r.end(); });
  }
  async text(path, query) { const r = await this.req(path, query); let b = ""; r.setEncoding("utf8"); for await (const c of r) b += c; if (r.statusCode !== 200) throw new Error(`S3 ${r.statusCode} em ${path.split("/").length > 2 ? "objeto/lista" : "raiz"}`); return b; }
  async buckets() { return [...(await this.text("/")).matchAll(/<Name>([^<]+)<\/Name>/g)].map((m) => m[1]); }
  async list(bucket) { const out = []; let tok; do { const q = { "list-type": "2", "max-keys": "1000" }; if (tok) q["continuation-token"] = tok; const x = await this.text("/" + bucket, q);
    for (const m of x.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) { const g = (t) => (m[1].match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)) ?? [])[1]; out.push({ key: decodeXml(g("Key")), size: +g("Size"), etag: (g("ETag") ?? "").replace(/&quot;|"/g, ""), lastModified: g("LastModified") }); }
    tok = /<IsTruncated>true<\/IsTruncated>/.test(x) ? (x.match(/<NextContinuationToken>([^<]+)</) ?? [])[1] : null; } while (tok); return out; }
  get(bucket, key) { return this.req("/" + bucket + "/" + key.split("/").map(encodeURIComponent).join("/")); }
}
const decodeXml = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
