# CLAUDE.md — Axion Contract Intelligence

Este arquivo registra regras permanentes de colaboração e a arquitetura do projeto. Deve ser lido antes de qualquer alteração relevante no repositório.

## Contexto da empresa

O contexto de negócio da AXION ENGENHARIA (oferta, modelos de contratação, clientes, metas, equipe, ferramentas e tom de comunicação) está em `docs/empresa/AXION-CONTEXTO.md`. Ler antes de tarefas que envolvam regras de negócio, textos para usuários ou análises por IA. As skills da empresa ficam em `.claude/skills/`: as 3 `axion-*` (contratos, ESG/SSMA, estratégia) e 15 skills genéricas de estratégia, marketing e SEO importadas do projeto "Informações da AXION ENGENHARIA". Quando uma skill pedir `FOUNDER_CONTEXT` (ou `FOUNDER_CONTEXT.md`), usar `docs/empresa/AXION-CONTEXTO.md`.

## Missão do produto (R15, definitiva)

O ACC é uma plataforma de **inteligência contratual preventiva**: identificar, antecipar e mitigar potenciais violações contratuais monitorando **SEIS PILARES** — PRAZO, CUSTO, SEGURANÇA, QUALIDADE, SEGUROS e PROCEDIMENTOS DE ENTREGA. Fluxo do CORE: ingestão contínua → processamento integral → confronto com obrigações contratuais → previsão de violações → alertas preventivos → ações pelo e-mail → SLA → escalonamento → resolução comprovada → reavaliação dos riscos. Não é apenas gerenciador documental nem dashboard.
Regras do CORE: obrigações só com fundamento contratual (sem checklist genérico); SEGUROS e PROCEDIMENTOS DE ENTREGA monitoram apenas o que o contrato exige; antecedências de procedimentos de entrega em **dias corridos** (SLAs de alerta seguem em horas/dias úteis); ausência de registro não prova ausência de risco; ausência de evidência não é violação comprovada; conclusão física não é conclusão contratual. A denominação "Documentação de Entrega Final" foi substituída por "Procedimentos de Entrega".

## Regras permanentes

1. Projeto desenvolvido prioritariamente por Vibe Coding.

2. Antes de alterações relevantes:
   - entender a solicitação;
   - analisar o estado atual;
   - verificar Git;
   - avaliar impactos;
   - preservar funcionalidades existentes.

3. Antes de mudanças estruturais importantes, criar checkpoint Git quando apropriado.

4. Após alterações:
   - executar lint;
   - executar build;
   - testar;
   - verificar erros;
   - corrigir;
   - testar novamente.

5. Nunca considerar uma tarefa concluída apenas porque compilou.

6. Nunca expor:
   - passwords;
   - tokens;
   - API keys;
   - secrets;
   - credentials.

7. Nunca colocar secrets no frontend.

8. Arquivos `.env` e equivalentes nunca devem ser versionados.

9. Nunca apagar arquivos, dados, documentos ou evidências importantes sem autorização.

10. Preservar documentos e evidências originais utilizados pelo sistema.

11. Toda informação derivada deverá manter rastreabilidade até sua fonte original.

12. Análises futuras realizadas por IA devem:
    - indicar evidências;
    - permitir revisão humana;
    - não alterar evidências originais;
    - diferenciar fato, inferência e recomendação.

13. Preferir arquitetura simples, modular e expansível.

14. Evitar microserviços e complexidade desnecessária.

15. Não fazer `git push` sem autorização explícita do usuário.

16. Integrações reais devem utilizar configuração segura server-side.

17. Alterações futuras não podem quebrar funcionalidades existentes silenciosamente.

## Arquitetura atual (Fase 1)

- Monorepo (npm workspaces)
- `apps/web` — aplicação principal
- Next.js
- React
- TypeScript
- Tailwind CSS
- shadcn/ui
- `packages/types` — tipos compartilhados
- `packages/mock-data` — dados fictícios para prototipagem

## Arquitetura futura prevista

- PostgreSQL
- Autenticação
- RBAC por projeto
- Google Workspace / Gmail
- Google Drive
- Diário de Obra
- Construmanager
- ERP
- Sistema de Orçamentos
- Cronograma
- Event Ledger
- Inteligência contratual por IA
