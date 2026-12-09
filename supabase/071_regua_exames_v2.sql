-- 071 (09/12/2026): nova régua dos exames, aprovada pelo Junior.
-- Depois que o cirurgião pede exames, se o paciente ainda não marcou nem fez:
--   D+4: pergunta o motivo (6 opções) · D+7: lembrete curto · D+14: última pergunta (6 opções) + recado para a Ana ligar
--   D+45 sem resposta: marca como pausado (sem mensagem).
-- Para quando o paciente responde (a função "whats" marca reguaExame.respondeu e avisa o Junior e a Ana),
-- quando a ficha tem exame agendado/realizado, ou etapa perdido/no-show.
-- Todo mundo começa pela pergunta (D+4 ou depois, até D+44); depois D+7 (3+ dias após a anterior) e D+14 (7+ dias após).
-- Pula quem tem follow-up com "cobrar em" futuro, reguaExame.pularAte futuro ou respondeu sobre o exame nos últimos 14 dias.
-- Não começa para quem recebeu a pesquisa de quem parou nos últimos 60 dias ou conversou nos últimos 2 dias.
-- Envio de segunda a sábado às 10h07 (SP). Substitui a régua da 045 (D+2/D+5/D+8), que fica desligada.
-- regua_exames_v2(true) só simula: devolve quem receberia o quê, sem enviar nem marcar nada.

create or replace function public.regua_exames_v2(p_simular boolean default false)
returns table(paciente text, dias int, passo text)
language plpgsql security definer set search_path = public as $$
declare
  r      record;
  d      jsonb;
  rg     jsonb;
  hoje   date := (now() at time zone 'America/Sao_Paulo')::date;
  agora  text := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  base   date;
  ult    date;
  dd     int;
  etapa  text;
  tel    text;
  nome1  text;
  medico text;
  txt    text;
  opc    text := chr(10) || '1️⃣ O valor do exame está alto' || chr(10) || '2️⃣ O plano não autorizou ou está demorando'
                 || chr(10) || '3️⃣ Não sei onde fazer' || chr(10) || '4️⃣ Ainda não tive tempo'
                 || chr(10) || '5️⃣ Já fiz o exame' || chr(10) || '6️⃣ Outro motivo';
begin
  for r in
    select p.id, p.dados, p.cirurgiao_email from funil_pacientes p
     where coalesce((p.dados->>'consultaPediuExames')::boolean, false)
       and coalesce(p.dados->>'exameAgendadoPara','') = '' and coalesce(p.dados->>'exameRealizadoEm','') = ''
       and coalesce(p.dados->>'etapa','') not in ('perdido','noshow','perdido_outra')
       and coalesce((p.dados->>'demo')::boolean, false) = false
  loop
    d := r.dados;
    rg := case when jsonb_typeof(d->'reguaExame') = 'object' then d->'reguaExame' else '{}'::jsonb end;
    continue when rg ? 'respondeu' or rg ? 'pausado' or rg ? 'feito';
    -- a equipe combinou uma data com o paciente (follow-up com "cobrar em" no futuro) ou pediu para pular até uma data
    continue when coalesce(rg->>'pularAte','') ~ '^\d{4}-\d{2}-\d{2}' and (rg->>'pularAte')::date >= hoje;
    continue when exists (select 1 from jsonb_array_elements(case when jsonb_typeof(d->'historico') = 'array' then d->'historico' else '[]'::jsonb end) h
                           where coalesce(h->>'cobrarEm','') ~ '^\d{4}-\d{2}-\d{2}' and (h->>'cobrarEm')::date >= hoje);
    base := coalesce(
      case when left(coalesce(d->>'examesPedidosEm',''),10) ~ '^\d{4}-\d{2}-\d{2}$' then left(d->>'examesPedidosEm',10)::date end,
      case when left(coalesce(d->>'consultaRegistradaEm',''),10) ~ '^\d{4}-\d{2}-\d{2}$' then left(d->>'consultaRegistradaEm',10)::date end);
    continue when base is null or base < hoje - 60;
    -- o paciente já respondeu sobre o exame nas últimas 2 semanas (régua antiga): quem conduz é a equipe/Bia.
    -- Respostas de antes da data do pedido não contam (pedido reenviado: a régua recomeça dessa data).
    continue when exists (select 1 from jsonb_array_elements(case when jsonb_typeof(d->'historico') = 'array' then d->'historico' else '[]'::jsonb end) h
                           where coalesce(h->>'texto','') ilike 'Respondeu à régua do exame%'
                             and coalesce(h->>'data','') ~ '^\d{4}-\d{2}-\d{2}' and left(h->>'data',10)::date > hoje - 14
                             and left(h->>'data',10)::date >= base);
    dd := hoje - base;
    -- próximo passo na ordem (todo mundo começa pela pergunta), com intervalo mínimo desde a última mensagem da régua
    ult := greatest(coalesce((rg->>'d4')::date, '2000-01-01'), coalesce((rg->>'d7')::date, '2000-01-01'), coalesce((rg->>'d14')::date, '2000-01-01'));
    etapa := case
      when not rg ? 'd4' then case when dd between 4 and 44 then 'd4' end
      when not rg ? 'd7' then case when dd >= 7 and hoje - ult >= 3 then 'd7' end
      when not rg ? 'd14' then case when dd >= 14 and hoje - ult >= 7 then 'd14' end
      else case when dd >= 45 and hoje - ult >= 14 then 'd45' end end;
    continue when etapa is null;
    -- não começa a régua para quem respondeu a pesquisa de quem parou há pouco ou está conversando agora
    if etapa = 'd4' then
      continue when coalesce(d->>'pesquisaParadoEm','') ~ '^\d{4}-\d{2}-\d{2}' and left(d->>'pesquisaParadoEm',10)::date > hoje - 60;
      continue when exists (select 1 from funil_whats w where w.tel8 = right(regexp_replace(coalesce(d->>'telefone',''), '\D', '', 'g'), 8)
                              and w.ultima_em > now() - interval '2 days');
    end if;

    paciente := coalesce(nullif(d->>'nome',''), r.id); dias := dd; passo := etapa;
    return next;
    continue when p_simular;

    select nome into medico from perfis where email = coalesce(r.cirurgiao_email, d->>'consultaRegistradaPor');
    medico := coalesce(nullif(medico,''), 'especialista');
    nome1 := initcap(split_part(trim(coalesce(d->>'nome','')), ' ', 1));
    tel := regexp_replace(coalesce(d->>'telefone',''), '\D', '', 'g');

    if etapa = 'd45' then
      d := jsonb_set(d, '{historico}', coalesce(case when jsonb_typeof(d->'historico') = 'array' then d->'historico' end, '[]'::jsonb)
             || jsonb_build_array(jsonb_build_object('data', hoje::text, 'por', 'Bia', 'texto', 'Régua do exame encerrada: 45 dias sem resposta (pausado).')));
    elsif length(tel) >= 10 and coalesce(d->>'telefone','') not like '%@lid%' then
      if etapa = 'd4' then
        txt := 'Oi' || case when nome1 <> '' then ', ' || nome1 else '' end || '! Tudo bem? Aqui é da Alinha Face 😊 O ' || medico
          || ' pediu seu exame para dar continuidade ao seu tratamento, e estou aqui para te ajudar nessa etapa. Me conta, qual destas opções se parece mais com a sua situação?'
          || opc || chr(10) || 'É só me responder com o número que eu te ajudo a resolver.';
      elsif etapa = 'd7' then
        txt := case when nome1 <> '' then nome1 || ', p' else 'P' end || 'assando para saber se conseguiu ver o seu exame 😊 Se precisar de ajuda, é só me responder com o número da opção que eu resolvo com você.';
      else
        txt := 'Oi' || case when nome1 <> '' then ', ' || nome1 else '' end || '! Sei que a rotina é corrida 😊 Seu exame é o próximo passo para o ' || medico
          || ' seguir com o seu tratamento, e continuo aqui para te ajudar. Se algo estiver dificultando, me diga qual opção:' || opc;
        insert into funil_recados (de, de_nome, para, para_nome, paciente_id, paciente_nome, texto)
        values ('sistema@alinhaface.com.br', 'Funil (automático)', 'acytgiroldo@gmail.com', 'Ana Clara', r.id, d->>'nome',
                'Ligar para ' || coalesce(nullif(d->>'nome',''), 'o paciente') || ': exame pedido pelo ' || medico || ' em ' || to_char(base, 'DD/MM')
                || ' e ainda sem data. Já recebeu 3 mensagens no WhatsApp sem responder. Telefone: ' || coalesce(d->>'telefone',''));
      end if;
      insert into funil_avisos_medico (email, telefone, paciente_id, tipo, texto) values ('paciente', tel, r.id, 'regua_exame_' || etapa, txt);
    end if;

    -- marca o passo (e os anteriores, para nunca mandar dois no mesmo dia) e a hora do envio
    rg := rg || jsonb_build_object(etapa, hoje::text, etapa || '_em', agora);
    if etapa = 'd45' then rg := rg || jsonb_build_object('pausado', hoje::text); end if;
    update funil_pacientes set dados = jsonb_set(d, '{reguaExame}', rg) where id = r.id;
  end loop;
end $$;
revoke all on function public.regua_exames_v2(boolean) from public, anon, authenticated;

-- ligar só depois da simulação aprovada (troca a régua antiga pela nova):
-- ligado em 09/12/2026 (17h20), depois da revisão das fichas:
select cron.unschedule('regua-exames');
select cron.schedule('regua-exames', '7 13 * * 1-6', $$ select count(*) from public.regua_exames_v2(false) $$);   -- 10h07 SP, seg a sáb
