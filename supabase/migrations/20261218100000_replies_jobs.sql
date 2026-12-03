-- REV.07.5 — Jobs independentes de PROCESSAMENTO DE RESPOSTAS (nunca geram alertas novos). Nascem DESLIGADOS; ativação é passo separado,
-- com autorização e registro na auditoria (select cron.alter_job((select jobid from cron.job where jobname = '<job>'), active := true)).
--
-- acc-replies       -> workflow weekly-schedule-email-ingestion.yml com phase=replies: lê a caixa DEDICADA de respostas, aplica a ação autorizada
--                      (alertas de risco E respostas SSMA, individuais ou em lote) e persiste a confirmação. NÃO executa as fases alerts/intake/compare.
-- acc-ssma-replies  -> /api/cron/ssma-notifications?repliesOnly=1: só envia as confirmações das respostas SSMA já persistidas; nenhuma notificação nova,
--                      nenhum follow-up/escalonamento.
-- Minuto 4 (não colide com gmail-sync 1, document/mpp workers 2/5, ssma-notifications 3, system-health 7).
-- Se acc-weekly-all (que já inclui a fase replies) estiver ligado, estes jobs são redundantes: manter apenas um dos dois.

insert into public.acc_scheduler_heartbeats (job, kind, target, secret_name, expected_interval, start_grace, max_run) values
  ('replies',      'GITHUB_WORKFLOW', 'weekly-schedule-email-ingestion.yml',               null,             interval '10 minutes', interval '15 minutes', interval '30 minutes'),
  ('ssma-replies', 'VERCEL_ROUTE',    '/api/cron/ssma-notifications?repliesOnly=1',         'acc_cron_secret', interval '5 minutes',  interval '5 minutes',  interval '5 minutes')
on conflict (job) do nothing;

do $sched$
declare
  v_id bigint;
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    select cron.schedule('acc-replies', '4-59/10 * * * *', $$select public.acc_scheduler_dispatch_workflow('replies', '{"phase":"replies"}'::jsonb)$$) into v_id;
    perform cron.alter_job(v_id, active := false);
    select cron.schedule('acc-ssma-replies', '4-59/5 * * * *', $$select public.acc_scheduler_call_route('ssma-replies')$$) into v_id;
    perform cron.alter_job(v_id, active := false);
  end if;
end;
$sched$;
