// Card do E-mail Corporativo (seção 14 do requisito) — mostra Google
// Workspace, caixas AXION de ingestão, domínio(s) cliente e
// participantes específicos separadamente (nunca mistura mailbox com
// participante). Status real derivado da configuração + conta
// vinculada — nunca da contagem de mensagens novas (ver
// resolve-integration-display-status.ts). Server component (só
// leitura) — edição real acontece nos painéis abaixo, já existentes.

import { IntegrationStatusBadge } from "@/components/shared/badges";
import { FeatureInfo } from "@/components/shared/feature-info";
import { TruncatedInlineList } from "@/components/shared/truncated-inline-list";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { resolveIntegrationVisualIdentity } from "./integration-visual-identity";
import { resolveEmailIntegrationDisplayStatus } from "@/lib/ui/resolve-integration-display-status";
import { formatDateTime } from "@/lib/labels";
import type { EmailAccount, ProjectEmailIngestionConfig } from "@/lib/email/inbound/ingestion-controls/types";
import type { IntegrationConfig, SourceDefinition } from "@axion/types";

// Horário de Brasília explícito (o servidor da Vercel roda em UTC).
function formatBrasilia(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const parts = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("day")}/${get("month")}/${get("year")} — ${get("hour")}:${get("minute")}`;
}

export function EmailIntegrationCard({
  source,
  config,
  accounts,
  health = null,
}: {
  source: SourceDefinition;
  config: ProjectEmailIngestionConfig | null;
  accounts: EmailAccount[];
  /** Estado real gravado pelo coletor (project_integrations EMAIL): falha vigente, detalhe e última verificação. */
  health?: IntegrationConfig | null;
}) {
  const identity = resolveIntegrationVisualIdentity("EMAIL");
  const Icon = identity.icon;

  const linkedAccount = accounts.find((account) => account.id === config?.emailAccountId) ?? null;
  const clientDomains = config?.domains.filter((domain) => domain.domainRole !== "AXION") ?? [];

  const status = resolveEmailIntegrationDisplayStatus({
    configEnabled: config?.enabled ?? null,
    hasEmailAccount: Boolean(config?.emailAccountId),
    hasClientDomain: clientDomains.length > 0,
    accountStatus: linkedAccount?.status ?? null,
    syncHealth: health ? { status: health.status, lastConnectionError: health.lastConnectionError ?? null } : null,
  });
  const activeFailure = health?.lastConnectionError && (health.status === "ATENCAO" || health.status === "ERRO") ? health : null;

  return (
    <Card className={identity.cardClassName}>
      <CardHeader className="flex-row items-center justify-between gap-4 space-y-0">
        <div className="flex items-center gap-2">
          <Icon className={`size-4 shrink-0 ${identity.iconClassName}`} aria-hidden="true" />
          <CardTitle className="flex items-center gap-1.5">
            {source.label}
            <FeatureInfo helpId="integracoes.integracoes.email-cartao" />
          </CardTitle>
        </div>
        <span className="inline-flex items-center gap-1.5">
          <IntegrationStatusBadge status={status} />
          <FeatureInfo helpId="integracoes.integracoes.status-fonte" />
        </span>
      </CardHeader>

      <CardContent className="flex flex-col gap-2 pt-0 text-sm text-muted-foreground">
        <p>{source.description}</p>

        {activeFailure ? (
          <div
            role="status"
            className={`rounded-md border p-2 text-xs ${activeFailure.status === "ERRO" ? "border-red-300 bg-red-50 text-red-900" : "border-amber-300 bg-amber-50 text-amber-900"}`}
          >
            {/* help-exempt: aviso de estado da sincronização; explicado em integracoes.integracoes.status-fonte */}
            <p className="font-semibold">{activeFailure.lastConnectionError}</p>
            {activeFailure.detail ? <p className="mt-1">{activeFailure.detail}</p> : null}
            {activeFailure.lastConnectionCheckAt ? (
              <p className="mt-1">Última verificação: {formatBrasilia(activeFailure.lastConnectionCheckAt)} (Brasília)</p>
            ) : null}
          </div>
        ) : null}

        <div className="mt-1 flex flex-col gap-1.5 rounded-md border bg-background/60 p-2">
          <p className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            Origem da fonte
            <FeatureInfo helpId="integration-origin" />
          </p>
          <dl className="grid gap-1.5 text-xs">
            <div>
              <dt className="text-muted-foreground">Sistema:</dt>
              <dd className="text-foreground">Google Workspace</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Caixas AXION de ingestão:</dt>
              <dd className="text-foreground">
                <TruncatedInlineList
                  items={config?.mailboxes.map((mailbox) => mailbox.mailboxAddress) ?? []}
                  emptyLabel="Nenhuma configurada"
                  moreLabel={(n) => `+ ${n} ${n === 1 ? "caixa" : "caixas"}`}
                />
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Domínio(s) cliente:</dt>
              <dd className="text-foreground">
                <TruncatedInlineList
                  items={clientDomains.map((domain) => domain.domain)}
                  emptyLabel="Nenhum configurado"
                  moreLabel={(n) => `+ ${n} ${n === 1 ? "domínio" : "domínios"}`}
                />
              </dd>
            </div>
            {config && config.participants.length > 0 ? (
              <div>
                <dt className="text-muted-foreground">Participantes específicos:</dt>
                <dd className="text-foreground">
                  <TruncatedInlineList
                    items={config.participants.map((participant) => participant.emailAddress)}
                    emptyLabel=""
                    moreLabel={(n) => `+ ${n} ${n === 1 ? "participante" : "participantes"}`}
                  />
                </dd>
              </div>
            ) : null}
            <div>
              <dt className="text-muted-foreground">Última sincronização:</dt>
              <dd className="text-foreground">{config?.lastSyncAt ? formatDateTime(config.lastSyncAt) : "Ainda sem sincronização"}</dd>
            </div>
          </dl>
        </div>
      </CardContent>
    </Card>
  );
}
