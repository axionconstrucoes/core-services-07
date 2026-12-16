// Servidor S3 FALSO (ensaio local): ListBuckets/ListObjectsV2/GetObject sobre um mapa em memória. Não valida assinatura.
import http from "node:http"; import { createHash } from "node:crypto";
export function startFake(port, store) {
  const md5 = (b) => createHash("md5").update(b).digest("hex");
  return new Promise((res) => { const s = http.createServer((q, r) => { const u = new URL(q.url, "http://x"); const p = decodeURIComponent(u.pathname).split("/").filter(Boolean);
    if (!q.headers.authorization?.startsWith("AWS4-HMAC-SHA256")) { r.statusCode = 403; return r.end(); }
    if (!p.length) { r.end(`<ListAllMyBucketsResult><Buckets>${Object.keys(store).map((b) => `<Bucket><Name>${b}</Name></Bucket>`).join("")}</Buckets></ListAllMyBucketsResult>`); return; }
    const B = store[p[0]]; if (!B) { r.statusCode = 404; return r.end(); }
    if (p.length === 1) { const keys = Object.keys(B).sort(); const start = +(u.searchParams.get("continuation-token") ?? 0); const page = keys.slice(start, start + 2); const more = start + 2 < keys.length;
      r.end(`<ListBucketResult><IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${start + 2}</NextContinuationToken>` : ""}${page.map((k) => `<Contents><Key>${k.replace(/&/g, "&amp;")}</Key><Size>${B[k].length}</Size><ETag>&quot;${md5(B[k])}&quot;</ETag><LastModified>2026-12-01T00:00:00.000Z</LastModified></Contents>`).join("")}</ListBucketResult>`); return; }
    const k = p.slice(1).join("/"); if (!B[k]) { r.statusCode = 404; return r.end(); } r.setHeader("etag", `"${md5(B[k])}"`); r.end(B[k]); });
    s.listen(port, "127.0.0.1", () => res(s)); });
}
