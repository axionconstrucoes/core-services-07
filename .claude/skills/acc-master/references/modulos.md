# ACC MASTER — módulos (referências; sem duplicar documentação)

**context-manager** — Carregar: NEXT_ACTION + CURRENT_STATE + painel. Buscar o resto com Grep. Resumir por índice/checkpoint, nunca por relatório completo. Fonte de verdade: Git e evidências originais.

**simplicity** (extraído do Ponytail, só o seguro) — Antes de escrever: listar callers, testes, config e o que a mudança pode quebrar; reutilizar o que existe; deleção > adição; corrigir a causa-raiz uma vez; lógica nova não trivial leva teste. **Nunca cortar:** validação em fronteiras de confiança, tratamento de erro que evita perda de dados, segurança, RLS/RBAC, auditoria, testes obrigatórios. "Preguiça" vale para a solução, nunca para verificação (CLAUDE.md §4–5).

**compact-communication** (extraído do Caveman, só nível *lite*) — Sem preâmbulo/elogio/repetição; resultado, risco, próxima ação. **Proibido comprimir:** avisos de segurança, pedidos de autorização, confirmação de ações irreversíveis, sequências de passos, gates e rollback. Nunca estilo "fragmento" em texto para usuários finais ou documentos formais. Idioma: português.

**second-brain** — Protocolo: início = ler estado/próxima ação; durante = decisões sob demanda; fim = checkpoint. Escrita só por `appendOnly`/`safeReplace` (arquiva a versão anterior). Sem senhas, tokens ou conteúdo contratual desnecessário. Decision Logger (`.claude/skills/decision-logger`) para registrar decisões aprovadas.

**core-guardian** — Seis pilares (PRAZO, CUSTO, SEGURANÇA, QUALIDADE, SEGUROS, PROCEDIMENTOS DE ENTREGA); obrigações só com fundamento contratual; antecedências de entrega em dias corridos. Referência: `docs/homologacao/r25-rev06/final/ACC_CORE_READINESS_MATRIX_FINAL.md`.

**smart-testing** — Mudou doc: scan de segredos. Mudou script/lib: teste do arquivo + suíte relacionada. Mudou SQL/RPC/RLS: realpg em PG17 descartável (positivo + negativo + rollback). Mudou app: lint, tsc, build, web-unit. Antes de publicar: `ci-pr-checks` completo.

**security-guardian** — Segredos/DPAPI: `scripts/ops/a1b/lib.mjs`. Frase de backup comprometida: `verificar-frase-historico.mjs` → `recifrar-backups.mjs` (simulação por padrão). Preview sem credencial real (AUD-58). Nada de `pg_isready`/sondagens à produção.

**self-healing** — Reutilizar: watchdog, system health, ledger, locks, retry limitado/backoff, circuit breaker, outbox, governador de alertas (L0 determinístico, máx. 3 recuperações, 429/4xx nunca repetidos, esgotado ⇒ humano). Não criar scheduler/watchdog/agente novo; não reativar jobs; não reenviar UNCERTAIN.

**deployment-guardian** — Merge em `main` = deploy de produção automático. Sequência e rollbacks: `docs/homologacao/r25-rev06/overnight/ACC_PLANO_PUBLICACAO_N1_FINAL.md` + painel MASTER ASAP. `131000` antes do merge; A62b antes do merge; 302000 só após 24 h estáveis; `rollback.sql` da 302000 antes de voltar a app anterior.

**token-monitor** — Medir só com métrica real (uso da sessão/`/cost`). Registrar no checkpoint: tarefa, nº de leituras grandes evitadas, testes executados. Sem percentuais inventados.
