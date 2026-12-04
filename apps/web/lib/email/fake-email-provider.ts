// Determinístico, sem rede/I/O real — deliberadamente sem "server-only"
// para ser testável tanto pelo bundler do Next.js quanto por um script
// Node standalone (mesmo padrão de apps/web/lib/ai/providers/fake-provider.ts).

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { EmailSendError, type EmailProvider, type SendEmailInput, type SendEmailResult } from "./email-provider";
import { applyVeraEmailHeader } from "./branding/vera-email-header";
import { assertOnlyRecipient } from "./only-recipient-guard";
import { assertPilotMimeRecipients } from "./project-pilot-profile";
import { prepareOutboundMessage } from "./outbound-routing";
import { resolveGmailPilotIdentityConfig } from "./gmail-pilot-credentials";
import { buildMimeMessage } from "./mime-message";

const FAKE_SENDER_ADDRESS = "dev-fake-sender@axion.local";

// Convenção somente de teste: enviar para este endereço força
// EmailSendError, permitindo exercitar o caminho de falha através da
// orquestração completa (via harness HTTP), sem nenhuma opção de config
// exposta em produção. Não tem nenhum efeito no GmailEmailProvider.
export const FAKE_FORCED_FAILURE_RECIPIENT = "smoke-forced-failure@fake.axion.local";

export interface FakeEmailProviderOptions {
  // Permite simular falha de envio em testes diretos, sem depender de rede.
  shouldFail?: (input: SendEmailInput) => boolean;
  // Observa o input JÁ guardado (o que o provider real enviaria) — só para
  // testes verificarem headers como Reply-To; nunca usado em produção.
  onGuardedInput?: (input: SendEmailInput) => void;
  // Quando true, exige as MESMAS credenciais por remetente do provider real (resolveGmailPilotIdentityConfig).
  requireSenderCredentials?: boolean;
  credentialEnv?: Record<string, string | undefined>;
}

// Nunca envia rede. IDs sintéticos derivados deterministicamente de
// correlationId (nunca Math.random) para manter os testes reprodutíveis.
export class FakeEmailProvider implements EmailProvider {
  private readonly shouldFail?: (input: SendEmailInput) => boolean;
  private readonly onGuardedInput?: (input: SendEmailInput) => void;
  private readonly options: FakeEmailProviderOptions;

  constructor(options: FakeEmailProviderOptions = {}) {
    this.options = options;
    this.shouldFail = options.shouldFail;
    this.onGuardedInput = options.onGuardedInput;
  }

  async send(input: SendEmailInput): Promise<SendEmailResult> {
    // Checado sobre o `input` bruto (nunca o resultado do guard) — a
    // convenção de falha simulada é sobre a intenção original do
    // chamador do teste, independente do modo piloto estar ativo.
    if (input.to === FAKE_FORCED_FAILURE_RECIPIENT || this.shouldFail?.(input)) {
      throw new EmailSendError("FakeEmailProvider: falha simulada.");
    }

    // Obrigatório e incondicional para qualquer envio que não seja a
    // falha simulada acima — mesma trava aplicada em GmailEmailProvider,
    // para que os testes exerçam exatamente a mesma transformação real.
    const routing = prepareOutboundMessage(input);
    const guardedInput = assertOnlyRecipient(applyVeraEmailHeader(routing.input), undefined, undefined, routing.to);
    // Mesma regra do transporte real: sem credencial própria do remetente resolvido a mensagem NÃO sai (nunca por outra identidade).
    if (routing.routed && this.options.requireSenderCredentials) {
      try {
        resolveGmailPilotIdentityConfig(routing.sender as string, this.options.credentialEnv ?? process.env);
      } catch {
        throw new EmailSendError("FakeEmailProvider: identidade do remetente do piloto não configurada — envio bloqueado antes de qualquer chamada de rede.");
      }
    }
    // Mesma conferência do transporte real: MIME montado com o remetente do piloto, Para único, sem Cc/Bcc.
    if (routing.routed) {
      assertPilotMimeRecipients(buildMimeMessage(guardedInput, routing.sender as string, "<fake.axion.local>", { displayName: routing.senderDisplayName }), routing.sender as string, routing.to as string, routing.cc);
    }
    this.onGuardedInput?.(guardedInput);

    const digest = createHash("sha256").update(guardedInput.correlationId).digest("hex");
    // Caixa de CAPTURA (homologação local): só quando ACC_EMAIL_CAPTURE_DIR está definida. Grava a mensagem JÁ guardada (o que sairia) em arquivo; nunca rede.
    const captureDir = process.env.ACC_EMAIL_CAPTURE_DIR?.trim();
    if (captureDir) {
      mkdirSync(captureDir, { recursive: true });
      const g = guardedInput as unknown as Record<string, unknown>;
      writeFileSync(path.join(captureDir, `${Date.now()}-${digest.slice(0, 12)}.json`), JSON.stringify({ capturedAt: new Date().toISOString(), provider: "FAKE", routed: routing.routed, to: routing.routed ? routing.to : g.to, cc: routing.routed ? routing.cc : g.cc, subject: g.subject, text: g.text, html: g.html, correlationId: g.correlationId, replyTo: g.replyTo }, null, 2));
    }

    return {
      provider: "FAKE",
      from: routing.routed ? (routing.sender as string) : FAKE_SENDER_ADDRESS,
      providerMessageId: `fake-message-${digest.slice(0, 16)}`,
      providerThreadId: `fake-thread-${digest.slice(16, 32)}`,
      messageIdHeader: `<fake-${digest.slice(0, 24)}@fake.axion.local>`,
      sentAt: new Date().toISOString(),
      ...(routing.routed ? { to: routing.to as string, cc: routing.cc } : {}),
    };
  }
}
