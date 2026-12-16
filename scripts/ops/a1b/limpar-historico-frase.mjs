// A1b / P0 — localiza (e, com --aplicar, remove) linhas do historico do PowerShell que contem a frase COMPROMETIDA (lida do DPAPI arquivado).
// Nunca imprime a frase nem a linha: so contagens e numeros de linha. Sem backup do original (um backup copiaria a frase). Escrita atomica, mesma pasta.
// --varrer <arquivo|pasta>: so conta onde a frase aparece (jsonl de transcritos, scripts, logs), sem alterar nada.
// Uso: node limpar-historico-frase.mjs --dpapi <arq.dpapi> [--historico <arq>] [--aplicar] [--varrer <caminho>]
// ATENCAO: feche TODAS as janelas PowerShell/terminais/VS Code antes de --aplicar (o PSReadLine regrava o historico). Limpar o historico NAO apaga copias ja feitas (transcritos, backups do SO, nuvem).
import { readFileSync, writeFileSync, renameSync, existsSync, statSync, readdirSync } from "node:fs"; import { spawnSync } from "node:child_process"; import path from "node:path";
const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const dp = arg("--dpapi"); const hist = arg("--historico") ?? `${process.env.APPDATA}\\Microsoft\\Windows\\PowerShell\\PSReadLine\\ConsoleHost_history.txt`; const aplicar = process.argv.includes("--aplicar"); const varrer = arg("--varrer");
if (!dp || !existsSync(dp)) { console.error("ERRO: --dpapi inexistente."); process.exit(2); }
const ps = "$s = Get-Content -LiteralPath $env:ACC_F | ConvertTo-SecureString; $b=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($s); [Console]::Out.Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($b)); [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b)";
const r = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], { env: { ...process.env, ACC_F: dp }, encoding: "utf8" }); if (r.status !== 0 || r.stdout.length < 16) { console.error("ERRO: nao foi possivel ler a frase do DPAPI."); process.exit(2); }
const frase = r.stdout;
if (varrer) {
  const ach = []; let n = 0;
  const vis = (p) => { let st; try { st = statSync(p); } catch { return; } if (st.isDirectory()) { let l; try { l = readdirSync(p); } catch { return; } for (const e of l) vis(path.join(p, e)); } else if (st.size < 200e6) { n++; try { if (readFileSync(p, "latin1").includes(frase) || readFileSync(p, "utf8").includes(frase)) ach.push(p); } catch {} } };
  vis(varrer); console.log(JSON.stringify({ arquivos_varridos: n, arquivos_com_a_frase: ach.length, caminhos: ach })); process.exit(ach.length ? 10 : 0);
}
if (!existsSync(hist)) { console.error("ERRO: historico inexistente."); process.exit(2); }
const raw = readFileSync(hist, "utf8"); const eol = raw.includes("\r\n") ? "\r\n" : "\n"; const linhas = raw.split(/\r?\n/);
const alvo = linhas.map((l, i) => (l.includes(frase) ? i + 1 : 0)).filter(Boolean);
console.log(JSON.stringify({ historico_linhas: linhas.length, linhas_com_a_frase: alvo.length, numeros_das_linhas: alvo, modo: aplicar ? "APLICAR" : "SIMULACAO" }));
if (!aplicar || !alvo.length) process.exit(alvo.length ? 10 : 0);
const novo = linhas.filter((_, i) => !alvo.includes(i + 1)).join(eol); const tmp = hist + ".tmp-limpeza"; writeFileSync(tmp, novo, "utf8"); renameSync(tmp, hist);
const pos = readFileSync(hist, "utf8").includes(frase); console.log(JSON.stringify({ removidas: alvo.length, frase_ainda_presente: pos })); process.exit(pos ? 1 : 0);
