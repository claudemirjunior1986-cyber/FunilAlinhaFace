-- 075 (14/12/2026): a Bia ofereceu horários e a pessoa não escolheu.
--  * 40 min depois sai UMA mensagem gentil ("Percebi que você ainda não escolheu o horário…"), só nessa fase.
--  * agendador a cada 10 min; a função confere o horário (8h–20h seg a sex, 8h–14h sáb, SP).
-- Pode rodar de novo sem problema.
alter table public.funil_whats add column if not exists retomada_horario_em timestamptz;
do $$ begin
  if exists (select 1 from cron.job where jobname = 'bia-retomada-horario') then perform cron.unschedule('bia-retomada-horario'); end if;
end $$;
select cron.schedule('bia-retomada-horario', '*/10 * * * 1-6', $$
  select net.http_post(
    url := 'https://odamgyzklsndepklmicl.supabase.co/functions/v1/whats',
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body := '{"acao":"retomada_horario"}'::jsonb, timeout_milliseconds := 60000)
$$);
