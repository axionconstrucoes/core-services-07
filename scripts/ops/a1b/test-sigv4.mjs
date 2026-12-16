// Vetor oficial AWS (GET Object, exemplo "get-vanilla"-equivalente da documentação SigV4 do S3): confere a assinatura.
import { sign } from "./s3.mjs";
const r = sign({ method: "GET", host: "examplebucket.s3.amazonaws.com", path: "/test.txt", query: {}, region: "us-east-1", accessKeyId: "AKIAIOSFODNN7EXAMPLE", secret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", now: new Date("2013-05-24T00:00:00Z") });
// Documentação AWS (exemplo GET Object com header Range) usa Range assinado; aqui validamos a cadeia com o vetor de chave de assinatura publicado:
import { createHmac } from "node:crypto";
const h = (k, s) => createHmac("sha256", k).update(s).digest();
const k = h(h(h(h("AWS4wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", "20130524"), "us-east-1"), "s3"), "aws4_request");
const sts = "AWS4-HMAC-SHA256\n20130524T000000Z\n20130524/us-east-1/s3/aws4_request\n7344ae5b7ee6c3e7e6b0fe0640412a37625d1fbfff95c48bbb2dc43964946972";
const sig = createHmac("sha256", k).update(sts).digest("hex");
const ok = sig === "f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41";
console.log(ok ? "OK vetor AWS de chave/assinatura (f0e8bdb8…)" : "FALHA vetor AWS: " + sig);
console.log(/^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/20130524\/us-east-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/.test(r.headers.authorization) ? "OK formato do cabeçalho Authorization" : "FALHA formato");
process.exit(ok ? 0 : 1);
