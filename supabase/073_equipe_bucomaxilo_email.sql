-- 13/12/2026: login da Equipe Clínica Bucomaxilofacial passa a ser clinicabucomaxilofacial@alinhaface.com.br
update public.perfis set email = 'clinicabucomaxilofacial@alinhaface.com.br' where email = 'bucomaxilofacial@alinhaface.com.br';
update public.funil_avisos_copia set email = 'clinicabucomaxilofacial@alinhaface.com.br' where email = 'bucomaxilofacial@alinhaface.com.br';
update public.funil_pacientes set dados = jsonb_set(dados, '{cirurgiao}', '"clinicabucomaxilofacial@alinhaface.com.br"') where dados->>'cirurgiao' = 'bucomaxilofacial@alinhaface.com.br';
select (select json_agg(row_to_json(p)) from perfis p where email ilike '%bucomaxilo%') perfis,
       (select json_agg(row_to_json(c)) from funil_avisos_copia c where email ilike '%bucomaxilo%') copias;
update public.perfis set avisos_whats = true where email = 'clinicabucomaxilofacial@alinhaface.com.br';
-- Roberta trocou de celular (13/12/2026)
update public.perfis set whatsapp = '5511973006584' where email = 'clinicabucomaxilofacial@alinhaface.com.br';
