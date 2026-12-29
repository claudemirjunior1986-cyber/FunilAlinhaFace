-- 083 (29/12/2026): não lembra de consulta que o cirurgião já registrou (caso Wolney: atendido
-- na véspera, antes do horário marcado, e mesmo assim saíram os lembretes de 30 e 15 minutos).
-- registrar_consulta passa a guardar o horário que a consulta fecha (consultaRegistradaPara);
-- os lembretes pulam esse horário. Retorno marcado depois tem outra data/hora e continua com lembrete.

create or replace function public.consulta_ja_feita(d jsonb) returns boolean
language sql immutable as $$
  select coalesce(d->>'consultaRegistradaEm','') <> ''
     and coalesce(d->>'dataConsulta','') ~ '^\d{4}-\d{2}-\d{2}'
     and (
       coalesce(d->>'consultaRegistradaPara','') =
         left(d->>'dataConsulta',10) || ' ' || coalesce(substring(d->>'horaConsulta' from '^\d{1,2}:\d{2}'),'')
       -- fichas registradas antes desta regra: registro a menos de 2 dias da data marcada
       or (coalesce(d->>'consultaRegistradaPara','') = ''
           and (d->>'consultaRegistradaEm')::timestamptz >= (left(d->>'dataConsulta',10)::date - 2)::timestamptz)
     )
$$;

do $$
declare s text; n text;
begin
  -- registrar_consulta: guarda o horário que a consulta fecha
  s := pg_get_functiondef('public.registrar_consulta(text,boolean,boolean,text,text,text[])'::regprocedure);
  if position('consultaRegistradaPara' in s) = 0 then
    n := replace(s, $a$'consultaRegistradaEm', to_jsonb(now()),$a$,
      $a$'consultaRegistradaEm', to_jsonb(now()),
    'consultaRegistradaPara', coalesce(left(r.dados->>'dataConsulta',10) || ' ' || substring(r.dados->>'horaConsulta' from '^\d{1,2}:\d{2}'), ''),$a$);
    if n = s then raise exception 'registrar_consulta: trecho não encontrado'; end if;
    execute n;
  end if;

  -- lembretes de 30 e 15 minutos
  s := pg_get_functiondef('public.gerar_lembretes()'::regprocedure);
  if position('consulta_ja_feita' in s) = 0 then
    n := regexp_replace(s, $a$(and coalesce\(p\.dados->>'etapa',''\) not in \('perdido','noshow'[^)]*\))$a$,
      '\1 and not public.consulta_ja_feita(p.dados)');
    if n = s then raise exception 'gerar_lembretes: trecho não encontrado'; end if;
    execute n;
  end if;

  -- lembrete de 24 h
  s := pg_get_functiondef('public.lembretes_24h()'::regprocedure);
  if position('consulta_ja_feita' in s) = 0 then
    n := regexp_replace(s, $a$(and coalesce\(p\.dados->>'etapa',''\) not in \('perdido','noshow'[^)]*\))$a$,
      '\1 and not public.consulta_ja_feita(p.dados)');
    if n = s then raise exception 'lembretes_24h: trecho não encontrado'; end if;
    execute n;
  end if;
end $$;

-- Wolney: marca a consulta de 29/12 10:00 como a que ele fez em 28/12
update funil_pacientes set dados = dados || jsonb_build_object('consultaRegistradaPara', '2026-12-29 10:00')
 where id = 'gm20261227-99102711';
