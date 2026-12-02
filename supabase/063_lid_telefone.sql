-- 063 (02/12/2026): conversas "@lid" do IA365 (o WhatsApp esconde o número e manda um código no lugar).
-- O GPT Maker sabia o telefone de parte delas; guardamos esse "código → telefone" e o banco aplica sozinho
-- sempre que a conversa é gravada (telefone, tel8 e nome), para o painel mostrar o paciente certo e juntar com a ficha.
-- Pode rodar de novo sem problema.
create table if not exists public.funil_lid (
  lid text primary key,
  telefone text not null,
  nome text,
  em timestamptz not null default now()
);
alter table public.funil_lid enable row level security;
drop policy if exists funil_lid_ler on public.funil_lid;
create policy funil_lid_ler on public.funil_lid for select to authenticated using (true);

-- o que o GPT Maker sabia: chat_id "<canal>-<lid>@lid" com telefone 55…
insert into public.funil_lid (lid, telefone, nome)
select distinct on (lid) lid, telefone, nome from (
  select substring(chat_id from '-(\d+)@lid$') as lid, regexp_replace(telefone, '\D', '', 'g') as telefone,
         nullif(trim(nome), '') as nome, ultima_em
    from public.funil_whats
   where chat_id ~ '-\d+@lid$' and regexp_replace(coalesce(telefone,''), '\D', '', 'g') ~ '^55\d{10,11}$'
) x order by lid, ultima_em desc nulls last
on conflict (lid) do nothing;

create or replace function public.whats_lid_telefone() returns trigger
language plpgsql security definer set search_path = public as $$
declare m record;
begin
  if new.chat_id ~ '^\d+@lid$' then
    select * into m from funil_lid where lid = split_part(new.chat_id, '@', 1);
    if found then
      new.telefone := m.telefone;
      new.tel8 := right(m.telefone, 8);
      if coalesce(trim(new.nome), '') = '' or new.nome ~ '^\d+$' then new.nome := coalesce(m.nome, new.nome); end if;
    end if;
  end if;
  -- não troca um nome de verdade por número/vazio
  if tg_op = 'UPDATE' and (coalesce(trim(new.nome), '') = '' or new.nome ~ '^\d+$') and coalesce(trim(old.nome), '') <> '' and old.nome !~ '^\d+$' then
    new.nome := old.nome;
  end if;
  return new;
end $$;

drop trigger if exists a_whats_lid_telefone on public.funil_whats;
create trigger a_whats_lid_telefone before insert or update on public.funil_whats
  for each row execute function public.whats_lid_telefone();

-- aplica nas conversas que já estão gravadas
update public.funil_whats set telefone = telefone where chat_id ~ '^\d+@lid$';

select (select count(*) from funil_lid) as codigos_conhecidos,
       (select count(*) from funil_whats where chat_id ~ '^\d+@lid$') as conversas_lid,
       (select count(*) from funil_whats where chat_id ~ '^\d+@lid$' and telefone ~ '^55\d{10,11}$') as com_telefone;
