-- 058: toda alteração na ficha tem origem identificada (pedido do Claudemir, 30/11, após o caso Thays).
--  * Tabela funil_auditoria: quem, quando, qual campo, de → para. Uma linha por campo importante alterado.
--  * Quem: o login (nome do perfil) de quem salvou pelo site; nas automações, a origem que a função manda
--    no cabeçalho x-origem (Bia, agenda do Google, sistema do WhatsApp); sem nada, "sistema automático".
--  * Cada novo item do histórico da ficha ganha o campo "por" com a mesma origem.
-- Pode rodar de novo sem problema.

create table if not exists public.funil_auditoria (
  id          bigserial primary key,
  em          timestamptz not null default now(),
  paciente_id text not null,
  por         text not null,
  email       text,
  campo       text not null,
  de          text,
  para        text
);
create index if not exists funil_auditoria_pac on public.funil_auditoria (paciente_id, em desc);
alter table public.funil_auditoria enable row level security;
drop policy if exists aud_ler on public.funil_auditoria;
create policy aud_ler on public.funil_auditoria for select to authenticated
  using (public.eh_admin() or exists(select 1 from public.funil_pacientes f where f.id = funil_auditoria.paciente_id));

create or replace function public.quem_alterou() returns table (por text, email text)
language plpgsql stable security definer set search_path = public as $$
declare e text := public.meu_email(); n text; h text;
begin
  if e <> '' then
    select p.nome into n from perfis p where p.email = e;
    return query select coalesce(nullif(n,''), e), e;
  else
    begin h := current_setting('request.headers', true)::json->>'x-origem'; exception when others then h := null; end;
    return query select coalesce(nullif(h,''), 'sistema automático'), null::text;
  end if;
end $$;

create or replace function public.audita_ficha() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  q record; c text; ov text; nv text; h jsonb; novo jsonb := '[]'::jsonb; velho jsonb;
  campos text[] := array['etapa','nome','telefone','cirurgiao','dataConsulta','horaConsulta','modalidade','local',
    'examesPedidosEm','dataExames','exameAgendadoPara','exameRealizadoEm','resultadoEntregueEm','proximaAcao','dataProximaAcao',
    'voucherEmitido','voucherParceiro','voucherStatus','dataProposta','valorProposta','convenio','nomeConvenio',
    'dataCirurgia','hospital','empresaOpme','pagamento','tratamento'];
begin
  select * into q from public.quem_alterou() limit 1;
  -- "por" em cada item novo do histórico
  velho := case when TG_OP = 'UPDATE' then coalesce(OLD.dados->'historico','[]'::jsonb) else '[]'::jsonb end;
  if jsonb_typeof(NEW.dados->'historico') = 'array' then
    for h in select * from jsonb_array_elements(NEW.dados->'historico') loop
      if not (velho @> jsonb_build_array(h)) and coalesce(h->>'por','') = '' and jsonb_typeof(h) = 'object' then
        h := h || jsonb_build_object('por', q.por);
      end if;
      novo := novo || jsonb_build_array(h);
    end loop;
    NEW.dados := jsonb_set(NEW.dados, '{historico}', novo);
  end if;
  if TG_OP = 'INSERT' then
    insert into funil_auditoria (paciente_id, por, email, campo, de, para) values (NEW.id, q.por, q.email, 'ficha criada', null, NEW.dados->>'etapa');
    return NEW;
  end if;
  foreach c in array campos loop
    ov := coalesce(OLD.dados->>c, ''); nv := coalesce(NEW.dados->>c, '');
    if ov is distinct from nv then
      insert into funil_auditoria (paciente_id, por, email, campo, de, para) values (NEW.id, q.por, q.email, c, left(ov, 300), left(nv, 300));
    end if;
  end loop;
  return NEW;
end $$;

drop trigger if exists trg_audita_ficha on public.funil_pacientes;
create trigger trg_audita_ficha before insert or update of dados on public.funil_pacientes
  for each row execute function public.audita_ficha();
