-- 085 (31/12/2026): a régua do exame só fala com quem está na fase do exame (compareceu / exames pedidos).
-- Caso Emilene (final 8580): já em "aguardando autorização" e recebeu de novo a cobrança do exame.
-- Antes a régua só excluía perdido/noshow; pacientes em autorização, autorizado ou de volta a lead recebiam.
do $$
declare s text; n text;
begin
  s := pg_get_functiondef('public.regua_exames_v2(boolean)'::regprocedure);
  if position($a$in ('compareceu','exames_sol')$a$ in s) = 0 then
    n := replace(s, $a$and coalesce(p.dados->>'etapa','') not in ('perdido','noshow','perdido_outra')$a$,
                    $a$and coalesce(p.dados->>'etapa','') in ('compareceu','exames_sol')$a$);
    if n = s then raise exception 'regua_exames_v2: trecho não encontrado'; end if;
    execute n;
  end if;
end $$;
