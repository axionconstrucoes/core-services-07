> **SUPERADO em 05/12/2026 por `ROTEIRO_PILOTO_WEG_CAMINHO_A.md`** (decisão: Caminho A, sem A2). Mantido para os detalhes dos cenários E1–E7 e AU1–AU10.

# ROTEIRO DE RETOMADA — PILOTO WEG (testes A2, B, C, D) + homologação da página Auditoria

Preparado em 05/12/2026 (madrugada). **Nada deste roteiro foi executado.** Cada etapa com efeito externo exige autorização específica do dono, no momento. Regras fixas: só destinatário **Reynaldo**, Cc **crm@**, `axion@` bloqueada, Carlos/Jaime/Corazza fora até o aceite individual, sem Bcc, um envio por vez.

## 0. Pré-requisitos (todos devem estar "OK" antes do primeiro envio)
| # | Verificação (somente leitura) | OK quando |
|---|---|---|
| P0.1 | Escolha do dono: **caminho A** (publicar correção e reusar a linha do caso A) ou **caminho B** (criar caso A2) — ver relatório §5 | decisão registrada |
| P0.2 | Se caminho A: PR da branch `test/kill-switch-regressao` com CI verde, merge, redeploy de Production | deploy READY no commit do merge |
| P0.3 | Caixa de leitura de respostas (`ACC_RISK_ALERTS_INBOUND_*`) confirmada e acesso a `crm@` (Enviados/Entrada) confirmado pelo dono | `pilot-replies-mailbox-check` verde |
| P0.4 | `ACC_PROJECT_PILOT_DESTINATION` (repositório) **não** é `axion@axion.com.br`; remetente/Cc corretos | conferido no painel |
| P0.5 | Jobs 1, 2, 3, 14 desativados; workflows `alert-reminders`, `contract-alert-batches`, `ssma-notifications` `disabled_manually` | `cron.job.active=false` + API do GitHub |
| P0.6 | Gmail estável: 3 ciclos seguidos do job 6 `succeeded`, sem 429/522 | `cron.job_run_details` |
| P0.7 | Caso A: linha intocada (PENDING/0) ou encerrada por decisão registrada | consulta §0.8 |
| P0.8 | Linha de base gravada: `select count(*) from risk_alert_outbox` (=37), `email_reply_inbound_log` (=0), `email_reply_confirmations` (=0), `email_specialist_consultations` (=0) | contagens anotadas |

## 1. Procedimento de cada disparo (janela de envio)
1. Confirmar P0 e anotar `now()` (T0).
2. Armar `ACC_PILOT_SINGLE_ALERT_CASE_ID` (id do caso) e `ACC_PILOT_SINGLE_ALERT_RECIPIENT_ID` (user_id de Reynaldo) na Vercel Production → redeploy → conferir (nomes presentes).
3. `ACC_ALERT_KILL_SWITCH=false` → redeploy → conferir. **A partir daqui qualquer caminho governado pode enviar.**
4. Workflow `Pilot Single Alert`: primeiro `dry_run` (esperado: `DRY_RUN`, `deliveryGroup` = só Reynaldo, 0 escritas), depois `mode=send` com `confirm=ENVIAR-UMA-VEZ` e o `recipient_user_id`.
5. **Imediatamente**: `ACC_ALERT_KILL_SWITCH=true`, remover as duas variáveis, redeploy, conferir.
6. Evidências (abaixo) e relatório curto antes de seguir ao próximo caso.
**Parada imediata:** qualquer e-mail para endereço fora de Reynaldo/crm@; mais de 1 mensagem por disparo; erro `FAILED`; linha duplicada; `RISK_ALERT_PILOT_SINGLE_RUN` com `deliveryGroup` ≠ [Reynaldo].

Consultas de evidência (leitura): 
```sql
select id, status, attempt_count, sent_at, provider_message_id, last_error from risk_alert_outbox where created_at >= :T0 or updated_at >= :T0;
select action, occurred_at, left(detail::text,200) from audit_log_entries where occurred_at >= :T0 order by occurred_at;
select flow, outcome, reason, received_at, processed_at from email_reply_inbound_log where received_at >= :T0;
select status, outcome, attempt_count, sent_at from email_reply_confirmations where created_at >= :T0;
```

## 2. Casos
### Caso A / A2 — E1 (EM ANDAMENTO com previsão) e E2 (RESOLVIDO)
- **Envio:** 1 e-mail "alerta imediato" para Reynaldo, Cc crm@, faixa/prefixo de TESTE. Esperado: outbox `SENT`, `attempt_count=1`, `provider_message_id` preenchido, `email_id` presente; auditoria `RISK_ALERT_EMAIL_SENT` + `RISK_ALERT_PILOT_SINGLE_RUN`; **sem** `ALERT_GOVERNOR_DEFERRED` na janela.
- **Caminho A:** deve **reaproveitar a linha `e91b28e3…`** (mesmo `id` e `idempotency_key`, `retry=true`). Se aparecer `JA_EXISTE`, a correção não está no deploy → **parar**.
- **E1:** Reynaldo responde EM ANDAMENTO com data prevista. Esperado: `email_reply_inbound_log` outcome de ação aplicada; caso `EM ANDAMENTO` + previsão; auditoria `RISK_ALERT_ACTION`; confirmação a Reynaldo (Cc crm@) em `email_reply_confirmations` → `SENT` (exige janela aberta para o tipo `EMAIL_REPLY_CONFIRMATION`).
- **E2:** (no mesmo caso, após E1) Reynaldo responde RESOLVIDO. Esperado: caso encerrado (`status` fechado, `resolved_at`), confirmação enviada.
- **Aprovação:** 1 mensagem enviada; resposta correlacionada ao caso correto; 1 efeito por resposta; confirmações entregues; nenhum e-mail a terceiros; kill switch restaurado.

### Caso B — E3 (ENVIAR PARA)
- **Pré:** destinatário de teste **aprovado pelo dono** (Jaime/Carlos **não**: transferir notificaria quem não aceitou).
- **Esperado:** responsável transferido; `RISK_ALERT_RESPONSIBLE_TRANSFERRED`; `crm@` ausente das opções; nenhuma notificação a quem não aceitou.
- **Aprovação:** auditoria da transferência + nenhum e-mail fora da allowlist.

### Caso C — E4 (ESPECIALISTA), E5 (duplicata), E7 (sem identificação)
- **E4:** Reynaldo aciona especialista; parecer **não** gerado pela AXIA (regra "especialista nunca AXIA"); `email_specialist_consultations` `ANSWERED`, parecer vinculado ao caso.
- **E5:** reenviar o **mesmo** e-mail de resposta. Esperado: rejeitado como duplicata em `email_reply_command_receipts`/`email_reply_inbound_log`, **sem segundo efeito**.
- **E7:** texto livre de Reynaldo sem identificação. Esperado: não associada; `PENDING_HUMAN_REVIEW`, pendência para revisão humana, sem efeito no caso.
- **Aprovação:** 3 comportamentos conforme esperado, sem efeitos duplicados.

### Caso D — E6 (remetente fora da allowlist)
- **Pré:** 2ª conta **controlada pelo dono** (a definir). Nunca usar conta de terceiro.
- **Esperado:** `RISK_ALERT_UNAUTHORIZED_REPLY`, **sem efeito** no caso, sem confirmação ao remetente.
- **Aprovação:** auditoria presente e caso inalterado.

## 3. Homologação da página Auditoria (não exige envio de e-mail)
Executar em navegador autenticado (perfil Diretoria) em `/[projectId]/auditoria`; capturar tela e anotar tempos.
| # | Teste | Esperado |
|---|---|---|
| AU1 | Abrir sem filtros | "Todos" com contagem ≈ total da trilha; paginação funcionando; sem corte de 1.000 |
| AU2 | Cada um dos 9 filtros (Projetos e versões, Atas, Relatórios e RDO, Medições, E-mails, Ações e SLA, SSMA/ESG, Integrações e falhas, Segurança e permissões) | lista só da categoria; contagem do chip = registros; "Não catalogados" **ausente** (0 códigos sem regra) |
| AU3 | Período `de/ate` em horário de Brasília (ex.: 04/12 21:00–05/12 00:00 incluindo 23:53–23:56 do piloto) | só registros no intervalo; cabeçalho "Brasília (UTC−3)" |
| AU4 | Responsável: "Sistema", "Usuário legado" e um usuário | filtra corretamente; sem "Usuário não disponível" inesperado |
| AU5 | Palavra-chave por código técnico e por tradução (ex.: `GOVERNOR`, "Agendador religado", "Plano de leitura do Gmail") | encontra por ambos; aspas/vírgulas/parênteses não quebram a consulta |
| AU6 | Combinações (categoria + período + responsável + palavra) e `pagina` fora do intervalo | resultado coerente; página inválida volta ao padrão |
| AU7 | "Integrações e falhas": painel de supervisão (ATIVA / AGUARDANDO / RECUPERADA / HISTÓRICA) | `SSMA_DRIVE_FILE_SYNC_FAILED` (450) classificada; evidência por falha; link `auditHref` correto |
| AU8 | Acesso por perfil (membro sem permissão; outro projeto) | negado/isolado por projeto |
| AU9 | Registros novos: `ALERT_GOVERNOR_DEFERRED`, `RISK_ALERT_PILOT_SINGLE_RUN`, `GMAIL_PER_MAILBOX_PLAN` (após a tradução local), `SCHEDULER_JOB_*` | categoria e rótulo em português; código técnico preservado |
| AU10 | Desempenho com 4.5k+ registros (e crescimento: ~96/h de Gmail Sync) | carga < 3 s por página; sem timeout |
**Aprovação:** AU1–AU10 sem divergência; qualquer divergência vira ocorrência com captura.

## 4. Critérios gerais de aprovação do piloto WEG (fase de respostas)
Todos os cenários E1–E7 aprovados; 0 e-mails fora de Reynaldo/crm@; 0 linhas duplicadas na outbox; kill switch `true` e variáveis de envio único removidas ao final de cada janela; relatório por cenário com evidências SQL e capturas; só então decidir sobre aceites individuais de Carlos/Jaime e ativação progressiva (jobs 2/14 e demais).
