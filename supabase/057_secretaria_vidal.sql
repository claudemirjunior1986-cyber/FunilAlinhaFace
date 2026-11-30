-- 057: perfil da secretária Jéssica Vidal + Análise da IA para a secretaria.
-- O login (Authentication → Users) vidal@alinhaface.com.br é criado à mão pelo Claudemir.
-- Pode rodar de novo sem problema.
insert into public.perfis (email, nome, papel) values ('vidal@alinhaface.com.br', 'Jéssica Vidal', 'secretaria')
on conflict (email) do update set papel = 'secretaria', nome = excluded.nome;

-- a secretaria lê o resultado guardado da Análise da IA
drop policy if exists config_secretaria_ia on public.funil_config;
create policy config_secretaria_ia on public.funil_config for select to authenticated
  using (public.eh_secretaria() and k = 'analise_ia');
