-- 065 (03/12/2026): ficha automática só para conversa com mensagem; relatório de cobrança dos cirurgiões (ter/qui).
create or replace function public.ficha_da_conversa() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  t8   text := nullif(regexp_replace(coalesce(new.tel8,''), '\D', '', 'g'), '');
  hoje text := to_char((now() at time zone 'America/Sao_Paulo')::date, 'YYYYMMDD');
  lid  boolean := coalesce(new.telefone,'') like '%@lid%';
begin
  if t8 is null or length(t8) < 8 then return new; end if;
  -- só conversas que começaram nos últimos 3 dias (não ressuscita conversa antiga)
  if new.criado_em is null or new.criado_em < now() - interval '3 days' then return new; end if;
  -- e com mensagem nos últimos 3 dias: na troca para o IA365 toda conversa antiga "nasceu" de novo em 01/12
  if new.ultima_em is null or new.ultima_em < now() - interval '3 days' then return new; end if;
  -- e com alguma mensagem de verdade: o IA365 traz do celular contatos sem nenhuma mensagem (vira ficha "número aleatório")
  if coalesce(trim(new.ultima),'') = '' then return new; end if;
  -- já tem ficha, está nos ignorados ou é alguém da equipe/cirurgião
  if exists (select 1 from funil_pacientes p
              where right(regexp_replace(coalesce(p.dados->>'telefone',''), '\D', '', 'g'), 8) = t8) then return new; end if;
  if exists (select 1 from funil_ignorados where id = 'k' || t8) then return new; end if;
  if exists (select 1 from perfis where right(regexp_replace(coalesce(whatsapp,''), '\D', '', 'g'), 8) = t8) then return new; end if;

  insert into funil_pacientes (id, dados) values (
    'gm' || hoje || '-' || t8,
    jsonb_build_object(
      'nome', coalesce(nullif(trim(new.nome),''), 'Sem nome'),
      'telefone', case when lid then new.telefone else regexp_replace(coalesce(new.telefone,''), '\D', '', 'g') end,
      'etapa', 'triagem',
      'opme', 0, 'valorProposta', 0, 'local', 'Online', 'pagamento', 'A definir',
      'tratamento', 'A definir',
      'observacoes', '⚠ ficha criada sozinha quando a conversa chegou no WhatsApp; nome do contato'
                     || case when lid then '; ⚠ telefone não identificado (@lid)' else '' end,
      'ultimaMensagem', left(coalesce(new.ultima,''), 120),
      'ultimaMensagemEm', new.ultima_em,
      'fonte', 'WhatsApp (na hora)',
      'criadoEm', coalesce(new.criado_em, now()),
      'atualizadoEm', now(),
      'cirurgiao', '',
      'historico', jsonb_build_array(jsonb_build_object('data', to_char((now() at time zone 'America/Sao_Paulo')::date, 'YYYY-MM-DD'),
                                                        'texto', 'Entrou pelo WhatsApp (ficha criada automaticamente)'))
    ))
  on conflict (id) do nothing;
  return new;
end $$;


-- terças e quintas, 8h47 (SP): pendências por cirurgião para a Ana cobrar
do $$ begin
  if exists (select 1 from cron.job where jobname = 'cobranca-cirurgioes') then perform cron.unschedule('cobranca-cirurgioes'); end if;
end $$;
select cron.schedule('cobranca-cirurgioes', '47 11 * * 2,4', $cron$
  select net.http_post(
    url := 'https://odamgyzklsndepklmicl.supabase.co/functions/v1/whats',
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body := '{"acao":"relatorio_cobranca"}'::jsonb, timeout_milliseconds := 120000)
$cron$);
