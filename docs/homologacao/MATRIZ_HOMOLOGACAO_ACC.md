# MATRIZ DE HOMOLOGAÇÃO — ACC (05/12/2026)
Legenda: APROVADO REAL (executado, evidência real) · APROVADO SIMULADO (mocks/PGlite/fixtures fictícias) · BLOQUEADO · PENDENTE (exige operador/janela).

| Item | Verificação | Estado | Evidência |
|---|---|---|---|
| Correção do caso A (reentrada de linha adiada) | `isPreNetworkRetryable` aceita attempt_count=0 sem erro/entrega | APROVADO SIMULADO | test-pilot-single-alert 33 OK (sem a correção 3 falham) |
| Concorrência / replay / timeout ambíguo / config inválida / divergência | 8 execuções simultâneas, 1 envio; timeout ambíguo nunca reenvia | APROVADO SIMULADO | test-pilot-single-alert (+7 testes) |
| Kill switch em todos os caminhos | 23 tipos × normal/CRÍTICO, sem governança, tipo desconhecido, config inválida; estrutura sem transporte alternativo | APROVADO SIMULADO | test-kill-switch-all-paths 33 OK |
| Regressão geral | test:email 33 OK; test:sql 14/14; web 21/21; tsc 0; lint 0 erros (14 avisos antigos); next build | APROVADO REAL (local) | logs desta sessão |
| CI do PR | ci-pr-checks | **BLOQUEADO** | PR não criado (sem gh/token) |
| Merge / deploy / validação pós-deploy | Fases 05–06 | **BLOQUEADO** | depende do PR + CI |
| Respostas E1 (EM ANDAMENTO c/ previsão) | parser+autorização+transição+confirmação | APROVADO SIMULADO | test-risk-email-commands-p2 #3–5; test-pilot-risk-alert-actions #17 |
| E2 (RESOLVIDO) | exige evidência/confirmação conforme gravidade | APROVADO SIMULADO | p2 #1–2; operational-email-commands #4–6; actions #15–16 |
| E3 (ENVIAR PARA) | nome único/ambíguo/LEITURA/próprio remetente | APROVADO SIMULADO | p2 #6–7; actions #18–20; commands #7–8 |
| E4 (ESPECIALISTA, nunca AXIA) | roteia por área; só recomenda; falha fechada se OFF | APROVADO SIMULADO | test-email-specialist-by-email 1–16; especialista-never-axia |
| E5 (duplicata) | mesma Message-ID aplicada uma vez | APROVADO SIMULADO | p2 #12; commands #11; actions #6 |
| E6 (remetente fora da allowlist / não autenticado) | nada aplicado, sem confirmação ao remetente | APROVADO SIMULADO | email-reply-security 1–9; p2 #8, #11; commands #9 |
| E7 (sem identificação) | NONE → PENDING_HUMAN_REVIEW, sem efeito | APROVADO SIMULADO | actions #4 |
| Injeção por corpo de e-mail | texto citado/ambíguo/2 comandos nunca executam | APROVADO SIMULADO | commands #2–3, #10, #14 |
| Fuso/data da previsão | previsão dd/mm/aaaa hh:mm validada | APROVADO SIMULADO (parcial) | p2 #3–4, actions #17; não há teste dedicado a America/Sao_Paulo no parser de resposta atrasada → lacuna registrada |
| E1–E7 reais (Gmail real, Reynaldo) | 0 respostas recebidas em produção | **PENDENTE (operador/janela)** | `email_reply_inbound_log`=0 |
| Auditoria — lógica (filtros, Brasília, busca, paginação >1.000) | test-auditoria-filtros | APROVADO SIMULADO | 16 OK |
| Auditoria AU1–AU10 no navegador | exige sessão autenticada Diretoria + dados reais | **PENDENTE (operador)** | não é possível autenticar nem contornar login; fixtures locais exigem stack Supabase local |
| Traduções extras de Auditoria (22 códigos) | branch local `chore/auditoria-traducoes-extras` (7e034af6) | NÃO PUBLICADO (melhoria independente) | test-auditoria-filtros 16 OK, tsc 0 |
| Gmail Sync (job 6) | 12/12 `succeeded` nas últimas 3 h; `GMAIL_PER_MAILBOX_PLAN` registrado a cada ciclo | APROVADO REAL (leitura) | cron.job_run_details, audit_log_entries (05/12 ~11:47Z) |
| Produção inalterada | kill switch true; caso A PENDING/0; outbox 37; jobs ativos 6,8,9,10,12,13; 0 respostas | APROVADO REAL (leitura) | consulta read-only 05/12 |
