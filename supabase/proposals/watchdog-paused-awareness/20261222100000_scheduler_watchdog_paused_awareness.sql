-- R25 REV.05 / A49+A57 — Watchdog do agendador consciente de PAUSA e de desfecho desconhecido. NÃO APLICAR em produção sem autorização.
--
-- PROBLEMA (evidência de produção, 14/12/2026): 9 jobs do pg_cron estão DESATIVADOS por decisão (Kill Switch / retomada pendente) e o watchdog
-- abre incidentes NO_RECENT_SUCCESS permanentes para eles; além disso, quando a resposta do pg_net (retenção 6 h) já foi purgada, a reconciliação grava
-- last_failure_code='RESPONSE_EXPIRED' e o watchdog trata isso como ROUTE_FAILURE/DISPATCH_FAILED (desfecho DESCONHECIDO virou "falha").
--
-- O QUE FAZ (somente funções; sem tabela/coluna/dado novo):
--   1. public.acc_scheduler_job_paused(p_job): true se existir o job 'acc-<job>' no pg_cron E ele estiver inativo. Sem pg_cron (ambientes de teste) = false.
--   2. Redefine public.acc_scheduler_watchdog(): job PAUSADO => um único incidente 'scheduler:<job>:PAUSED' (visível, NÃO é falha; a retomada é decisão do
--      administrador) e NENHUM incidente de falha/ausência de sucesso; RESPONSE_EXPIRED não é mais falha (desfecho desconhecido). Job ATIVO: lógica idêntica à
--      de 20261212100000 (resolução do projeto, motivos, idempotência).
-- O QUE NÃO FAZ: não ativa/desativa/dispara nenhum job; não apaga incidentes (os OPEN antigos são RESOLVIDOS pelo próprio watchdog quando o motivo deixa de valer,
-- exatamente como já era o comportamento — e o motivo PAUSED continua visível). Não toca record_risk_alert_action, SLA nem Kill Switch.
-- Rollback: supabase/rollbacks/20261222100000_scheduler_watchdog_paused_awareness.rollback.sql (restaura o corpo de 20261212100000; remove o helper).

create or replace function public.acc_scheduler_job_paused(p_job text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_paused boolean := false;
begin
  if to_regclass('cron.job') is null then
    return false;
  end if;
  execute 'select exists (select 1 from cron.job j where j.jobname = $1 and not j.active)' into v_paused using 'acc-' || p_job;
  return coalesce(v_paused, false);
end;
$$;
revoke all on function public.acc_scheduler_job_paused(text) from public, anon, authenticated, service_role;

create or replace function public.acc_scheduler_watchdog()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.acc_scheduler_heartbeats%rowtype;
  v_project uuid;
  v_reason text;
  v_active text[];
  v_paused boolean;
  v_all text[] := array['DISPATCH_FAILED', 'DISPATCH_WITHOUT_START', 'STARTED_WITHOUT_FINISH', 'JOB_FAILED', 'ROUTE_FAILURE', 'NO_RECENT_SUCCESS', 'PAUSED'];
  v_neg timestamptz := '-infinity';
begin
  for r in select * from public.acc_scheduler_heartbeats loop
    perform public.acc_scheduler_reconcile(r.job);
  end loop;

  select p.id into v_project from public.projects p where p.id = '00000000-0000-4000-8000-000000000001'::uuid;
  if v_project is null then
    select p.id into v_project from public.projects p order by p.start_date, p.id limit 1;
  end if;
  if v_project is null then
    return;
  end if;

  for r in select * from public.acc_scheduler_heartbeats loop
    v_active := array[]::text[];
    v_paused := public.acc_scheduler_job_paused(r.job);
    if v_paused then
      -- Pausa deliberada: mostra o estado, não acusa falha nem ausência de sucesso.
      v_active := array_append(v_active, 'PAUSED');
    else
      if r.kind = 'GITHUB_WORKFLOW' then
        -- RESPONSE_EXPIRED = a resposta do disparo foi purgada antes da reconciliação: desfecho DESCONHECIDO, não falha.
        if r.last_failure_code is not null and r.last_failure_code not like 'JOB_%' and r.last_failure_code <> 'RESPONSE_EXPIRED'
           and r.last_failure_at > coalesce(r.last_started_at, v_neg) then
          v_active := array_append(v_active, 'DISPATCH_FAILED');
        end if;
        if r.last_dispatch_http_status = 204 and r.last_dispatch_at < now() - r.start_grace
           and coalesce(r.last_started_at, v_neg) < r.last_dispatch_at then
          v_active := array_append(v_active, 'DISPATCH_WITHOUT_START');
        end if;
        if r.last_started_at is not null and r.last_started_at > coalesce(r.last_finished_at, v_neg)
           and r.last_started_at < now() - r.max_run then
          v_active := array_append(v_active, 'STARTED_WITHOUT_FINISH');
        end if;
        if r.last_conclusion in ('failure', 'cancelled') then
          v_active := array_append(v_active, 'JOB_FAILED');
        end if;
      else
        if r.last_failure_at is not null and r.last_failure_code is distinct from 'RESPONSE_EXPIRED'
           and r.last_failure_at > coalesce(r.last_success_at, v_neg) then
          v_active := array_append(v_active, 'ROUTE_FAILURE');
        end if;
      end if;
      if r.last_success_at is null or r.last_success_at < now() - (r.expected_interval * 3) then
        v_active := array_append(v_active, 'NO_RECENT_SUCCESS');
      end if;
    end if;

    foreach v_reason in array v_all loop
      if v_reason = any(v_active) then
        insert into public.acc_system_health_incidents (project_id, source_type, fingerprint, status, summary, first_detected_at, last_detected_at)
        values (v_project, 'SCHEDULER', 'scheduler:' || r.job || ':' || v_reason, 'OPEN',
                case when v_reason = 'PAUSED'
                     then 'Agendador ' || r.job || ': PAUSADO (pg_cron inativo por decisão do administrador). Não é falha; retomar exige autorização.'
                     else 'Agendador ' || r.job || ': ' || v_reason || coalesce(' (último código: ' || r.last_failure_code || ')', '') || '.' end,
                now(), now())
        on conflict (project_id, fingerprint) do update
          set status = 'OPEN', last_detected_at = now(), resolved_at = null, summary = excluded.summary;
      else
        update public.acc_system_health_incidents
           set status = 'RESOLVED', resolved_at = now()
         where project_id = v_project and fingerprint = 'scheduler:' || r.job || ':' || v_reason and status = 'OPEN';
      end if;
    end loop;
  end loop;
end;
$$;
revoke all on function public.acc_scheduler_watchdog() from public, anon, authenticated, service_role;
