-- 066 (03/12/2026): aprendizado contínuo da Bia.
--  * funil_bia_aprendizados: cada erro da Bia encontrado nas conversas (um por linha), com o tipo,
--    o que aconteceu e como ela deveria ter respondido. Situação: novo → aplicado (entrou na Bia) ou descartado.
--  * Agendador diário (6h às 7h55, horário de SP): lê as conversas das últimas 24 h, grava os erros e prepara
--    as correções prontas (regra + exemplos) por tipo de erro. Na segunda, manda ao diretor o resumo da semana.
--  * Substitui a auditoria semanal antiga (bia-auditoria-semanal), que relia tudo de novo.
-- Pode rodar de novo sem problema.

create table if not exists public.funil_bia_aprendizados (
  id               bigserial primary key,
  criado_em        timestamptz not null default now(),
  dia              date not null,
  chat_id          text,
  categoria        text not null,
  o_que_aconteceu  text,
  trecho           text,
  como_deveria     text,
  status           text not null default 'novo' check (status in ('novo','aplicado','descartado')),
  status_em        timestamptz,
  status_por       text
);
create index if not exists funil_bia_apr_status on public.funil_bia_aprendizados (status, dia desc);
create index if not exists funil_bia_apr_cat on public.funil_bia_aprendizados (categoria, status);

alter table public.funil_bia_aprendizados enable row level security;
drop policy if exists bia_apr_ler on public.funil_bia_aprendizados;
create policy bia_apr_ler on public.funil_bia_aprendizados for select to authenticated using (public.eh_admin());
drop policy if exists bia_apr_mudar on public.funil_bia_aprendizados;
create policy bia_apr_mudar on public.funil_bia_aprendizados for update to authenticated using (public.eh_admin()) with check (public.eh_admin());

do $$ begin
  if exists (select 1 from cron.job where jobname = 'bia-auditoria-semanal') then perform cron.unschedule('bia-auditoria-semanal'); end if;
  if exists (select 1 from cron.job where jobname = 'bia-aprendizado-diario') then perform cron.unschedule('bia-aprendizado-diario'); end if;
end $$;
select cron.schedule('bia-aprendizado-diario', '*/5 9-10 * * *', $$
  select net.http_post(
    url := 'https://odamgyzklsndepklmicl.supabase.co/functions/v1/whats',
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body := '{"acao":"aprendizado_diario_passo"}'::jsonb, timeout_milliseconds := 150000)
$$);
