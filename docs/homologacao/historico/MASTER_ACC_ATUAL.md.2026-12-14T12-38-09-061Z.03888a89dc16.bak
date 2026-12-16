# MASTER ACC ATUAL — documento canônico de homologação

> Versão: **MASTER R25 REV.04** · Data: 2026-12-14 · Branch: `feat/r25-rev04` (derivada de `feat/r25-integracao` @ `b20b09dc`) · Tag candidata desta rodada: `r25-rev04-candidato` · Tags preservadas (nunca sobrescritas): `r25-candidato` (`b20b09dc`), `r25-candidato-parcial` (`a2514dd9`), `r24-candidato-funcional` (`ca41b324`), `r23-candidato` (`684be484`), `r22-rev01-candidato`.
> O HEAD testado é o commit apontado por `r25-rev04-candidato`; o SHA256 deste arquivo e de todos os artefatos consta no manifesto de `ACC_R25_REV04_FINAL.zip` (um documento não contém o próprio hash).
> **Produção: NO-GO para piloto. Kill Switch: LIGADO. Nada foi publicado.**

## 1. Escopo e missão
O ACC (Axion Contract Intelligence) é uma plataforma de **inteligência contratual preventiva**: identificar, antecipar e mitigar potenciais violações contratuais nos **seis pilares** — PRAZO, CUSTO, SEGURANÇA, QUALIDADE, SEGUROS e PROCEDIMENTOS DE ENTREGA. Fluxo do CORE: ingestão contínua → processamento integral → confronto com obrigações contratuais → previsão de violações → alertas preventivos → ações pelo e-mail → SLA → escalonamento → resolução comprovada → reavaliação dos riscos. A R25 REV.04 conclui funcionalmente a R25 (sem R26 e sem rodadas apenas documentais), homologa localmente o piloto WEG e prepara o GO-LIVE.

Regras do CORE: obrigações só com fundamento contratual (sem checklist genérico); SEGUROS e PROCEDIMENTOS DE ENTREGA monitoram apenas o que o contrato exige; antecedências de entrega em **dias corridos** (SLAs de alerta em horas/dias úteis); ausência de registro não prova ausência de risco; ausência de evidência não é violação comprovada; conclusão física não é conclusão contratual. "Documentação de Entrega Final" foi substituída por "Procedimentos de Entrega".

## 2. Autorizações em vigor
**Vigentes (locais):** A28–A36 e A37–A48 (autorização complementar para execução autônoma noturna do proprietário); desenvolvimento e testes locais; PostgreSQL real **local descartável** (127.0.0.1:55434); consultas **somente leitura** em produção (MCP Supabase/Vercel); commits locais; pacote ZIP local; tentativa única e somente leitura de reconexão Gmail/Drive (sem novos escopos); `claude doctor` somente leitura.

## 3. Restrições permanentes (BLOQUEADO sem autorização específica)
push; PR; merge; deploy; migrations em produção; escritas em produção; alterações reais dos 156 anexos; A22 real; A23 real; G4; envios reais; desligamento do Kill Switch; publicação de DNS; novos escopos Google; alteração de credenciais de produção; alterações administrativas no GitHub; alterações no Render (permanece "All repositories"; não criar serviços); visibilidade do repositório; concessão de permissões reais; exclusão de documentos; instalações permanentes; APIs pagas; reinicialização do computador; encerramento de processos alheios; limpeza global do Docker (nunca `docker system prune`); alterações em outros projetos. Nunca executar `7-pg-cron-retomar.sql`; nunca reenviar UNCERTAIN; não reaplicar A9b/R17 em produção; live-ai proibido; sem bypass de hooks; sem alterar `.wslconfig`/firewall/serviços globais; só encerrar processos/containers criados pela própria sessão; configuração global do Git intacta. Sem segredos no frontend/repositório; `.env` nunca versionado.

## 4. Requisitos vigentes
1. **Seis pilares** (fonte única `apps/web/lib/pilares/official.ts`). Níveis: NORMAL/ATENÇÃO/ALTO_RISCO/CRÍTICO/INDETERMINADO. **Dados insuficientes nunca são NORMAL.**
2. **SLA** preservado: Crítico 6 h úteis, Alto 12 h úteis, Médio 2 dias úteis, Baixo 5 dias úteis. Entrega em **dias corridos** (R17 preservada; não reaplicar em produção).
3. **Seguros (A28/A29):** exigência cadastrada com cláusula e fonte e **confirmada por administrador**; sem exigência confirmada ⇒ INDETERMINADO. Vigência exigida começa na data do contrato salvo disposição expressa. **Cada apólice satisfaz individualmente** o exigido no seu intervalo; apólice secundária inadequada não fecha lacuna nem torna o pilar NORMAL; não se somam valores sem fundamento; secundária não validada ⇒ INDETERMINADA. Parâmetros (coberturas, beneficiário, endossos) vêm do cadastro real; desconhecido ⇒ `null` ⇒ INDETERMINADA. **Validação humana vinculada a versão/hash/parâmetros/responsável/data/evidência**; alteração material invalida; uma validação ativa por apólice (concorrência); integridade projeto × apólice × documento × exigência por constraints compostas.
4. **Criticidade de seguros:** ausência de comprovação com apresentação vencida ⇒ **ALTO_RISCO** (alerta ALTO; **nunca** afirma inexistência de cobertura); CRÍTICO só com irregularidade/lacuna **comprovada**. Apólices reais ainda **não carregadas** ⇒ conformidade INDETERMINADA (não presumir inexistência nem descumprimento). Nenhuma homologação operacional de seguros sem documentos reais; testes usam documentos **sintéticos rotulados**.
5. **Diretório:** o lote apenas **prepara**; confirmação **individual**; pré-cadastro não concede acesso; `ADMINISTRADOR` só pelo fluxo individual.
6. **Sugestões A23** persistidas com ciclo de vida; valor validado nunca muda sozinho.
7. **Build:** um único `next build` por worktree, via lock (`npm run build` raiz → `scripts/with-build-lock.mjs`, reentrante).
8. **IA:** evidência, revisão humana, fato × inferência × recomendação; originais nunca alterados; sem API paga e sem agente permanente nesta rodada.
9. **Níveis de prontidão:** **N1** (publicação do código em produção, condicionada) — preparado; **N2** (piloto WEG operando com envio) — **NO-GO**; **N3** (GO-LIVE) — **NO-GO**. Gates G0–G8 preservados; G4 só com autorização específica (caso A: To `reynaldo@axion.com.br`, Cc `crm@axion.com.br`, sem Bcc).

## 5. Estado das atividades A28–A48 (resumo; evidências em `docs/homologacao/r25-rev04/`)
| Ativ. | Resultado |
|---|---|
| A28 | Tela de exigências/validação (cadastro, confirmação, revogação, estados documentais) + server actions + helpIds; navegador 9/9 (papéis, vazio, mobile). Extração por IA **não** feita (live-ai proibido): preenchimento é manual/assistido a partir do cadastro. |
| A29 | Validação versionada por hash, FK composta, guarda de documento, índice único (SQL) + adequação individual de secundárias e parâmetros reais (TS). RealPG 24/24; `test-r25-seguros-multiplas` 11/11. |
| A30 | Simulação de quarentena lógica reversível dos 156 OUT_OF_SCOPE (`A30_A32…`); nada alterado. |
| A31 | Saúde da coleta **INDETERMINADA**: 0 cursores, 2 sync_runs PREPARING (ago), último e-mail 07/12, 10 incidentes de agendador abertos. |
| A32 | Dedup SHA256: 101 únicos IN_SCOPE PENDING − 6 já processados = **95**; lotes 50+45; hash da seleção definido; não executado. |
| A33 | 5 falhas residuais RealPG = defeito dos guards de rollback; corrigido; ondas **489 OK, 0 falhas**. |
| A34 | `claude doctor` OK; falha de auto-update em 13/12; nada alterado. |
| A35 | Gmail/Drive: "Incompatible auth server" (1 tentativa); **bloqueada**; contrato WEG não localizado (não afirma inexistência). |
| A36 | Este MASTER; Segundo Cérebro atualizado; pacote `ACC_R25_REV04_FINAL.zip`. |
| A37 | 14 cenários sintéticos dos seis pilares (insuficiente nunca NORMAL). |
| A38 | Auditoria estática de segurança das migrations R25 (8 verificações) + testes negativos RealPG (RLS/RBAC). |
| A39/A40 | Matriz de resiliência (3 lacunas registradas) e performance (desprezível). |
| A41/A42/A46 | Planos N1/N2/recuperação (somente preparados). |
| A43 | Navegador real: exigências 9/9; diretório 16/16; Conceito Base 27/27; capturas no pacote. |
| A44 | Ver §7. |
| A45 | Segundo Cérebro atualizado, sem excluir históricos e sem credenciais. |
| A47 | `MATRIZ_56_ACHADOS_E_NOVOS.md`; achados novos N01–N09. |
| A48 | `ACC_R25_RELATORIO_EXECUTIVO_MANHA.md`. |

## 6. Inventário das seis migrations R25 (SHA256 truncado a 16)
| Migration | SHA256 | Rollback SHA256 |
|---|---|---|
| 20261221100000_insurance_requirements | 39628f77a386dea2 | db3de047358d4f49 |
| 20261221110000_email_signal_six_pillars | e718e7b6ba2b33cd | 79d3337939932fa3 |
| 20261221120000_workspace_directory | 6a2b516b5e27c1df | 6f2a552131329d54 |
| 20261221130000_directory_staging | 48a767e070aecfbe | d296b303b3f51d19 |
| 20261221131000_weekly_review_suggestions | fee19d6a9d76cd32 | 13fc60490e3e1745 |
| 20261221132000_insurance_requirement_write_paths (**editada nesta rodada**, nunca aplicada) | 7caac8a277d86760 | 938390ca8ea60bbe |

Plano congelado: `scripts/data/implantacao-sequencia.json` (onda Q: 10 itens; 84 pendentes). Rollbacks da onda Q (4 scripts) tiveram as guardas corrigidas (A33); nenhuma migration histórica aplicada foi alterada.

## 7. Otimização de IA/recursos (A44)
Política vigente: **L0** determinístico (regras puras — motor de seguros, pilares, SLA, dedup SHA256); **L1** local (scripts/testes); **L2** Claude (revisão assistida, sem live-ai nesta rodada); **L3** ChatGPT como auditor independente; **L4** humano (confirmações, validações, autorizações). Perfis DEV/LITE: o trabalho de P1 (AI Optimization) vive em worktree independente (`acc-piloto-optimization`) e **não foi tocado**. Nada nesta rodada chamou API paga ou criou agente permanente; toda decisão de nível/alerta de seguros é L0 determinística, com validação L4.

## 8. Dados de produção (somente leitura, 2026-12-14)
715 e-mails (último 07/12/2026); 573 anexos (420 PENDING + 153 PROCESSED; 159 SHA256 distintos); 417 IN_SCOPE / 156 OUT_OF_SCOPE; PDF ITV 22 linhas; 28 incidentes de saúde (10 abertos, todos de agendador). Apólices reais: **não carregadas**.

## 9. Pendências que dependem do proprietário (detalhe no relatório executivo)
Reautenticar Gmail/Drive ou fornecer contrato assinado/aditivos/apólices; confirmar modelo de coleta e triar incidentes de agendador; decisão sobre os 156 anexos; autorizações específicas (A22/A23 reais, push/PR, merge/deploy, migrations em produção, G4, Directory API, DNS); **recolar o texto integral do MASTER REV.04 para arquivamento verbatim** (não persistido).

## 10. Segundo Cérebro
Pasta `ACC SECOND BRAIN` do cofre Obsidian (`J:\VIBE\OBSIDIAN\AXION - SEGUNDO CEREBRO`): nota `06-LOGS-EXECUCAO/2026-12-14_R25_REV04.md` aponta para este arquivo. Sem credenciais.

## 11. Requisitos históricos
As seções históricas anteriores ao MASTER R25 REV.02 e o texto verbatim do MASTER REV.04 **não estão persistidos** nesta linha de sessões; este documento registra o que foi efetivamente transmitido e resumido nas sessões. Nada foi inventado.
