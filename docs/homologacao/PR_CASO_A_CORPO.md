# PR: fix(alerts): reentrada de linha adiada pelo governador no envio unico + regressao do kill switch

**Causa:** o caso A ficou PENDING (attempt_count=0) porque `isPreNetworkRetryable` nao reconhecia a linha adiada pelo governador (kill switch) como nunca reivindicada; mesmo com o kill switch desligado o envio unico a rejeitaria (`JA_EXISTE`).
**Correcao:** aceita linha com attempt_count=0, sem erro e sem provider_message_id/sent_at/email_id. Preserva id e idempotency_key (uma unica trilha).
**Escopo:** run-pilot-single-alert.ts, 3 traducoes de auditoria, testes, docs. Nenhuma migration, nenhuma mudanca de env/jobs/outbox.
**Testes:** test:email 33 OK; test:sql 14/14; apps/web 21/21; tsc 0; lint 0 erros (14 warnings pre-existentes); next build OK.
**Risco:** baixo; o envio continua exigindo kill switch=false, vars ACC_PILOT_SINGLE_ALERT_*, confirm=ENVIAR-UMA-VEZ. Deploy nao envia nada (kill switch true).
**Rollback:** reverter o merge; NAO voltar a deploy antigo com envs armadas.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
