-- 13/12/2026: novo acesso "Equipe Clínica Bucomaxilofacial" (a Roberta escolhe o cirurgião e marca).
-- Presencial em SP passa a ser só Mooca (Dr. Afonso) e Vila Mariana / Vila Clementino (esta equipe).
-- Moema sai totalmente (Dra. Kathye às terças/sextas e Dr. Gustavo às quartas).

-- 1) perfil (o login é criado pelo convite do Supabase Auth com o mesmo e-mail)
insert into public.perfis (email, nome, papel, whatsapp)
values ('bucomaxilofacial@alinhaface.com.br', 'Equipe Clínica Bucomaxilofacial', 'cirurgiao', '5511954577349')
on conflict (email) do update set nome = excluded.nome, papel = excluded.papel, whatsapp = excluded.whatsapp;

-- 2) o Felipe recebe cópia de todos os avisos (a Roberta recebe no número principal)
insert into public.funil_avisos_copia (email, telefone, nome)
values ('bucomaxilofacial@alinhaface.com.br', '5511994849090', 'Felipe')
on conflict (email, telefone) do update set nome = excluded.nome;

-- 3) Moema sai da grade
delete from public.agenda_grade where local ilike '%moema%' or local ilike '%ira%í%' or local ilike '%kathye%';

-- 4) link do mapa com Vila Mariana / Vila Clementino (Rua Botucatu, 591)
create or replace function public.link_maps(t text) returns text
language sql immutable as $$
  select 'https://www.google.com/maps/search/?api=1&query=' || e
    from (select case
      when t ~* 'botucatu|clementino|vila mariana|saint paul' and t !~* '^mooca' then 'R.+Botucatu,+591+-+Vila+Clementino,+São+Paulo+-+SP'
      when t ~* 'porto alegre|ygartua' then 'R.+Dr.+Florêncio+Ygartua,+422+-+Porto+Alegre+-+RS'
      when t ~* 'mooca|paes de barros' then 'Av.+Paes+de+Barros,+3399+-+Mooca,+São+Paulo+-+SP'
      when t ~* 'alfazema|caminho das [áa]rvores|salvador' then 'R.+da+Alfazema,+761+-+Caminho+das+Árvores,+Salvador+-+BA'
    end e) x where e is not null
$$;

select (select row_to_json(p) from perfis p where email = 'bucomaxilofacial@alinhaface.com.br') perfil,
       (select count(*) from funil_avisos_copia where email = 'bucomaxilofacial@alinhaface.com.br') copias,
       (select json_agg(distinct local) from agenda_grade where modalidades @> '{Presencial}') locais_presenciais,
       link_maps('SP · Vila Mariana (R. Botucatu, 591, cj 122 – Vila Clementino)') mapa_vm;
