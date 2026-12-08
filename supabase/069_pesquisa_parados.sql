-- 069 (08/12/2026): pesquisa com quem consultou e parou. Todo dia útil às 10h17 (SP), o sistema procura quem
-- consultou há 21+ dias e está com a conversa parada há 14+ dias (1 vez a cada 90 dias por paciente) e manda a pesquisa.
do $$ begin
  if exists (select 1 from cron.job where jobname = 'pesquisa-parados') then perform cron.unschedule('pesquisa-parados'); end if;
end $$;
select cron.schedule('pesquisa-parados', '17 13 * * 1-5', $$
  select net.http_post(
    url := 'https://odamgyzklsndepklmicl.supabase.co/functions/v1/whats',
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body := '{"acao":"pesquisa_parados"}'::jsonb, timeout_milliseconds := 120000)
$$);
select jobname, schedule from cron.job where jobname = 'pesquisa-parados';
