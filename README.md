# Funil Alinha Face

Site com login para acompanhar os pacientes da Alinha Face (DTM/ATM e cirurgia ortognática).
Páginas estáticas, sem build, que leem e gravam no Supabase.

## Páginas (`site/`)

- `index.html` — entrada com e-mail e senha. Manda cada pessoa para a página do seu perfil.
- `painel.html` — painel completo (Novos, Dr. Gustavo, Rotina do dia, Funil, Tabela, Relatórios).
  Só para perfil **admin** (Claudemir e Ana Clara).
- `comercial.html` — ambiente do gerente comercial (Joaquim), perfil **comercial**: só os casos da
  consulta agendada em diante, com o que falta, como ajudar, botões de WhatsApp e recado para a equipe.
  Admin também abre (botão "Comercial" do painel). O link antigo com chave (`?k=`) vai para `relatorio-comercial.html`.
- `medico.html` — área do cirurgião: agenda, pacientes dele e registro da consulta
  (compareceu, pediu exames, quais exames, resumo). Só para perfil **cirurgiao**.
- `auth.js` — login, perfil e troca de senha, usados por todas as páginas.
- `config.js` — endereço do projeto Supabase e chave pública (publishable).
- `base.css` — cores e componentes das páginas de login e do cirurgião.

## Banco (`supabase/schema.sql`)

Rode o arquivo inteiro no SQL Editor do Supabase. Ele cria:

- `perfis` — quem acessa e com que papel (`admin`, `cirurgiao` ou `comercial`).
- `funil_pacientes` — uma linha por paciente; a ficha inteira fica em `dados` (jsonb).
  `cirurgiao_email` é preenchido sozinho a partir de `dados.cirurgiao`.
- `funil_encaminhamentos` — encaminhamentos do painel.
- Regras de acesso (RLS): admin vê e edita tudo; cirurgião só **lê** os pacientes dele.
- `registrar_consulta(...)` — única forma de o cirurgião gravar algo: avança a etapa
  (nunca volta), guarda o resumo e escreve no histórico, sempre conferindo se o paciente é dele.

Os arquivos numerados (`002_…` a `013_…`) são acréscimos; rode cada um uma vez, na ordem.
`013_agendas_medicos.sql` cria as agendas do Dr. Afonso e do Dr. Victor dentro do funil
(grade semanal, folgas, horários livres e marcação com trava contra horário duplicado).

## Casos para a Camila (portal Tá Autorizado)

- Na ficha (só admin), a seção **📁 Documentos do caso · Camila** junta os documentos do paciente (anexados ou escolhidos
  da conversa do WhatsApp) no bucket privado `casos` e lista em `dados.docsCaso`.
- **📨 Enviar caso para a Camila** chama a função `supabase/functions/camila`, que cria o caso no Tá Autorizado
  (projeto `skmcnsyijmakuaguhtdy`), na conta "Alinha Face" (alinhaface@gmail.com): dados da ficha, texto clínico em "Observações", dados pessoais e histórico em
  "Notas internas" e os documentos. Depois, o mesmo botão manda só os documentos novos.
- O andamento (recebido, protocolado, autorizado, pendência…) volta para `dados.ta` quando o painel abre (e de hora em hora com ele aberto) e a etapa do funil anda sozinha, só para frente.
- Segredo necessário na função: `TA_SERVICE_KEY` (chave service_role do Tá Autorizado).

## Agendas

- **Dr. Gustavo** — Google Agenda (gu.martins00@gmail.com), ligado direto à Bia no GPT Maker.
- **Dr. Afonso e Dr. Victor** — agenda no próprio funil. A Bia consulta e marca pela função
  `supabase/functions/agenda` (Intenções do GPT Maker); a equipe vê e marca na aba **Agendas** do painel.
  Online de 15 em 15 min, presencial de 30 em 30. Configuração da Bia: `supabase/functions/agenda/BIA.md`.

Dados de paciente nunca vão para o Git; ficam só no Supabase.

## Acessos

Os logins são criados no painel do Supabase (Authentication → Users → Add user → Create new user,
com "Auto Confirm User"). Para dar acesso a alguém novo, crie o login lá e acrescente o e-mail
em `perfis` com o papel certo.

## Publicação

Cloudflare Pages, enviando a pasta `site/` (sem etapa de build).

Endereço publicado: https://funil-alinhaface.pages.dev (projeto `funil-alinhaface` no Cloudflare Pages, envio direto).

## Aprendizado contínuo da Bia

Todo dia, das 6h às 8h (SP), o agendador `bia-aprendizado-diario` (066) chama `whats` com `aprendizado_diario_passo`:
lê as conversas da Bia das últimas 24 h no IA365, grava cada erro em `funil_bia_aprendizados`, junta os erros novos por tipo e
prepara as correções prontas (regra + exemplos) em `funil_config.bia_pacote_melhoria`. Na segunda, manda ao diretor o resumo da semana.
No painel: botão **🧠 Aprendizados da Bia** (só admin), onde se copia a correção e se marca como aplicada ou descartada.

## Trava das mensagens automáticas (23/12/2026)

Toda mensagem automática (régua do exame, pesquisa, retomadas, lembretes, avisos) passa por `travaAutomatica` na função `whats`:

- **Não repete:** a mesma mensagem para o mesmo número em 20 h não sai de novo (registro em `funil_envios_auto`).
- **Não insiste:** nas campanhas (régua, pesquisa, retomadas, convites), quem disse que não quer seguir não recebe mais nada.
  A frase é percebida na hora pelo webhook ou antes de cada campanha (lendo a conversa) e a IA confirma. Fica marcado em
  `funil_whats.nao_contatar_em` e em `dados.naoContatar` da ficha; no painel aparece o aviso 🔕 com o botão para religar.
  Se o paciente voltar a querer seguir, religa sozinho.
- Cada mensagem barrada vira um aprendizado ("Mensagem automática indevida") em 🧠 Aprendizados da Bia, e a auditoria
  diária também procura esse tipo de erro nas conversas.
- Mensagens digitadas pela equipe (`manual: true`) nunca são barradas.

**Fichas duplicadas:** todo dia às 7h41 (SP) `unificar_fichas` junta as fichas do mesmo telefone (com ou sem o 9) na mais
avançada; a outra vai para Encerrado como "Ficha duplicada" e fica ligada à principal. Casos com duas consultas futuras ou
evento no Google ficam para a equipe. No painel, criar ficha com um WhatsApp que já existe abre a ficha existente.
SQL: `supabase/081_trava_automaticas.sql`.
