-- 056: Secretária da Alinha Face (Jéssica Vidal) — papel "secretaria".
--  * Trabalha os casos de EXAMES PEDIDOS EM DIANTE, de TODOS os cirurgiões:
--    agendar exames, emitir voucher, cobrar o paciente, falar com a clínica parceira, autorização, cirurgia.
--  * Usa o painel (modo secretária): Exames, Cirurgias, Calendário, Agendas, Funil e Tabela + Voucher e Orientações.
--  * Lê e altera só as fichas dessas etapas; WhatsApp da Bia só com esses pacientes (a função "whats" confere).
--  * Pode cadastrar e editar clínicas parceiras do voucher.
--  O login (Authentication → Users) é criado à mão pelo Claudemir; o perfil entra no fim deste arquivo.
-- Pode rodar de novo sem problema.

alter table public.perfis drop constraint if exists perfis_papel_check;
alter table public.perfis add constraint perfis_papel_check check (papel in ('admin','cirurgiao','comercial','equipe','secretaria'));

create or replace function public.eh_secretaria() returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from public.perfis where email = public.meu_email() and papel = 'secretaria')
$$;

-- etapas da secretária: do pedido de exames em diante
create or replace function public.etapas_secretaria() returns text[]
language sql immutable as $$
  select array['exames_sol','exames_ok','retorno','proposta','docs_conv','autorizacao','autorizado','cir_marcada','cir_feita','posop']
$$;

create or replace function public.ficha_da_secretaria(d jsonb) returns boolean
language sql immutable as $$
  select coalesce(d->>'demo','') <> 'true'
     and (coalesce(d->>'etapa','') = any(public.etapas_secretaria())
          or (coalesce(d->>'etapa','') = 'compareceu' and coalesce(d->>'consultaPediuExames','') not in ('','false')))
$$;

-- fichas
drop policy if exists pac_secretaria on public.funil_pacientes;
create policy pac_secretaria on public.funil_pacientes for all to authenticated
  using (public.eh_secretaria() and public.ficha_da_secretaria(dados))
  with check (public.eh_secretaria());

-- WhatsApp: pode conversar só com os pacientes dela
create or replace function public.secretaria_pode_tel(p_tel text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.eh_secretaria()
     and length(regexp_replace(coalesce(p_tel,''), '\D', '', 'g')) >= 8
     and exists(
       select 1 from funil_pacientes f
        where public.ficha_da_secretaria(f.dados)
          and right(regexp_replace(coalesce(f.dados->>'telefone',''), '\D', '', 'g'), 8)
            = right(regexp_replace(p_tel, '\D', '', 'g'), 8))
$$;
revoke all on function public.secretaria_pode_tel(text) from public, anon;
grant execute on function public.secretaria_pode_tel(text) to authenticated;

create or replace function public.secretaria_pode_chat(p_chat text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select public.secretaria_pode_tel(w.tel8) from funil_whats w where w.chat_id = p_chat), false)
$$;
revoke all on function public.secretaria_pode_chat(text) from public, anon;
grant execute on function public.secretaria_pode_chat(text) to authenticated;

drop policy if exists whats_secretaria on public.funil_whats;
create policy whats_secretaria on public.funil_whats for select to authenticated
  using (public.eh_secretaria() and public.secretaria_pode_tel(tel8));
drop policy if exists whats_secretaria_visto on public.funil_whats;
create policy whats_secretaria_visto on public.funil_whats for update to authenticated
  using (public.eh_secretaria() and public.secretaria_pode_tel(tel8))
  with check (public.eh_secretaria());

-- arquivos enviados pelo WhatsApp (voucher, orientações): bucket "envios"
drop policy if exists envios_secretaria_inserir on storage.objects;
create policy envios_secretaria_inserir on storage.objects for insert to authenticated
  with check (bucket_id = 'envios' and public.eh_secretaria());
drop policy if exists envios_secretaria_ler on storage.objects;
create policy envios_secretaria_ler on storage.objects for select to authenticated
  using (bucket_id = 'envios' and public.eh_secretaria());

-- clínicas parceiras do voucher: a secretária também cadastra e edita
drop policy if exists parc_admin on public.funil_parceiros;
create policy parc_admin on public.funil_parceiros for all to authenticated
  using (public.eh_admin() or public.eh_secretaria()) with check (public.eh_admin() or public.eh_secretaria());

-- perfil da Jéssica Vidal (troque o e-mail se for outro; o login é criado em Authentication → Users)
-- insert into public.perfis (email, nome, papel) values ('EMAIL_DA_JESSICA', 'Jéssica Vidal', 'secretaria')
-- on conflict (email) do update set papel = 'secretaria', nome = excluded.nome;
