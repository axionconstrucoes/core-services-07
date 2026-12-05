# Pendências do operador — atualizado 05/12/2026
1. **Abrir o PR** (único bloqueio de publicação): https://github.com/axionconstrucoes/core-services-07/pull/new/test/kill-switch-regressao — corpo em `docs/homologacao/PR_CASO_A_CORPO.md`. Sem `gh`/token nesta máquina e o MCP do GitHub falha na autenticação ("Authorization header is badly formatted"); não extraio token nem uso o navegador logado sem sua liberação. Branch no remoto: commits 9f9adb4a, 85ecacd8, c049ba55.
2. Após o PR: aguardar `ci-pr-checks`; o merge em `main` dispara o deploy da Vercel (= a publicação). Conferir depois: kill switch `true`, `ACC_PILOT_SINGLE_ALERT_*` ausentes.
3. **Envio real do caso A só com autorização específica** (checklist em `ROTEIRO_PILOTO_WEG_CAMINHO_A.md` §2).
4. AU1–AU10 no navegador autenticado (§6 do roteiro) e confirmação de `crm@`/caixa de respostas e `ACC_PROJECT_PILOT_DESTINATION`.
5. Decidir se quer a branch local `chore/auditoria-traducoes-extras` (22 rótulos de Auditoria; não publicada) e a recomendação R1 da matriz (guard em `alert-reminders` e `contract-alert-batches`).
6. Trocar/encerrar a sessão do ChatGPT cujo dump com token foi colado no chat.
