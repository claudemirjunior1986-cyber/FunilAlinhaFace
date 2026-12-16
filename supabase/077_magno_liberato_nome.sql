-- 077 (16/12/2026): apresentar como "Magno Liberato" (sem "Dr."); on-line SP: Magno primeiro, depois Victor 80% / Gustavo 20%
update public.perfis set nome = 'Magno Liberato' where email = 'magnoliberato@hotmail.com';
update public.agenda_medicos set nome = 'Magno Liberato' where chave = 'magno';
select (select nome from perfis where email='magnoliberato@hotmail.com') perfil, (select nome from agenda_medicos where chave='magno') agenda;
