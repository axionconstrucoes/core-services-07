-- Rollback exato de sla_weg_aplicar.sql. Uso: psql ... -v ON_ERROR_STOP=1 -v batch='<uuid impresso na aplicação>' -f sla_weg_rollback.sql
begin;
-- as regras inseridas são DESATIVADAS (nunca apagadas): o histórico permanece auditável
update public.sla_matrix_rules set active = false, updated_at = now() where id in (select rule_id from public.acc_r16_sla_weg_snapshot where batch = :'batch'::uuid and kind = 'inserted');
update public.sla_matrix_rules set active = true, updated_at = now() where id in (select rule_id from public.acc_r16_sla_weg_snapshot where batch = :'batch'::uuid and kind = 'deactivated');
commit;
