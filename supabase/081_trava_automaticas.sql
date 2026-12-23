-- 081 (23/12/2026, caso Eliana, final 5484): trava das mensagens automáticas e fichas duplicadas.
--  * funil_envios_auto: toda mensagem automática enviada (ou barrada) — a função "whats" não repete a mesma
--    mensagem para o mesmo número em 20 h (ex.: fichas duplicadas mandavam tudo em dobro).
--  * funil_whats.nao_contatar_em / nao_contatar_frase: o paciente disse que não quer seguir; régua do exame,
--    pesquisa, retomadas e convites não saem mais para ele (a equipe e a Bia continuam podendo conversar).
--  * Agendador diário (7h41 SP): junta fichas repetidas do mesmo telefone (unificar_fichas).
-- Pode rodar de novo sem problema.

create table if not exists public.funil_envios_auto (
  id      bigserial primary key,
  em      timestamptz not null default now(),
  tel8    text not null,
  chave   text not null,
  tipo    text,
  texto   text,
  pulado  text            -- null = enviada; 'repetida' ou 'nao_quer' = barrada pela trava
);
create index if not exists funil_envios_auto_busca on public.funil_envios_auto (tel8, chave, em desc);
create index if not exists funil_envios_auto_em on public.funil_envios_auto (em desc);

alter table public.funil_envios_auto enable row level security;
drop policy if exists envios_auto_ler on public.funil_envios_auto;
create policy envios_auto_ler on public.funil_envios_auto for select to authenticated using (public.eh_admin());

alter table public.funil_whats add column if not exists nao_contatar_em timestamptz;
alter table public.funil_whats add column if not exists nao_contatar_frase text;

do $$ begin
  if exists (select 1 from cron.job where jobname = 'unificar-fichas') then perform cron.unschedule('unificar-fichas'); end if;
end $$;
select cron.schedule('unificar-fichas', '41 10 * * *', $$
  select net.http_post(
    url := 'https://odamgyzklsndepklmicl.supabase.co/functions/v1/whats',
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body := '{"acao":"unificar_fichas"}'::jsonb, timeout_milliseconds := 120000)
$$);

-- limpeza: registro de envios automáticos com mais de 60 dias
do $$ begin
  if exists (select 1 from cron.job where jobname = 'limpar-envios-auto') then perform cron.unschedule('limpar-envios-auto'); end if;
end $$;
select cron.schedule('limpar-envios-auto', '13 6 * * 0', $$ delete from public.funil_envios_auto where em < now() - interval '60 days' $$);

select jobname, schedule from cron.job where jobname in ('unificar-fichas', 'limpar-envios-auto');
