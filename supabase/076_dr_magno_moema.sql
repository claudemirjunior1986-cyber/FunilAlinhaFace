-- 076 (15/12/2026): Dr. Magno Liberato entra na Alinha Face.
--  * SP e DDD 11. On-line e presencial na unidade Moema (Al. dos Jurupis, 455, 10º andar).
--  * Agenda: segunda 12:30–16:00 e quinta 12:30–20:30.
--  * Presencial: a Bia encaminha sem data e a Letícia (secretária) marca. Avisos para o Magno e cópia para a Letícia.
--  * On-line de SP passa a ser 80% Magno, 10% Gustavo, 10% Victor. Dr. Afonso não faz mais on-line (só presencial na Mooca).
-- O login é criado no Supabase Auth com o mesmo e-mail (a senha é definida pelo Junior).
-- Pode rodar de novo sem problema.

-- 1) perfil e avisos
insert into public.perfis (email, nome, papel, whatsapp)
values ('magnoliberato@hotmail.com', 'Dr. Magno', 'cirurgiao', '5511949724154')
on conflict (email) do update set nome = excluded.nome, papel = excluded.papel, whatsapp = excluded.whatsapp;
update public.perfis set avisos_whats = true where email = 'magnoliberato@hotmail.com';
insert into public.funil_avisos_copia (email, telefone, nome)
values ('magnoliberato@hotmail.com', '5511995831111', 'Letícia')
on conflict (email, telefone) do update set nome = excluded.nome;

-- 2) agenda no funil
insert into public.agenda_medicos (chave, nome, email, whatsapp, ativo)
values ('magno', 'Dr. Magno', 'magnoliberato@hotmail.com', '5511949724154', true)
on conflict (chave) do update set nome = excluded.nome, email = excluded.email, whatsapp = excluded.whatsapp, ativo = true;
delete from public.agenda_grade where medico = 'magno';
insert into public.agenda_grade (medico, dia_semana, inicio, fim, modalidades, local, endereco) values
  ('magno', 1, '12:30', '16:00', '{Online,Presencial}', 'SP · Moema (Al. dos Jurupis, 455)',
     'Alameda dos Jurupis, 455 – 10º andar – Moema, São Paulo/SP, 04088-001'),
  ('magno', 4, '12:30', '20:30', '{Online,Presencial}', 'SP · Moema (Al. dos Jurupis, 455)',
     'Alameda dos Jurupis, 455 – 10º andar – Moema, São Paulo/SP, 04088-001');

-- 3) Dr. Afonso: fim do on-line (o presencial da Mooca continua)
delete from public.agenda_grade where medico = 'afonso' and modalidades = '{Online}';
update public.agenda_grade set modalidades = array_remove(modalidades, 'Online') where medico = 'afonso' and 'Online' = any(modalidades);

-- 4) link do mapa com Moema (Al. dos Jurupis)
create or replace function public.link_maps(t text) returns text
language sql immutable as $$
  select 'https://www.google.com/maps/search/?api=1&query=' || e
    from (select case
      when t ~* 'jurupis|moema' then 'Al.+dos+Jurupis,+455+-+Moema,+São+Paulo+-+SP'
      when t ~* 'botucatu|clementino|vila mariana|saint paul' and t !~* '^mooca' then 'R.+Botucatu,+591+-+Vila+Clementino,+São+Paulo+-+SP'
      when t ~* 'porto alegre|ygartua' then 'R.+Dr.+Florêncio+Ygartua,+422+-+Porto+Alegre+-+RS'
      when t ~* 'mooca|paes de barros' then 'Av.+Paes+de+Barros,+3399+-+Mooca,+São+Paulo+-+SP'
      when t ~* 'alfazema|caminho das [áa]rvores|salvador' then 'R.+da+Alfazema,+761+-+Caminho+das+Árvores,+Salvador+-+BA'
    end e) x where e is not null
$$;

select json_build_object(
  'perfil', (select row_to_json(p) from (select email,nome,papel,whatsapp,avisos_whats from perfis where email='magnoliberato@hotmail.com') p),
  'copias', (select count(*) from funil_avisos_copia where email='magnoliberato@hotmail.com'),
  'grade_magno', (select json_agg(dia_semana||' '||inicio||'-'||fim) from agenda_grade where medico='magno'),
  'afonso_online', (select count(*) from agenda_grade where medico='afonso' and 'Online' = any(modalidades)),
  'afonso_presencial', (select count(*) from agenda_grade where medico='afonso' and 'Presencial' = any(modalidades)),
  'slots_magno', (select count(*) from agenda_slots('magno','Online'))
)::text;
