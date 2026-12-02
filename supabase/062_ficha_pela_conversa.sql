-- 062 (02/12/2026): Claude completa as fichas pela conversa do WhatsApp (nome, cidade, tratamento, convênio, origem, queixa).
-- A cada 20 min, das 8h às 21h (SP), até 8 fichas por vez; só fichas abertas com campo faltando e mensagem nova desde a última leitura.
-- Substitui a sincronização diária pelo GPT Maker (que parou de receber conversas com a troca para o IA365).
-- Pode rodar de novo sem problema.
do $$ begin
  if exists (select 1 from cron.job where jobname = 'ficha-pela-conversa') then perform cron.unschedule('ficha-pela-conversa'); end if;
end $$;
select cron.schedule('ficha-pela-conversa', '7,27,47 11-23 * * *', $$
  select net.http_post(
    url := 'https://odamgyzklsndepklmicl.supabase.co/functions/v1/whats',
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body := '{"acao":"preencher_fichas"}'::jsonb, timeout_milliseconds := 150000)
$$);
