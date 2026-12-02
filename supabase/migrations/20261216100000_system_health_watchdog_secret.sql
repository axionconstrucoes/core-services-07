-- Credencial EXCLUSIVA do watchdog system-health (complementa 20261215100000, já aplicada; não a modifica).
-- O heartbeat `system-health` passa a usar o segredo Vault `acc_system_health_watchdog_secret` (= env Vercel
-- ACC_SYSTEM_HEALTH_WATCHDOG_SECRET), distinto do CRON_SECRET e dos segredos de SSMA/riscos. A rota system-health
-- aceita CRON_SECRET ou esse segredo; nenhuma outra rota aceita o novo.
-- Só aponta o nome do segredo: nenhum valor é criado, lido ou alterado aqui. O valor é gravado manualmente no Vault.
-- Não altera o job `acc-system-health` (agendamento `7-59/15 * * * *` e estado desligado preservados).
-- Idempotente; sem efeito se a linha `system-health` não existir.
update public.acc_scheduler_heartbeats
   set secret_name = 'acc_system_health_watchdog_secret', updated_at = now()
 where job = 'system-health'
   and secret_name is distinct from 'acc_system_health_watchdog_secret';
