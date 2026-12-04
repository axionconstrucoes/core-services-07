// Ingestão de anexos de e-mail — fluxo obrigatório desta fase:
// GMAIL → baixar anexo → hash → SUPABASE DB → SUPABASE STORAGE →
// persistência confirmada → (depois, best-effort) tentar GOOGLE DRIVE.
//
// A sincronização com o Drive NUNCA acontece aqui — ver
// apps/web/lib/drive/sync-attachment-to-drive.ts, chamada
// separadamente pelo script orquestrador depois que a ingestão no
// Supabase já está confirmada. Se o download/hash/upload falhar, esta
// função nunca grava uma linha parcial: como o schema exige
// file_size_bytes/sha256_hash/storage_path (todos só conhecidos DEPOIS
// do download), uma falha nessas etapas nunca cria registro — a
// próxima execução simplesmente tenta de novo (idempotente: a
// verificação de existência roda antes de qualquer download).

import type { SupabaseClient } from "@supabase/supabase-js";
import { buildEmailAttachmentStoragePath } from "./build-storage-path";
import { computeSha256Hex } from "./hash";
import type { DownloadAttachmentBytes, EmailAttachment, GmailAttachmentPart } from "./types";

export interface IngestEmailAttachmentsInput {
  projectId: string;
  emailId: string;
  gmailMessageId: string;
  gmailThreadId: string | null;
  receivedAt: string;
  parts: GmailAttachmentPart[];
  downloadAttachmentBytes: DownloadAttachmentBytes;
}

export type IngestAttachmentResult =
  | { status: "INGESTED"; attachment: EmailAttachment }
  | { status: "ALREADY_INGESTED"; attachment: EmailAttachment }
  | { status: "FAILED"; gmailAttachmentId: string; originalFileName: string; error: string };

type EmailAttachmentRow = {
  id: string;
  project_id: string;
  email_id: string;
  gmail_message_id: string;
  gmail_thread_id: string | null;
  gmail_attachment_id: string;
  original_file_name: string;
  mime_type: string;
  file_size_bytes: number;
  sha256_hash: string;
  storage_bucket: string;
  storage_path: string;
  received_at: string;
  ingested_at: string;
  processing_status: EmailAttachment["processingStatus"];
  processing_error: string | null;
  document_version_id: string | null;
  source_language: string | null;
  drive_sync_status: EmailAttachment["driveSyncStatus"];
  drive_file_id: string | null;
  drive_synced_at: string | null;
  drive_sync_error: string | null;
  created_at: string;
};

function mapRow(row: EmailAttachmentRow): EmailAttachment {
  return {
    id: row.id,
    projectId: row.project_id,
    emailId: row.email_id,
    gmailMessageId: row.gmail_message_id,
    gmailThreadId: row.gmail_thread_id,
    gmailAttachmentId: row.gmail_attachment_id,
    originalFileName: row.original_file_name,
    mimeType: row.mime_type,
    fileSizeBytes: row.file_size_bytes,
    sha256Hash: row.sha256_hash,
    storageBucket: row.storage_bucket,
    storagePath: row.storage_path,
    receivedAt: row.received_at,
    ingestedAt: row.ingested_at,
    processingStatus: row.processing_status,
    processingError: row.processing_error,
    documentVersionId: row.document_version_id,
    sourceLanguage: row.source_language,
    driveSyncStatus: row.drive_sync_status,
    driveFileId: row.drive_file_id,
    driveSyncedAt: row.drive_synced_at,
    driveSyncError: row.drive_sync_error,
    createdAt: row.created_at,
  };
}

async function writeAttachmentAudit(
  supabase: SupabaseClient,
  projectId: string,
  attachmentId: string,
  detail: string
): Promise<void> {
  // actor_type='SYSTEM' exige actor_user_id E actor_label nulos (ver
  // migration 20260822060313_fix_system_actor_audit_label.sql) — nunca
  // repetir aquele bug aqui.
  const { error } = await supabase.from("audit_log_entries").insert({
    project_id: projectId,
    actor_type: "SYSTEM",
    actor_user_id: null,
    actor_label: null,
    action: "EMAIL_ATTACHMENT_INGESTED",
    entity_type: "EMAIL_ATTACHMENT",
    entity_id: attachmentId,
    detail,
  });
  if (error) {
    throw new Error(`Falha ao registrar auditoria de ingestão de anexo: ${error.message}`);
  }
}

async function findExistingAttachment(
  supabase: SupabaseClient,
  projectId: string,
  emailId: string,
  gmailAttachmentId: string
): Promise<EmailAttachment | null> {
  const { data, error } = await supabase
    .from("email_attachments")
    .select("*")
    .eq("project_id", projectId)
    .eq("email_id", emailId)
    .eq("gmail_attachment_id", gmailAttachmentId)
    .maybeSingle();

  if (error) {
    throw new Error(`Falha ao verificar anexo existente: ${error.message}`);
  }

  return data ? mapRow(data as EmailAttachmentRow) : null;
}

async function findExistingAttachmentByHash(
  supabase: SupabaseClient,
  projectId: string,
  emailId: string,
  sha256Hash: string
): Promise<EmailAttachment | null> {
  // O Gmail pode devolver attachmentId diferente para o mesmo anexo em
  // leituras posteriores da mesma mensagem. O conteúdo (SHA-256) é a
  // identidade estável para evitar duplicação durante backfills.
  const { data, error } = await supabase
    .from("email_attachments")
    .select("*")
    .eq("project_id", projectId)
    .eq("email_id", emailId)
    .eq("sha256_hash", sha256Hash)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw new Error(`Falha ao verificar anexo existente por SHA-256: ${error.message}`);
  }

  return data ? mapRow(data as EmailAttachmentRow) : null;
}

/**
 * Terceira barreira, ANTES do download (incidente 01/12/2026): como o attachmentId do Gmail muda entre leituras,
 * a checagem por id falhava e o worker baixava de novo ~140 anexos (~190 MB) a cada 15 min só para descartá-los
 * no SHA-256 — o volume esgotou a cota do Gmail (HTTP 429).
 *
 * Nome, tipo e tamanho ISOLADOS não provam identidade de conteúdo. O atalho sem download só vale quando TODAS as
 * condições abaixo se somam:
 *   1. mesma MENSAGEM DE ORIGEM: mesmo e-mail interno (email_id) e mesmo id de mensagem do Gmail
 *      (gmail_message_id). Uma mensagem do Gmail é imutável: o conteúdo de suas partes não muda depois do envio;
 *   2. a assinatura (nome + tipo + tamanho declarado) é ÚNICA entre as partes dessa mensagem (posição sem
 *      ambiguidade). Partes com metadados idênticos na mesma mensagem — inclusive documentos distintos com mesmo
 *      nome, tipo e tamanho — SEMPRE seguem para download + SHA-256, e cada conteúdo distinto é preservado;
 *   3. existe EXATAMENTE UM registro já ingerido com essa assinatura nessa mensagem (ou vários com o mesmo
 *      SHA-256). Registros divergentes => download + SHA-256;
 *   4. tamanho declarado conhecido (> 0).
 */
async function findExistingAttachmentBySignature(
  supabase: SupabaseClient,
  projectId: string,
  emailId: string,
  gmailMessageId: string,
  part: GmailAttachmentPart
): Promise<EmailAttachment | null> {
  const { data, error } = await supabase
    .from("email_attachments")
    .select("*")
    .eq("project_id", projectId)
    .eq("email_id", emailId)
    .eq("gmail_message_id", gmailMessageId)
    .eq("original_file_name", part.originalFileName)
    .eq("mime_type", part.mimeType)
    .eq("file_size_bytes", part.declaredSizeBytes)
    .order("created_at", { ascending: true })
    .limit(10);

  if (error) {
    throw new Error(`Falha ao verificar anexo existente por assinatura: ${error.message}`);
  }

  const rows = (data ?? []) as EmailAttachmentRow[];
  if (rows.length === 0) return null;
  const distinctContents = new Set(rows.map((row) => row.sha256_hash));
  if (distinctContents.size !== 1) return null; // conteúdos diferentes com a mesma assinatura: não presume qual é
  return mapRow(rows[0]);
}

/**
 * Quarta barreira, ANTES do download: identidade ESTÁVEL por parte (partId do Gmail), gravada em
 * email_attachments.gmail_part_ids. Resolve o caso que a assinatura não resolve: partes REPETIDAS na mesma mensagem
 * (ex.: logotipo de assinatura inline duas vezes) tinham assinatura não única e baixavam de novo a cada ciclo só para
 * serem descartadas no SHA-256. O partId é imutável na mensagem, então vale mesmo com metadados idênticos.
 *
 * Compatível com banco ainda sem a coluna (migration não aplicada): erro 42703 vira "sem atalho".
 */
async function findExistingAttachmentByPartId(
  supabase: SupabaseClient,
  projectId: string,
  emailId: string,
  gmailMessageId: string,
  gmailPartId: string
): Promise<EmailAttachment | null> {
  const { data, error } = await supabase
    .from("email_attachments")
    .select("*")
    .eq("project_id", projectId)
    .eq("email_id", emailId)
    .eq("gmail_message_id", gmailMessageId)
    .contains("gmail_part_ids", [gmailPartId])
    .order("created_at", { ascending: true })
    .limit(1);

  if (error) {
    if (error.code === "42703" || /gmail_part_ids/i.test(error.message)) return null;
    throw new Error(`Falha ao verificar anexo existente por partId: ${error.message}`);
  }
  const rows = (data ?? []) as EmailAttachmentRow[];
  return rows.length > 0 ? mapRow(rows[0]) : null;
}

/** Best-effort e idempotente: acrescenta o partId à linha canônica. Nunca falha a ingestão. */
async function recordPartId(supabase: SupabaseClient, attachmentId: string, gmailPartId: string | undefined): Promise<void> {
  if (!gmailPartId) return;
  try {
    const { data, error } = await supabase.from("email_attachments").select("gmail_part_ids").eq("id", attachmentId).maybeSingle();
    if (error) return;
    const current = ((data as { gmail_part_ids?: string[] | null } | null)?.gmail_part_ids ?? []) as string[];
    if (current.includes(gmailPartId)) return;
    await supabase.from("email_attachments").update({ gmail_part_ids: [...current, gmailPartId] }).eq("id", attachmentId);
  } catch {
    // sem a coluna ou sem rede: o próximo ciclo tenta de novo
  }
}

export function partSignature(part: GmailAttachmentPart): string {
  return [part.originalFileName, part.mimeType, Number(part.declaredSizeBytes) || 0].join("|");
}

async function ingestSinglePart(
  supabase: SupabaseClient,
  input: Omit<IngestEmailAttachmentsInput, "parts">,
  part: GmailAttachmentPart,
  signatureIsUnique = false
): Promise<IngestAttachmentResult> {
  const { projectId, emailId, gmailMessageId, gmailThreadId, receivedAt, downloadAttachmentBytes } = input;

  try {
    // Idempotência: nunca reingerir/sobrescrever silenciosamente. Se já
    // existe, devolve a linha existente sem baixar de novo.
    const existing = await findExistingAttachment(supabase, projectId, emailId, part.gmailAttachmentId);
    if (existing) {
      await recordPartId(supabase, existing.id, part.gmailPartId);
      return { status: "ALREADY_INGESTED", attachment: existing };
    }

    if (part.gmailPartId && gmailMessageId) {
      const existingByPartId = await findExistingAttachmentByPartId(supabase, projectId, emailId, gmailMessageId, part.gmailPartId);
      if (existingByPartId) {
        return { status: "ALREADY_INGESTED", attachment: existingByPartId };
      }
    }

    if (signatureIsUnique && Number(part.declaredSizeBytes) > 0 && gmailMessageId) {
      const existingBySignature = await findExistingAttachmentBySignature(supabase, projectId, emailId, gmailMessageId, part);
      if (existingBySignature) {
        await recordPartId(supabase, existingBySignature.id, part.gmailPartId);
        return { status: "ALREADY_INGESTED", attachment: existingBySignature };
      }
    }

    const bytes = await downloadAttachmentBytes(part);
    const sha256Hash = computeSha256Hex(bytes);

    // Segunda barreira de idempotência: attachmentId do Gmail não é uma
    // identidade estável entre leituras. Se o mesmo conteúdo já existe no
    // mesmo e-mail, reutiliza a linha canônica e não cria novo objeto/registro.
    const existingByHash = await findExistingAttachmentByHash(supabase, projectId, emailId, sha256Hash);
    if (existingByHash) {
      await recordPartId(supabase, existingByHash.id, part.gmailPartId);
      return { status: "ALREADY_INGESTED", attachment: existingByHash };
    }

    const storagePath = buildEmailAttachmentStoragePath({
      projectId,
      emailId,
      gmailAttachmentId: part.gmailAttachmentId,
      originalFileName: part.originalFileName,
    });
    const storageBucket = "project-documents";

    // upsert:false — nunca sobrescreve um objeto existente silenciosamente.
    const { error: uploadError } = await supabase.storage
      .from(storageBucket)
      .upload(storagePath, bytes, { contentType: part.mimeType, upsert: false });

    if (uploadError && !uploadError.message.toLowerCase().includes("already exists")) {
      throw new Error(`Falha ao salvar anexo no Supabase Storage: ${uploadError.message}`);
    }

    const { data: insertedData, error: insertError } = await supabase
      .from("email_attachments")
      .insert({
        project_id: projectId,
        email_id: emailId,
        gmail_message_id: gmailMessageId,
        gmail_thread_id: gmailThreadId,
        gmail_attachment_id: part.gmailAttachmentId,
        original_file_name: part.originalFileName,
        mime_type: part.mimeType,
        file_size_bytes: bytes.length,
        sha256_hash: sha256Hash,
        storage_bucket: storageBucket,
        storage_path: storagePath,
        received_at: receivedAt,
      })
      .select("*")
      .single();

    if (insertError) {
      // Corrida concorrente: outra execução já inseriu entre a checagem
      // e este insert — nunca duplica, devolve a linha real.
      if (insertError.code === "23505") {
        const raceExisting = await findExistingAttachment(supabase, projectId, emailId, part.gmailAttachmentId);
        if (raceExisting) {
          return { status: "ALREADY_INGESTED", attachment: raceExisting };
        }
      }
      throw new Error(`Falha ao gravar metadata do anexo: ${insertError.message}`);
    }

    const attachment = mapRow(insertedData as EmailAttachmentRow);
    await recordPartId(supabase, attachment.id, part.gmailPartId);

    await writeAttachmentAudit(
      supabase,
      projectId,
      attachment.id,
      `Anexo "${part.originalFileName}" (${part.mimeType}, ${bytes.length} bytes) ingerido do e-mail ${emailId}.`
    );

    return { status: "INGESTED", attachment };
  } catch (error) {
    return {
      status: "FAILED",
      gmailAttachmentId: part.gmailAttachmentId,
      originalFileName: part.originalFileName,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** Nunca lança — cada parte resolve com seu próprio resultado, uma falha isolada nunca impede as demais. */
export async function ingestEmailAttachmentsForMessage(
  supabase: SupabaseClient,
  input: IngestEmailAttachmentsInput
): Promise<IngestAttachmentResult[]> {
  const { parts, ...rest } = input;

  const signatureCounts = new Map<string, number>();
  for (const part of parts) {
    const signature = partSignature(part);
    signatureCounts.set(signature, (signatureCounts.get(signature) ?? 0) + 1);
  }

  const results: IngestAttachmentResult[] = [];
  for (const part of parts) {
    results.push(await ingestSinglePart(supabase, rest, part, signatureCounts.get(partSignature(part)) === 1));
  }
  return results;
}
