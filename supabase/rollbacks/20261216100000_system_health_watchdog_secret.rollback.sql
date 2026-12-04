-- ROLLBACK (manual, NAO e migration) de 20261216100000_system_health_watchdog_secret.sql. Transacional e idempotente.
-- Volta o heartbeat system-health ao segredo anterior (acc_system_health_cron_secret). Não toca no job nem em valores do Vault.
begin;
update public.acc_scheduler_heartbeats
   set secret_name = 'acc_system_health_cron_secret', updated_at = now()
 where job = 'system-health';
commit;
