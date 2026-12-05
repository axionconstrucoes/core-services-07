# RELATÓRIO DA MADRUGADA — ACC (05/12/2026, ~03h–04h UTC)

Checkpoint operacional: deploy `dpl_ABj3JaSktmv5xReGQknH8R81MrHN`, commit `3e2f4d3feb1f10bf53911e5901f075b90a23fd90`, alias `acc.axion.com.br`. **Nenhum redeploy repetido.**
Banco de produção auditado: Supabase `plbcvwostmdmdmrziwmd` (identificado pela `NEXT_PUBLIC_SUPABASE_URL` de Production). **Tudo em produção foi somente leitura.**
Alterações: apenas no worktree local `C:\VIBE\PROJETOS\axion-ks-regressao` (branch `test/kill-switch-regressao`, sem commit, sem push, sem PR).

## 0. Invariantes verificados (03:28–03:40 UTC)
| Item | Estado |
|---|---|
| `ACC_ALERT_KILL_SWITCH` | `true` (último update 25/11) |
| `ACC_SSMA_EMAIL_EXTRA_ACTIONS_ENABLED` | `false` |
| `ACC_PILOT_SINGLE_ALERT_CASE_ID` / `_RECIPIENT_ID` | **ausentes** (60 envs em Production, nenhum com "SINGLE") |
| Limites | 10/hora, 30/dia |
| pg_cron | ativos 6, 8, 9, 10, 12, 13; desativados 1, 2, 3, 4, 5, 7, 11, 14 (job 1 `acc-risk-alerts` desligado) |
| Outbox | 37 linhas; 1 PENDING (caso A `e91b28e3…`, 0 tentativas, `updated_at` = `created_at` 02:43:05); 0 mudanças desde então |
| Casos B, C, D | OPEN, 0 linhas de outbox. **Caso A2 não existe.** |
| Último e-mail de alerta real | 18/11/2026 (`risk_alert_outbox.sent_at`); 0 e-mails de saída nas últimas 12 h |

## 1. Caminhos de envio até o provedor final
**Conclusão: existe um único ponto de saída.** Evidência (código em `3e2f4d3` + testes novos):
- `new GmailEmailProvider()` só em `lib/email/get-email-provider.ts`, que sempre devolve `GovernedEmailProvider`. Nenhum SMTP, Resend, SendGrid, Mailgun, SES ou Postmark em `apps/web`. A API `messages/send` do Gmail só em `gmail-email-provider.ts`.
- `admitAlertSend` avalia, nesta ordem: configuração inválida → **kill switch** → emissor sem governança → tipo desconhecido → fonte/tipo/projeto habilitados → limites. Kill switch vem antes de tudo, inclusive de prioridade CRITICAL.
- Emissores (todos com `governance:` do catálogo de 23 tipos): alertas de risco (imediato, escalonamento, digest, encaminhamento, retorno, parecer, confirmação), envio único, resumo semanal, alerta/lote contratual, escalonamento SLA, solicitação de ação, SSMA (acidente, notificação de campo), saúde do sistema, impacto de versão (Construmanager), autorização de e-mail, confirmação de resposta, consulta a especialista, lembrete de entregável, alertas de cronograma e diário.
- **Edge Functions: nenhuma** (`list_edge_functions` vazio).
- **SQL/pg_net:** o banco não envia e-mail. As funções `acc_scheduler_dispatch_workflow` (POST `workflow_dispatch` em `api.github.com/.../actions/workflows/<arquivo>/dispatches`) e `acc_scheduler_call_route` (GET em rota Vercel `/api/cron/*`) são `SECURITY DEFINER`, usam segredos do vault e só atuam sobre alvos cadastrados em `acc_scheduler_heartbeats` (8 workflows, 4 rotas). Cada alvo é disparado por um job pg_cron — os desativados não disparam.
- **Funções de aceitação de política** (`ensure_current_policy_acknowledgement`, `get_policy_acknowledgement_send_context`, `register_policy_acknowledgement_email_sent`): **só registro** (sem HTTP/SMTP; o casamento com "resend" era nome de coluna/estado). `anon` não executa; `authenticated` sim. Sem chamador no código do repositório. Houve **1 e-mail em 25/08/2026**, nunca mais.
- **Ressalva:** a saída real depende de `AXION_EMAIL_PROVIDER=gmail` + credenciais; o valor é `sensitive` e não foi lido.

### Caminhos que o kill switch NÃO cobre (por construção)
1. **E-mails do Supabase Auth** (ver §2).
2. Qualquer envio manual fora do app (Gmail do usuário, scripts externos, conectores) — fora do escopo do código.

## 2. Supabase Auth — independência dos alertas ACC
- O app usa **apenas Google OAuth** (`signInWithOAuth`, `app/login/google-signin-button.tsx`). Não há `inviteUserByEmail`, `resetPasswordForEmail`, `signInWithOtp`, `generateLink` nem `auth.admin.*` em `apps/web`.
- Banco: 87 usuários (79 com identidade `email`, 8 `google`). **Último e-mail do Auth: 26/08/2026** (1 recuperação). 0 confirmações, 0 convites via Auth.
- Independência funcional: o Auth envia pelo mailer do próprio Supabase; **não passa pelo `GovernedEmailProvider`, não é afetado pelo kill switch e não depende das credenciais Gmail do ACC.** Logo, o kill switch **não** bloqueia um e-mail de recuperação de senha disparado pelo painel/API do Supabase.
- **Não verificável por MCP:** SMTP customizado, templates e se "Allow new users to sign up / Confirm email" estão ligados no painel do Supabase de produção. **PENDÊNCIA** (conferir no painel: Authentication → Providers → Email; Settings → SMTP).

## 3. Estado efetivo dos workflows no GitHub (API pública; repo `axionconstrucoes/core-services-07` é público)
30 workflows. **`disabled_manually` (7):** `alert-reminders`, `contract-alert-batches`, `ssma-notifications`, `document-processing-worker`, `mpp-document-worker`, `gmail-owner-mailbox-sync`, `ssma-drive-photo-sync`. Demais ativos.
- **`alert-reminders.yml` (cron `*/30`) e `contract-alert-batches.yml` (cron quarta 10:10 UTC) não têm a guarda `ACC_SCHEDULER_PG_CRON_ENABLED` nem job equivalente no pg_cron.** Hoje estão **desabilitados**. Se alguém os reabilitar: as rotas passam pelo governador (**kill switch os bloqueia**), têm `concurrency` sem cancelamento (sem sobreposição) e **não há duplicidade com pg_cron** (não existem heartbeats para eles).
- Guardas funcionam: `gmail-inbound-sync` teve 2 execuções por `schedule` nas últimas 100 runs, ambas `skipped`; as 62 restantes foram `workflow_dispatch` (pg_cron).
- `pilot-single-alert.yml`: só manual, só `main`; 7 execuções (21:12, 23:53–23:56, 02:35 [falha], 02:42 UTC de 04–05/12), nenhuma desde as 02:42.
- **Limitações:** a consulta lista as **100 execuções mais recentes de 685** desde 28/11 (contagens de "0 execuções" valem só para essa janela; o estado `disabled_manually` é autoritativo). As *repository variables* (`ACC_SCHEDULER_PG_CRON_ENABLED`, `ACC_WEEKLY_REPORTS_ENABLED`) exigem autenticação (HTTP 401) e **não foram lidas**; o efeito delas é inferido pelas execuções `skipped`.

## 4. Quando a linha PENDING do caso A poderia ser processada
Linha `e91b28e3…`: PENDING, `attempt_count=0`, `last_error=null`, sem `claimed_at`/`sent_at`/`provider_message_id`/`email_id`.
- **Ciclo normal de alertas (`/api/cron/risk-alerts`, job 1):** **nunca**, mesmo com kill switch desligado. Casos com título `[TESTE PILOTO]` ou referência `TESTE-PILOTO*` são barrados por `isPilotTestCaseSendBlocked` (fail-closed) a menos que a chave de idempotência esteja em `pilotSingleArmedKeys`, que só existe na execução do envio único.
- **Envio único (`pilot-single-alert.yml`, `mode=send`, `confirm=ENVIAR-UMA-VEZ`)** exige **todas**: (1) `ACC_PILOT_SINGLE_ALERT_CASE_ID` = id do caso e `…_RECIPIENT_ID` = destinatário, na Vercel, **com redeploy**; (2) kill switch `false`/ausente **e** governador permitindo (fonte `RISCO` em `ACC_ALERT_ENABLED_SOURCES`, projeto em `ACC_ALERT_ENABLED_PROJECTS`, folga em hora/dia); (3) guardas do piloto (To/Cc/From, allowlist, `axion@` bloqueada); (4) **elegibilidade da linha.**
- **Na `main` (`3e2f4d3`), o item (4) falha para a linha do caso A:** `isPreNetworkRetryable` exige `last_error` com o marcador "antes de qualquer chamada de rede"; o adiamento pelo governador ocorre **antes da reivindicação** e não grava erro. Resultado previsto: `JA_EXISTE`, **linha presa** — nem religar o kill switch a enviaria. (Inferência por leitura de código; não foi executado em produção.)
- Desligar o kill switch **não** libera sozinho o caso A; mas afeta **todos** os envios automáticos (§6).

## 5. Solução definitiva proposta para o caso A (sem alterar a linha)
**Correção (implementada localmente, não publicada):** `isPreNetworkRetryable` passa a aceitar também linha com `attempt_count = 0` + `last_error` nulo/vazio + nenhum indício de entrega. Justificativa: a reivindicação (lease) é o único passo que incrementa `attempt_count` e precede o envio; `attempt_count=0` prova que a linha **nunca chegou à rede**. A reentrada continua exigindo armamento (caso+destinatário), passa de novo pelo governador, reaproveita a **mesma linha e a mesma chave** (sem duplicar), e qualquer dúvida (erro sem marcador, tentativas≥1, SKIPPED/FAILED/SENT, outro caso/destinatário) permanece `JA_EXISTE`.
Caminhos (decisão do dono):
- **A (recomendado, auditável): publicar a correção** (PR → CI → merge → redeploy) e, na janela de teste, reenviar o **caso A original**: mantém a trilha única e prova o comportamento de linha adiada.
- **B (mais rápido, sem deploy):** criar o caso **A2** (nova linha/chave) e manter a PENDING do A como evidência; encerrá-la depois por decisão registrada (padrão já usado em `252996dc…`: `SKIPPED_BY_OPERATOR…`). Custo: uma linha PENDING órfã (inofensiva: barrada pelo ciclo).
- **Rejeitado:** editar a linha à mão (grava marcador/`last_error` no banco) — sem trilha de auditoria e fere "não alterar a linha".

## 6. Procedimento seguro de janela de envio (para quando o dono autorizar)
Ordem e verificações: (1) confirmar jobs 1/2 desligados e workflows `disabled`; (2) armar `CASE_ID`+`RECIPIENT_ID` + redeploy + conferir; (3) `ACC_ALERT_KILL_SWITCH=false` + redeploy — **a partir daqui qualquer caminho governado pode enviar**; manter `ACC_ALERT_ENABLED_SOURCES`/`PROJECTS` restritos; (4) disparar `dryRun` e depois `mode=send` **uma única vez**; (5) **imediatamente** `ACC_ALERT_KILL_SWITCH=true` + remover as variáveis + redeploy; (6) conferir outbox/auditoria. Limite de risco: janela mínima, jobs de envio desligados. **Opção futura (não implementada, muda semântica de segurança):** permitir apenas o tipo `RISK_PILOT_SINGLE` sob kill switch — exige decisão explícita.

## 7. Idempotência / duplicidade de `alert-reminders` e `contract-alert-batches`
- `contract-alert-batches`: reivindicação atômica por RPC `claim_contract_alert_batch_events` + tabela `contract_alert_batch_dispatch_claims` (estado `CLAIMED`→enviado); eventos já em lote são excluídos; execuções concorrentes ganham `eventsSkippedAsConcurrentClaim`. Há 6 lotes SENT e 9 RESPONDED.
- `alert-reminders`: envia no máx. UM lembrete por alerta por execução, com `idempotencyKey`/`dedupKey` por mensagem (`delivery-item-reminder-mailer.ts`). **Não li a persistência de estado do lembrete em profundidade** — fica como verificação pendente antes de reabilitar o workflow.
- Duplicidade entre agendadores: nenhuma hoje (workflows desabilitados e sem job pg_cron). Risco só surgiria se alguém criar um job pg_cron para essas rotas **e** reabilitar o workflow sem guarda — o teste novo falha se o inventário mudar.

## 8. Gmail Sync e respostas (somente leitura)
- Job 6: 96/96 execuções `succeeded` em 24 h; auditoria: 96 "Sincronização incremental" + 96 "GMAIL_PER_MAILBOX_PLAN"; último 03:32 UTC: **0 novas, 0 duplicadas, 0 rejeitadas**. Só `reynaldo@` é lida; `carlos.evandro@`, `corazza@`, `jaime.ramos@` PULADAS (`SEM_REGISTRO_DE_CONTROLE`, `ACEITE_INDIVIDUAL_PENDENTE_OU_AUSENTE`; Carlos também `FORA_DA_LISTA_DA_OBRA`).
- Job 13 `acc-replies`: 11/11 `succeeded` em 24 h; `email_reply_inbound_log` = 0 registros (nunca houve resposta recebida), `email_reply_confirmations`/`email_specialist_consultations` vazias → **o fluxo de respostas ainda não foi exercitado em produção** (é o objetivo dos testes A2/B/C/D).
- Job 12 `acc-system-health`: 96/96 `succeeded`; `acc_system_health_alert_deliveries` = 0 (nunca enviou alerta técnico).
- 4 registros históricos de auditoria com mojibake (`SincronizaÃ§Ã£o…`): tratados por `normalizeLegacyMojibake`.

## 9. Página Auditoria (9 filtros)
- Filtros: Projetos e versões, Atas, Relatórios e RDO, Medições, E-mails, Ações e SLA, SSMA/ESG, Integrações e falhas, Segurança e permissões (+ "Todos" e "Não catalogados" condicional) e parâmetros `de/ate/responsavel/q/pagina`.
- `test-auditoria-filtros.mjs`: **16/16 OK** (catálogo, tradução, Brasília, paginação sem corte de 1.000, palavra-chave, isolamento por projeto, regressão 04/12).
- Código novo vs. catálogo: 25 códigos recentes testados com o classificador real — **nenhum cai em "Não catalogados"**; 3 sem tradução em português (`SCHEDULER_JOB_ACTIVATED`, `RISK_ALERT_TEST_CASE_CREATED`, `GMAIL_PER_MAILBOX_PLAN` — 227 registros). **Corrigido localmente** (3 linhas em `audit-catalog.ts`).
- **Ainda não homologado (precisa do navegador autenticado, não feito):** renderização real com 4.519+ registros, desempenho, permissões de acesso à rota, combinação de filtros na UI e supervisão de falhas. Roteiro em `ROTEIRO_RETOMADA_PILOTO_WEG.md` §3.

## 10. Alterações locais (worktree `axion-ks-regressao`)
| Arquivo | Mudança |
|---|---|
| `apps/web/lib/risk-alerts/run-pilot-single-alert.ts` | `isPreNetworkRetryable` aceita linha adiada (0 tentativas, sem erro/entrega) |
| `scripts/test-pilot-single-alert.mjs` | +3 testes (linha adiada; regra estreita; **regressão do caso A ponta a ponta**) → 26 OK |
| `scripts/test-kill-switch-all-paths.mjs` | **novo**, 33 OK: 23 tipos × (normal, CRITICAL), sem governança, tipo desconhecido, config inválida, portão de capacidade, sanidade positiva, estrutura (sem transporte alternativo, ponto único, `governance:` em todo emissor, rotas cron), inventário de workflows agendados |
| `apps/web/lib/audit/audit-catalog.ts` | 3 traduções |
| `package.json` | novo teste incluído em `test:email` |
Validação: `test-kill-switch-all-paths` 33/33; `test-alert-send-governor` 23/23; `test-pilot-single-alert` 26/26; `test-auditoria-filtros` 16/16; `tsc --noEmit` exit 0; eslint no arquivo alterado sem erros. **Verificação de mutação:** sem a correção, os 3 testes novos do caso A falham (23 OK/3 FAIL). Não foram rodadas as suítes completas (`npm test`, `test:email`, `test:sql`) nem `next build`.

## 11. Pendências e bloqueios
1. Repository variables do GitHub e SMTP/templates do Supabase Auth (§2, §3): exigem acesso autenticado.
2. Homologação em navegador da página Auditoria (§9).
3. Suítes completas e build antes de qualquer PR.
4. `acc-replies` ativo + `weekly-schedule-email-ingestion` via `workflow_dispatch`: confirmar que a fase `replies` não chama `/api/cron/risk-alerts` (o job `alerts` só roda com `ACC_SCHEDULER_PG_CRON_ENABLED != 'true'`; não verificado o valor da variável).
5. `ACC_PROJECT_PILOT_DESTINATION` (repositório) citada como `axion@axion.com.br` no plano de 04/12 — conferir antes de qualquer disparo.
6. O texto do pedido foi cortado no item 11 ("Executar testes e…"); a parte final não foi recebida.

## 12. Decisões que dependem do dono
(a) Caminho A (publicar correção) ou B (caso A2). (b) Autorizar PR da branch `test/kill-switch-regressao`. (c) Janela de envio (§6) — não executada. (d) Conferir Auth no painel Supabase.


---
# RELATÓRIO FINAL — MASTER 12 FASES (05/12/2026)
Marcador "FIM DA ESPECIFICAÇÃO — ACC MASTER 12 FASES" lido. Decisão: **Caminho A**. Kill switch `true`, nenhum e-mail enviado, nada de produção alterado (outbox, jobs, envs, casos), sem A2, JARVIS/Segundo Cérebro/JEV intocados.

| Fase | Estado | Resumo |
|---|---|---|
| 01 Preservação/inventário | APROVADO REAL | branch íntegra; diff salvo; varredura de segredos limpa; logs temporários removidos; baseline por leitura |
| 02 Correção do caso A | APROVADO SIMULADO | `isPreNetworkRetryable` aceita linha nunca reivindicada; +10 testes (33 OK em test-pilot-single-alert): concorrência c/ kill switch, liberação concorrente = 1 envio, timeout ambíguo nunca reenvia, config inválida, replay, caso/destinatário divergente |
| 03 Regressão | APROVADO REAL (local) | test:email 33 OK/0 falha; test:sql 14/14; web 21/21; tsc 0; lint 0 erros (14 avisos antigos); next build OK |
| 04 GitHub/CI | PARCIAL | commits locais + push da branch (autorizado); workflows revisados (só `ci-pr-checks` em PR; nenhum em push); **PR não criado → BLOQUEADO** |
| 05 Merge/deploy | BLOQUEADO | depende de PR + CI |
| 06 Validação pós-deploy | BLOQUEADO | depende do deploy; leitura de produção atual: estável (ver matriz) |
| 07 Respostas por e-mail (E1–E7) | APROVADO SIMULADO | cobertura mapeada em MATRIZ_HOMOLOGACAO_ACC.md; lacuna: teste dedicado a fuso America/Sao_Paulo em resposta atrasada |
| 08 Agendadores/envio | APROVADO (análise) | MATRIZ_CAMINHOS_ENVIO.md; risco R1 (`alert-reminders`/`contract-alert-batches` sem guard) registrado, não corrigido |
| 09 Auditoria/UI | PARCIAL | lógica: 16 OK; AU1–AU10 no navegador PENDENTE (exige sessão autenticada); 22 traduções extras em branch local `chore/auditoria-traducoes-extras` (7e034af6) |
| 10 Gmail | APROVADO REAL (leitura) | job 6: 12/12 `succeeded` em 3 h; plano por caixa registrado a cada ciclo; sem 429 observado |
| 11 Roteiro Caminho A | CONCLUÍDO | `ROTEIRO_PILOTO_WEG_CAMINHO_A.md` (portões, A→B→C→D, checklist do envio único, checklists Diretoria/Jaime/Carlos Evandro) |
| 12 Fechamento | CONCLUÍDO | 3 relatórios atualizados + MATRIZ_HOMOLOGACAO_ACC, MATRIZ_CAMINHOS_ENVIO, PENDENCIAS_USUARIO_ACC, CHECKLIST_MANHA_ACC |

**Testes:** reais (leitura de produção, execução local de suítes) vs simulados (provedores fake, PGlite, fixtures fictícias). Nenhum teste pulado. Falhas: nenhuma remanescente (1 falha transitória minha na criação dos testes — caminho de arquivo errado — corrigida).
**Git:** `test/kill-switch-regressao` no remoto (9f9adb4a, 85ecacd8, c049ba55, + este commit); local separada: `chore/auditoria-traducoes-extras` (7e034af6, não publicada). Base 3e2f4d3f = produção atual (`dpl_ABj3JaSktmv5xReGQknH8R81MrHN`).
**Produção (leitura 05/12 ~11:50Z):** kill switch true; caso A `e91b28e3…` PENDING/0 tentativas; outbox 37; jobs ativos 6,8,9,10,12,13; 0 respostas.
**Limites de verificação:** sem acesso a `gh`/GitHub autenticado (PR/CI/variáveis de repo); envs lidas só por nome; Auditoria no navegador não executada (login); Gmail real não exercitado.

## Pareceres
- **GO/NO-GO produção da correção:** **GO condicional** — baixo risco, sem migration, testes verdes; condição: PR + CI integral verde e conferência pós-deploy (kill switch true, vars ausentes). Hoje **NO-GO por bloqueio operacional** (PR inexistente).
- **GO/NO-GO preparação do piloto:** **GO** para preparar (roteiro e checklists prontos), sem executar.
- **Envio real:** **NO-GO** sem autorização específica do operador (G8).
- **Exigem operador:** abrir o PR; autorizar merge/deploy se preferir revisar; AU1–AU10; confirmar caixas/`crm@`/destino; autorização do envio do caso A; trocar a sessão do ChatGPT exposta.

## Comando de retomada
`cd C:\VIBE\PROJETOS\axion-ks-regressao && git status && git log --oneline -5` e informar: "PR #<n> aberto; retomar CI, revisão, merge e deploy controlado (Caminho A), kill switch TRUE, sem envio".
