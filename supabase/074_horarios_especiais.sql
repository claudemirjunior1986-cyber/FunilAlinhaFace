-- 13/12/2026: horários ESPECIAIS on-line, das 06:00 até o início da grade e do fim da grade até as 22:00.
-- A Bia continua OFERECENDO só a grade normal (agenda_slots ignora os especiais),
-- mas aceita agendar nesses horários quando o paciente pede (agenda_livre_em considera os especiais).

alter table public.agenda_grade add column if not exists especial boolean not null default false;

delete from public.agenda_grade where especial;

with dias as (
  select g.medico, g.dia_semana, min(g.inicio) ini, max(g.fim) fim
    from public.agenda_grade g
   where 'Online' = any(g.modalidades) and not g.especial
   group by 1, 2
)
insert into public.agenda_grade (medico, dia_semana, inicio, fim, modalidades, local, endereco, especial)
select medico, dia_semana, '06:00'::time, ini, '{Online}'::text[], 'Online'::text, null::text, true from dias where ini > '06:00'
union all
select medico, dia_semana, fim, '22:00'::time, '{Online}'::text[], 'Online'::text, null::text, true from dias where fim < '22:00';

-- oferta: só a grade normal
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
                     and not g.especial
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

-- agendar: aceita grade normal + especial. Uma consulta pode atravessar a emenda (ex.: 19:45 → 20:15),
-- por isso junta as faixas encostadas do mesmo dia antes de conferir.
create or replace function public.agenda_livre_em(
  p_chave text, p_modalidade text, p_data date, p_hora text, p_ignorar text default null
) returns table (local text, endereco text)
language sql stable security definer set search_path = public as $$
  with x as (
    select (p_data + p_hora::time) as ini, agenda_duracao(p_modalidade) as dur,
           case when lower(coalesce(p_modalidade,'')) like 'presen%' then 'Presencial' else 'Online' end as mod,
           (now() at time zone 'America/Sao_Paulo') as agora
  ),
  g as (
    select g.* from agenda_grade g, x
     where g.medico = p_chave and g.dia_semana = extract(dow from p_data)::int and x.mod = any(g.modalidades)
  )
  select coalesce((select g2.local from g g2 where p_hora::time >= g2.inicio and p_hora::time < g2.fim order by g2.especial limit 1), 'Online'),
         (select g2.endereco from g g2 where p_hora::time >= g2.inicio and p_hora::time < g2.fim order by g2.especial limit 1)
  from x
  join agenda_medicos m on m.chave = p_chave and m.ativo
  where exists (select 1 from g a, g b
                 where p_hora::time >= a.inicio and p_hora::time < a.fim
                   and (p_hora::time + make_interval(mins => x.dur)) > b.inicio
                   and (p_hora::time + make_interval(mins => x.dur)) <= b.fim
                   and (a.id = b.id or a.fim = b.inicio))
    and x.ini >= x.agora + interval '60 minutes'
    and agenda_minuto_ok(p_chave, x.ini)
    and not agenda_ocupado(p_chave, x.ini, x.ini + make_interval(mins => x.dur), p_ignorar)
  limit 1
$$;

select medico, dia_semana, inicio, fim, especial from agenda_grade
 where 'Online' = any(modalidades) order by medico, dia_semana, inicio;
