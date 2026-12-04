-- Rollback REV.07.5 acc-replies / acc-ssma-replies. Transacional; RECUSA (ROLLBACK_BLOCKED) se algum dos jobs estiver ATIVO ou já tiver despachado
-- (histórico de execução é evidência; desligue antes com autorização).
begin;
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') and exists (select 1 from cron.job where jobname in ('acc-replies', 'acc-ssma-replies') and active) then
    raise exception 'ROLLBACK_BLOCKED: acc-replies/acc-ssma-replies está ATIVO; desligue com autorização antes de remover';
  end if;
  if exists (select 1 from public.acc_scheduler_heartbeats where job in ('replies', 'ssma-replies') and last_dispatch_at is not null) then
    raise exception 'ROLLBACK_BLOCKED: os jobs de respostas já despacharam (histórico em acc_scheduler_heartbeats); exporte e remova manualmente com autorização';
  end if;
end $$;
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname in ('acc-replies', 'acc-ssma-replies');
  end if;
end $$;
delete from public.acc_scheduler_heartbeats where job in ('replies', 'ssma-replies');
commit;
