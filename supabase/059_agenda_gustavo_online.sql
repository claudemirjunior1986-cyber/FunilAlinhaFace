-- 059: on-line do Dr. Gustavo pelo funil (02/12/2026) — a Bia (IA365) não tem Google Agenda.
--  * Gustavo vira médico com agenda no funil: seg a sex 08:45 às 20:00 e sábado 9h às 14h, só on-line, consultas de 15 min
--    SÓ em :15 e :45 (08:45, 09:15 ... 19:45).
--  * Os horários ocupados da agenda do Google dele chegam pelo script (agenda-gustavo.gs) a cada 5 min e
--    viram bloqueios (agenda_bloqueios, motivo 'google'), só início e fim, sem título.
--  * A consulta marcada pela Bia vira ficha do Gustavo; o mesmo script cria o evento no Google.
-- Pode rodar de novo sem problema.

insert into public.agenda_medicos (chave, nome, email, whatsapp, ativo)
values ('gustavo', 'Dr. Gustavo', 'gu.martins00@gmail.com', null, true)
on conflict (chave) do update set nome = excluded.nome, email = excluded.email, ativo = true;

delete from public.agenda_grade where medico = 'gustavo';
insert into public.agenda_grade (medico, dia_semana, inicio, fim, modalidades, local, endereco)
select 'gustavo', d, '08:45', '20:00', '{Online}', 'Online', null from generate_series(1, 5) d
union all select 'gustavo', 6, '09:00', '14:00', '{Online}', 'Online', null;   -- sábado 9h às 14h (09:15 ... 13:45)

-- só :15 e :45 para o Gustavo
create or replace function public.agenda_minuto_ok(p_chave text, p_ts timestamp) returns boolean
language sql immutable as $$
  select p_chave <> 'gustavo' or extract(minute from p_ts)::int in (15, 45)
$$;

create or replace function public.agenda_slots(
  p_chave text, p_modalidade text, p_de date default null, p_ate date default null, p_ignorar text default null
) returns table (data date, hora text, local text, endereco text)
language sql stable security definer set search_path = public as $$
  with agora as (select (now() at time zone 'America/Sao_Paulo') as t),
  periodo as (
    select greatest(coalesce(p_de, a.t::date),
                    case when a.t::time > '18:30' then a.t::date + 1 else a.t::date end) as de,
           coalesce(p_ate, greatest(coalesce(p_de, a.t::date), a.t::date) + 14) as ate,
           agenda_duracao(p_modalidade) as dur,
           case when lower(coalesce(p_modalidade,'')) like 'presen%' then 'Presencial' else 'Online' end as mod
    from agora a
  )
  select ts::date, to_char(ts, 'HH24:MI'), g.local, g.endereco
  from periodo p
  cross join lateral generate_series(p.de::timestamp, p.ate::timestamp, interval '1 day') dd
  join agenda_grade g on g.medico = p_chave
                     and g.dia_semana = extract(dow from dd)::int
                     and p.mod = any(g.modalidades)
  join agenda_medicos m on m.chave = g.medico and m.ativo
  cross join lateral generate_series(dd + g.inicio, dd + g.fim - make_interval(mins => p.dur),
                                     make_interval(mins => p.dur)) ts
  cross join agora a
  where ts >= a.t + interval '60 minutes'
    and agenda_minuto_ok(p_chave, ts)
    and not agenda_ocupado(p_chave, ts, ts + make_interval(mins => p.dur), p_ignorar)
  order by ts
$$;
revoke all on function public.agenda_slots(text, text, date, date, text) from public, anon, authenticated;
grant execute on function public.agenda_slots(text, text, date, date, text) to service_role;

create or replace function public.agenda_livre_em(
  p_chave text, p_modalidade text, p_data date, p_hora text, p_ignorar text default null
) returns table (local text, endereco text)
language sql stable security definer set search_path = public as $$
  with x as (
    select (p_data + p_hora::time) as ini, agenda_duracao(p_modalidade) as dur,
           case when lower(coalesce(p_modalidade,'')) like 'presen%' then 'Presencial' else 'Online' end as mod,
           (now() at time zone 'America/Sao_Paulo') as agora
  )
  select g.local, g.endereco
  from x
  join agenda_grade g on g.medico = p_chave and g.dia_semana = extract(dow from p_data)::int and x.mod = any(g.modalidades)
  join agenda_medicos m on m.chave = g.medico and m.ativo
  where p_hora::time >= g.inicio
    and p_hora::time + make_interval(mins => x.dur) <= g.fim
    and x.ini >= x.agora + interval '60 minutes'
    and agenda_minuto_ok(p_chave, x.ini)
    and not agenda_ocupado(p_chave, x.ini, x.ini + make_interval(mins => x.dur), p_ignorar)
  limit 1
$$;
