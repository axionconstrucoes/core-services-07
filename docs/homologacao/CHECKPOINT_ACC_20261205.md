# CHECKPOINT ACC — 05/12/2026 (madrugada)

## Estado operacional (verificado por leitura, 03:28–03:45 UTC)
- Produção: `dpl_ABj3JaSktmv5xReGQknH8R81MrHN`, commit `3e2f4d3` (PR #267), alias `acc.axion.com.br`, READY desde 03:26 UTC. Banco `plbcvwostmdmdmrziwmd`.
- Kill switch `true`; `ACC_SSMA_EMAIL_EXTRA_ACTIONS_ENABLED=false`; variáveis `ACC_PILOT_SINGLE_ALERT_*` **ausentes**; limites 10/h e 30/dia.
- pg_cron ativos: 6 gmail-sync, 8 construmanager, 9 diário, 10 watchdog, 12 system-health, 13 replies. Desligados: 1, 2, 3, 4, 5, 7, 11, 14.
- GitHub: 7 workflows `disabled_manually` (inclui `alert-reminders`, `contract-alert-batches`, `ssma-notifications`).
- Outbox: 37 linhas; caso A `e91b28e3…` PENDING (0 tentativas, intocada); B/C/D sem linhas; **A2 não existe**; nenhum e-mail de saída desde 18/11.
- Respostas: 0 recebidas, 0 confirmações, 0 consultas — fluxo ainda não exercitado.

## Trabalho local (NÃO publicado)
Worktree `C:\VIBE\PROJETOS\axion-ks-regressao`, branch `test/kill-switch-regressao` (base `3e2f4d3`), **sem commit/push/PR**. Alterações: correção `isPreNetworkRetryable` (linha adiada pelo governador), 3 testes no `test-pilot-single-alert.mjs`, novo `test-kill-switch-all-paths.mjs` (33 OK), 3 traduções de auditoria, `package.json`. `node_modules` instalado nesse worktree (`npm ci`; `npm-ci.log`/`tsc.log` na raiz são temporários).
Também existe o worktree `C:\VIBE\PROJETOS\axion-jarvis` (outro projeto, branch `feat/axion-jarvis`).

## Documentos
`docs/homologacao/RELATORIO_MADRUGADA_ACC.md` (achados, evidências, solução do caso A) · `docs/homologacao/ROTEIRO_RETOMADA_PILOTO_WEG.md` (A2/B/C/D + Auditoria).

## Próximos passos (cada um exige autorização)
1. Dono escolhe caminho A (publicar correção) ou B (caso A2).
2. Commit local → rodar `npm test`, `test:email`, `test:sql`, `next build` → PR.
3. Confirmar caixa dedicada/`crm@` e `ACC_PROJECT_PILOT_DESTINATION`; conferir Supabase Auth no painel.
4. Homologar página Auditoria no navegador (AU1–AU10).
5. Janela de envio conforme roteiro §1; kill switch volta a `true` ao final.

## Não fazer sem nova autorização
Desligar o kill switch, armar envio único, enviar e-mail, criar caso, alterar outbox, ativar jobs 1/2/3/14, reabilitar workflows, `git push`.

## Atualização — execução MASTER 12 fases (05/12/2026)
- Fase 01 APROVADO REAL: branch `test/kill-switch-regressao` intacta; diff salvo; varredura de segredos limpa; logs temporários removidos.
- Fase 03 APROVADO REAL (parcial): `npm run test:email` 33 OK/0 falha (inclui test-kill-switch-all-paths e test-pilot-single-alert 26 OK); `npm test --workspace=apps/web` 21/21; `tsc --noEmit` exit 0; eslint nos 2 arquivos alterados sem erros. PENDENTES: `test:sql`, `next build`, lint do repositório inteiro.
- Fase 04: commit LOCAL feito; **push/PR/merge/deploy NÃO realizados** — falta autorização explícita do operador (CLAUDE.md regra 15). Workflows disparados por PR: apenas `ci-pr-checks.yml` (sem envio). Nenhum workflow roda em push; deploy da Vercel por merge em main deve ser tratado como publicação.
- Produção: nada alterado nesta execução (kill switch, variáveis, outbox, jobs).

## Atualizacao 2 — gate de publicacao
Gate APROVADO REAL: tsc 0, lint 0 erros, next build OK, test:sql 14/14, test:email 33 OK, web 21/21. Push da branch feito (autorizado). PR NAO criado: sem gh/token; ver PENDENCIAS_USUARIO_ACC.md. Merge/deploy BLOQUEADOS ate o PR e o CI. Fases 02(adicionais), 07-12 parcialmente nao executadas.

## Atualização 3 — fim da execução noturna
Fases 02, 07–12 executadas (ver RELATORIO_MADRUGADA_ACC.md, relatório final). Regressão final: test:email OK, tsc 0, web 21/21. Único bloqueio: criação do PR. Retomada: ver "Comando de retomada" no relatório.
