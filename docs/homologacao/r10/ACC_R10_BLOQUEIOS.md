# ACC_R10 — Bloqueios, revogação por tipo de credencial e regularização SPF/DKIM

Evolui `r09/ACC_R09_BLOQUEIOS_AUTORIZACOES.md` (não repetido). Nada foi alterado em produção, DNS, GitHub, Vercel ou Gmail.

## A. Bloqueios (todos dependem de humano ou de componente a instalar)
| ID | Bloqueio | Evidência | Dono | O que a R10 deixou pronto |
|---|---|---|---|---|
| B1 | **21 testes SLA** sem ambiente (Docker/Supabase CLI ausentes; **WSL não instalado**; virtualização habilitada no firmware, Hyper-V não habilitado; 68 GB RAM) | `logs/acc-sla-local-guard.log` (saída 2) | Reynaldo (autorizar instalação) | `scripts/acc-sla-local.mjs` (inicia pilha local, cria autor e projeto **só no banco local**, roda o teste, recusa URL não local). **Escrito sem Docker — nunca executado** |
| B2 | Leituras remotas: Vercel (autorização do escopo da equipe **expirou**, HTTP 403) e GitHub (sem `GITHUB_TOKEN`/`gh`) | chamada `list_deployments` negada; `acc-verify-remote` ⇒ NOT_RUN | Reynaldo | `acc-verify-remote` + pré-voo `DEP-2`/`WF-1` prontos; comandos manuais no §D |
| B3 | **Tipo da credencial exposta desconhecido** (nenhum registro; revogação não confirmada) | busca em `docs/` e nas mensagens da sessão | titular da credencial | `acc-classify-credential` (§B) + procedimentos REV-* |
| B4 | **SPF ausente, DKIM ausente** (DMARC `p=none`) | DNS relido hoje | quem administra DNS/Google Admin | registros e checklist (§C) |
| B5 | Caixas `reynaldo@`/`crm@` sem verificação ao vivo | workflows manuais exigem execução remota | Reynaldo | `Pilot Gmail Auth Check`, `Pilot Replies Mailbox Check` já existem |
| B6 | Código R07–R10 **não publicado** (ahead de `origin` (≥ 13 commits locais)) | `git branch -vv` | Reynaldo (push/PR/merge/deploy, cada um) | candidato `048683c3` + `ACC_R09_DIFF.patch` |
| B7 | Operador/monitor da janela não nomeados | — | Reynaldo | critérios de abortagem em READINESS §6 |
| B8 | Hipótese **Message-ID preservado pelo Gmail** só verificável no G4/G7 | — | execução do G4 | `CRM Sent Copy Check` |
| B9 | E1–E7, AU1–AU10: ciclo de respostas e auditoria no navegador | 0 respostas recebidas | Reynaldo | roteiros R06/R08 |
| B10 | Valor de `ACC_GMAIL_PER_MAILBOX`/`ACC_GMAIL_AUTH_MODE`, variáveis `ACC_SCHEDULER_PG_CRON_ENABLED`, `ACC_WEEKLY_REPORTS_ENABLED` não lidos | sem token | Reynaldo | §D |

## B. Credencial exposta — identificar o tipo e revogar (sem revelar o valor)
**Identificação (pelo titular, no próprio terminal):** `<emite o valor> | node scripts/acc-classify-credential.mjs` — imprime só `classe`, `provedor`, `procedimento` (id REV-*), `critica` e `fingerprint` (8 hex). O valor nunca é impresso nem gravado e **não é aceito por argumento** (argumentos vão para histórico). Para saber se a exposta **ainda é a que está em uso**, rode o mesmo comando sobre cada segredo vigente: **fingerprint igual = é este (rotacionar); nenhum igual = já foi trocada ou é outro**. Esses scripts nunca recebem o valor do Claude: quem roda é a pessoa.

| ID | Tipo | Revogação | Depois |
|---|---|---|---|
| **REV-GOOGLE-OAUTH** | refresh/access token Google (Gmail) | conta dona → `myaccount.google.com/permissions` → remover o aplicativo (ou POST em `oauth2.googleapis.com/revoke` com o token lido de arquivo/entrada, nunca colado em chat) | **reautorizar** a caixa e gravar o novo refresh token nos secrets (`GOOGLE_GMAIL_REYNALDO_REFRESH_TOKEN`; `ACC_RISK_ALERTS_INBOUND_*`; Vercel Production). A caixa entra em incidente AUTH; a sonda imediata do R09 libera após a troca |
| REV-GOOGLE-CLIENT | client secret OAuth | Google Cloud Console → APIs e serviços → Credenciais → cliente → **redefinir segredo** | atualizar secret em todos os fluxos; refresh tokens existentes continuam, mas o cliente exige o novo segredo |
| REV-GOOGLE-APIKEY | chave de API Google | Credenciais → excluir/regenerar e restringir | atualizar consumidores |
| **REV-SUPABASE** | secret key / service_role (acesso total, ignora RLS) | Painel Supabase → Settings → API Keys → **rotacionar** (legado: rotacionar o JWT secret invalida também anon e sessões) | atualizar `SUPABASE_SECRET_KEY` (Vercel + GitHub), **redeploy**, rodar pré-voo. publishable/anon são públicas por desenho |
| REV-GH | token GitHub (PAT/app) | GitHub → Settings → Developer settings → apagar o token; auditar o *audit log* desde a exposição | recriar com mínimo privilégio |
| REV-VERCEL | token Vercel | Account Settings → Tokens → apagar; revisar *activity log* | recriar |
| REV-LLM | chave de IA (Anthropic/OpenAI) | console do provedor → apagar a chave; conferir uso | recriar |
| REV-PRIVATE-KEY | chave privada (conta de serviço/SSH) | IAM → Contas de serviço → Chaves → excluir; trocar `GOOGLE_WIF_*` se aplicável | gerar nova |
| REV-UNKNOWN | formato não reconhecido (ex.: `CRON_SECRET`, senha SMTP) | gerar novo valor, atualizar todos os consumidores, invalidar o antigo | listar consumidores antes |

**Aceite de qualquer revogação (feito pelo titular):** (1) provedor mostra a credencial revogada/removida; (2) tentativa com o valor antigo retorna 401/`invalid_grant` — **executada pelo titular, não pelo Claude**; (3) uso indevido desde a exposição verificado no log do provedor; (4) titular confirma por escrito ⇒ `credentialRevoked: true` no snapshot (`CRD-1`). Registrar apenas **classe + fingerprint + data**, nunca o valor.

## C. SPF/DKIM — inventário de remetentes e regularização (DNS **não** alterado)
**Estado hoje (releitura):** TXT raiz só `google-gws-recovery-domain-verification`; **sem SPF**; `google._domainkey` inexistente (outros seletores já testados em R09); DMARC `v=DMARC1; p=none; rua=mailto:dmarc@…`; MX único `aspmx.l.google.com`.

**Inventário de remetentes (confirmado em código):** o ACC envia e-mail real **somente** pela **Gmail API** (`GmailEmailProvider`; `AXION_EMAIL_PROVIDER=gmail`, demais casos = provedor fictício). Logo, para o piloto, o remetente legítimo = **Google Workspace**. **Não confirmável por código** (exige o painel): (a) SMTP personalizado em **Supabase Auth** (e-mails de login/link mágico); (b) SaaS que enviam "em nome" do domínio (CRM/marketing, impressoras, ferramentas de ticket); (c) listas/grupos. **Método autoritativo antes de publicar o SPF:** ler os **relatórios agregados DMARC** já recebidos em `dmarc@` (cada relatório lista IPs/serviços que enviaram como o domínio, com resultado SPF/DKIM) e o *registro de e-mail* do Admin Google; incluir cada remetente legítimo no **mesmo** SPF (só pode existir um).

**Registros propostos (aplicar só após o inventário):**
1. **SPF** — TXT na raiz: `v=spf1 include:_spf.google.com ~all` (+ `include:` de cada remetente adicional confirmado; começar com `~all`, não `-all`).
2. **DKIM** — Google Admin → Apps → Google Workspace → Gmail → **Autenticar e-mail** → domínio → **Gerar novo registro** (2048 bits, seletor `google`) → publicar o TXT `google._domainkey` → **Iniciar autenticação**.
3. **DMARC** — manter `p=none` durante todo o piloto; só subir para `quarantine` depois de SPF/DKIM alinhados e relatórios limpos por ≥ 7 dias (decisão posterior).
**Aceite:** `acc-preflight-weg --stage=PRE_VOO --dns` ⇒ `DNS-1` e `DNS-2` PASS; envio de teste a **uma** caixa controlada mostra `spf=pass dkim=pass dmarc=pass` no cabeçalho "Mensagem original". **Rollback:** remover o TXT publicado (efeito após o TTL). **Risco:** SPF com `-all` ou omitir um remetente legítimo derruba a entrega dele.

## D. Verificação remota somente leitura (manual, até haver token)
`GITHUB_TOKEN=<leitura> node scripts/acc-verify-remote.mjs --out=snapshot-github.json` (ou `gh variable list`, `gh workflow list --all`, `gh api repos/axionconstrucoes/core-services-07/actions/permissions`) e, para a Vercel, reautorizar o escopo da equipe (conector) **ou** `vercel list <projeto> --scope <equipe>`; informar `activeCommits` ao pré-voo. **Permissões efetivas do GitHub Actions:** análise estática dos 30 workflows — nenhum declara `contents: write`; 11 têm `schedule`; os de envio do piloto (`pilot-single-alert`, `risk-alerts-weg-dry-run`, `pilot-gmail-auth-check`) são **somente `workflow_dispatch`**. Configuração efetiva do repositório (permissão padrão do `GITHUB_TOKEN`, *environments*, aprovadores) **não lida**.
