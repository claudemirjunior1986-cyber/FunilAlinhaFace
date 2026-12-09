-- 070 (08/12/2026): reativação única dos leads de implantes que pararam no quiz antigo.
-- A lista (id, primeiro nome, telefone) foi gravada direto no banco em funil_config k='reativar_implantes' (dados de paciente fora do git).
-- Dispara em 09/12 às 9h (SP) e se desagenda sozinho; a função apaga a lista depois do envio.
do $$ begin if exists (select 1 from cron.job where jobname='reativar-implantes') then perform cron.unschedule('reativar-implantes'); end if; end $$;
select cron.schedule('reativar-implantes', '0 12 9 12 *', $c$
  select net.http_post(url := 'https://odamgyzklsndepklmicl.supabase.co/functions/v1/whats', headers := '{"Content-Type":"application/json"}'::jsonb, body := '{"acao":"reativar_implantes"}'::jsonb, timeout_milliseconds := 150000);
  select cron.unschedule('reativar-implantes');
$c$);
