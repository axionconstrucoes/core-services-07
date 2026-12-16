// Ensaio do mecanismo de Storage com S3 falso (dados sintéticos): cópia inicial, incremental, alteração, exclusão (não propaga), integridade.
import { spawn } from "node:child_process";
import { startFake } from "./fake-s3.mjs"; import { spawnSync } from "node:child_process"; import { readdirSync, readFileSync, existsSync } from "node:fs"; import path from "node:path"; import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
const store = { "project-documents": { "a/um.pdf": Buffer.from("conteudo-1"), "a/dois&três.pdf": Buffer.from("conteudo-2"), "b/tres.pdf": Buffer.from("conteudo-3") }, "construmanager-content": { "x/y.bin": Buffer.alloc(300000, 7) } };
const srv = await startFake(55999, store); const ep = "http://127.0.0.1:55999/storage/v1/s3".replace("/storage/v1/s3", "");
const run = () => new Promise((res) => { const p = spawn("node", [path.join(here, "storage-backup.mjs"), "--synthetic", ep], { env: process.env }); let o = "", e = ""; p.stdout.on("data", (d) => o += d); p.stderr.on("data", (d) => e += d); p.on("close", () => { try { res(JSON.parse(o)); } catch { console.log(e.slice(0, 400)); res({}); } }); });
let ok = 0, bad = 0; const chk = (n, c) => { console.log((c ? "OK   " : "FAIL ") + n); c ? ok++ : bad++; };
const r1 = await run(); chk("cópia inicial: 4 novos, 0 erros", r1.novos === 4 && r1.erros === 0);
const r2 = await run(); chk("reexecução: 0 novos, 4 inalterados", r2.novos === 0 && r2.inalterados === 4);
store["project-documents"]["a/um.pdf"] = Buffer.from("conteudo-1-ALTERADO"); delete store["project-documents"]["b/tres.pdf"]; store["project-documents"]["c/novo.pdf"] = Buffer.from("n");
const r3 = await run(); chk("incremental: 1 alterado, 1 novo, 1 ausente na origem", r3.alterados === 1 && r3.novos === 1 && r3.ausentes_na_origem === 1);
const dir = path.join(process.env.ACC_A1B_ROOT, "RESTORE_TESTS", "_ensaio_sintetico", "STORAGE", "project-documents"); const files = readdirSync(dir).filter((f) => f.endsWith(".gpg"));
chk("exclusão não propagada e versão anterior preservada (5 arquivos: 3 originais + versão alterada + novo)", files.length === 5);
chk("nenhum arquivo .parcial restante", !readdirSync(dir).some((f) => f.endsWith(".parcial")));
chk("nenhum nome de objeto em claro no disco", !files.some((f) => /pdf|um|dois/.test(f.replace(/\.gpg$/, "").replace(/[0-9a-f.]/g, ""))));
srv.close(); console.log(`${ok} OK, ${bad} falha(s)`); process.exit(bad ? 1 : 0);
