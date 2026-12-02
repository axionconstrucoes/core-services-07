-- ROLLBACK (manual, NAO e migration) de 20261215100000_system_health_pg_cron.sql. Transacional e idempotente.
-- Rollback do watchdog de 15 minutos: remove o job e o heartbeat. A rota continua existindo (chamável manualmente).
begin;
do $sched$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'acc-system-health';
  end if;
end;
$sched$;
delete from public.acc_scheduler_heartbeats where job = 'system-health';
commit;
