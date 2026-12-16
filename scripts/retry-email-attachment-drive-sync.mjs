// Reprocessa a sincronização com o Google Drive de anexos ainda PENDING/FAILED — nunca um scheduler/cron, só um script sob demanda.
// Idempotente: anexos já SYNCED nunca são reenviados (ver syncEmailAttachmentToDrive). NÃO deduplica por conteúdo.
//
// Uso (R21 REV.01, fail-closed — parâmetros e seleção em scripts/lib/a22-selection.mjs, testados em scripts/test-a22-selection.mjs):
//   1) SIMULAÇÃO (padrão; nada é gravado) — imprime a seleção efetiva (ids, categorias, quantidade, ordem) e HASH_DA_SELECAO:
//        node --env-file=<env> scripts/retry-email-attachment-drive-sync.mjs [<projectId>] [--only=cronograma,semanal] [--max=20]
//   2) APLICAR o mesmo lote, conferido pelo hash:
//        node --env-file=<env> scripts/retry-email-attachment-drive-sync.mjs [<projectId>] --only=… --max=… --apply --confirm=<HASH_DA_SELECAO>
//   Modo legado ilimitado (--apply sem --only/--max) é PROIBIDO no piloto (recusado no parsing). A simulação sem parâmetros continua permitida (somente leitura).
//   Após adquirir a trava, a seleção é RELIDA e reconferida contra --confirm; qualquer divergência aborta sem processar.
//   Limites: --max <= 50 (autorizado); 3 tentativas por item (checkpoint local); um lote por vez (trava de arquivo); destino = Supabase de produção esperado.

import { createClient } from "@supabase/supabase-js";
import { register } from "node:module";
import { closeSync, existsSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { A22UsageError, A22_MAX_ATTEMPTS, parseA22Args, renderSimulation, revalidateAfterLock, selectAttachments, selectionHash, validateDestination } from "./lib/a22-selection.mjs";

register("./ts-module-resolver.mjs", import.meta.url);

let opts;
try { opts = parseA22Args(process.argv.slice(2)); } catch (e) { if (e instanceof A22UsageError) { console.error(`ERRO: ${e.message}`); process.exit(2); } throw e; }

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing environment variable: ${name}`);
  return value;
}

try { validateDestination(required("NEXT_PUBLIC_SUPABASE_URL"), process.env.ACC_A22_EXPECTED_SUPABASE_REF?.trim() || undefined); } catch (e) { if (e instanceof A22UsageError) { console.error(`ERRO: ${e.message}`); process.exit(2); } throw e; }

const { syncEmailAttachmentToDrive } = await import("../apps/web/lib/drive/sync-attachment-to-drive");
const supabase = createClient(required("NEXT_PUBLIC_SUPABASE_URL"), required("SUPABASE_SECRET_KEY"), { auth: { persistSession: false, autoRefreshToken: false } });

console.log("");
console.log("======================================");
console.log("RETRY — SINCRONIZAÇÃO DE ANEXOS COM O GOOGLE DRIVE");
console.log("======================================");
console.log("Projeto:", opts.projectId);
console.log("Modo:", opts.apply ? "APLICAR (grava)" : "SIMULAÇÃO (nada é gravado)", opts.controlled ? `| controlado: only=${opts.only?.join(",") ?? "*"} max=${opts.max ?? "*"}` : "| legado (todos os elegíveis)");

const { data: proj, error: projErr } = await supabase.from("projects").select("id").eq("id", opts.projectId).maybeSingle();
if (projErr) throw new Error(projErr.message);
if (!proj) { console.error("ERRO: projeto não encontrado no destino. Nada foi processado."); process.exit(2); }

async function loadRows() {
  const { data, error } = await supabase.from("email_attachments")
    .select("id,project_id,original_file_name,mime_type,storage_bucket,storage_path,drive_sync_status")
    .eq("project_id", opts.projectId).in("drive_sync_status", ["PENDING", "FAILED"]).order("id", { ascending: true });
  if (error) throw new Error(error.message);
  return data;
}
const rows = await loadRows();

// checkpoint local de tentativas (por id) — retomada segura e limite de 3 tentativas
const ckptFile = path.join(tmpdir(), `acc-a22-${opts.projectId}.json`);
const attempts = existsSync(ckptFile) ? JSON.parse(readFileSync(ckptFile, "utf8")) : {};
const sel = selectAttachments(rows, { only: opts.only, max: opts.max, attempts, maxAttempts: A22_MAX_ATTEMPTS });
console.log(renderSimulation(opts.projectId, sel));

if (!opts.apply) { console.log("\nSimulação concluída. Nada foi gravado."); process.exit(0); }
if (opts.controlled && selectionHash(opts.projectId, sel.selecionados) !== opts.confirm) {
  console.error("ERRO: a seleção atual difere da conferida (--confirm). Refaça a simulação. Nada foi processado."); process.exit(2);
}

// trava contra execução concorrente (criação exclusiva; nunca "rouba" uma trava existente)
const lockFile = path.join(tmpdir(), `acc-a22-${opts.projectId}.lock`);
let lockFd;
try { lockFd = openSync(lockFile, "wx"); writeFileSync(lockFd, `${process.pid} ${new Date().toISOString()}`); } catch { console.error(`ERRO: outra execução da A22 está em andamento (ou trava órfã: ${lockFile}). Verifique e remova manualmente. Nada foi processado.`); process.exit(2); }
const releaseLock = () => { try { closeSync(lockFd); unlinkSync(lockFile); } catch { /* já liberada */ } };
process.on("exit", releaseLock); process.on("SIGINT", () => process.exit(130));

// Revalidação APÓS a trava: outro processo pode ter alterado a fila entre a simulação e a aquisição da trava.
const recheck = revalidateAfterLock({ projectId: opts.projectId, rows: await loadRows(), attempts, only: opts.only, max: opts.max, confirm: opts.confirm });
if (!recheck.ok) { console.error(`ERRO: a seleção mudou após a aquisição da trava (hash atual ${recheck.hash}). Nada foi processado. Refaça a simulação.`); process.exit(2); }
sel.selecionados = recheck.sel.selecionados;

let synced = 0, skipped = 0, failed = 0;
for (const item of sel.selecionados) {
  const row = item.row;
  attempts[row.id] = (attempts[row.id] ?? 0) + 1; writeFileSync(ckptFile, JSON.stringify(attempts)); // registra a tentativa ANTES (sobrevive a queda)
  const result = await syncEmailAttachmentToDrive(supabase, {
    id: row.id, projectId: row.project_id, originalFileName: row.original_file_name, mimeType: row.mime_type,
    storageBucket: row.storage_bucket, storagePath: row.storage_path, driveSyncStatus: row.drive_sync_status,
  });
  if (result.status === "SYNCED" || result.status === "ALREADY_SYNCED") { synced += 1; delete attempts[row.id]; writeFileSync(ckptFile, JSON.stringify(attempts)); }
  else if (result.status === "SKIPPED") skipped += 1;
  else if (result.status === "FAILED") { failed += 1; console.log(`  FALHA (${row.id}): ${String(result.error).slice(0, 200)}`); }
}
console.log("");
console.table([{ sincronizados: synced, pulados: skipped, falhados: failed }]);
