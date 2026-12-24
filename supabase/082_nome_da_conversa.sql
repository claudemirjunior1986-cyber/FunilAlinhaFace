-- 082: ao agendar, o nome dito pelo paciente (passado pela Bia) substitui o nome do perfil do WhatsApp na ficha,
-- para a confirmação e os lembretes saírem com o nome certo (caso 9170 Rayane/Brenno, 24/12/2026).
create or replace function public.agenda_agendar(
  p_chave text, p_modalidade text, p_data date, p_hora text,
  p_nome text, p_telefone text, p_chat_id text default null, p_obs text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m      agenda_medicos%rowtype;
  mod    text := case when lower(coalesce(p_modalidade,'')) like 'presen%' then 'Presencial' else 'Online' end;
  dig    text := regexp_replace(coalesce(p_telefone,''), '\D', '', 'g');
  t8     text;
  hh     text;
  slot   record;
  r      funil_pacientes%rowtype;
  achou  boolean := false;
  d      jsonb;
  hoje   text := to_char((now() at time zone 'America/Sao_Paulo')::date, 'YYYY-MM-DD');
  dias   text[] := array['domingo','segunda-feira','terça-feira','quarta-feira','quinta-feira','sexta-feira','sábado'];
  quando text;
  sug    jsonb;
begin
  select * into m from agenda_medicos where chave = p_chave and ativo;
  if not found then
    return jsonb_build_object('ok', false, 'motivo', 'medico_desconhecido');
  end if;
  if length(dig) < 8 then
    return jsonb_build_object('ok', false, 'motivo', 'telefone_invalido');
  end if;
  t8 := right(dig, 8);

  -- "9", "9h", "9:00", "09h30", "9.30" -> "09:00" / "09:30"
  hh := regexp_replace(lower(coalesce(p_hora,'')), '[^0-9]+', ':', 'g');
  hh := trim(both ':' from hh);
  if hh !~ ':' then hh := hh || ':00'; end if;
  begin
    hh := to_char(hh::time, 'HH24:MI');
  exception when others then
    return jsonb_build_object('ok', false, 'motivo', 'hora_invalida');
  end;

  perform pg_advisory_xact_lock(hashtext('agenda:' || p_chave));

  select * into r from funil_pacientes
   where right(regexp_replace(coalesce(dados->>'telefone',''), '\D', '', 'g'), 8) = t8
   order by atualizado_em desc limit 1
   for update;
  achou := found;

  -- qualquer minuto serve (10:00, 10:25, 10:50...), desde que esteja dentro da grade e livre
  select * into slot from agenda_livre_em(p_chave, mod, p_data, hh, case when achou then r.id end);
  if not found then
    select coalesce(jsonb_agg(jsonb_build_object('data', x.data, 'hora', x.hora) order by x.data, x.hora), '[]'::jsonb) into sug
      from (select * from agenda_slots(p_chave, mod, p_data, null, case when achou then r.id end) z
            order by z.data, z.hora limit 5) x;
    return jsonb_build_object('ok', false, 'motivo', 'horario_indisponivel', 'sugestoes', sug);
  end if;

  quando := dias[extract(dow from p_data)::int + 1] || ', ' || to_char(p_data, 'DD/MM') || ' às ' || hh;

  if achou then
    d := r.dados;
  else
    d := jsonb_build_object(
      'etapa', 'lead', 'tratamento', 'A definir', 'convenio', 'Não sabe', 'pagamento', 'A definir',
      'origem', 'Outro', 'fonte', 'Bia (WhatsApp)', 'opme', 0, 'valorProposta', 0,
      'historico', '[]'::jsonb, 'criadoEm', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
    r.id := 'p' || substr(md5(random()::text || clock_timestamp()::text), 1, 12);
  end if;

  -- 24/12/2026 (caso 9170): o nome que a Bia passa é o que o paciente disse na conversa; vale mais que o nome do perfil do WhatsApp
  if nullif(trim(coalesce(p_nome,'')),'') is not null and (coalesce(trim(d->>'nome'),'') = ''
       or lower(split_part(trim(d->>'nome'),' ',1)) <> lower(split_part(trim(p_nome),' ',1))) then
    d := d || jsonb_build_object('nome', trim(p_nome));
  end if;
  if coalesce(d->>'telefone','') = '' then d := d || jsonb_build_object('telefone', dig); end if;
  if p_chat_id is not null then d := d || jsonb_build_object('chatId', p_chat_id); end if;

  d := d || jsonb_build_object(
    'agendaMedico', p_chave,
    'cirurgiao', coalesce(m.email, ''),
    'dataConsulta', to_char(p_data, 'YYYY-MM-DD'),
    'horaConsulta', hh,
    'modalidade', mod,
    'local', case when mod = 'Presencial' then coalesce(slot.local, '') else 'Online' end,
    'agendadoPor', 'Bia',
    'atualizadoEm', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
  if coalesce(d->>'etapa','lead') in ('triagem','lead','agendou','noshow','perdido') then
    d := jsonb_set(d, '{etapa}', '"agendou"');
  end if;
  -- histórico: acrescenta a linha e guarda só as 40 mais recentes, em ordem cronológica
  d := jsonb_set(d, '{historico}', (
    select coalesce(jsonb_agg(z.h order by z.n), '[]'::jsonb)
    from (
      select e.h, e.n
      from jsonb_array_elements(
             (case when jsonb_typeof(d->'historico') = 'array' then d->'historico' else '[]'::jsonb end)
             || jsonb_build_array(jsonb_build_object('data', hoje,
                  'texto', 'Bia agendou consulta ' || lower(mod) || ' com ' || m.nome || ': ' || quando
                           || case when nullif(trim(coalesce(p_obs,'')),'') is not null then ' — ' || trim(p_obs) else '' end))
           ) with ordinality as e(h, n)
      order by e.n desc limit 40
    ) z));

  insert into funil_pacientes (id, dados) values (r.id, d)
  on conflict (id) do update set dados = excluded.dados;

  return jsonb_build_object(
    'ok', true,
    'paciente_id', r.id,
    'medico', m.nome,
    'modalidade', mod,
    'data', to_char(p_data, 'YYYY-MM-DD'),
    'hora', hh,
    'quando', quando,
    'local', case when mod = 'Presencial' then slot.local else 'Online' end,
    'endereco', case when mod = 'Presencial' then slot.endereco else null end);
end $$;
