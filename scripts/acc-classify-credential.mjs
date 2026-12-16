// R10 — Classifica o tipo de uma credencial lida da ENTRADA PADRÃO (nunca de argumento: argumento vai para histórico/log).
// Uso (pelo titular, no próprio terminal):   <comando que emite o valor> | node scripts/acc-classify-credential.mjs
//   ou:  node scripts/acc-classify-credential.mjs   (cole o valor e feche a entrada: Ctrl+Z e Enter no Windows / Ctrl+D)
// Imprime SOMENTE classe, provedor, procedimento de revogação e fingerprint de 8 hex. O valor nunca é impresso nem gravado.
import { classifyCredential } from "./lib/credential-classifier.mjs";

let data = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) data += chunk;
const r = classifyCredential(data.split(/\r?\n/).find((l) => l.trim()) ?? "");
console.log(JSON.stringify({ classe: r.cls, provedor: r.provider, procedimento: r.revoke, critica: r.critical, fingerprint: r.fingerprint, comprimento: r.length }, null, 2));
console.log("Procedimento detalhado: docs/homologacao/r10/ACC_R10_BLOQUEIOS.md §B (id acima). Após revogar, o valor continua válido em qualquer cópia até a revogação ser confirmada no provedor.");
