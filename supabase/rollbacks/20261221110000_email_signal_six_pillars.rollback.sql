-- ROLLBACK — sinais de e-mail com seis pilares (R25). Recusa (ROLLBACK_BLOCKED) se existir sinal SEGUROS/PROCEDIMENTOS_ENTREGA (evidência não é apagada nem reescrita).
begin;
do $$
begin
  if exists (select 1 from public.email_risk_signals where pillar in ('SEGUROS', 'PROCEDIMENTOS_ENTREGA')) then
    raise exception 'ROLLBACK_BLOCKED: há sinais de e-mail dos pilares SEGUROS/PROCEDIMENTOS_ENTREGA gravados; preserve-os (evidência)';
  end if;
end $$;
alter table public.email_risk_signals drop constraint if exists email_risk_signals_pillar_six_check;
alter table public.email_risk_signals drop constraint if exists email_risk_signals_pillar_four_check;
alter table public.email_risk_signals add constraint email_risk_signals_pillar_four_check
  check (pillar is null or pillar in ('PRAZO', 'CUSTO', 'SEGURANCA', 'QUALIDADE'));
commit;
