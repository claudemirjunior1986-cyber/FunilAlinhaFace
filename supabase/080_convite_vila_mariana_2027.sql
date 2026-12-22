-- 080 (21/12/2026, pedido do Junior): convite "nova unidade Vila Mariana + on-line, agenda a partir de 04/01/2027"
-- para pacientes de SP (DDD 11–19) com plano Bradesco ou encaminhados ao presencial do Dr. Victor que nunca consultaram,
-- parados em lead / faltou / perdido (menos "vai fazer com outro profissional"). Um envio por número.
-- A lista é congelada agora em funil_convite_vm; o envio sai em 22/12/2026 às 9h30 (12:30 UTC) por um cron de uma vez só.
create table if not exists public.funil_convite_vm (
  paciente_id text primary key, telefone text not null, grupo text not null, texto text not null,
  criado_em timestamptz not null default now(), enviado_em timestamptz
);
alter table public.funil_convite_vm enable row level security;

insert into public.funil_convite_vm (paciente_id, telefone, grupo, texto)
with base as (
  select id, dados d, regexp_replace(coalesce(dados->>'telefone',''),'[^0-9]','','g') tel_full,
         regexp_replace(regexp_replace(coalesce(dados->>'telefone',''),'[^0-9]','','g'),'^55','') tel,
         case when (coalesce(dados->>'nomeConvenio','')||' '||coalesce(dados->>'convenio','')) ilike '%bradesco%' then 'bradesco' else 'moema' end grupo
  from public.funil_pacientes
  where coalesce(dados->>'etapa','') in ('lead','noshow','perdido','triagem')
    and coalesce(dados->>'motivoPerda','') not ilike '%outro profissional%'
    and ( (coalesce(dados->>'nomeConvenio','')||' '||coalesce(dados->>'convenio','')) ilike '%bradesco%'
       or (cirurgiao_email = 'admvictorssa@gmail.com' and coalesce(dados->>'modalidade','') = 'Presencial') )
), u as (
  select distinct on (right(tel,8)) * from base
  where length(tel) between 10 and 11 and left(tel,1) = '1'
  order by right(tel,8), (d->>'atualizadoEm') desc nulls last
), n as (
  select *, initcap(split_part(trim(coalesce(d->>'nome','')),' ',1)) nome1 from u
)
select id, '55' || tel, grupo,
  'Oi' || case when nome1 ~ '^[[:alpha:]]{3,}$' then ', ' || nome1 else '' end || '! Tudo bem? Aqui é a Bia, da Alinha Face 😊' || chr(10) ||
  'Que tal começar 2027 resolvendo o que te incomoda? ' ||
  case when grupo = 'bradesco'
    then 'Temos uma novidade: abrimos uma nova unidade em São Paulo, na *Vila Mariana* (Rua Botucatu, 591, pertinho do metrô Hospital São Paulo), que *atende pelo Bradesco Saúde*, e também temos a avaliação *on-line, por vídeo*.'
    else 'Da outra vez não conseguimos encaixar sua avaliação, e agora temos novidade: uma nova unidade em São Paulo, na *Vila Mariana* (Rua Botucatu, 591, pertinho do metrô Hospital São Paulo), e também a avaliação *on-line, por vídeo*.'
  end || chr(10) ||
  'A agenda abre a partir de *04/01*. Quer que eu já reserve um horário para você? Me diz se prefere presencial ou on-line e o melhor período 😊'
from n
on conflict (paciente_id) do nothing;

create or replace function public.enviar_convite_vm() returns int language plpgsql security definer set search_path = public as $$
declare k int := 0; r record;
begin
  for r in select * from funil_convite_vm where enviado_em is null loop
    insert into funil_avisos_medico (email, telefone, paciente_id, tipo, texto) values ('paciente', r.telefone, r.paciente_id, 'regua_convite_vm', r.texto);
    update funil_pacientes set dados = jsonb_set(dados || jsonb_build_object('conviteVM2027', to_char(now() at time zone 'America/Sao_Paulo','YYYY-MM-DD')), '{historico}',
        coalesce(case when jsonb_typeof(dados->'historico') = 'array' then dados->'historico' end, '[]'::jsonb)
        || jsonb_build_array(jsonb_build_object('data', to_char(now() at time zone 'America/Sao_Paulo','YYYY-MM-DD'), 'por', 'Bia',
             'texto', 'Convite enviado: nova unidade Vila Mariana + on-line, agenda a partir de 04/01/2027')))
      where id = r.paciente_id;
    update funil_convite_vm set enviado_em = now() where paciente_id = r.paciente_id;
    k := k + 1;
  end loop;
  perform cron.unschedule('convite-vm-2027');
  return k;
end $$;
revoke all on function public.enviar_convite_vm() from public, anon, authenticated;

select cron.schedule('convite-vm-2027', '30 12 22 12 *', $$select public.enviar_convite_vm()$$);
