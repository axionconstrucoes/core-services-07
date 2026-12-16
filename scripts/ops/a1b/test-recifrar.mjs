// Teste sintetico da recifragem (frases e dados FALSOS; nada real).
import { mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync } from "node:fs"; import { tmpdir } from "node:os"; import path from "node:path"; import { spawnSync } from "node:child_process"; import { randomBytes, createHash } from "node:crypto";
import { recifrarArquivo } from "./recifrar-backups.mjs";
const d = mkdtempSync(path.join(tmpdir(), "rc-")); const A = "antiga-" + randomBytes(8).toString("hex"), N = "nova-" + randomBytes(8).toString("hex"); const out = []; let f = 0;
const ok = (c, m) => { out.push((c ? "OK   " : "FAIL ") + m); if (!c) f++; };
const dado = randomBytes(300000); writeFileSync(path.join(d, "x"), dado);
const cif = (fr, i, o) => spawnSync("gpg", ["--batch", "--yes", "--pinentry-mode", "loopback", "--passphrase-fd", "0", "--symmetric", "--cipher-algo", "AES256", "-o", o, i], { input: fr + "\n" });
cif(A, path.join(d, "x"), path.join(d, "x.gpg"));
const r = await recifrarArquivo(A, N, path.join(d, "x.gpg"), path.join(d, "novo", "x.gpg"));
ok(r.sha256_claro === createHash("sha256").update(dado).digest("hex") && r.bytes_claro === dado.length, "hash do claro identico ao original");
const abre = (fr, p) => spawnSync("gpg", ["--batch", "--pinentry-mode", "loopback", "--passphrase-fd", "0", "--decrypt", p], { input: fr + "\n", stdio: ["pipe", "ignore", "ignore"] }).status === 0;
ok(abre(N, path.join(d, "novo", "x.gpg")) && !abre(A, path.join(d, "novo", "x.gpg")), "novo abre so com a frase nova");
ok(abre(A, path.join(d, "x.gpg")), "origem preservada e ainda abre com a antiga");
let e1 = false; try { await recifrarArquivo("errada", N, path.join(d, "x.gpg"), path.join(d, "n2", "x.gpg")); } catch { e1 = true; }
ok(e1 && !existsSync(path.join(d, "n2", "x.gpg")) && !existsSync(path.join(d, "n2", "x.gpg.INCOMPLETO")), "frase antiga errada => falha, sem arquivo final nem residuo");
const s = spawnSync("node", [path.resolve("recifrar-backups.mjs"), "--origem", d, "--destino", path.join(d, "dentro")], { encoding: "utf8" }); ok(s.status === 2, "destino dentro da origem recusado");
const s2 = spawnSync("node", [path.resolve("recifrar-backups.mjs"), "--origem", d, "--destino", path.join(tmpdir(), "rc-sim-" + Date.now())], { encoding: "utf8" }); ok(s2.status === 0 && s2.stdout.includes("SIMULACAO"), "sem --executar so simula (nenhuma frase lida)");
rmSync(d, { recursive: true, force: true }); console.log(out.join("\n")); console.log(f ? f + " FALHA(S)" : out.length + " OK"); process.exit(f ? 1 : 0);
