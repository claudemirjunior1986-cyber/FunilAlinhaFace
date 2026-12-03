-- 067 (03/12/2026): "Devolver para a Bia" volta a valer.
-- A sincronização tirava a Bia de novo quando a equipe tinha escrito nos últimos 10 min. Agora guarda a hora da devolução
-- e só tira a Bia por mensagem da equipe escrita DEPOIS dela.
alter table public.funil_whats add column if not exists devolvido_em timestamptz;
