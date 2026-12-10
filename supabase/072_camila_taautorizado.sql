-- 072: pasta "Documentos do caso" e envio do caso para a Camila (portal Tá Autorizado)
-- Os arquivos ficam no bucket privado "casos", numa pasta por paciente (<id do paciente>/<arquivo>).
-- Só administradores (Claudemir e Ana Clara) sobem, abrem e apagam. A lista fica na ficha (dados.docsCaso)
-- e o andamento do caso na Camila em dados.ta (gravado pela função "camila").

insert into storage.buckets (id, name, public, file_size_limit)
values ('casos', 'casos', false, 26214400)
on conflict (id) do update set public = false, file_size_limit = 26214400;

drop policy if exists casos_admin_inserir on storage.objects;
create policy casos_admin_inserir on storage.objects for insert to authenticated
  with check (bucket_id = 'casos' and public.eh_admin());
drop policy if exists casos_admin_ler on storage.objects;
create policy casos_admin_ler on storage.objects for select to authenticated
  using (bucket_id = 'casos' and public.eh_admin());
drop policy if exists casos_admin_apagar on storage.objects;
create policy casos_admin_apagar on storage.objects for delete to authenticated
  using (bucket_id = 'casos' and public.eh_admin());

-- andamento da autorização de volta para o funil: de hora em hora, das 7h às 21h (SP), todos os dias
select cron.unschedule('camila-status') where exists (select 1 from cron.job where jobname = 'camila-status');
select cron.schedule('camila-status', '5 10-23,0 * * *', $$
  select net.http_post(
    url := 'https://odamgyzklsndepklmicl.supabase.co/functions/v1/camila',
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body := '{"acao":"status"}'::jsonb, timeout_milliseconds := 60000)
$$);
