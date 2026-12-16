-- R25 / A26 — email_risk_signals.pillar passa a aceitar os SEIS pilares oficiais (SEGUROS e PROCEDIMENTOS_ENTREGA). ADITIVO: só amplia o conjunto
-- permitido; nenhuma linha é alterada; os valores históricos (4 pilares) continuam válidos. NÃO aplicada em produção sem autorização.
-- Escopos de delegação de revisão permanecem como estão ('TODAS' cobre os seis pilares); ampliar escopos individuais exige nova RPC (fora deste passo).
alter table public.email_risk_signals drop constraint if exists email_risk_signals_pillar_four_check;
alter table public.email_risk_signals drop constraint if exists email_risk_signals_pillar_six_check;
alter table public.email_risk_signals add constraint email_risk_signals_pillar_six_check
  check (pillar is null or pillar in ('PRAZO', 'CUSTO', 'SEGURANCA', 'QUALIDADE', 'SEGUROS', 'PROCEDIMENTOS_ENTREGA'));
-- Mesmo mapeamento nas funções SQL espelho: pilares novos não têm área funcional (só JURIDICO/COMERCIAL têm); nada a alterar.
