# MATRIZ DE CAMINHOS DE ENVIO — ACC (05/12/2026)
Fonte: leitura do código (commit 9f9adb4a+) e do estado de produção (somente leitura). Saída única: `getEmailProvider()` → `GovernedEmailProvider` → `GmailEmailProvider` (única ocorrência de `new GmailEmailProvider(`; `messages/send` só no provider Gmail). Verificado por `scripts/test-kill-switch-all-paths.mjs` (33 OK).

| # | Caminho (emissor) | Tipo de governança | Gatilho | Estado hoje | Com kill switch TRUE |
|---|---|---|---|---|---|
| 1 | Ciclo de alertas de risco (`run-risk-alert-cycle`) | RISK_* (catálogo) | rota `/api/cron/risk-alerts` (pg_cron job desligado) | job desligado | bloqueado (portão de capacidade antes do claim) |
| 2 | Envio único do piloto (`run-pilot-single-alert`) | RISK_PILOT_SINGLE | workflow `pilot-single-alert` (manual, só main, `confirm=ENVIAR-UMA-VEZ`) | sem vars de armamento | bloqueado; linha fica PENDING/0 (corrigido: reentrada) |
| 3 | Lotes de alertas contratuais | CONTRACT_ALERT_BATCH | workflow `contract-alert-batches` (schedule, **sem guard pg_cron**, `disabled_manually`) | desabilitado no GitHub | bloqueado |
| 4 | Alerta contratual individual | CONTRACT_ALERT | ação de usuário / lote | sob demanda | bloqueado |
| 5 | Lembretes (`alert-reminders`, itens de entrega) | DELIVERY_ITEM_REMINDER | workflow `alert-reminders` (schedule, **sem guard**, `disabled_manually`) | desabilitado | bloqueado |
| 6 | Escalonamento SLA | SLA_ESCALATION | ciclo de risco/rotinas | rotina desligada | bloqueado |
| 7 | SSMA (acidente, notificações) | SSMA_ACCIDENT, SSMA_* | rota `/api/ssma/accident-notifications`, workflow `ssma-notifications` (guard) | extra actions OFF | bloqueado |
| 8 | Resumo semanal | WEEKLY_DIGEST | rota `/api/cron/weekly-alert-digest` | job desligado | bloqueado |
| 9 | Saúde do sistema | SYSTEM_HEALTH | pg_cron job 12 (ativo) | ativo | **bloqueado** (alerta de saúde também é governado; só fica registrado) |
| 10 | Autorização por e-mail | EMAIL_AUTHORIZATION | pedido de usuário | sob demanda | bloqueado |
| 11 | Confirmação de resposta | EMAIL_REPLY_CONFIRMATION | pg_cron job 13 (ativo) / ciclo de risco | ativo, 0 respostas | bloqueado |
| 12 | Especialista por e-mail | EMAIL_SPECIALIST | resposta com comando ESPECIALISTA | sem respostas | bloqueado |
| 13 | Pedido de ação (action-request) | ACTION_REQUEST | usuário | sob demanda | bloqueado |
| 14 | Revisão de impacto de versão | VERSION_IMPACT_REVIEW | upload de versão | sob demanda | bloqueado |
| 15 | Auth do Supabase (login) | fora do governador | somente Google OAuth; sem e-mails de senha/convite do app | n/a | **não coberto** (não usa o provedor do ACC) |

## Agendadores
- pg_cron (14 jobs): **ativos 6, 8, 9, 10, 12, 13**; desligados 1, 2, 3, 4, 5, 7, 11, 14. Nenhum ativo envia e-mail de alerta de risco/lote/lembrete. Helpers `acc_scheduler_dispatch_workflow` / `acc_scheduler_call_route` (pg_net, SECURITY DEFINER).
- GitHub `schedule`: `ssma-notifications` e `weekly-schedule-email-ingestion` têm guard `ACC_SCHEDULER_PG_CRON_ENABLED`. **`alert-reminders` e `contract-alert-batches` NÃO têm guard nem job equivalente** — hoje `disabled_manually`; se forem reabilitados, só o kill switch os contém. Ambos têm `concurrency` sem cancel (sem execução sobreposta).
- Prevenção de duplicidade: pg_cron único para os workflows guardados; workflows de envio manual só em `main`.

## Risco residual / recomendação (NÃO aplicada — melhoria independente)
R1. Adicionar o guard `ACC_SCHEDULER_PG_CRON_ENABLED` (ou condição equivalente) em `alert-reminders` e `contract-alert-batches` para que reabilitar o workflow no GitHub não crie um segundo agendador. Em branch separada, depois do caso A.
R2. Alerta de saúde (job 12) e demais emissores continuam dependendo do kill switch; um `false` acidental libera todos os tipos cujas fontes estejam habilitadas (`ACC_ALERT_ENABLED_SOURCES`) — por isso a janela de envio único exige restaurar `true` imediatamente.
