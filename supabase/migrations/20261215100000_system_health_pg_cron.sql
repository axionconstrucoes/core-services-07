-- Watchdog de saúde do sistema a cada 15 minutos pelo pg_cron (agendador único). Antes: cron diário da Vercel
-- (30 10 * * *), removido de apps/web/vercel.json no mesmo PR. Sem segundo agendador para a mesma função.
--
-- A rota /api/cron/system-health é idempotente: incidente por impressão digital (project_id, fingerprint), entrega por
-- destinatário na outbox (acc_system_health_alert_deliveries) e encerramento condicional (status = OPEN). Rodar a cada
-- 15 min não gera e-mail repetido; incidentes já notificados são pulados.
--
-- Autenticação: Bearer do segredo `acc_cron_secret` (mesmo CRON_SECRET da rota ssma-notifications), lido do Vault por
-- acc_scheduler_call_route; a rota recusa chamadas sem o segredo (401). Sem segredo/URL base, a função retorna sem chamar.
--
-- O job nasce DESLIGADO (preserva as pausas autorizadas). Ativação, com registro na auditoria, é passo separado:
--   select cron.alter_job((select jobid from cron.job where jobname = 'acc-system-health'), active := true);

insert into public.acc_scheduler_heartbeats (job, kind, target, secret_name, expected_interval, start_grace, max_run) values
  ('system-health', 'VERCEL_ROUTE', '/api/cron/system-health', 'acc_cron_secret', interval '15 minutes', interval '5 minutes', interval '5 minutes')
on conflict (job) do nothing;

do $sched$
declare
  v_id bigint;
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    -- minuto 7 de cada quarto de hora: não colide com gmail-sync (1-59/15) nem com os workers (2-59/10, 5-59/10).
    select cron.schedule('acc-system-health', '7-59/15 * * * *', $$select public.acc_scheduler_call_route('system-health')$$) into v_id;
    perform cron.alter_job(v_id, active := false);
  end if;
end;
$sched$;
