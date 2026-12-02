# Incidente — Gmail Inbound Sync com HTTP 429 (01/12/2026)

## Fatos

- Workflow `Gmail Inbound Sync` (`.github/workflows/gmail-inbound-sync.yml`), disparado pelo pg_cron `acc-gmail-sync`
  (jobid 6, `1-59/15 * * * *`).
- Última execução bem-sucedida: run 46574488509, 01/12 04:16 UTC (01:16 BRT).
- Primeira falha: run 46576297180, 01/12 04:31 UTC (01:31 BRT). Do início das falhas até a contenção foram **40 execuções
  com falha**, todas no commit 9022517f. A `main` só recebeu commits de documentação desde 9c6de03a, então o código não mudou.
- Erro: `GaxiosError: User-rate limit exceeded.  Retry after <ISO>` (HTTP 429, `rateLimitExceeded`, `RESOURCE_EXHAUSTED`).
  Exemplo: run 46665409002, às 14:17:24 UTC, recebeu `Retry after 2026-12-01T14:32:24.432Z`.
- A primeira falha ocorreu no **worker de anexos**: o sync incremental concluiu com 0 candidatas, e depois disso o worker
  recebeu 429 em `attachments.get` e em 27 `messages.get` seguidos. Nas falhas seguintes, o 429 já vinha no primeiro
  `getProfile`.
- Execuções bem-sucedidas anteriores (por exemplo, 46574488509, 46572682332 e 46434317326) mostram o worker
  **reprocessando sempre as mesmas mensagens**: `scanned 34, processed 30, attachmentsSeen 129, attachmentsIngested 0`.

## Causa

1. **Origem do excesso: o worker de anexos (`scripts/gmail-ata-ingestion-worker.mjs`).**
   - A cada 15 min, o worker relê as 34 mensagens candidatas (relatórios semanais e assuntos com "ata/reunião") e baixa
     de novo todos os anexos.
   - A checagem de idempotência antes do download usa o `gmail_attachment_id`, e o Gmail devolve um id diferente a cada
     leitura. O próprio código já registrava isso.
   - Assim, o anexo era baixado e só depois descartado pelo SHA-256.
   - Volume medido no banco: **140 anexos distintos, ~193 MB por execução e ~18 GB por dia** de conteúdo que já existia.
   - Essa é uma **inferência forte**, a partir das contagens dos logs, do código e das medições no banco. O Google não
     informa qual consumo esgotou a cota.
2. **Perpetuação do bloqueio.**
   - Cada chamada feita antes do horário de `Retry after` renova o bloqueio. O pg_cron dispara a cada 15 min, e o
     bloqueio informado também era de 15 min.
   - O gaxios repetia o 429 automaticamente: **4 requisições por recusa**, medidas com um servidor local.
   - O worker continuava chamando a API para as mensagens seguintes.
   - Com tudo isso, o bloqueio nunca expirava.

## Contenção (01/12/2026 14:22 UTC)

- `cron.alter_job(6, active := false)`, registrado na auditoria `26b6b0e7-9e5a-4b27-8210-32e920d3da9e`
  (`SCHEDULER_JOB_DEACTIVATED`).
- O `schedule` de reserva do GitHub continua `skipped`, porque `ACC_SCHEDULER_PG_CRON_ENABLED=true`.
- Preservados: cursores (`last_sync_at`), mensagens, anexos, autorizações, tokens e as demais integrações. Nenhum token
  foi revogado e nenhuma nova autorização foi pedida: não há evidência de falha de autenticação.

## Requisições por execução (antes × depois)

| Item | Antes | Depois |
|---|---|---|
| `getProfile` + `messages.list` do sync | 2 por execução | 2 por execução; zero durante a espera |
| Recusa 429 repetida automaticamente pelo gaxios | 3 repetições (4 requisições, medido) | 0 |
| `messages.get` do worker | 34 por execução | 34 por execução (somente metadados das partes) |
| `attachments.get` do worker | ~129 a 140 por execução (~193 MB) | 0 para anexos já ingeridos; só anexos novos |
| Chamadas após a primeira recusa | ~28 (todas as mensagens seguintes) | 0 (a execução para) |
| Execuções durante o bloqueio | 1 a cada 15 min, cada uma renovando o bloqueio | encerram sem chamar o Google |

## Estado por caixa e circuit breaker

O estado fica em `audit_log_entries`, append-only, sem migration. Ele é gravado só nas transições.

- `GMAIL_RATE_LIMIT_BACKOFF` registra a falha, com o detalhe em JSON:
  - `state`, `kind`, `httpStatus`, `reasons`, `operation`;
  - `lastAttemptAt`, `googleRetryAfter`, `nextAttemptAt`, `consecutiveFailures`.
- `GMAIL_MAILBOX_RECOVERED` registra o primeiro sucesso depois de uma falha.
- O escopo é por caixa (`entity_id` = endereço da caixa). Uma cota compartilhada do projeto Google
  (`dailyLimitExceeded` ou `quotaExceeded`) grava `*` e vale para todas as caixas.

Estados derivados:

| Estado | Quando |
|---|---|
| `OPERACIONAL` | nenhuma falha desde a última recuperação |
| `LIMITADO_TEMPORARIAMENTE` | primeira recusa por cota ou indisponibilidade, ainda dentro da espera |
| `AGUARDANDO_RETRY` | duas ou mais falhas consecutivas, ainda dentro da espera |
| `EM_RECUPERACAO` | a espera terminou; a próxima execução faz uma tentativa controlada |
| `FALHA_AUTENTICACAO` | 401 ou `invalid_grant` |
| `FALHA_OPERACIONAL` | 403 de permissão ou outra falha |

Espera até a próxima tentativa: vale o **maior** entre o horário informado pelo Google (mais 2 min de margem) e o backoff
exponencial com jitter, sempre limitado a 24 h.

- O backoff exponencial vai de 15 min a 6 h (15 min, 30 min, 1 h, 2 h, 4 h, 6 h) e o jitter acrescenta até 20%.
- O horário do Google pode vir no corpo do erro ("Retry after"), no cabeçalho `Retry-After` em segundos ou no mesmo
  cabeçalho como data HTTP.

Durante a espera:
- **Cota, indisponibilidade do Google ou tempo esgotado:** o job encerra com saída 0 e um aviso. É uma pausa esperada,
  já registrada.
- **Autenticação, permissão ou falha operacional:** o job continua falhando de forma visível (saída 1), também sem
  chamar o Google. Falhas que exigem ação humana não são mascaradas.

## Painel e notificação

- **Painel.** O coletor grava no cartão EMAIL de `project_integrations`:
  - `status` ATENCAO para cota, servidor ou tempo esgotado, e ERRO para autenticação ou permissão;
  - uma mensagem **estável** em `last_connection_error`, como "GMAIL TEMPORARIAMENTE LIMITADO PELO GOOGLE — RETOMADA
    AUTOMÁTICA PROGRAMADA.";
  - `detail` com o estado, a última tentativa e a próxima tentativa em horário de Brasília, o HTTP, o motivo e as falhas
    consecutivas;
  - `last_connection_check_at`.
- **Sucesso.** Limpa o aviso e volta a CONECTADO.
- **Exibição.** O status do e-mail (cartão de Integrações e painel executivo) passa a considerar essa saúde real e não
  mostra mais "Ativo" com falha vigente.
- **Notificação.** A rota `system-health` agrupa por impressão digital (`source_type|status|mensagem`). Como a mensagem
  é estável:
  - o mesmo incidente gera **um** e-mail, e não um por tentativa;
  - um agravamento (por exemplo, passar a falha de autenticação) gera um novo.
- **Destinatários.** Diretoria (reynaldo@), com cópia de controle para crm@. A Carla não recebe.

## Correção (branch `fix/gmail-rate-limit`)

- **Deduplicação antes do download** (`apps/web/lib/email/attachments/ingest-email-attachments.ts`).
  - Um anexo já ingerido no mesmo e-mail é reconhecido pela assinatura nome + tipo + tamanho declarado pelo Gmail,
    sem chamada ao Google.
  - Se a assinatura for ambígua dentro da mensagem, o caminho antigo continua valendo: download e SHA-256.
- **Portão de cota** (`scripts/lib/gmail-rate-limit.mjs`).
  - O primeiro 429 (ou 403 `rateLimitExceeded`) grava `GMAIL_RATE_LIMIT_BACKOFF` em `audit_log_entries`, sem migration.
    O registro leva o horário informado pelo Google mais 2 min de margem, com teto de 24 h.
  - Enquanto o horário não passar, o sync e o worker encerram **sem nenhuma chamada ao Google**, com saída 0 e aviso.
  - O portão é por caixa.
- **Parada imediata.** O sync e o worker interrompem a execução na primeira recusa, sem outras mensagens nem outros anexos.
  O cursor não avança.
- **Retentativa automática do gaxios.** Ficou só para 408 e 5xx; o 429 deixou de ser repetido.
- **Medição.** O resumo do worker passa a mostrar `attachmentsDownloaded`. Depois do merge, o esperado é 0 para os anexos
  já existentes.
- **Testes.** `scripts/test-gmail-rate-limit.mjs` tem 34 verificações. A suíte `test-gmail-ata-processing` (16) e a
  suíte local de `test-email-attachments` (4) continuam passando.

## Retomada (depois do merge na `main`)

1. Confirmar que o horário de `Retry after` passou. O último informado foi 14:32:24 UTC; sem chamadas desde a pausa, o
   bloqueio deve expirar sozinho.
2. Religar com `select cron.alter_job(6, active := true);` e registrar a auditoria `SCHEDULER_JOB_REACTIVATED`.
3. Acompanhar a primeira execução:
   - o `getProfile` deve passar;
   - o worker deve mostrar `0 anexo(s) baixado(s) do Gmail` para as 34 mensagens já processadas.
   - Se ainda houver downloads, eles devem cair ao longo das execuções seguintes, sem novo 429.
4. Se vier novo 429, o portão segura as execuções seguintes sem chamar o Google, e o workflow registra uma única falha
   visível.

## Pendências conhecidas

- **E-mail de recuperação.** Não foi implementado. A recuperação fica registrada na auditoria (`GMAIL_MAILBOX_RECOVERED`)
  e o painel volta a CONECTADO, mas a rota `system-health` só envia incidentes.
- **Frequência da supervisão.** A rota `system-health` roda uma vez por dia (10:30 UTC). A proposta de 15 min está em
  `docs/homologacao/ACC_retencao_historicos_e_frequencia_watchdog_20261127.md`.
- **Conflito com a #250.** As duas alteram a linha `ADMIN_RECIPIENTS`: a #250 deixa só reynaldo@, esta branch deixa
  reynaldo@ e crm@. No merge, manter reynaldo@ e crm@.

## Revisão final (commit 142691f5)

- **Identidade de anexo.** Nome, tipo e tamanho iguais não provam que é o mesmo documento. O download só é dispensado
  quando o anexo é da mesma mensagem de origem, a assinatura (nome + tipo + tamanho) é única dentro dela, o tamanho
  declarado é maior que zero e há exatamente um conteúdo (SHA-256) gravado para ela. Em qualquer outro caso baixa e
  compara o conteúdo. Documentos distintos com metadados idênticos nunca são descartados (3 testes).
- **Horário do Google é soberano.** O teto interno de 24 h limita só o backoff exponencial; se o Google pedir mais, a
  próxima tentativa nunca é anterior ao "Retry after".
- **Recuperação.** Quando a integração volta a CONECTADO sem erro, o incidente aberto é encerrado e a Diretoria
  (reynaldo@, cópia crm@) recebe UMA confirmação. Incidente nunca notificado, ou notificado há mais de 30 dias, é
  encerrado sem e-mail (nenhum alerta histórico dispara).
- **Participantes.** CONEXÃO/COLETA refletem a falha ("Coleta interrompida"). reynaldo@, sem controle individual, é
  avaliado pela execução real do coletor. Aceites de Carlos e Jaime continuam PENDENTES: nada foi registrado em nome deles.
- **Pendência de modelo.** Persistir o partId do anexo exigiria migration (`email_attachments.gmail_part_id`); não feita.

## Compatibilidade com `feat/gmail-por-caixa` (b3da940a)

- A coleta por caixa dispara um processo de `gmail-inbound-sync.mjs` por caixa, então o estado persistente (chave = caixa)
  continua valendo sem mudança. O orquestrador `gmail-multi-mailbox-sync.mjs` chama `messages.list` direto, sem o gate:
  ao integrar, deve consultar `readMailboxState` antes de cada caixa e usar `GMAIL_RETRY_CONFIG`.
- Merge de teste (`git merge-tree`): um único conflito textual, em `scripts/gmail-inbound-sync.mjs`
  (`scripts/test-scripts.list` mescla sozinho). A branch depende de uma migration (20261214100000), que não é do escopo
  do 429. Ordem recomendada: publicar o 429 primeiro, depois rebasear a coleta por caixa e resolver o conflito.

## Rollback

- Código: reverter o merge da branch.
- Agendador: `select cron.alter_job(6, active := false);`
