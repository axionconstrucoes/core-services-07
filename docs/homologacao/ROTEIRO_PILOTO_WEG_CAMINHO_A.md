# ROTEIRO DEFINITIVO — PILOTO WEG, CAMINHO A (A → B → C → D)
Substitui `ROTEIRO_RETOMADA_PILOTO_WEG.md` (que previa A2). Decisão do dono: **Caminho A** — corrigir o processamento do caso original, uma única trilha (linha `e91b28e3-a178-41fa-879b-56dd419b9c6d`, caso C46B044F), **sem A2**. **Este documento é roteiro, não autorização de envio.** Nada aqui foi executado. Regras fixas: só Reynaldo como destinatário, Cc `crm@`, `axion@` bloqueada, Carlos Evandro/Jaime/Corazza fora até o aceite individual, sem Bcc, um envio por vez.

## 0. Portões (todos "OK" antes de qualquer envio)
| # | Portão | OK quando | Quem |
|---|---|---|---|
| G1 | PR da branch `test/kill-switch-regressao` aberto, CI integral verde, diff revisado | CI verde | operador |
| G2 | Merge + deploy de Production READY no commit do merge; **kill switch continua `true` e variáveis `ACC_PILOT_SINGLE_ALERT_*` ausentes** após o deploy | conferência read-only das envs (só nomes) | operador/Claude |
| G3 | Caso A intocado: `risk_alert_outbox` id `e91b28e3…` PENDING, `attempt_count=0`, sem erro; outbox = 37 linhas; sem A2 | consulta §3 | Claude (leitura) |
| G4 | Caixa de respostas/`crm@` confirmada; `ACC_PROJECT_PILOT_DESTINATION` ≠ `axion@axion.com.br` | conferido no painel | operador |
| G5 | Jobs 1,2,3,14 desligados; workflows `alert-reminders`, `contract-alert-batches`, `ssma-notifications` `disabled_manually` | `cron.job.active=false` + painel GitHub | Claude/operador |
| G6 | Gmail estável: 3 ciclos seguidos do job 6 `succeeded` (hoje 12/12 em 3 h) | `cron.job_run_details` | Claude |
| G7 | Baseline: outbox=37, `email_reply_inbound_log`=0, `email_reply_confirmations`=0, `email_specialist_consultations`=0 | contagens gravadas | Claude |
| G8 | Autorização **específica e por escrito do operador** para a janela de envio do caso A (§2) | mensagem no chat | operador |

## 0-A. Atualização ACC-R06 (12/12/2026) — configuração da janela e estado após o PR #269
**Este bloco é roteiro, não autorização.** Nada foi alterado na Vercel, no banco ou no GitHub para escrevê-lo.

**Estado verificado em 12/12/2026 (leitura):** produção em `a4f98919` (PR #269 incorporado; correção "não reenviar sem desfecho conhecido" publicada); `ACC_ALERT_KILL_SWITCH=true`; `ACC_PILOT_SINGLE_ALERT_CASE_ID`/`_RECIPIENT_ID` e `ACC_ALERT_ENABLED_TYPES` **ausentes**; outbox 37 linhas, caso A `e91b28e3…` PENDING/0 tentativas/sem reivindicação.

**Correção do roteiro (achado da REV7, confirmado no código):** hoje `ACC_ALERT_ENABLED_SOURCES=SISTEMA,SLA,ACOES,AUTORIZACAO,SSMA,EMAIL` **não inclui `RISCO`**. O envio único é do tipo `RISK_PILOT_SINGLE`, da fonte `RISCO` (`alert-send-governor.ts`): sem `RISCO` o caso A é barrado com `SOURCE_NOT_ENABLED`; e, com o Kill Switch desligado, as demais fontes ficariam liberadas. Por isso a janela precisa de configuração própria **antes** de desligar o Kill Switch:

| Variável (Vercel, Production) | Janela 1 — alerta do caso A | Janela 2 — confirmação (depois do E1/E2) |
|---|---|---|
| `ACC_ALERT_ENABLED_SOURCES` | `RISCO` | `RISCO,EMAIL` (**decisão D1** abaixo) |
| `ACC_ALERT_ENABLED_TYPES` | `RISK_PILOT_SINGLE` | `RISK_ACTION_CONFIRMATION,EMAIL_REPLY_CONFIRMATION` (**decisão D1**) |
| `ACC_ALERT_MAX_PER_HOUR` / `_PER_DAY` | `1` / `1` | `2` / `2` |
| `ACC_ALERT_CRITICAL_RESERVE_PER_HOUR` / `_PER_DAY` | `0` / `0` | `0` / `0` |
| `ACC_ALERT_BATCH_SIZE` | `1` | `2` |
| `ACC_ALERT_ENABLED_PROJECTS` | inalterada (`00000000-0000-4000-8000-000000000001`) | inalterada |
| `ACC_PILOT_SINGLE_ALERT_CASE_ID` / `_RECIPIENT_ID` | caso A / Reynaldo | os mesmos, só se o workflow de confirmação exigir |

Ao final de **cada** janela: restaurar os valores atuais (limites 10/h, 30/dia, lote 5, reserva 2/5, fontes sem `RISCO`), **remover** `ACC_ALERT_ENABLED_TYPES` e as duas `ACC_PILOT_SINGLE_ALERT_*`, `ACC_ALERT_KILL_SWITCH=true`, redeploy e conferir só os nomes. Guardar os valores anteriores por escrito antes de alterar (reversão).

**Decisões pendentes do operador (nenhuma tomada):**
- **D1 — confirmação de resposta.** A confirmação enviada ao responsável após E1/E2 (`EMAIL_REPLY_CONFIRMATION`, fonte `EMAIL`) é um tipo **diferente** de `RISK_ACTION_CONFIRMATION` (etapa `confirmation-send` do workflow do envio único). A proposta da REV7 para a janela 2 cita só o segundo; se `ACC_ALERT_ENABLED_TYPES` listar apenas um deles, o outro é barrado. Decidir qual(is) caminho(s) de confirmação a janela 2 deve liberar antes de qualquer E1.
- **D2 — job 13 (`acc-replies`) já está ativo.** Uma resposta que chegue à caixa monitorada entra no pipeline mesmo fora da janela; o efeito é limitado pela allowlist e pelo Kill Switch (que barra o envio das confirmações, não o processamento). Confirmar com o operador o que é aceitável.
- **D3 — monitoramento.** Nomear quem monitora e quem interrompe (interromper exige alterar a variável e fazer redeploy; o tempo real do redeploy não foi medido). Sem nomes, a janela não abre.
- **D4 — linhas `FAILED/UNCERTAIN`:** o Dashboard (estágio "Envio operacional") passa a mostrar "N com resultado incerto — verificar Enviados antes de reenviar" (mudança local R06, ainda **não publicada**). Definir quem confere "Enviados" e onde registra a decisão.

**Dry-run remoto (recomendação, exige autorização própria):** só depois dos portões G1–G7; Kill Switch `true`, sem armamento; esperado `DRY_RUN`, `deliveryGroup`=[Reynaldo], 0 escritas, `WOULD_RETRY` da mesma linha `e91b28e3…`; conferir depois: outbox=37, caso A PENDING/0, nenhuma linha nova. Execução verde não prova envio.

## 1. Ordem
**A** (E1 EM ANDAMENTO c/ previsão, E2 RESOLVIDO) → **B** (E3 ENVIAR PARA) → **C** (E4 ESPECIALISTA, E5 duplicata, E7 sem identificação) → **D** (E6 remetente fora da allowlist). Um caso só avança com o anterior aprovado e o kill switch restaurado.

## 2. Checklist de autorização do ENVIO ÚNICO do caso A (roteiro; só vale com G8)
Antes (T0 = `now()` anotado):
- [ ] G1–G7 OK. Caso A conferido (§3 consulta 1). Nenhum A2 existe.
- [ ] Operador confirma por escrito: caso **C46B044F** (`id` do caso conforme `risk_alert_cases`), destinatário **Reynaldo** (user_id exato), janela de **no máx. 15 min**.
- [ ] Armar na Vercel Production: `ACC_PILOT_SINGLE_ALERT_CASE_ID` e `ACC_PILOT_SINGLE_ALERT_RECIPIENT_ID` (correspondência exata) → redeploy → conferir nomes presentes.
- [ ] `ACC_ALERT_KILL_SWITCH=false` → redeploy → conferir. **Daqui em diante qualquer tipo governado pode enviar.**
- [ ] Workflow `Pilot Single Alert` em `main`: 1º `dry_run` (esperado `DRY_RUN`, `deliveryGroup`=[Reynaldo], 0 escritas e `WOULD_RETRY` da MESMA linha) → depois `mode=send`, `confirm=ENVIAR-UMA-VEZ`, `recipient_user_id`.
Imediatamente depois:
- [ ] `ACC_ALERT_KILL_SWITCH=true`, **remover** as duas variáveis, redeploy, conferir (desarme).
- [ ] Evidências (§3): 1 linha `SENT`, `attempt_count=1`, `provider_message_id` e `email_id` preenchidos, **mesmo id e mesma `idempotency_key`**, 0 linhas novas, 1 mensagem em Enviados, `RISK_ALERT_EMAIL_SENT` + `RISK_ALERT_PILOT_SINGLE_RUN`.
Parar de imediato: `JA_EXISTE` (correção não está no deploy); e-mail fora de Reynaldo/crm@; mais de 1 mensagem; `FAILED`; linha duplicada; `deliveryGroup` ≠ [Reynaldo]; **timeout/resultado desconhecido → NÃO reenviar**: conferir Enviados do Gmail e a outbox antes de qualquer nova tentativa.
Critério para **rearmar**: só se a linha continuar PENDING/0 tentativas (nada saiu). Critério para **desarmar**: sempre ao final, com sucesso ou falha.

## 3. Consultas de evidência (somente leitura)
```sql
select id, status, attempt_count, sent_at, provider_message_id, email_id, last_error, idempotency_key from risk_alert_outbox where id='e91b28e3-a178-41fa-879b-56dd419b9c6d';
select count(*) from risk_alert_outbox;                      -- esperado 37 antes e depois
select action, occurred_at from audit_log_entries where occurred_at >= :T0 order by occurred_at;
select flow, outcome, reason, received_at from email_reply_inbound_log where received_at >= :T0;
select status, outcome, attempt_count, sent_at from email_reply_confirmations where created_at >= :T0;
```

## 4. Casos (resumo; detalhes E1–E7 em `ROTEIRO_RETOMADA_PILOTO_WEG.md` §2)
- **A**: E1 → E2 no mesmo caso. Aprovação: 1 mensagem; resposta correlacionada; 1 efeito por resposta; confirmações entregues; kill switch restaurado.
- **B** (E3): destinatário de teste **aprovado pelo dono** (não Jaime/Carlos); `RISK_ALERT_RESPONSIBLE_TRANSFERRED`; `crm@` fora das opções.
- **C** (E4/E5/E7): parecer não gerado pela AXIA; duplicata sem 2º efeito; sem identificação → `PENDING_HUMAN_REVIEW`.
- **D** (E6): 2ª conta **do dono**; `RISK_ALERT_UNAUTHORIZED_REPLY`, sem efeito e sem confirmação.
- Casos B/C/D hoje **não têm linha na outbox** e precisam de autorização própria para criação/armamento (um por vez).

## 5. Checklists individuais
### Diretoria (Reynaldo)
- [ ] Autorizar por escrito a janela do caso A (G8) e cada caso seguinte.
- [ ] Confirmar acesso à caixa de Reynaldo e a `crm@` (Entrada/Enviados) durante a janela.
- [ ] Responder os e-mails de teste conforme E1/E2 (um comando por mensagem, texto novo no topo, sem citação).
- [ ] Revisar a página Auditoria (AU1–AU10, §6) e aprovar/reprovar cada caso.
- [ ] Decidir sobre aceites de Jaime e Carlos Evandro somente após A–D aprovados.
### Jaime Ramos
- [ ] **Nenhum e-mail de teste** até aceitar individualmente. Antes: ler o roteiro de autorização de Gmail (`ACC_WEG_roteiro_autorizacao_Gmail_Jaime_Ramos_20261202.html`), decidir se autoriza a leitura da caixa e como revogar.
- [ ] Se aceitar: confirmar que receberá só alertas de teste identificados (`[TESTE PILOTO]`) e como responder; confirmar o e-mail corporativo.
### Carlos Evandro
- [ ] Mesmo procedimento (`ACC_WEG_roteiro_autorizacao_Gmail_Carlos_Evandro_20261202.html`); revisão SSMA/ESG só após aceite; nenhum envio antes.

## 6. Auditoria no navegador (operador, perfil Diretoria; não envia e-mail)
AU1 sem filtros (contagem ≈ trilha, sem corte de 1.000) · AU2 os 9 filtros + "Não catalogados" ausente · AU3 período em Brasília · AU4 responsável (Sistema/legado/usuário) · AU5 palavra-chave por código e tradução (`GOVERNOR`, "Agendador ligado", "Plano de leitura do Gmail", "Caso de teste do piloto criado") · AU6 combinações e página inválida · AU7 painel de falhas (ATIVA/AGUARDANDO/RECUPERADA/HISTÓRICA) · AU8 acesso por perfil/projeto · AU9 registros novos com rótulo em português e código preservado · AU10 desempenho (<3 s/página com 4,5 mil+ registros). Qualquer divergência = ocorrência com captura.

## 7. Aprovação do piloto
E1–E7 aprovados; 0 e-mails fora de Reynaldo/crm@; 0 linhas duplicadas; kill switch `true` e variáveis removidas ao fim de cada janela; relatório por cenário.
