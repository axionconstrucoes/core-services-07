# ACC R21 — Aplicação controlada (NADA foi aplicado; Kill Switch permanece ligado)
Ordem (cada passo só com o seu "AUTORIZO" específico; SQL Editor do Supabase de **produção**, uma execução por vez, sem alterar o texto):
1. `sql/preflight_producao_somente_leitura.sql` — guarde a saída.
2. **A9b v2:** `sql/a9b_v2_revogar_privilegios.sql` → depois `sql/pos_verificacao_producao_somente_leitura.sql` (1º bloco). Rollback exato (se preciso): `sql/a9b_v2_rollback_exato.sql`. Avisos de "sem permissão para o papel supabase_admin" são esperados e inofensivos.
3. **Migration R17:** `sql/20261220100000_delivery_lead_days.sql` (transacional, aditiva). Depois o 2º bloco da pós-verificação. Rollback: antes de usar → `sql/rollback_antes_do_uso.sql` (integral; recusa com ROLLBACK_BLOCKED se já houver dados); depois de gravar antecedências → `sql/rollback_apos_uso.sql` (funcional, com preservação; NÃO é integral).
4. Registrar a versão `20261220100000` em `supabase_migrations.schema_migrations` só se aplicar pelo SQL Editor (a CLI faz isso sozinha).
Evidências de que cada SQL foi exercitado: `logs/` (stack completa limpa e em atualização, A9b com rollback exato, PGlite, RealPG 47/47, Node 24). Os SQL deste pacote são **cópias byte a byte** dos arquivos do repositório (SHA256 no manifesto).
