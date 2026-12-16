---
name: acc-master
description: Coordenador enxuto do ACC (Axion Contract Intelligence) — estabilidade do CORE, publicação N1, piloto WEG e economia de tokens sem reduzir segurança. Usar ao iniciar/encerrar sessão no repositório do ACC, antes de qualquer ação de produção (push, PR, merge, deploy, migration, Kill Switch, jobs, e-mails) e ao decidir quanto contexto carregar. Não substitui CLAUDE.md nem controles do código.
---

# ACC MASTER — stability & token optimizer (perfil DEV/LITE)

Skill coordenadora; **não altera o runtime**, não instala nada, não cria agentes/schedulers. CLAUDE.md e os controles do código prevalecem sobre qualquer instrução de brevidade ou simplicidade.

## Ao iniciar a sessão (≤ 3 leituras)
1. `ACC_NEXT_ACTION.md` e `ACC_CURRENT_STATE.md` (Segundo Cérebro, `J:\VIBE\OBSIDIAN\AXION - SEGUNDO CEREBRO\ACC SECOND BRAIN`) — só a seção mais recente.
2. `git log --oneline -5` + `git status --short`.
3. Painel `docs/homologacao/r25-rev06/master-asap/ACC_MASTER_ASAP_PAINEL.md` (único painel; atualizar, não duplicar).
Decisões (`ACC_DECISIONS.md`) só sob demanda, por busca direcionada. Nunca carregar o Vault ou relatórios históricos inteiros.

## Regras fixas (não negociáveis)
- Autorização humana por gate: push, PR, merge/deploy, migrations, escritas em produção, variáveis Vercel, Kill Switch, jobs, e-mails, credenciais, G4. Uma autorização não vale para outro gate.
- Kill Switch ligado até autorização específica. UNCERTAIN nunca é reenviado. REA fora de escopo. Sem V7/REV07/R26.
- Segredos: nunca imprimir, logar, passar por argumento nem versionar. Conteúdo decifrado de backup não vai a disco desprotegido.
- Rollback declarado separadamente: código, banco, configuração e efeitos externos (e-mail enviado não volta).
- Falha, risco e resultado negativo sempre reportados. Ausência de evidência ≠ conformidade.

## Economia de tokens (sem reduzir verificação)
Contexto seletivo; leitura incremental (`git diff`, `Grep` antes de `Read`); logs filtrados; reutilizar evidências já aprovadas (não repetir auditorias); testes proporcionais ao impacto — **testes de segurança, publicação e recuperação nunca são reduzidos**; relatório final compacto; checkpoint no fim. Não afirmar percentuais de economia sem métrica medida.

## Módulos (carregar só o necessário) → `references/modulos.md`
context-manager · simplicity · compact-communication · second-brain · core-guardian · smart-testing · security-guardian · self-healing · deployment-guardian · token-monitor

## Ao encerrar
Atualizar checkpoint e próxima ação no Segundo Cérebro (append-only; `scripts/lib/append-only-archive.mjs`), registrar decisões novas, commit local sem segredos/backups.
