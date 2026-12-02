-- 060 (02/12/2026): retomada gentil de leads parados + auditoria semanal automática da Bia.
--  * funil_whats ganha o controle de retomadas (no máximo 2 por ciclo: 1 dia e 3 dias depois de parar).
--  * agendador: retomada de hora em hora (9h–19h seg a sex, 9h–13h sáb, horário de SP; a função confere o horário).
--  * agendador: auditoria semanal na segunda de manhã (um lote a cada 10 min; no fim manda o resumo ao diretor).
-- Pode rodar de novo sem problema.
alter table public.funil_whats add column if not exists reengajes int not null default 0;
alter table public.funil_whats add column if not exists reengaje_em timestamptz;

do $$ begin
  if exists (select 1 from cron.job where jobname = 'bia-retomada') then perform cron.unschedule('bia-retomada'); end if;
  if exists (select 1 from cron.job where jobname = 'bia-auditoria-semanal') then perform cron.unschedule('bia-auditoria-semanal'); end if;
end $$;
select cron.schedule('bia-retomada', '41 12-22 * * 1-6', $$
  select net.http_post(
    url := 'https://odamgyzklsndepklmicl.supabase.co/functions/v1/whats',
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body := '{"acao":"reengajar"}'::jsonb, timeout_milliseconds := 120000)
$$);
select cron.schedule('bia-auditoria-semanal', '*/10 11-14 * * 1', $$
  select net.http_post(
    url := 'https://odamgyzklsndepklmicl.supabase.co/functions/v1/whats',
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body := '{"acao":"auditoria_semanal_passo"}'::jsonb, timeout_milliseconds := 150000)
$$);
