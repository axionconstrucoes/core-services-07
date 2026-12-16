// Teste sintetico do verificador: frase FALSA gerada na hora; historico FALSO; nenhum dado real.
import { mkdtempSync, writeFileSync, rmSync } from "node:fs"; import { tmpdir } from "node:os"; import path from "node:path"; import { spawnSync } from "node:child_process"; import { randomBytes } from "node:crypto";
const d = mkdtempSync(path.join(tmpdir(), "vf-")); const fx = randomBytes(12).toString("hex") + "Zq"; const out = []; let falhas = 0;
const ok = (c, m) => { out.push((c ? "OK   " : "FAIL ") + m); if (!c) falhas++; };
writeFileSync(path.join(d, "a.txt"), "x"); const gpgf = path.join(d, "a.txt.gpg");
spawnSync("gpg", ["--batch", "--yes", "--pinentry-mode", "loopback", "--passphrase-fd", "0", "--symmetric", "--cipher-algo", "AES256", "-o", gpgf, path.join(d, "a.txt")], { input: fx + "\n" });
const H1 = path.join(d, "h1.txt"), H2 = path.join(d, "h2.txt");
writeFileSync(H1, ["Get-ChildItem", `$passphrase = '${fx}'`, "git status"].join("\r\n")); writeFileSync(H2, ["Get-ChildItem", "$passphrase = 'outra-frase-qualquer-123'", "gpg --version"].join("\r\n"));
const run = (h) => spawnSync("node", [new URL("./verificar-frase-historico.mjs", import.meta.url).pathname.replace(/^\/(\w:)/, "$1"), "--alvo", gpgf, "--historico", h], { encoding: "utf8" });
const a = run(H1), b = run(H2);
ok(a.status === 10 && JSON.parse(a.stdout).corresponde === true && JSON.parse(a.stdout).linha_do_historico === 2, "historico com a frase => CORRESPONDE (saida 10, linha 2)");
ok(b.status === 0 && JSON.parse(b.stdout).corresponde === false, "historico sem a frase => nao corresponde (saida 0)");
ok(!(a.stdout + a.stderr + b.stdout + b.stderr).includes(fx), "a frase nunca aparece na saida");
ok(run(path.join(d, "nao-existe")).status === 2, "historico inexistente => erro de uso (2)");
rmSync(d, { recursive: true, force: true }); console.log(out.join("\n")); console.log(falhas ? `${falhas} FALHA(S)` : `${out.length} OK`); process.exit(falhas ? 1 : 0);
