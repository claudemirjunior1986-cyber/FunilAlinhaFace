-- 078 (16/12/2026): nome volta a ter Dr.: Dr. Magno Liberato
update public.perfis set nome = 'Dr. Magno Liberato' where email = 'magnoliberato@hotmail.com';
update public.agenda_medicos set nome = 'Dr. Magno Liberato' where chave = 'magno';
select (select nome from perfis where email='magnoliberato@hotmail.com') perfil, (select nome from agenda_medicos where chave='magno') agenda;
