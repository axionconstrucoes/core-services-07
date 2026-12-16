// A1b / P0 — verifica, SOMENTE LOCALMENTE, se algum texto do historico do PowerShell (PSReadLine) abre um backup cifrado.
// Nunca imprime, grava ou passa por argumento qualquer candidato: so contagens, SIM/NAO e o NUMERO da linha do historico.
// O candidato vai ao gpg apenas por stdin (--passphrase-fd 0). Nao toca em producao nem na credencial DPAPI.
// Uso: node verificar-frase-historico.mjs --alvo <arquivo.gpg> [--historico <arquivo>] [--max 2000] [--amplo]  (--amplo = todas as linhas, nao so as com palavras-chave)
// Saidas: 0 = nenhum candidato abre o backup | 10 = CORRESPONDE (tratar a frase como comprometida) | 2 = erro de uso/ambiente
import { readFileSync, existsSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const alvo = arg("--alvo");
const hist = arg("--historico", `${process.env.APPDATA}\\Microsoft\\Windows\\PowerShell\\PSReadLine\\ConsoleHost_history.txt`);
const amplo = process.argv.includes("--amplo");
const max = Number(arg("--max", "2000"));
if (!alvo || !existsSync(alvo) || !existsSync(hist)) { console.error("ERRO: informe --alvo existente e historico legivel."); process.exit(2); }
if (statSync(alvo).size > 5 * 1024 * 1024) { console.error("ERRO: use um alvo pequeno (<5 MB); a verificacao repete a derivacao de chave por candidato."); process.exit(2); }
const KEY = /(passphrase|frase|cripto|gpg|backup|senha|chave|secret|pass\b)/i;
const linhas = readFileSync(hist, "utf8").split(/\r?\n/);
const cands = new Map(); // texto -> numero da primeira linha (o texto nunca e exibido)
const add = (t, n) => { t = t.trim(); if (t.length >= 8 && t.length <= 200 && !cands.has(t)) cands.set(t, n); };
linhas.forEach((l, i) => {
  if (!amplo && !KEY.test(l)) return;
  const n = i + 1;
  for (const m of l.matchAll(/'([^']{8,200})'|"([^"]{8,200})"/g)) add(m[1] ?? m[2], n);
  for (const m of l.matchAll(/[=:]\s*([^\s'"][^\s]{7,199})/g)) add(m[1], n);
  for (const m of l.matchAll(/(?:^|\s)([^\s'"=:$\-][^\s]{11,199})(?=\s|$)/g)) add(m[1], n);
});
const gpg = (frase) => spawnSync("gpg", ["--batch", "--yes", "--pinentry-mode", "loopback", "--passphrase-fd", "0", "--no-symkey-cache", "--decrypt", alvo], { input: frase + "\n", stdio: ["pipe", "ignore", "ignore"], timeout: 60000 });
// controle negativo: uma frase sabidamente errada precisa FALHAR (prova que o teste discrimina)
if (gpg("controle-negativo-" + Date.now()).status === 0) { console.error("ERRO: controle negativo abriu o arquivo; teste invalido."); process.exit(2); }
let achado = null, testados = 0;
for (const [t, n] of cands) { if (testados >= max) break; testados++; if (gpg(t).status === 0) { achado = n; break; } }
console.log(JSON.stringify({ historico_linhas: linhas.length, candidatos: cands.size, testados, corresponde: achado !== null, linha_do_historico: achado }));
process.exit(achado !== null ? 10 : 0);
