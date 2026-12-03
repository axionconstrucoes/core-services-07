-- Rollback REV.07.4 prazo comprometido. ATENÇÃO: descarta o histórico de compromissos/prorrogações (append-only) — exportar antes se houver dados reais.
drop function if exists public.extend_committed_deadline(uuid, timestamptz, text, text, boolean);
drop function if exists public.register_committed_deadline(uuid, text, timestamptz, text);
drop function if exists public.sla_commitment_validate_due(text, text, timestamptz);
drop trigger if exists sla_action_commitments_no_update on public.sla_action_commitments;
drop table if exists public.sla_action_commitments;
drop function if exists public.sla_action_commitments_append_only();
alter table public.sla_actions drop column if exists commitment_extensions, drop column if exists committed_original_due_at, drop column if exists committed_due_at;
