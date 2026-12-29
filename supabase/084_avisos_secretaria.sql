-- 084 (29/12/2026): Daniely (secretária, comissionada) — perfil e avisos de WhatsApp da secretaria.
-- Ela cuida de cobrar exames e acompanhar o paciente da consulta até o retorno e a cirurgia.
-- Avisos na hora (gatilho na ficha):
--   🧪 cirurgião acabou de pedir exames   📥 exames entregues (marcar retorno)   ✅ cirurgia autorizada (marcar data)
-- Resumo de segunda a sábado de manhã: exames pedidos há 5+ dias, exames entregues sem retorno,
--   retornos do dia e convênio/autorização parados.
-- Vai para quem tem papel 'secretaria', WhatsApp no perfil e avisos ligados. Pode rodar de novo.

insert into public.perfis (email, nome, papel, whatsapp, avisos_whats)
values ('danysilva2178@gmail.com', 'Daniely', 'secretaria', '5517997872153', true)
on conflict (email) do update set papel = 'secretaria', nome = excluded.nome,
  whatsapp = excluded.whatsapp, avisos_whats = true;

create or replace function public.avisar_secretaria(p_texto text, p_paciente text default null) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  insert into funil_avisos_medico (email, telefone, paciente_id, tipo, texto)
  select email, whatsapp, p_paciente, 'alerta', left(p_texto, 1500)
    from perfis where papel = 'secretaria' and whatsapp is not null and coalesce(avisos_whats, false);
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.avisar_secretaria(text, text) from public, anon, authenticated;

create or replace function public.trg_avisos_secretaria() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  d jsonb := new.dados; o jsonb := coalesce(old.dados, '{}'::jsonb);
  et text := coalesce(new.dados->>'etapa',''); et0 text := coalesce(old.dados->>'etapa','');
  cir text; nome text; tel text; link text; exames text;
begin
  if coalesce(d->>'demo','') = 'true' then return new; end if;
  select p.nome into cir from perfis p where p.email = new.cirurgiao_email;
  nome := coalesce(nullif(trim(d->>'nome'),''), 'Paciente');
  tel := regexp_replace(coalesce(d->>'telefone',''), '\D', '', 'g');
  link := 'https://funil-alinhaface.pages.dev/painel.html?abrir=' || new.id;

  -- cirurgião registrou a consulta pedindo exames
  if coalesce(d->>'consultaPediuExames','') = 'true'
     and coalesce(d->>'consultaRegistradaEm','') <> coalesce(o->>'consultaRegistradaEm','') then
    exames := nullif(trim(coalesce(d->>'examesPedidos','')), '');
    if exames is null and jsonb_typeof(d->'examesTipos') = 'array' then
      select nullif(string_agg(x, ', '), '') into exames from jsonb_array_elements_text(d->'examesTipos') x;
    end if;
    perform avisar_secretaria('🧪 *Exames pedidos agora — Alinha Face*' || chr(10)
      || 'Paciente: ' || nome || case when length(tel) >= 10 then ' · wa.me/' || tel else '' end || chr(10)
      || 'Cirurgião: ' || coalesce(cir, '—') || chr(10)
      || 'Exames: ' || coalesce(left(exames, 300), 'ver na ficha')
      || case when coalesce(d->>'voucherEmitido','') <> '' then chr(10) || 'Voucher Blume: emitido ✅' else '' end
      || chr(10) || chr(10) || '➡️ Combinar com o paciente onde e quando ele vai fazer os exames.'
      || chr(10) || 'Ficha: ' || link, new.id);
  end if;

  -- exames entregues
  if et = 'exames_ok' and et0 <> 'exames_ok' then
    perform avisar_secretaria('📥 *Exames entregues — Alinha Face*' || chr(10)
      || 'Paciente: ' || nome || ' · ' || coalesce(cir, '—') || chr(10) || chr(10)
      || '➡️ Marcar o retorno com o cirurgião.' || chr(10) || 'Ficha: ' || link, new.id);
  end if;

  -- cirurgia autorizada
  if et = 'autorizado' and et0 <> 'autorizado' then
    perform avisar_secretaria('✅ *Cirurgia autorizada — Alinha Face*' || chr(10)
      || 'Paciente: ' || nome || ' · ' || coalesce(cir, '—')
      || coalesce(' · ' || nullif(d->>'nomeConvenio',''), '') || chr(10) || chr(10)
      || '➡️ Marcar a data da cirurgia com o cirurgião e o hospital.' || chr(10) || 'Ficha: ' || link, new.id);
  end if;
  return new;
exception when others then
  return new;   -- aviso nunca impede salvar a ficha
end $$;

drop trigger if exists avisos_secretaria on public.funil_pacientes;
create trigger avisos_secretaria after update on public.funil_pacientes
  for each row execute function public.trg_avisos_secretaria();

-- resumo da manhã
create or replace function public.resumo_secretaria() returns int
language plpgsql security definer set search_path = public as $$
declare
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  t text; bloco text; n int; tot int := 0;
begin
  t := '☀️ *Bom dia! Pendências da secretaria — Alinha Face*';

  -- exames pedidos há 5 dias ou mais
  with c as (
    select coalesce(nullif(trim(p.dados->>'nome'),''),'Sem nome') as nome, pf.nome as cir,
           hoje - coalesce(nullif(left(p.dados->>'dataExames',10),'')::date, (p.dados->>'consultaRegistradaEm')::timestamptz::date) as dias
      from funil_pacientes p left join perfis pf on pf.email = p.cirurgiao_email
     where p.dados->>'etapa' = 'exames_sol' and coalesce(p.dados->>'demo','') <> 'true'
       and coalesce(nullif(left(p.dados->>'dataExames',10),''), left(p.dados->>'consultaRegistradaEm',10)) is not null)
  select count(*), string_agg('• ' || nome || ' (' || coalesce(cir,'—') || ') — ' || dias || ' dias' || case when dias = 5 then ' 🔴 novo' else '' end, chr(10) order by dias desc)
           filter (where rn <= 12)
    into n, bloco from (select *, row_number() over (order by dias desc) rn from c where dias >= 5) x;
  if n > 0 then
    t := t || chr(10) || chr(10) || '🧪 *Cobrar exames* (pedidos há 5+ dias): ' || n || chr(10) || bloco
      || case when n > 12 then chr(10) || '…e mais ' || (n - 12) || ' no painel' else '' end;
    tot := tot + n;
  end if;

  -- exames entregues sem retorno marcado (2+ dias)
  with c as (
    select coalesce(nullif(trim(p.dados->>'nome'),''),'Sem nome') as nome, pf.nome as cir,
           hoje - coalesce(nullif(left(p.dados->>'dataExamesOk',10),'')::date, p.atualizado_em::date) as dias
      from funil_pacientes p left join perfis pf on pf.email = p.cirurgiao_email
     where p.dados->>'etapa' = 'exames_ok' and coalesce(p.dados->>'demo','') <> 'true'
       and not (coalesce(p.dados->>'dataConsulta','') ~ '^\d{4}-\d{2}-\d{2}' and left(p.dados->>'dataConsulta',10)::date >= hoje))
  select count(*), string_agg('• ' || nome || ' (' || coalesce(cir,'—') || ') — ' || dias || ' dias', chr(10) order by dias desc) filter (where rn <= 10)
    into n, bloco from (select *, row_number() over (order by dias desc) rn from c where dias >= 2) x;
  if n > 0 then
    t := t || chr(10) || chr(10) || '📥 *Exames entregues, falta marcar retorno*: ' || n || chr(10) || bloco
      || case when n > 10 then chr(10) || '…e mais ' || (n - 10) || ' no painel' else '' end;
    tot := tot + n;
  end if;

  -- retornos de hoje
  select count(*), string_agg('• ' || coalesce(left(p.dados->>'horaConsulta',5),'') || ' ' || coalesce(nullif(trim(p.dados->>'nome'),''),'Sem nome') || ' (' || coalesce(pf.nome,'—') || ')', chr(10) order by p.dados->>'horaConsulta')
    into n, bloco
    from funil_pacientes p left join perfis pf on pf.email = p.cirurgiao_email
   where p.dados->>'etapa' = any(public.etapas_secretaria()) and coalesce(p.dados->>'demo','') <> 'true'
     and left(p.dados->>'dataConsulta',10) = to_char(hoje,'YYYY-MM-DD') and not public.consulta_ja_feita(p.dados);
  if n > 0 then
    t := t || chr(10) || chr(10) || '📅 *Retornos hoje*: ' || n || chr(10) || bloco;
    tot := tot + n;
  end if;

  -- convênio / autorização parados há 7+ dias
  with c as (
    select coalesce(nullif(trim(p.dados->>'nome'),''),'Sem nome') as nome, pf.nome as cir, hoje - p.atualizado_em::date as dias
      from funil_pacientes p left join perfis pf on pf.email = p.cirurgiao_email
     where p.dados->>'etapa' in ('docs_conv','autorizacao') and coalesce(p.dados->>'demo','') <> 'true')
  select count(*), string_agg('• ' || nome || ' (' || coalesce(cir,'—') || ') — ' || dias || ' dias sem novidade', chr(10) order by dias desc) filter (where rn <= 8)
    into n, bloco from (select *, row_number() over (order by dias desc) rn from c where dias >= 7) x;
  if n > 0 then
    t := t || chr(10) || chr(10) || '📄 *Convênio/autorização parados*: ' || n || chr(10) || bloco;
    tot := tot + n;
  end if;

  if tot = 0 then return 0; end if;
  t := t || chr(10) || chr(10) || 'Painel: https://funil-alinhaface.pages.dev/painel.html';
  return avisar_secretaria(t, null);
end $$;
revoke all on function public.resumo_secretaria() from public, anon, authenticated;

-- segunda a sábado, 8h12 de Brasília (11h12 UTC)
select cron.unschedule('resumo-secretaria') where exists (select 1 from cron.job where jobname = 'resumo-secretaria');
select cron.schedule('resumo-secretaria', '12 11 * * 1-6', $$ select public.resumo_secretaria() $$);
