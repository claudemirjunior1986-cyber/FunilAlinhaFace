-- 064 (02/12/2026): resumo diário às 19h (SP) só para o Junior (funil_config diretor_whatsapp).
do $$ begin
  if exists (select 1 from cron.job where jobname = 'resumo-diario') then perform cron.unschedule('resumo-diario'); end if;
end $$;
select cron.schedule('resumo-diario', '3 22 * * *', $$
  select net.http_post(
    url := 'https://odamgyzklsndepklmicl.supabase.co/functions/v1/whats',
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body := '{"acao":"resumo_diario"}'::jsonb, timeout_milliseconds := 120000)
$$);
select jobname, schedule from cron.job where jobname in ('resumo-diario','bia-retomada','whats-sincronizar');
