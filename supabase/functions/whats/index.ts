// Função "whats": ponte entre o painel e o WhatsApp da Bia (IA365 desde 02/12/2026; gm() traduz os caminhos antigos do GPT Maker).
// 01/12/2026: envios (avisos, lembretes, régua, painel, voucher) passaram para o IA365 (segredo IA365_API_KEY).
// O que ainda usa o GPT Maker (ler conversas, assumir/devolver, sincronizar) para de funcionar até o IA365 ter API para isso.
// A chave do GPT Maker fica guardada como segredo GPTMAKER_TOKEN no Supabase,
// nunca no site. Só administradores (tabela perfis) podem usar; o comercial usa mensagens/enviar/assumir/
// devolver/iniciar apenas nas conversas dos pacientes dele (034_comercial_whatsapp.sql).
//
// Ações (POST JSON {acao, ...}):
//   atualizar {paginas?}        -> relê as conversas mais recentes e grava em funil_whats
//   mensagens {chatId, pagina?} -> mensagens da conversa (página 1 = mais recentes)
//   enviar    {chatId, texto}   -> assume a conversa (Bia para) e envia a mensagem
//   assumir   {chatId}          -> equipe assume; a Bia para de responder
//   devolver  {chatId}          -> devolve a conversa para a Bia
//   iniciar   {telefone, texto} -> começa conversa nova com um número que ainda não falou com a Bia
//   transcrever {sala, caminho} -> transcreve um trecho de áudio da teleconsulta (agente "Resumo de Consultas")
//   resumir     {sala}          -> gera o resumo da consulta a partir da transcrição
//   situacao_canal              -> diz se o WhatsApp da Bia está conectado no GPT Maker
//   comercial {k?}              -> relatório comercial (admin logado, ou link com a chave de funil_config)
//   comercial_resumo            -> (agendador) resumo comercial no WhatsApp do gerente comercial
//   gastos_meta {dias}          -> (agendador) grava o gasto do Meta Ads por dia e campanha em funil_gastos
//   arquivo   {chatId, url, tipo:'imagem'|'documento', legenda?, nome?, mime?}
//             -> envia imagem/PDF já guardado no Storage (bucket "envios", link assinado)

const LINK_AVALIACAO = "https://g.page/r/CQ179zbf70_VEAI/review";   // avaliação da Alinha Face no Google
const WORKSPACE = "3DB36E552D5A00174085B2C1E91B873D";
const AGENTE_RESUMO = "3FB07B55850BE022B42DDA18E3B5B6A6";   // agente "Resumo de Consultas" (sem canal)
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));
const API = "https://api.gptmaker.ai/v2";
const SB_URL = Deno.env.get("SUPABASE_URL")!;
let SB_KEY = Deno.env.get("SUPABASE_ANON_KEY") || "";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

// ---------- IA365 no lugar do GPT Maker (02/12/2026) ----------
// O código antigo chamava a API do GPT Maker por gm(caminho). Agora gm() traduz esses caminhos para a API do
// IA365 (endpoints pedidos pelo funil e entregues em 02/12) e devolve os dados no formato que o resto do código já usa.
const IA365_BASE = "https://app.ia365.com.br/api/v1/agents/f31c4c00-a7ac-4bd7-834d-944bbbad912c";
let leiturasIA = 0;   // limite do IA365: 60 leituras/min por chave — cada execução usa no máximo 45
async function ia(path: string, init: RequestInit = {}, leitura = false) {
  const k = Deno.env.get("IA365_API_KEY");
  if (!k) throw new Error("sem_chave");
  if (leitura && ++leiturasIA > 45) throw new Error("IA365: limite de leituras desta rodada");
  for (let t = 0; t < 2; t++) {
    const r = await fetch(IA365_BASE + path, { ...init, headers: { "x-api-key": k, "Content-Type": "application/json", ...(init.headers || {}) } });
    const txt = await r.text();
    if (r.status === 429 && t === 0) { await espera(Math.min(Number(r.headers.get("Retry-After")) || 3, 8) * 1000); continue; }
    let corpo: any = null;
    try { corpo = txt ? JSON.parse(txt) : null; } catch { corpo = txt; }
    if (!r.ok) throw new Error("IA365 " + r.status + ": " + (corpo?.error || String(txt).slice(0, 200)));
    return corpo;
  }
}
const msDe = (s: unknown) => (s ? Date.parse(String(s)) || 0 : 0);
const digitos = (t: unknown) => String(t || "").replace(/\D/g, "");
function chatGM(c: any) {
  const lm = c?.last_message || {};
  return {
    id: c.id, whatsappPhone: c.phone || digitos(String(c.id).split("@")[0]), name: c.name || "", userName: c.name || "",
    picture: c.picture || null, conversation: lm.text || "", role: !lm.from ? null : lm.from === "customer" ? "user" : "assistant",
    time: msDe(lm.at || c.updated_at), humanTalk: c.status === "human" || c.status === "waiting", unReadCount: Number(c.unread) || 0,
    createdAt: msDe(c.created_at), channelId: "ia365", agentId: AGENTE_BIA, isGroup: false, status: c.status,
  };
}
// Mensagem que a equipe digitou direto no WhatsApp (celular/computador): o IA365 grava como "ai", mas o id é do
// WhatsApp (ex.: 3EB0…). As respostas da Bia têm id do próprio IA365 (UUID). (03/12/2026, caso Cibele)
const ehIdIA = (id: unknown) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(id || ""));
const digitadaNoCelular = (m: any) => m && m.from === "ai" && m.id && !ehIdIA(m.id);
function msgGM(m: any) {
  const tipo = String(m.type || "text").toUpperCase();
  return {
    id: m.id, role: m.from === "customer" ? "user" : m.from === "system" ? "system" : "assistant",
    userName: m.from === "human" ? (m.author_name || "Equipe") : m.from === "api" ? (m.author_name || "Funil") : digitadaNoCelular(m) ? "Equipe (celular)" : null,
    type: tipo, text: m.text || "", time: msDe(m.at),
    imageUrl: tipo === "IMAGE" ? m.media_url : null, audioUrl: tipo === "AUDIO" ? m.media_url : null,
    documentUrl: tipo === "DOCUMENT" || tipo === "VIDEO" ? m.media_url : null, fileName: m.file_name || null,
    midiaContent: m.transcription || null,
  };
}
async function paginas(path: string, pagina: number, tamanho: number) {
  const lim = Math.min(Math.max(tamanho, 1), 100);
  let cursor = "", dados: any[] = [];
  for (let pg = 1; pg <= pagina; pg++) {
    const j = await ia(path + (path.includes("?") ? "&" : "?") + "limit=" + lim + (cursor ? (path.includes("/messages") ? "&before=" : "&cursor=") + encodeURIComponent(cursor) : ""), {}, true);
    dados = Array.isArray(j?.data) ? j.data : [];
    cursor = j?.next_cursor || "";
    if (pg < pagina && !cursor) return [];
  }
  return dados;
}
// telefone da conversa (para o envio): id "5571...@s.whatsapp.net" ou, para conversas antigas, o telefone gravado no funil
async function telDaConversa(id: string) {
  if (id.includes("@")) return digitos(id.split("@")[0]);
  if (/^\d{12,13}$/.test(id)) return id;
  const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const r = await fetch(SB_URL + "/rest/v1/funil_whats?select=telefone&chat_id=eq." + encodeURIComponent(id) + "&limit=1", { headers: { apikey: SR, Authorization: "Bearer " + SR } });
  const t = r.ok ? digitos((await r.json())[0]?.telefone) : "";
  if (t.length < 12) throw new Error("não achei o telefone desta conversa");
  return t;
}
const idConv = async (id: string) => encodeURIComponent(id.includes("@") || /^\d{12,13}$/.test(id) ? id : await telDaConversa(id));
async function gm(path: string, init: RequestInit = {}) {
  const u = new URL("http://x" + path);
  const q = u.searchParams, pg = Number(q.get("page")) || 1, tam = Number(q.get("pageSize")) || 50;
  const metodo = String(init.method || "GET").toUpperCase();
  const corpo: any = init.body ? JSON.parse(String(init.body)) : {};
  let m: RegExpMatchArray | null;
  if (/^\/workspace\/[^/]+\/chats$/.test(u.pathname)) {
    if (q.get("query") || q.get("agentId")) return [];                       // conversas auxiliares do GPT Maker: não existem mais
    return (await paginas("/conversations?status=all", pg, tam))
      .filter((c: any) => /@(s\.whatsapp\.net|lid)$/.test(String(c.id || "")) || /^\d{12,15}$/.test(digitos(c.phone)))
      .map(chatGM);
  }
  if ((m = u.pathname.match(/^\/chat\/([^/]+)\/messages$/))) {
    return (await paginas("/conversations/" + await idConv(decodeURIComponent(m[1])) + "/messages", pg, tam)).map(msgGM);
  }
  if ((m = u.pathname.match(/^\/chat\/([^/]+)\/(start-human|stop-human)$/))) {
    return await ia("/conversations/" + await idConv(decodeURIComponent(m[1])) + (m[2] === "start-human" ? "/human" : "/ai"), { method: "POST", body: "{}" });
  }
  if ((m = u.pathname.match(/^\/chat\/([^/]+)\/send-message$/))) {
    const to = await telDaConversa(decodeURIComponent(m[1]));
    if (corpo.document) return await ia("/messages", { method: "POST", body: JSON.stringify({ to, type: "document", mediaUrl: corpo.document, fileName: corpo.documentName, caption: corpo.message || undefined }) });
    if (corpo.image) return await ia("/messages", { method: "POST", body: JSON.stringify({ to, type: "image", mediaUrl: corpo.image, caption: corpo.message || undefined }) });
    return await ia("/messages", { method: "POST", body: JSON.stringify({ to, type: "text", text: String(corpo.message || "").slice(0, 4000) }) });
  }
  if (/^\/channel\/[^/]+\/start-conversation$/.test(u.pathname)) {
    return await ia("/messages", { method: "POST", body: JSON.stringify({ to: await numeroQueOPacienteUsa(telBR(corpo.phone)), type: "text", text: String(corpo.message || "").slice(0, 4000) }) });
  }
  if (/^\/chat\/[^/]+$/.test(u.pathname) && metodo === "DELETE") return {};    // apagar conversa auxiliar: nada a fazer
  if (/^\/workspace\/[^/]+$/.test(u.pathname)) return {};
  throw new Error("recurso do GPT Maker sem equivalente no IA365: " + u.pathname);
}

// ---------- IA365 (desde 01/12/2026 a Bia roda no IA365; o GPT Maker foi encerrado) ----------
// Envio pela "API de Disparo" do agente. A chave fica no segredo IA365_API_KEY do Supabase.
// A mensagem entra no histórico da Bia (ela sabe o que foi enviado). Ler conversas e assumir/devolver
// ainda não existem na API do IA365: isso se faz na própria plataforma ("Ver conversas").
const IA365_URL = "https://app.ia365.com.br/api/v1/agents/f31c4c00-a7ac-4bd7-834d-944bbbad912c/messages";
const telBR = (t: unknown) => { let x = String(t || "").replace(/\D/g, ""); if (x.length === 10 || x.length === 11) x = "55" + x; return x; };
// 16/12/2026 (caso Kelin, final 6367): o mesmo paciente pode ter 2 conversas, com e sem o 9º dígito (ex.: 5551997996367 e
// 555197996367). Mensagem automática tem de ir para a conversa que o PACIENTE usa, senão a resposta dele cai na outra
// conversa e a Bia fica sem o contexto. Regra: entre as conversas com os mesmos 8 últimos dígitos, usa a que tem a última
// mensagem do paciente; se nenhuma tiver, prefere a de 12 dígitos (número antigo, sem o 9), que é a que o WhatsApp usa.
async function numeroQueOPacienteUsa(to: string): Promise<string> {
  try {
    if (!/^55\d{10,11}$/.test(to)) return to;
    const r = await fetch(SB_URL + `/rest/v1/funil_whats?select=chat_id,ultima_de,ultima_em&chat_id=like.*${to.slice(-8)}@s.whatsapp.net&order=ultima_em.desc&limit=6`,
      { headers: { apikey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "", Authorization: "Bearer " + (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "") } });
    const lista: any[] = r.ok ? await r.json() : [];
    const nums = lista.map((c) => ({ n: String(c.chat_id).split("@")[0], de: c.ultima_de }))
      .filter((c) => /^55\d{10,11}$/.test(c.n) && c.n.slice(0, 4) === to.slice(0, 4));
    if (nums.length < 2 && !(nums.length === 1 && nums[0].n !== to)) return to;
    const doPaciente = nums.find((c) => c.de === "user");
    if (doPaciente) return doPaciente.n;
    const curto = nums.find((c) => c.n.length === 12);
    return curto ? curto.n : to;
  } catch { return to; }
}
// corpo.manual = true: mensagem que alguém da equipe escreveu (nunca é barrada).
// Toda mensagem automática passa pela trava (23/12/2026, caso Eliana, final 5484): não repete a mesma mensagem
// para o mesmo número em 20 h e, nas campanhas (régua, pesquisa, retomadas, convites), não escreve para quem disse
// que não quer seguir. Quando barra, devolve { pulado: motivo } em vez de enviar.
async function ia365(tel: string, corpo: Record<string, unknown>) {
  const k = Deno.env.get("IA365_API_KEY");
  if (!k) throw new Error("sem_chave");
  const { manual, campanha, ...envio } = corpo as any;
  const to = await numeroQueOPacienteUsa(telBR(tel));
  if (to.length < 12) throw new Error("telefone inválido");
  const automatica = !manual;
  if (automatica) {
    const motivo = await travaAutomatica(to, envio, !!campanha || ehCampanha(envio.authorName));
    if (motivo) return { pulado: motivo };
  }
  const r = await fetch(IA365_URL, { method: "POST", headers: { "x-api-key": k, "Content-Type": "application/json" },
    body: JSON.stringify({ to, ...envio }) });
  const txt = await r.text();
  if (!r.ok) throw new Error("IA365 " + r.status + ": " + txt.slice(0, 200));
  if (automatica) await registrarAuto(to, envio, null);
  try { return txt ? JSON.parse(txt) : null; } catch { return txt; }
}
const foiPulado = (r: any) => !!(r && typeof r === "object" && r.pulado);

// ---------- trava das mensagens automáticas (23/12/2026) ----------
const ehCampanha = (autor: unknown) => /^Bia \((pesquisa|retomada|remarcar falta)\)$/.test(String(autor || ""));
const normalizaTexto = (s: unknown) => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .replace(/[^a-z0-9]+/g, " ").trim().slice(0, 600);
async function chaveEnvio(envio: any) {
  const base = normalizaTexto(envio.text || envio.caption || "") + "|" + String(envio.mediaUrl || "").split("?")[0];
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(base)));
  return [...h.slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function registrarAuto(to: string, envio: any, pulado: string | null) {
  try {
    await dbs("funil_envios_auto", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({
      tel8: to.slice(-8), chave: await chaveEnvio(envio), tipo: String(envio.authorName || "automática").slice(0, 60),
      texto: String(envio.text || envio.caption || envio.fileName || "").slice(0, 500), pulado }) });
  } catch { /* só registro */ }
}
// frases de quem não quer seguir (a IA confirma antes de desligar as mensagens)
const RECUSA = /\b(n[aã]o\s+(vou\s+|irei\s+)?(quero|querer|tenho\s+(mais\s+)?interesse|preciso\s+mais|tenho\s+condi[cç](a|o)es)|n[aã]o\s+vou\s+(seguir|continuar|fazer|operar|dar\s+continuidade)|desist[iou]\w*|sem\s+interesse|perdi\s+o\s+interesse|para(r)?\s+de\s+(me\s+)?(mandar|enviar|chamar|mensagem)|n[aã]o\s+(me\s+)?(mande|mandem|envie|enviem|chame|chamem)\s+mais|me\s+tir(a|e|em)\s+da\s+lista|n[aã]o\s+(tenho|estou\s+com)\s+(dinheiro|condi[cç](a|o)es)|fiquei\s+sem\s+(di[aá]ria|dinheiro|condi[cç](a|o)es|emprego|plano))/i;
const SYS_RECUSA = "Você analisa mensagens de pacientes da Alinha Face (avaliação com cirurgião bucomaxilofacial). "
  + "Decida se o paciente deixou claro que NÃO quer seguir com o atendimento/tratamento agora ou que não quer mais receber mensagens "
  + "(ex.: 'não vou querer', 'desisti', 'fiquei sem dinheiro, não posso', 'para de mandar mensagem'). "
  + "NÃO é recusa: dúvida, 'vou pensar', pedido de remarcar, recusa de um horário específico, 'não quero cirurgia agora mas quero avaliar', ou recusa de outra coisa (ex.: não quer o horário da manhã). "
  + "Chame OBRIGATORIAMENTE a ferramenta registrar.";
const SCHEMA_RECUSA = { type: "object", properties: { recusou: { type: "boolean" }, frase: { type: "string" }, motivo: { type: "string" } }, required: ["recusou"] };
async function recusaConfirmada(trecho: string): Promise<{ recusou: boolean; frase: string; motivo: string }> {
  const x = await claudeJSON(SYS_RECUSA, "MENSAGENS (P = paciente, B = Bia, E = equipe):\n" + trecho.slice(-3000), SCHEMA_RECUSA, 400, CLAUDE_BARATO);
  return { recusou: x.recusou === true, frase: String(x.frase || "").slice(0, 200), motivo: String(x.motivo || "").slice(0, 200) };
}
async function marcarNaoContatar(t8: string, frase: string, motivo: string) {
  const em = new Date().toISOString();
  await dbs("funil_whats?tel8=eq." + t8, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ nao_contatar_em: em, nao_contatar_frase: frase.slice(0, 200) }) });
  const fs: any[] = await dbs(`funil_pacientes?select=id,dados&dados->>telefone=like.*${t8}`).then((r) => r.ok ? r.json() : []);
  for (const f of fs) {
    const d = f.dados || {};
    if (d.naoContatar?.em) continue;
    const novo = { ...d, naoContatar: { em, frase: frase.slice(0, 200), motivo: motivo.slice(0, 200) }, atualizadoEm: em,
      historico: [...(Array.isArray(d.historico) ? d.historico : []), { data: em.slice(0, 10), por: "Sistema",
        texto: "Paciente disse que não quer seguir (\"" + frase.slice(0, 120) + "\"). Mensagens automáticas desligadas; a equipe ainda pode falar com ele." }] };
    await dbs("funil_pacientes?id=eq." + encodeURIComponent(f.id), { method: "PATCH", headers: { Prefer: "return=minimal", "x-origem": "Sistema (não contatar)" }, body: JSON.stringify({ dados: novo }) });
  }
}
async function desmarcarNaoContatar(t8: string, frase: string) {
  await dbs("funil_whats?tel8=eq." + t8, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ nao_contatar_em: null, nao_contatar_frase: null }) });
  const fs: any[] = await dbs(`funil_pacientes?select=id,dados&dados->>telefone=like.*${t8}&dados->naoContatar=not.is.null`).then((r) => r.ok ? r.json() : []);
  const em = new Date().toISOString();
  for (const f of fs) {
    const d = { ...(f.dados || {}) }; delete d.naoContatar;
    d.historico = [...(Array.isArray(d.historico) ? d.historico : []), { data: em.slice(0, 10), por: "Sistema", texto: "Paciente voltou a querer seguir (\"" + frase.slice(0, 120) + "\"). Mensagens automáticas religadas." }];
    d.atualizadoEm = em;
    await dbs("funil_pacientes?id=eq." + encodeURIComponent(f.id), { method: "PATCH", headers: { Prefer: "return=minimal", "x-origem": "Sistema (não contatar)" }, body: JSON.stringify({ dados: d }) });
  }
}
// erro da automação que a trava evitou: vira aprendizado (aparece em 🧠 Aprendizados da Bia)
async function aprendizadoDaTrava(t8: string, o_que: string, como: string, trecho = "") {
  try {
    const cw: any[] = await dbs("funil_whats?select=chat_id&tel8=eq." + t8 + "&order=ultima_em.desc&limit=1").then((r) => r.ok ? r.json() : []);
    await dbs("funil_bia_aprendizados", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({
      dia: new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date()), chat_id: cw[0]?.chat_id || null,
      categoria: "Mensagem automática indevida", o_que_aconteceu: o_que.slice(0, 400), trecho: trecho.slice(0, 300), como_deveria: como.slice(0, 600) }) });
  } catch { /* só registro */ }
}
// mensagens recentes do paciente (todas as conversas do número). Erro de leitura sobe: a campanha espera a próxima rodada.
async function conversaParaTrava(to: string) {
  const ids: string[] = await dbs(`funil_whats?select=chat_id&tel8=eq.${to.slice(-8)}&order=ultima_em.desc&limit=3`).then((r) => r.ok ? r.json() : [])
    .then((a: any[]) => a.map((x) => String(x.chat_id)));
  if (!ids.length) ids.push(to);
  const ms: any[] = [];
  for (const id of ids) {
    const v = await gm(`/chat/${encodeURIComponent(id)}/messages?page=1&pageSize=40`);
    if (Array.isArray(v)) ms.push(...v.map(mensagem).filter(Boolean));
  }
  return ms.sort((a: any, b: any) => String(a.em).localeCompare(String(b.em)));
}
async function travaAutomatica(to: string, envio: any, campanha: boolean): Promise<string | null> {
  const t8 = to.slice(-8);
  // 1) a mesma mensagem para o mesmo número nas últimas 20 h (fichas duplicadas, agendador rodando 2 vezes…)
  try {
    const chave = await chaveEnvio(envio);
    const desde = new Date(Date.now() - 20 * 3600e3).toISOString();
    const r = await dbs(`funil_envios_auto?select=id&tel8=eq.${t8}&chave=eq.${chave}&pulado=is.null&em=gte.${desde}&limit=1`);
    if (r.ok && ((await r.json()) as any[]).length) { await registrarAuto(to, envio, "repetida"); return "repetida"; }
  } catch { /* sem a tabela: segue */ }
  if (!campanha) return null;
  // 2) campanha para quem já disse que não quer
  const fl: any[] = await dbs(`funil_whats?select=nao_contatar_frase&tel8=eq.${t8}&nao_contatar_em=not.is.null&limit=1`).then((r) => r.ok ? r.json() : []).catch(() => []);
  if (fl.length) { await registrarAuto(to, envio, "nao_quer"); return "nao_quer"; }
  const ms = await conversaParaTrava(to);   // falhou a leitura: erro sobe e a mensagem fica para a próxima rodada
  const limite = Date.now() - 60 * 86400e3;
  const cands = ms.filter((m: any) => m.de === "paciente" && Date.parse(m.em) > limite && RECUSA.test(String(m.texto || m.transcricao || "")));
  if (!cands.length) return null;
  const ultimaRecusa = cands[cands.length - 1];
  // depois da recusa o paciente voltou a conversar? a IA lê tudo a partir da recusa
  const desdeRecusa = ms.filter((m: any) => String(m.em) >= String(ultimaRecusa.em));
  const antes = ms.filter((m: any) => String(m.em) < String(ultimaRecusa.em)).slice(-6);
  const trecho = linhasConversa([...antes, ...desdeRecusa]);
  const x = await recusaConfirmada(trecho + "\n\n(Pergunta: considerando também o que veio DEPOIS, o paciente continua sem querer seguir?)");
  if (!x.recusou) return null;
  await marcarNaoContatar(t8, x.frase || String(ultimaRecusa.texto || ""), x.motivo);
  await registrarAuto(to, envio, "nao_quer");
  await aprendizadoDaTrava(t8, "Mensagem automática (" + String(envio.authorName || "campanha") + ") ia sair para paciente que já tinha dito que não quer seguir. A trava barrou.",
    "Quando o paciente diz que não quer seguir, a Bia agradece, deixa a porta aberta e nenhuma mensagem automática sai mais para ele.", String(ultimaRecusa.texto || ""));
  return "nao_quer";
}
const ia365Texto = (tel: string, texto: string) => ia365(tel, { manual: true, type: "text", text: texto.slice(0, 4000) });   // só a equipe usa ("iniciar")

// ---------- Claude direto (Anthropic) — substitui o agente "Resumo de Consultas" do GPT Maker (02/12/2026) ----------
// Chave no segredo ANTHROPIC_API_KEY (conta da Alinha Face no console da Anthropic).
const CLAUDE_MODELO = "claude-sonnet-5-5";
// 24/12/2026 (custo, decisão do Junior): só o preenchimento das fichas pela conversa e a checagem do "não quero seguir"
// rodam no Haiku (20x mais barato). Todo o resto continua no Sonnet.
const CLAUDE_BARATO = "claude-haiku-5-5";
const SYS_TAREFAS = "Você é o assistente interno da Alinha Face (cirurgia bucomaxilofacial: ATM/DTM, ortognática, implantes). "
  + "Faz tarefas para a equipe: resumir, extrair dados, classificar respostas e analisar casos. Responda em português do Brasil, "
  + "seja objetivo, não invente informações e siga EXATAMENTE o formato pedido (quando pedirem JSON, responda só o JSON).";
const SYS_RESUMO_CONSULTA = SYS_TAREFAS + "\n\nQuando receber \"GERAR RESUMO\" com a transcrição de uma consulta, escreva o resumo para o prontuário "
  + "com estas seções, nesta ordem, cada título em maiúsculas seguido de dois-pontos:\n"
  + "QUEIXA PRINCIPAL:\nHISTÓRIA E SINTOMAS:\nEXAMES E ACHADOS CITADOS:\nCONVÊNIO:\nAVALIAÇÃO DO CIRURGIÃO:\nCONDUTA:\nEXAMES SOLICITADOS:\nPENDÊNCIAS DA EQUIPE:\n"
  + "Frases curtas ou tópicos. O que não foi falado: \"não mencionado\". Não use markdown (sem asteriscos ou #).";
async function claude(system: string, prompt: string, max = 2500, modelo = CLAUDE_MODELO): Promise<string> {
  const k = Deno.env.get("ANTHROPIC_API_KEY");
  if (!k) throw new Error("falta o segredo ANTHROPIC_API_KEY");
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": k, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: modelo, max_tokens: max, system, messages: [{ role: "user", content: prompt }] }),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error("Claude " + r.status + ": " + String(j?.error?.message || "").slice(0, 200));
  const out = (Array.isArray(j?.content) ? j.content : []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("").trim();
  if (!out) throw new Error("Claude sem texto (stop_reason " + j?.stop_reason + ")");
  return out;
}

// resposta estruturada (JSON garantido) via ferramenta obrigatória
async function claudeJSON(system: string, prompt: string, schema: Record<string, unknown>, max = 12000, modelo = CLAUDE_MODELO): Promise<any> {
  const k = Deno.env.get("ANTHROPIC_API_KEY");
  if (!k) throw new Error("falta o segredo ANTHROPIC_API_KEY");
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": k, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: modelo, max_tokens: max, system, messages: [{ role: "user", content: prompt }],
      tools: [{ name: "registrar", description: "Registra o resultado.", input_schema: schema }], tool_choice: { type: "auto" } }),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error("Claude " + r.status + ": " + String(j?.error?.message || "").slice(0, 200));
  const cs = Array.isArray(j?.content) ? j.content : [];
  const tu = cs.find((c: any) => c.type === "tool_use");
  if (tu) return tu.input || {};
  const t = cs.filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
  try { return JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1)); } catch { return { erro_json: "sem ferramenta: " + t.slice(0, 150) }; }
}

// chamadas ao banco com o login de quem pediu (as regras de acesso valem normalmente)
function rest(auth: string, path: string, init: RequestInit = {}) {
  return fetch(SB_URL + "/rest/v1/" + path, {
    ...init,
    headers: { apikey: SB_KEY, Authorization: auth, "Content-Type": "application/json", ...(init.headers || {}) },
  });
}

async function registrarEnvio(auth: string, chatId: string, texto: string, email: string) {
  try {
    const pr = await rest(auth, "perfis?select=nome&email=eq." + encodeURIComponent(String(email || "").toLowerCase()));
    const nome = pr.ok ? ((await pr.json())[0]?.nome || email) : email;
    await rest(auth, "funil_whats_envios", {
      method: "POST", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ chat_id: chatId, texto: texto.slice(0, 2000), por: email, por_nome: nome }),
    });
  } catch { /* só para mostrar o nome; não impede o envio */ }
}

const AGENTE_BIA = "3F666308EBFC10E017FACE855605F1BA";
const CANAL_BIA = "3F6791F13320F0B1D9489ADC800E9477";   // canal do WhatsApp da Bia no GPT Maker
// A conversa voltou para a Bia: ela lê as últimas mensagens e responde o que ficou pendente.
// O GPT Maker só faz a Bia falar quando chega mensagem nova; aqui pedimos a resposta ao agente
// numa conversa à parte (com o histórico) e enviamos o texto na conversa do paciente.
// trava: a mesma conversa não pode ser retomada duas vezes ao mesmo tempo
// (ex.: "devolver para a Bia" e "Bia sem resposta" na mesma rodada, ou clique duplo)
const retomandoDesde = new Map<string, number>();
async function biaRetoma(chatId: string, quem = "Bia") {
  const ja = retomandoDesde.get(chatId);
  if (ja && Date.now() - ja < 5 * 60000) return { ok: false, motivo: "ja_retomando" };
  retomandoDesde.set(chatId, Date.now());
  try {
    // a Bia já mandou algo nesta conversa nos últimos 5 min (outra instância): não repete
    const SRk = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    const desde = new Date(Date.now() - 5 * 60000).toISOString();
    const rr = await fetch(SB_URL + "/rest/v1/funil_whats_envios?select=em&por=eq.bia@alinhaface&chat_id=eq." + encodeURIComponent(chatId) + "&em=gte." + desde + "&limit=1",
      { headers: { apikey: SRk, Authorization: "Bearer " + SRk } });
    if (rr.ok && ((await rr.json()) as any[]).length) return { ok: false, motivo: "ja_respondeu" };
  } catch { /* segue */ }
  return await biaRetomaAgora(chatId, quem);
}
async function biaRetomaAgora(chatId: string, quem: string) {
  // IA365: devolver com respond_pending faz a Bia responder a última mensagem do paciente, se ficou sem resposta
  const t0 = Date.now();
  await ia("/conversations/" + await idConv(chatId) + "/ai", { method: "POST", body: JSON.stringify({ respond_pending: true }) });
  // (21/12) o IA365 GERA a resposta do respond_pending mas NÃO entrega no WhatsApp (casos Dafner 9828, Ruth 4228, Caio 8084).
  // Enquanto o IA365 não corrige: pega o texto que a Bia gerou e envia pela API de disparo (o caminho que entrega).
  // Fica registrado em funil_whats_envios como bia@alinhaface, então a sincronização não confunde com "equipe".
  // Se um dia o IA365 voltar a entregar, desligar com o segredo BIA_REENVIO=0 (senão o paciente recebe 2 vezes).
  if ((Deno.env.get("BIA_REENVIO") || "1") === "0") return { ok: true, quem };
  try {
    for (let i = 0; i < 9; i++) {
      await espera(5000);
      const ms: any[] = await paginas("/conversations/" + await idConv(chatId) + "/messages", 1, 10);
      const novas = ms.filter((m: any) => m.from === "ai" && ehIdIA(m.id) && msDe(m.at) > t0 - 3000 && String(m.text || "").trim())
        .sort((x: any, y: any) => msDe(x.at) - msDe(y.at));
      if (!novas.length) continue;
      const SRk = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
      // texto que parece raciocínio interno (ex.: "Preciso consultar os horários com a cidade…", caso Caio 21/12): não envia, avisa a equipe
      const PENSOU = /^(preciso (saber|consultar|verificar)|vou (consultar|verificar|checar|chamar a inten)|antes de (consultar|chamar|agendar)|a inten[cç][aã]o)|\[ferramenta|resultado n[aã]o recebido|chamada com (data|campos)/i;
      if (novas.some((m: any) => PENSOU.test(String(m.text || "").trim()))) {
        try {
          await rpc("abrir_alerta", { p_tipo: "bia_frase", p_chave: "pensou:" + chatId + ":" + t0,
            p_titulo: "Bia gerou texto interno ao retomar — responda pelo painel", p_detalhe: String(novas[0].text).slice(0, 300), p_chat: chatId });
          await avisarJuniorAna("⚠️ *A Bia não conseguiu retomar uma conversa*\nConversa: " + chatId.split("@")[0].slice(-8, -4) + "-" + chatId.split("@")[0].slice(-4)
            + "\nEla gerou um texto interno em vez da resposta (não foi enviado ao paciente). Respondam pelo painel: https://funil-alinhaface.pages.dev/painel.html");
        } catch { /* segue */ }
        return { ok: true, quem, reenviadas: 0, bloqueada: true };
      }
      for (const m of novas) {
        const texto = String(m.text).trim().slice(0, 4000);
        await gm(`/chat/${encodeURIComponent(chatId)}/send-message`, { method: "POST", body: JSON.stringify({ message: texto }) });
        await fetch(SB_URL + "/rest/v1/funil_whats_envios", { method: "POST",
          headers: { apikey: SRk, Authorization: "Bearer " + SRk, "Content-Type": "application/json", Prefer: "return=minimal" },
          body: JSON.stringify({ chat_id: chatId, texto, por: "bia@alinhaface", por_nome: quem + " · reenvio" }) }).catch(() => {});
      }
      return { ok: true, quem, reenviadas: novas.length };
    }
  } catch (e) { console.log("reenvio da retomada: erro", String(e)); }
  return { ok: true, quem, reenviadas: 0 };
}
const emSegundoPlano = (p: Promise<unknown>) => {
  const er = (globalThis as any).EdgeRuntime;
  if (er?.waitUntil) er.waitUntil(p.catch(() => {})); else p.catch(() => {});
};

// Ana Clara atende de terça a sexta, das 14h às 18h (horário de Brasília); fora disso a Bia cuida das conversas
function horarioDaEquipe(d = new Date()) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", weekday: "short", hour: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const dia = f.find((x) => x.type === "weekday")!.value, h = Number(f.find((x) => x.type === "hour")!.value);
  return ["Tue", "Wed", "Thu", "Fri"].includes(dia) && h >= 14 && h < 18;
}
const iso = (ms: unknown) => (typeof ms === "number" && ms > 0 ? new Date(ms).toISOString() : null);
const so8 = (t: unknown) => String(t || "").replace(/\D/g, "").slice(-8);

function linhaDoChat(c: any) {
  return {
    chat_id: c.id,
    tel8: so8(c.whatsappPhone) || null,
    telefone: String(c.whatsappPhone || ""),
    nome: c.name || c.userName || "",
    foto: c.picture || null,
    ultima: String(c.conversation || "").replace(/\s+/g, " ").slice(0, 160),
    ultima_de: c.role || null,
    ultima_em: iso(c.time),
    humano: !!c.humanTalk,
    nao_lidas: Number(c.unReadCount) || 0,
    criado_em: iso(c.createdAt),
    atualizado_em: new Date().toISOString(),
  };
}

function mensagem(m: any) {
  if (m.type === "TOOL_CALLS") return null;
  const texto = String(m.text || "");
  if (m.role === "system" && !texto.trim()) return null;
  const de = m.role === "user" ? "paciente" : m.role === "system" ? "sistema" : m.userName ? "equipe" : "bia";
  return {
    id: m.id, de, quem: m.userName || null, tipo: m.type, texto,
    em: iso(m.time),
    imagem: m.imageUrl || null, audio: m.audioUrl || null,
    documento: m.documentUrl || null, arquivo: m.fileName || null,
    transcricao: m.midiaContent || null,
  };
}

async function gravarChats(auth: string, linhas: any[]) {
  if (!linhas.length) return;
  const r = await rest(auth, "funil_whats?on_conflict=chat_id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify(linhas),
  });
  if (!r.ok) throw new Error("Banco: " + (await r.text()).slice(0, 200));
}

// ---------- avisos de consulta para os cirurgiões (fila funil_avisos_medico) ----------
async function processarAvisos() {
  const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!SR) throw new Error("sem chave de serviço");
  const db = (path: string, init: RequestInit = {}) => fetch(SB_URL + "/rest/v1/" + path, {
    ...init, headers: { apikey: SR, Authorization: "Bearer " + SR, "Content-Type": "application/json", ...(init.headers || {}) },
  });
  // espera 1 minuto depois da última mudança (a equipe costuma salvar a ficha mais de uma vez)
  const limite = new Date(Date.now() - 60000).toISOString();
  const r = await db("funil_avisos_medico?select=*&situacao=eq.fila&order=criado_em.asc&limit=50");
  const fila: any[] = r.ok ? await r.json() : [];
  if (!fila.length) return { ok: true, enviados: 0 };
  // por paciente + cirurgião, só vale o aviso mais recente
  const ultimo = new Map<string, any>();
  const classe = (a: any) => a.tipo === "alerta" ? "alerta" + a.id
    : String(a.tipo || "").startsWith("lembrete") || String(a.tipo || "").startsWith("dados_exame") || String(a.tipo || "").startsWith("regua_") || a.tipo === "presencial" || a.tipo === "confirmacao_paciente" ? a.tipo : (a.tipo === "cancelada" ? "c" : "m");
  for (const a of fila) ultimo.set(a.paciente_id + "|" + a.email + "|" + classe(a), a);
  let enviados = 0;
  for (const a of fila) {
    const lembrete = String(a.tipo || "").startsWith("lembrete") || String(a.tipo || "").startsWith("dados_exame") || String(a.tipo || "").startsWith("regua_") || a.tipo === "presencial" || a.tipo === "alerta";   // sem minuto de espera
    const doPaciente = a.tipo === "lembrete_paciente" || a.tipo === "lembrete_24h" || a.tipo === "confirmacao_paciente" || a.tipo === "dados_exame" || String(a.tipo || "").startsWith("regua_");   // não tira a conversa da Bia
    const chave = a.paciente_id + "|" + a.email + "|" + classe(a);
    if (ultimo.get(chave) !== a) {
      await db("funil_avisos_medico?id=eq." + a.id, { method: "PATCH", body: JSON.stringify({ situacao: "substituido" }) });
      continue;
    }
    if (!lembrete && a.criado_em > limite) continue;   // aviso de agenda: ainda dentro do minuto de espera
    // aviso de remarcação/nova anula um cancelamento pendente do mesmo paciente e cirurgião, e vice-versa
    const oposto = lembrete || doPaciente ? null : ultimo.get(a.paciente_id + "|" + a.email + "|" + (a.tipo === "cancelada" ? "m" : "c"));
    if (oposto && oposto.criado_em > a.criado_em) {
      await db("funil_avisos_medico?id=eq." + a.id, { method: "PATCH", body: JSON.stringify({ situacao: "substituido" }) });
      continue;
    }
    try {
      const tel = telBR(a.telefone);
      const t8 = tel.slice(-8);
      // campanha (régua do exame, opinião, convites): não vai para quem disse que não quer seguir (23/12/2026)
      const campanhaAviso = String(a.tipo || "").startsWith("regua_") && a.tipo !== "regua_exame_feito";
      const env = await ia365(tel, { campanha: campanhaAviso, type: "text", text: String(a.texto || "").slice(0, 4000), pauseAI: !doPaciente, authorName: String(a.tipo || "").startsWith("lembrete") ? "Lembrete automático" : "Aviso automático" });
      if (foiPulado(env)) {
        await db("funil_avisos_medico?id=eq." + a.id, { method: "PATCH", body: JSON.stringify({ situacao: "substituido", erro: "não enviado: " + (env.pulado === "repetida" ? "mesma mensagem já enviada a este número nas últimas 20 h" : "paciente disse que não quer seguir") }) });
        continue;
      }
      const cw = await db("funil_whats?select=chat_id&tel8=eq." + t8 + "&limit=1");
      const chatId: string | null = cw.ok ? ((await cw.json())[0]?.chat_id || null) : null;
      if (chatId) {
        await db("funil_whats_envios", { method: "POST", headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ chat_id: chatId, texto: a.texto.slice(0, 2000), por: "avisos@alinhaface", por_nome: String(a.tipo || "").startsWith("lembrete") ? "Lembrete automático" : "Aviso automático" }) });
      }
      await db("funil_avisos_medico?id=eq." + a.id, { method: "PATCH", body: JSON.stringify({ situacao: "enviado", enviado_em: new Date().toISOString() }) });
      enviados++;
    } catch (e) {
      if (String((e as Error).message) === "sem_chave") return { ok: false, erro: "falta o segredo IA365_API_KEY", enviados };   // não gasta tentativas
      if (/limite de leituras/.test(String((e as Error).message))) continue;   // a trava não conseguiu ler a conversa: tenta na próxima rodada
      const n = (a.tentativas || 0) + 1;
      await db("funil_avisos_medico?id=eq." + a.id, { method: "PATCH",
        body: JSON.stringify({ tentativas: n, erro: String((e as Error).message || e).slice(0, 300), situacao: n >= 5 ? "erro" : "fila" }) });
    }
  }
  return { ok: true, enviados };
}

// ---------- vigia: canal do WhatsApp, Bia sem responder, frases da Bia que podem estar erradas ----------
const SRK = () => Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const dbs = (path: string, init: RequestInit = {}) => fetch(SB_URL + "/rest/v1/" + path, {
  ...init, headers: { apikey: SRK(), Authorization: "Bearer " + SRK(), "Content-Type": "application/json", "x-origem": "Sistema do WhatsApp (Bia)", ...(init.headers || {}) },
});
async function rpc(nome: string, args: Record<string, unknown>) {
  const r = await dbs("rpc/" + nome, { method: "POST", body: JSON.stringify(args) });
  if (!r.ok) return null;
  const t = await r.text();
  try { return t ? JSON.parse(t) : null; } catch { return null; }
}
const horaBR = (d: Date) => new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(d);
const horaLocal = (d = new Date()) => Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", hour: "2-digit", hourCycle: "h23" }).format(d));
const hojeBR = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());

// WhatsApp para os administradores que têm número no perfil e avisos ligados (vai pela fila)
// alerta só para o Junior (diretor_whatsapp) e a Ana Clara (perfil com nome Ana Clara ou funil_config ana_whatsapp)
async function avisarJuniorAna(texto: string) {
  const cfg = await dbs("funil_config?select=k,v&k=in.(diretor_whatsapp,ana_whatsapp)").then((r) => r.ok ? r.json() : []).catch(() => []);
  const tels = new Map<string, string>();
  for (const c of cfg as any[]) if (c.v) tels.set(c.k === "diretor_whatsapp" ? "diretor" : "ana", String(c.v));
  if (!tels.has("ana")) {
    const pf = await dbs("perfis?select=email,whatsapp&nome=ilike.ana%20clara*&whatsapp=not.is.null&limit=1").then((r) => r.ok ? r.json() : []).catch(() => []);
    if (pf[0]?.whatsapp) tels.set(pf[0].email || "ana", pf[0].whatsapp);
  }
  if (!tels.size) return 0;
  await dbs("funil_avisos_medico", { method: "POST", headers: { Prefer: "return=minimal" },
    body: JSON.stringify([...tels].map(([email, tel]) => ({ email, telefone: tel, tipo: "alerta", texto: texto.slice(0, 1500) }))) });
  return tels.size;
}
async function avisarEquipe(texto: string) {
  const adms = await dbs("perfis?select=email,whatsapp&papel=eq.admin&whatsapp=not.is.null&avisos_whats=is.true").then((r) => r.ok ? r.json() : []);
  if (!adms.length) return 0;
  await dbs("funil_avisos_medico", { method: "POST", headers: { Prefer: "return=minimal" },
    body: JSON.stringify(adms.map((a: any) => ({ email: a.email, telefone: a.whatsapp, tipo: "alerta", texto }))) });
  return adms.length;
}

// situação do canal no GPT Maker: true conectado, false desconectado, null se não deu para saber
function lerSituacao(c: any): boolean | null {
  if (!c || typeof c !== "object") return null;
  for (const k of ["connected", "isConnected", "conectado", "online"]) if (typeof c[k] === "boolean") return c[k];
  const s = String(c.status ?? c.connectionStatus ?? c.state ?? c.situation ?? "").toUpperCase();
  if (!s) return null;
  if (/DISCONNECT|DESCONECT|OFFLINE|CLOSE|LOGOUT|QRCODE|QR_CODE|ERROR|FAIL|PENDING/.test(s)) return false;
  if (/CONNECT|CONECTAD|ONLINE|OPEN|READY|ACTIVE|ATIVO/.test(s)) return true;
  return null;
}
async function situacaoDoCanal(canal: string) {
  const bruto: Record<string, unknown> = {};
  for (const caminho of [`/workspace/${WORKSPACE}/channels`, `/channel/${canal}`, `/agent/${AGENTE_BIA}/channels`, `/channel/${canal}/status`]) {
    try {
      const r = await gm(caminho);
      bruto[caminho] = r;
      const lista = Array.isArray(r) ? r : Array.isArray(r?.data) ? r.data : Array.isArray(r?.channels) ? r.channels : [r];
      const c = lista.find((x: any) => x && (x.id === canal || x.channelId === canal)) || (lista.length === 1 && !Array.isArray(r) ? lista[0] : null);
      const v = lerSituacao(c);
      if (v !== null) return { conectado: v, fonte: caminho, bruto };
    } catch (e) { bruto[caminho] = String((e as Error).message || e).slice(0, 200); }
  }
  return { conectado: null as boolean | null, fonte: null as string | null, bruto };
}

// frases da Bia que pedem conferência
const FRASES: { re: RegExp; titulo: string; consulta?: boolean }[] = [
  { re: /(j[aá] (tem|possui) (uma )?(consulta|avalia[cç][aã]o)|(consulta|avalia[cç][aã]o)[^.!?\n]{0,50}(ficou|est[aá]|foi) (agendad|marcad|confirmad)|agendad[oa] com sucesso|^\s*agendad[oa]\s*!?\s*$)/im,
    titulo: "Bia disse que há consulta marcada, mas não há consulta no funil", consulta: true },
  { re: /(R\$\s?\d|\b\d{1,3}(\.\d{3})+,\d{2}\b|\bcusta\b|valor (da|do) (cirurgia|tratamento|procedimento|placa) (é|fica|sai))/i,
    titulo: "Bia falou de valor" },
  { re: /(n[aã]o (é|ser[aá]|vai ser) cobrad|(seu|o) (plano|conv[eê]nio) (cobre|vai cobrir|paga|cobrir[aá])|cobertura (garantida|total))/i,
    titulo: "Bia afirmou o que o convênio cobre ou cobra" },
];

// ---------- atuação urgente do comercial ----------
const URGENTES = [
  { re: /\b(plano|conv[eê]nio|unimed|bradesco|sul ?am[eé]rica|amil|hapvida|porto seguro|cassi|notre ?dame|interm[eé]dica|golden cross|prevent senior|central nacional|cobre|cobertura|reembolso)\b/i,
    t: "falou de plano de saúde / cobertura" },
  { re: /(resultado|laudo|\bfiz (a|o|os|as) (exame|resson|tomo|raio|panor)|exames? (ficou|ficaram|saiu|sa[ií]ram|pront))/i,
    t: "falou do resultado do exame" },
  { re: /(quanto custa|qual (é |e )?o valor|pre[cç]o|parcel|quero (operar|fazer a cirurgia|fazer o procedimento)|marcar (a )?cirurgia)/i,
    t: "perguntou valor / quer operar" },
];
async function marcarUrgentes(arr: any[], fora: Set<string>) {
  const agora = Date.now();
  const cand = arr.filter((c: any) => c.ultima_de === "user" && c.ultima_em && agora - Date.parse(c.ultima_em) < 15 * 60000 && c.tel8 && !fora.has(c.tel8)).slice(0, 10);
  if (!cand.length) return 0;
  const abertos = new Set((await dbs("funil_alertas?select=chat_id&tipo=eq.urgente_comercial&resolvido_em=is.null").then((r) => r.ok ? r.json() : []))
    .map((a: any) => a.chat_id));
  let n = 0;
  for (const c of cand) {
    if (abertos.has(c.chat_id)) continue;
    let msgs: any[] = [];
    try { msgs = (await gm(`/chat/${encodeURIComponent(c.chat_id)}/messages?page=1&pageSize=10`) || []).map(mensagem).filter(Boolean); } catch { continue; }
    let motivo = "", trecho = "";
    for (const m of msgs.filter((m: any) => m.de === "paciente" && m.em && agora - Date.parse(m.em) < 15 * 60000)) {
      if (m.imagem || m.documento) {
        motivo = m.imagem ? "mandou uma foto (pode ser exame)" : "mandou um arquivo (pode ser exame)";
        trecho = String(m.texto || m.arquivo || ""); break;
      }
      const t = String(m.texto || m.transcricao || "");
      if (!t || /avalia[cç][aã]o (no|do) site|site da alinha face/i.test(t)) continue;   // mensagem pronta do quiz
      const u = URGENTES.find((x) => x.re.test(t));
      if (u) { motivo = u.t; trecho = t; break; }
    }
    if (!motivo) continue;
    const novo = await rpc("abrir_alerta", { p_tipo: "urgente_comercial", p_chave: "urg:" + c.chat_id,
      p_titulo: "⚡ " + (c.nome || "Paciente") + " " + motivo,
      p_detalhe: trecho.replace(/\s+/g, " ").slice(0, 300) || null, p_chat: c.chat_id });
    if (novo) n++;
  }
  return n;
}

// mensagem de encerramento que não pede resposta: só emoji/figurinha/reação, "ok", "obrigado", "👍", "combinado"…
const FECHO_RE = /^[\s\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d\ufe0f!.,]*(?:(?:ok+|okay|obrigad[oa]s?|muito obrigad[oa]|obg|grat[ao]|valeu|vlw|certo|combinado|beleza|blz|t[aá] (?:bom|bem|certo|[oó]timo)|perfeito|show|top|joia|j[oó]ia|[oó]timo|entendi|de nada|am[eé]m|kk+|rs+|boa noite|bom dia|boa tarde|at[eé] (?:mais|logo|amanh[aã])|tchau)[\s\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d\ufe0f!.,]*)*$/iu;
const ehFecho = (t: unknown) => { const x = String(t ?? "").trim(); return /^\[(figurinha|sticker|rea[cç][aã]o|reaction)\]/i.test(x) || (!!x && x.length <= 40 && FECHO_RE.test(x)); };  // vazio = áudio/foto sem legenda: pede resposta (07/12, caso Salete)
async function vigiar(arr: any[], fora: Set<string>) {
  const res: Record<string, unknown> = {};
  const agora = Date.now();
  // 1) canal do WhatsApp
  const canal = arr.map((c: any) => c.canal).find(Boolean);
  if (canal) {
    const st = await situacaoDoCanal(canal);
    let caiu = st.conectado === false, detalhe = "Os pacientes não estão recebendo resposta. Reconecte o WhatsApp no GPT Maker (Canais) lendo o QR code com o celular da Bia.";
    if (st.conectado === null) {
      // sem como perguntar ao GPT Maker: nenhuma mensagem de paciente há 3 h, entre 8h e 22h, é sinal de canal fora
      // A Bia responde em segundos, então a ÚLTIMA mensagem quase sempre é dela: conta como sinal de vida a última
      // mensagem do paciente OU a resposta da Bia (que só existe se um paciente escreveu). Mensagens automáticas
      // do funil (lembretes, retomadas, avisos) não contam, porque saem mesmo sem ninguém escrever.
      const auto = await dbs(`funil_whats_envios?select=texto&em=gte.${new Date(agora - 4 * 3600000).toISOString()}&limit=500`)
        .then((r) => r.ok ? r.json() : []).catch(() => []);
      const autoTxt = new Set((auto as any[]).map((x) => String(x.texto || "").replace(/\s+/g, " ").trim().slice(0, 100)));
      const ultimaEntrada = Math.max(0, ...arr.filter((c: any) => c.ultima_em && (c.ultima_de === "user"
        || (c.ultima_de === "assistant" && !autoTxt.has(String(c.ultima || "").replace(/\s+/g, " ").trim().slice(0, 100)))))
        .map((c: any) => Date.parse(c.ultima_em)));
      const h = horaLocal();
      const domingo = new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", weekday: "short" }).format(new Date()) === "Sun";
      if (!domingo && h >= 11 && h < 23 && ultimaEntrada && agora - ultimaEntrada > 60 * 60000) {
        caiu = true;
        detalhe = "Nenhuma mensagem de paciente chegou na última 1 hora (desde " + horaBR(new Date(ultimaEntrada)).slice(-5) + "). Confira no IA365 (aba WhatsApp) se o número da Bia está conectado; se não estiver, leia o QR code com o celular da Alinha.";
      }
    }
    res.canal = st.conectado === null ? (caiu ? "suspeito" : "sem_dado") : (st.conectado ? "conectado" : "desconectado");
    if (caiu) {
      const novo = await rpc("abrir_alerta", { p_tipo: "canal", p_chave: "canal2", p_titulo: "WhatsApp da Bia parece desconectado", p_detalhe: detalhe });
      // (23/12, pedido do Junior) sem mensagem no WhatsApp: fica só o alerta no painel
      void novo;
    } else {
      const desde = await rpc("fechar_alerta", { p_chave: "canal2" });
      void desde;   // (23/12) sem mensagem no WhatsApp
    }
  }
  if (res.canal === "desconectado" || res.canal === "suspeito") return res;   // com o canal fora, o resto não faz sentido

  // 2) paciente sem resposta da Bia (conversa com a Bia, última mensagem do paciente entre 3 min e 6 h atrás)
  //    o GPT Maker às vezes não responde uma mensagem (sem erro nenhum): depois de 3 min a própria função faz a Bia responder
  const abertos: any[] = await dbs("funil_alertas?select=id,chave,chat_id&tipo=eq.bia_sem_resposta&resolvido_em=is.null").then((r) => r.ok ? r.json() : []);
  const porChat = new Map(arr.map((c: any) => [c.chat_id, c]));
  for (const a of abertos) {   // já respondeu, a equipe assumiu ou foi só um "👍/obrigado": fecha
    const c: any = porChat.get(a.chat_id);
    if (!c || c.humano || c.ultima_de !== "user" || ehFecho(c.ultima)) await rpc("fechar_alerta", { p_chave: a.chave, p_por: "sistema (sem pergunta)" });
  }
  let semResposta = 0, retomadas = 0;
  for (const c of arr) {
    if (c.humano || c.ultima_de !== "user" || !c.ultima_em || !c.tel8 || fora.has(c.tel8)) continue;
    if (ehFecho(c.ultima)) continue;   // "👍", "obrigado", "ok": não precisa de resposta
    const idade = agora - Date.parse(c.ultima_em);
    if (idade < 3 * 60000 || idade > 6 * 3600000) continue;
    semResposta++;
    const novo = await rpc("abrir_alerta", { p_tipo: "bia_sem_resposta", p_chave: "semresp:" + c.chat_id,
      p_titulo: (c.nome || "Paciente") + " está sem resposta da Bia desde " + horaBR(new Date(c.ultima_em)).slice(-5),
      p_detalhe: c.ultima || null, p_chat: c.chat_id });
    // tenta na hora do alerta e de novo por volta de 9 e 15 min (se a 1ª tentativa falhar, o paciente não fica esperando para sempre)
    const min = idade / 60000;
    const deNovo = !novo && ((min >= 9 && min < 11) || (min >= 15 && min < 17));
    if ((novo || deNovo) && retomadas < 3) {
      retomadas++;
      emSegundoPlano(biaRetoma(c.chat_id, "Bia (estava sem resposta)")
        .then((r) => console.log("retoma", c.chat_id.slice(-4), JSON.stringify(r)))
        .catch((e) => console.log("retoma_erro", c.chat_id.slice(-4), String((e as Error)?.message || e).slice(0, 300))));
    }
  }
  res.sem_resposta = semResposta; res.retomadas = retomadas;

  // 4) atuação urgente do comercial (Joaquim): paciente mandou foto/arquivo ou falou de convênio, exame, valor
  try { res.urgentes = await marcarUrgentes(arr, fora); } catch (e) { res.urgentes = "erro: " + String((e as Error).message || e).slice(0, 80); }

  // 3) frases da Bia: confere as mensagens da Bia de 10 a 30 min atrás (dá tempo de a agenda sincronizar)
  let conferidas = 0, frases = 0;
  const recentes = arr.filter((c: any) => c.ultima_em && agora - Date.parse(c.ultima_em) < 30 * 60000 && c.tel8 && !fora.has(c.tel8)).slice(0, 15);
  for (const c of recentes) {
    let msgs: any[] = [];
    try { msgs = (await gm(`/chat/${encodeURIComponent(c.chat_id)}/messages?page=1&pageSize=12`) || []).map(mensagem).filter(Boolean); } catch { continue; }
    const daBia = msgs.filter((m: any) => m.de === "bia" && m.texto && m.em && agora - Date.parse(m.em) >= 10 * 60000 && agora - Date.parse(m.em) <= 30 * 60000);
    for (const m of daBia) {
      conferidas++;
      for (const f of FRASES) {
        if (!f.re.test(m.texto)) continue;
        let fichaId: string | null = null;
        if (f.consulta) {
          const fichas: any[] = await dbs(`funil_pacientes?select=id,dados->>dataConsulta&dados->>telefone=like.*${c.tel8}`).then((r) => r.ok ? r.json() : []);
          if (fichas.some((x: any) => String(x.dataConsulta || "") >= hojeBR())) continue;   // tem consulta mesmo: está certo
          fichaId = fichas[0]?.id || null;
        }
        const novo = await rpc("abrir_alerta", { p_tipo: "bia_frase", p_chave: "frase:" + m.id + ":" + f.titulo.slice(0, 20),
          p_titulo: f.titulo + " — " + (c.nome || "paciente"), p_detalhe: String(m.texto).replace(/\s+/g, " ").slice(0, 400), p_chat: c.chat_id, p_paciente: fichaId });
        if (novo) {
          frases++;
          if (f.consulta) await avisarEquipe("⚠️ *Confira a conversa de " + (c.nome || "um paciente") + "*\n" + f.titulo + ".\nA Bia escreveu: “"
            + String(m.texto).replace(/\s+/g, " ").slice(0, 300) + "”\nAbra o funil > Rotina do dia > Bia · conferir.");
        }
        break;
      }
    }
  }
  res.frases_conferidas = conferidas; res.frases_alertadas = frases;

  // 5) quiz feito pela Bia no WhatsApp: grava as respostas na ficha (resumo do caso, que o cirurgião vê)
  try { res.quiz_whats = await quizWhats(arr, fora); } catch (e) { res.quiz_whats = "erro: " + String((e as Error).message || e).slice(0, 80); }
  // 6) dados para o pedido de exames que o paciente respondeu
  try { res.dados_exame = await dadosExame(); } catch (e) { res.dados_exame = "erro: " + String((e as Error).message || e).slice(0, 80); }
  // 7) "SIM" ao lembrete de 24 h
  try { res.confirmacoes = await confirmacoes24h(); } catch (e) { res.confirmacoes = "erro: " + String((e as Error).message || e).slice(0, 80); }
  // 8) resposta à pesquisa de opinião pós-consulta
  try { res.opinioes = await opinioes(); } catch (e) { res.opinioes = "erro: " + String((e as Error).message || e).slice(0, 80); }
  // 9) resposta do paciente à régua dos exames
  try { res.regua_respostas = await respostasRegua(); } catch (e) { res.regua_respostas = "erro: " + String((e as Error).message || e).slice(0, 80); }
  return res;
}

// ---------- régua dos exames: entende a resposta do paciente ("vou fazer mês que vem", "marquei dia 10") ----------
async function respostasRegua() {
  const r = await dbs(`funil_pacientes?select=id,dados&dados->reguaExame=not.is.null&dados->reguaExame->>resposta=is.null&dados->>exameAgendadoPara=is.null&dados->>exameRealizadoEm=is.null&limit=40`);
  const fichas: any[] = r.ok ? await r.json() : [];
  let n = 0;
  for (const f of fichas) {
    if (n >= 3) break;   // usa a IA: no máximo 3 por rodada
    const d = f.dados || {};
    const rg = d.reguaExame || {};
    const av = await dbs(`funil_avisos_medico?select=enviado_em&paciente_id=eq.${encodeURIComponent(f.id)}&tipo=like.regua_exame_d*&situacao=eq.enviado&order=enviado_em.desc&limit=1`)
      .then((x) => x.ok ? x.json() : []);
    const enviadoEm = av[0]?.enviado_em;
    if (!enviadoEm || Date.now() - Date.parse(enviadoEm) > 5 * 86400000) continue;
    const t8 = String(d.telefone || "").replace(/\D/g, "").slice(-8);
    const cw = await dbs("funil_whats?select=chat_id&tel8=eq." + t8 + "&limit=1");
    const chatId = cw.ok ? ((await cw.json())[0]?.chat_id || null) : null;
    if (!chatId) continue;
    let ms: any[] = [];
    try { ms = (await gm(`/chat/${encodeURIComponent(chatId)}/messages?page=1&pageSize=20`) || []).map(mensagem).filter(Boolean)
      .sort((a: any, b: any) => String(a.em).localeCompare(String(b.em))); } catch { continue; }
    const resp = ms.filter((m: any) => m.de === "paciente" && String(m.em) > new Date(enviadoEm).toISOString() && (m.texto || m.transcricao));
    if (!resp.length || Date.now() - Date.parse(resp[resp.length - 1].em) < 2 * 60000) continue;
    const texto = resp.map((m: any) => String(m.texto || m.transcricao).trim()).join(" / ").slice(0, 600);
    const hoje = hojeBR();
    let sit = "outro", data = "";
    try {
      const t = await perguntarIA("RG" + t8 + Date.now(), "TAREFA DIFERENTE (extração, não é resumo de consulta). Hoje é " + hoje + ". A equipe perguntou ao paciente "
        + "se ele já agendou o exame pedido pelo cirurgião. Leia a resposta e responda SOMENTE um JSON: "
        + '{"situacao":"agendado|vai_fazer|ja_fez|outro","data":"AAAA-MM-DD ou vazio"}. '
        + "agendado = tem data marcada (data = a data do exame). vai_fazer = pretende fazer mais adiante (data = estimativa: se disser um mês, use o dia 15 desse mês; "
        + "\"mês que vem\" = dia 15 do próximo mês; \"semana que vem\" = 7 dias depois de hoje). ja_fez = já fez o exame. outro = qualquer outra coisa.\n\nResposta do paciente: " + texto);
      const j = JSON.parse(String(t).slice(String(t).indexOf("{"), String(t).lastIndexOf("}") + 1));
      sit = ["agendado", "vai_fazer", "ja_fez", "outro"].includes(j.situacao) ? j.situacao : "outro";
      data = /^\d{4}-\d{2}-\d{2}$/.test(String(j.data || "")) && String(j.data) >= hoje ? String(j.data) : "";
    } catch { /* fica "outro" */ }
    const dataBR = (x: string) => x.slice(8, 10) + "/" + x.slice(5, 7);
    const novo: any = { ...d, reguaExame: { ...rg, resposta: texto, situacao: sit, respostaEm: new Date().toISOString() } };
    let hist = "Respondeu à régua do exame: \"" + texto.slice(0, 160) + "\"";
    if (sit === "agendado" && data) {
      novo.exameAgendadoPara = data; hist += " — exame agendado para " + dataBR(data);
    } else if (sit === "vai_fazer" && data) {
      novo.dataProximaAcao = data; novo.proximaAcao = "Cobrar o exame: o paciente disse que faria por volta de " + dataBR(data) + " (\"" + texto.slice(0, 80) + "\")";
      novo.reguaExame = { ...novo.reguaExame, pausaAte: data, d2: rg.d2 || hoje, d5: rg.d5 || hoje, d8: rg.d8 || hoje };
      hist += " — cobrança marcada para " + dataBR(data);
    } else if (sit === "ja_fez") {
      novo.dataProximaAcao = hoje; novo.proximaAcao = "Paciente diz que já fez o exame: confirmar e pedir o laudo/imagens";
      hist += " — diz que já fez o exame";
    }
    novo.historico = [...(Array.isArray(d.historico) ? d.historico : []), { data: hoje, texto: hist }];
    await dbs("funil_pacientes?id=eq." + encodeURIComponent(f.id), { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ dados: novo }) });
    n++;
  }
  return n;
}

// ---------- pesquisa de opinião pós-consulta: lê a resposta, grava na ficha e avisa a equipe se for negativa ----------
async function opinioes() {
  const desde = new Date(Date.now() - 4 * 86400000).toISOString();
  const r = await dbs(`funil_pacientes?select=id,dados,cirurgiao_email&dados->opiniao->>pedidaEm=gte.${desde}&dados->opiniao->>classe=is.null&limit=30`);
  const fichas: any[] = r.ok ? await r.json() : [];
  let n = 0;
  for (const f of fichas) {
    if (n >= 3) break;   // a classificação usa a IA: no máximo 3 por rodada
    const d = f.dados || {};
    const op = d.opiniao || {};
    const t8 = String(d.telefone || "").replace(/\D/g, "").slice(-8);
    if (t8.length < 8) continue;
    const cw = await dbs("funil_whats?select=chat_id&tel8=eq." + t8 + "&limit=1");
    const chatId = cw.ok ? ((await cw.json())[0]?.chat_id || null) : null;
    if (!chatId) continue;
    let ms: any[] = [];
    try { ms = (await gm(`/chat/${encodeURIComponent(chatId)}/messages?page=1&pageSize=20`) || []).map(mensagem).filter(Boolean)
      .sort((a: any, b: any) => String(a.em).localeCompare(String(b.em))); } catch { continue; }
    const resp = ms.filter((m: any) => m.de === "paciente" && String(m.em) > String(op.pedidaEm) && (m.texto || m.transcricao));
    if (!resp.length) continue;
    if (Date.now() - Date.parse(resp[resp.length - 1].em) < 2 * 60000) continue;   // espera terminar de escrever
    const texto = resp.map((m: any) => String(m.texto || m.transcricao).trim()).join(" / ").slice(0, 800);
    let classe = "";
    try {
      const t = await perguntarIA("OP" + t8 + Date.now(), "TAREFA DIFERENTE (classificação, não é resumo de consulta). Um paciente respondeu à pergunta "
        + "\"Como foi sua avaliação com o especialista?\". Classifique a resposta como POSITIVA, NEGATIVA ou NEUTRA. Reclamação, atraso, médico não entrou, "
        + "problema técnico, insatisfação = NEGATIVA. Responda só com uma palavra.\n\nResposta do paciente: " + texto);
      classe = /NEGATIV/i.test(t) ? "negativa" : /POSITIV/i.test(t) ? "positiva" : /NEUTR/i.test(t) ? "neutra" : "";
    } catch { /* usa as palavras abaixo */ }
    if (!classe) classe = /(ruim|péssim|pessim|demor|atras|não entrou|nao entrou|não gostei|nao gostei|problema|horr|decepc|insatisf)/i.test(texto) ? "negativa"
      : /(ótim|otim|excelente|gostei|maravilh|muito bom|muito boa|amei|top|perfeit|bom|boa)/i.test(texto) ? "positiva" : "neutra";
    const em = new Date().toISOString();
    await dbs("funil_pacientes?id=eq." + encodeURIComponent(f.id), { method: "PATCH", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ dados: { ...d, opiniao: { ...op, resposta: texto, classe, em },
        historico: [...(Array.isArray(d.historico) ? d.historico : []), { data: em.slice(0, 10), texto: "Opinião sobre a consulta (" + classe + "): " + texto.slice(0, 200) }] } }) });
    if (classe === "negativa") {
      const pr = await dbs("perfis?select=nome&email=eq." + encodeURIComponent(f.cirurgiao_email || "")).then((x) => x.ok ? x.json() : []);
      await avisarEquipe("⚠️ *Opinião negativa sobre a consulta — Alinha Face*\n*Paciente:* " + (d.nome || "Paciente") + (pr[0]?.nome ? "\n*Cirurgião:* " + pr[0].nome : "")
        + "\n\n\"" + texto + "\"\n\nVale ligar para entender e resolver. Ficha: https://funil-alinhaface.pages.dev/painel.html");
    }
    n++;
  }
  return n;
}

// ---------- lembrete de 24 h: lê o "SIM" do paciente e marca a consulta como confirmada na Rotina ----------
async function confirmacoes24h() {
  const desde = new Date(Date.now() - 30 * 3600000).toISOString();
  const r = await dbs(`funil_pacientes?select=id,dados&dados->>lembrete24Em=gte.${desde}&limit=40`);
  const fichas: any[] = r.ok ? await r.json() : [];
  let n = 0;
  for (const f of fichas) {
    const d = f.dados || {};
    if ((d.regua || {}).conf === d.dataConsulta) continue;          // já confirmada
    if (!String(d.lembrete24 || "").startsWith(String(d.dataConsulta || "x"))) continue;   // consulta mudou
    const t8 = String(d.telefone || "").replace(/\D/g, "").slice(-8);
    if (t8.length < 8) continue;
    const cw = await dbs("funil_whats?select=chat_id&tel8=eq." + t8 + "&limit=1");
    const chatId = cw.ok ? ((await cw.json())[0]?.chat_id || null) : null;
    if (!chatId) continue;
    let ms: any[] = [];
    try { ms = (await gm(`/chat/${encodeURIComponent(chatId)}/messages?page=1&pageSize=20`) || []).map(mensagem).filter(Boolean); } catch { continue; }
    const resp = ms.filter((m: any) => m.de === "paciente" && String(m.em) > String(d.lembrete24Em) && (m.texto || m.transcricao))
      .map((m: any) => String(m.texto || m.transcricao).trim().toLowerCase());
    if (!resp.some((t: string) => /^(sim|s|ss|confirm\w*|ok|okay|pode confirmar|estarei|vou sim|com certeza|claro)\b/.test(t) || /\bconfirm/.test(t))) continue;
    const hj = hojeBR();
    await dbs("funil_pacientes?id=eq." + encodeURIComponent(f.id), { method: "PATCH", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ dados: { ...d, regua: { ...(d.regua || {}), conf: d.dataConsulta },
        historico: [...(Array.isArray(d.historico) ? d.historico : []), { data: hj, texto: "Paciente confirmou a consulta pelo WhatsApp (lembrete de 24 h)" }] } }) });
    n++;
  }
  return n;
}

// ---------- relatório semanal (segunda 8h) para o WhatsApp do diretor ----------
async function relatorioSemanal(teste = false) {
  const desde = new Date(Date.now() - 7 * 86400000).toISOString();
  const hojeS = hojeBR();
  const conta = async (q: string) => { const r = await dbs(q, { headers: { Prefer: "count=exact", Range: "0-0" } }); return Number((r.headers.get("content-range") || "/0").split("/")[1]) || 0; };
  const linhas: string[] = [];
  // canal e créditos
  let canalTxt = "não consegui verificar";
  try { const st: any = await situacaoDoCanal(CANAL_BIA); canalTxt = st.conectado === true ? "✅ conectado" : st.conectado === false ? "❌ DESCONECTADO" : "não consegui verificar"; } catch { /* ok */ }
  linhas.push("*WhatsApp da Bia:* " + canalTxt);
  try {
    const w: any = await gm(`/workspace/${WORKSPACE}`);
    const cr = w?.credits ?? w?.credit ?? w?.balance ?? w?.creditos;
    if (cr != null) linhas.push("*Créditos no GPT Maker:* " + cr + (Number(cr) < 500 ? " ⚠️ (recarregue)" : ""));
  } catch { /* sem créditos no retorno */ }
  // movimento da semana
  const novos = await conta(`funil_pacientes?select=id&dados->>criadoEm=gte.${desde}`);
  const regs = await conta(`funil_pacientes?select=id&dados->>consultaRegistradaEm=gte.${desde}`);
  const exames = await conta(`funil_pacientes?select=id&dados->>consultaRegistradaEm=gte.${desde}&dados->>consultaPediuExames=eq.true`);
  linhas.push("", "*Semana:* " + novos + " pacientes novos · " + regs + " consultas registradas · " + exames + " com pedido de exames");
  // pendências
  const semReg = await dbs(`funil_pacientes?select=id,dados&dados->>etapa=eq.agendou&dados->>dataConsulta=lt.${hojeS}&dados->>dataConsulta=gte.${desde.slice(0, 10)}`)
    .then((r) => r.ok ? r.json() : []).then((a: any[]) => a.filter((f) => !f.dados?.consultaRegistradaEm && !f.dados?.demo).length);
  const errosAviso = await conta(`funil_avisos_medico?select=id&situacao=eq.erro&criado_em=gte.${desde}`);
  const enviados = await conta(`funil_avisos_medico?select=id&situacao=eq.enviado&criado_em=gte.${desde}`);
  const semResp = await conta(`funil_alertas?select=id&tipo=eq.bia_sem_resposta&criado_em=gte.${desde}`);
  const quedas = await conta(`funil_alertas?select=id&tipo=eq.canal&criado_em=gte.${desde}`);
  const frases = await conta(`funil_alertas?select=id&tipo=eq.bia_frase&criado_em=gte.${desde}`);
  linhas.push("", "*Atenção:*",
    (semReg ? "⚠️ " : "✅ ") + semReg + " consulta(s) passada(s) sem registro do cirurgião",
    (errosAviso ? "⚠️ " : "✅ ") + errosAviso + " aviso(s) de WhatsApp com erro (de " + (enviados + errosAviso) + ")",
    (semResp ? "⚠️ " : "✅ ") + semResp + " vez(es) a Bia deixou paciente sem resposta (retomada automática)",
    (quedas ? "⚠️ " : "✅ ") + quedas + " queda(s) do WhatsApp",
    (frases ? "⚠️ " : "✅ ") + frases + " frase(s) suspeita(s) da Bia (ex.: \"falha no sistema\")");
  const texto = "📊 *Relatório semanal — Alinha Face*\n\n" + linhas.join("\n") + "\n\nPainel: https://funil-alinhaface.pages.dev/painel.html";
  const cf = await dbs("funil_config?select=v&k=eq.diretor_whatsapp");
  const tel = cf.ok ? ((await cf.json())[0]?.v || "") : "";
  if (!tel) return { ok: false, motivo: "sem diretor_whatsapp" };
  if (teste) return { ok: true, teste: true, texto };
  await dbs("funil_avisos_medico", { method: "POST", headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ email: "diretor", telefone: tel, tipo: "alerta", texto }) });
  return { ok: true, texto };
}

// ---------- dados para o pedido de exames: lê a resposta do paciente e manda ao cirurgião ----------
async function dadosExame() {
  const desde = new Date(Date.now() - 5 * 86400000).toISOString();
  const r = await dbs(`funil_pacientes?select=id,dados,cirurgiao_email&dados->>pedidoDadosEm=gte.${desde}&dados->>dadosExameEm=is.null&limit=30`);
  const fichas: any[] = r.ok ? await r.json() : [];
  let enviados = 0;
  for (const f of fichas) {
    const d = f.dados || {};
    const t8 = String(d.telefone || "").replace(/\D/g, "").slice(-8);
    if (t8.length < 8) continue;
    const cw = await dbs("funil_whats?select=chat_id&tel8=eq." + t8 + "&limit=1");
    const chatId = cw.ok ? ((await cw.json())[0]?.chat_id || null) : null;
    if (!chatId) continue;
    let ms: any[] = [];
    try { ms = (await gm(`/chat/${encodeURIComponent(chatId)}/messages?page=1&pageSize=40`) || []).map(mensagem).filter(Boolean)
      .sort((a: any, b: any) => String(a.em).localeCompare(String(b.em))); } catch { continue; }
    const doPac = ms.filter((m: any) => m.de === "paciente" && String(m.em) > String(d.pedidoDadosEm) && (m.texto || m.transcricao));
    if (!doPac.length) continue;
    const ultima = Date.parse(doPac[doPac.length - 1].em);
    if (Date.now() - ultima < 2 * 60000) continue;   // espera o paciente terminar de mandar
    const texto = doPac.map((m: any) => String(m.texto || m.transcricao || "").trim()).join("\n").slice(0, 2500);
    const pareceDados = /\d{3}\.?\d{3}\.?\d{3}-?\d{2}/.test(texto) || /cpf|nascimento|\bcep\b|m[aã]e|endere[cç]o|@/i.test(texto);
    if (!pareceDados) continue;
    const em = new Date().toISOString();
    await dbs("funil_pacientes?id=eq." + encodeURIComponent(f.id), { method: "PATCH", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ dados: { ...d, dadosExame: texto, dadosExameEm: em,
        historico: [...(Array.isArray(d.historico) ? d.historico : []), { data: em.slice(0, 10), texto: "Paciente enviou os dados para o pedido de exames (repassados ao cirurgião)" }] } }) });
    {
      // vai para o cirurgião da ficha; sem cirurgião (ou sem WhatsApp dele), vai para o diretor
      let tel = "", email = f.cirurgiao_email || "";
      if (email) {
        const pr = await dbs("perfis?select=whatsapp&email=eq." + encodeURIComponent(email));
        tel = pr.ok ? ((await pr.json())[0]?.whatsapp || "") : "";
      }
      if (!tel) {
        const cf = await dbs("funil_config?select=v&k=eq.diretor_whatsapp");
        tel = cf.ok ? ((await cf.json())[0]?.v || "") : "";
        email = "diretor";
      }
      if (tel) {
        await dbs("funil_avisos_medico", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({
          email, telefone: tel, paciente_id: f.id, tipo: "dados_exame_recebidos",
          texto: "📋 *Dados para o pedido de exames — Alinha Face*\n*Paciente:* " + (d.nome || "Paciente") + "\n\n" + texto
            + "\n\nFicha: https://funil-alinhaface.pages.dev/medico.html?abrir=" + f.id }) });
        enviados++;
      }
    }
  }
  return enviados;
}

// ---------- quiz pelo WhatsApp: a Bia faz as perguntas do quiz do site; o funil grava as respostas na ficha ----------
const QUIZ_WA: { k: string; t: string; re: RegExp; ops: string[]; multi?: boolean }[] = [
  { k: "problema", t: "Principal incômodo", re: /principal inc[oô]modo|o que te trouxe|gostaria de avaliar|o que (mais )?(te )?incomoda|qual (é )?(o )?(seu )?(problema|inc[oô]modo|queixa)/i, ops: ["Dor na mandíbula, têmporas ou cabeça", "Dificuldade para abrir a boca / travamento",
    "Queixo muito para frente ou para trás", "Ronco, apneia ou cansaço ao acordar", "Mordida errada ou dificuldade para mastigar", "Incômodo com o perfil do rosto"] },
  { k: "tempo", t: "Há quanto tempo convive com o problema", re: /h[aá] quanto tempo/i, ops: ["Menos de 6 meses", "Entre 6 meses e 2 anos", "Mais de 2 anos", "A vida toda"] },
  { k: "tentou", t: "Tratamentos já tentados", re: /tentou algum tratamento|j[aá] (fez|tentou)|tratamento antes/i, multi: true,
    ops: ["Placa de mordida", "Remédio para dor", "Fisioterapia/RPG", "Aparelho ortodôntico", "Nenhum ainda"] },
  { k: "urgencia", t: "Quando gostaria de resolver", re: /quando .{0,25}resolver/i, ops: ["O quanto antes", "Nos próximos 3 meses", "Sem pressa, pesquisando"] },
  { k: "plano", t: "Plano de saúde", re: /(tem|possui).{0,15}(plano de sa[uú]de|conv[eê]nio)|qual .{0,20}(plano|conv[eê]nio)/i, ops: ["Sim", "Tem, mas não sabe se cobre", "Não, seria particular", "Vai verificar"] },
];
function respostaQuiz(q: typeof QUIZ_WA[number], txt: string): string {
  const t = String(txt || "").trim();
  const nums = [...t.matchAll(/\b([1-9])\b|([1-9])️?⃣/g)].map((m) => Number(m[1] || m[2])).filter((n) => n >= 1 && n <= q.ops.length);
  const soNumeros = /^[\s\d,e/.;-]*$/i.test(t.replace(/️?⃣/g, ""));
  if (nums.length && (soNumeros || t.length <= 12)) return (q.multi ? [...new Set(nums)] : nums.slice(0, 1)).map((n) => q.ops[n - 1]).join(", ");
  return t.replace(/\s+/g, " ").slice(0, 160);
}
async function quizWhats(arr: any[], fora: Set<string>) {
  const agora = Date.now();
  const alvo = arr.filter((c: any) => c.ultima_em && agora - Date.parse(c.ultima_em) < 20 * 60000 && c.tel8 && !fora.has(c.tel8)).slice(0, 12);
  let gravadas = 0;
  for (const c of alvo) {
    let ms: any[] = [];
    try { ms = (await gm(`/chat/${encodeURIComponent(c.chat_id)}/messages?page=1&pageSize=60`) || []).map(mensagem).filter(Boolean)
      .filter((m: any) => m.texto).sort((a: any, b: any) => String(a.em).localeCompare(String(b.em))); } catch { continue; }
    if (ms.some((m: any) => m.de === "paciente" && /avalia[cç][aã]o (no|do) site|site da alinha face/i.test(m.texto))) continue;   // veio do quiz do site
    const resp: Record<string, string> = {};
    for (const q of QUIZ_WA) {
      for (let i = ms.length - 1; i >= 0; i--) {
        if (ms[i].de === "bia" && q.re.test(ms[i].texto)) {
          const r = ms.slice(i + 1).find((m: any) => m.de === "paciente");
          if (r) resp[q.k] = respostaQuiz(q, r.texto);
          break;
        }
      }
    }
    if (Object.keys(resp).length < 2) continue;
    const fichas: any[] = await dbs(`funil_pacientes?select=id,dados&dados->>telefone=like.*${c.tel8}&order=atualizado_em.desc&limit=1`).then((r) => r.ok ? r.json() : []);
    const f = fichas[0];
    if (!f) continue;
    const d = f.dados || {};
    const texto = QUIZ_WA.filter((q) => resp[q.k]).map((q) => "• " + q.t + ": " + resp[q.k]).join("\n");
    if (d.quizWhats === texto) continue;
    const novo: any = { quizWhats: texto, quizWhatsEm: new Date().toISOString() };
    const caso = String(d.resumoCaso || "").replace(/\n?Avaliação pelo WhatsApp:\n[\s\S]*$/, "").trim();
    novo.resumoCaso = (caso ? caso + "\n" : "") + "Avaliação pelo WhatsApp:\n" + texto;
    if ((!d.tratamento || d.tratamento === "A definir") && resp.problema) {
      novo.tratamento = /dor na mand|travamento/i.test(resp.problema) ? "DTM / ATM" : /queixo|mordida|perfil/i.test(resp.problema) ? "Ortognática" : d.tratamento || "A definir";
    }
    if (resp.plano && (!d.convenio || d.convenio === "Não sabe")) {
      novo.convenio = /^sim|tem, mas/i.test(resp.plano) ? "Sim" : /^n[aã]o/i.test(resp.plano) ? "Não" : d.convenio || "Não sabe";
    }
    const w = await dbs("funil_pacientes?id=eq." + encodeURIComponent(f.id), { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ dados: { ...d, ...novo } }) });
    if (w.ok) gravadas++;
  }
  return gravadas;
}

// ---------- gasto com anúncios do Meta (Facebook/Instagram) -> funil_gastos ----------
// Segredos: META_TOKEN (chave do usuário do sistema, só leitura de anúncios) e META_CONTAS (ex.: "act_123,act_456").
async function gastosMeta(dias: number) {
  const token = Deno.env.get("META_TOKEN") || "";
  const contas = (Deno.env.get("META_CONTAS") || "act_1845412043498364").split(",").map((x) => x.trim()).filter(Boolean);
  if (!token) return { ok: false, motivo: "falta o segredo META_TOKEN" };
  const ate = hojeBR();
  const de = new Date(Date.parse(ate + "T12:00:00Z") - (Math.max(1, Math.min(dias, 400)) - 1) * 864e5).toISOString().slice(0, 10);
  const acao = (lista: any[], tipos: string[]) => (Array.isArray(lista) ? lista : []).filter((a: any) => tipos.includes(a.action_type)).reduce((s: number, a: any) => s + (Number(a.value) || 0), 0);
  let linhas = 0;
  const erros: string[] = [];
  for (const conta of contas) {
    let url: string | null = "https://graph.facebook.com/v23.0/" + encodeURIComponent(conta) + "/insights?" + new URLSearchParams({
      level: "campaign", time_increment: "1", limit: "500",
      fields: "campaign_id,campaign_name,spend,impressions,inline_link_clicks,actions",
      time_range: JSON.stringify({ since: de, until: ate }),
    }).toString();
    while (url) {
      const r = await fetch(url, { headers: { Authorization: "Bearer " + token } });
      const j: any = await r.json().catch(() => ({}));
      if (!r.ok) { erros.push(conta + ": " + String(j?.error?.message || r.status).slice(0, 200)); break; }
      const rows = (j.data || []).map((x: any) => ({
        data: x.date_start, conta, campanha_id: String(x.campaign_id || "sem-campanha"), campanha: x.campaign_name || null,
        valor: Number(x.spend) || 0, impressoes: Number(x.impressions) || 0, cliques: Number(x.inline_link_clicks) || 0,
        conversas: acao(x.actions, ["onsite_conversion.messaging_conversation_started_7d"]),
        leads: acao(x.actions, ["lead", "onsite_conversion.lead_grouped"]),
        atualizado_em: new Date().toISOString(),
      }));
      if (rows.length) {
        const w = await dbs("funil_gastos?on_conflict=data,campanha_id", { method: "POST",
          headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(rows) });
        if (!w.ok) { erros.push("banco: " + (await w.text()).slice(0, 200)); break; }
        linhas += rows.length;
      }
      url = j?.paging?.next || null;
    }
  }
  return { ok: !erros.length, de, ate, linhas, erros };
}

// ---------- relatório comercial (casos com potencial de cirurgia) ----------
const GRUPOS_COM: { k: string; t: string; etapas: string[]; desde: (d: any) => string; alerta: number; dica: string }[] = [
  { k: "exames", t: "Exames pedidos — paciente ainda não trouxe", etapas: ["exames_sol"], alerta: 15,
    desde: (d) => d.dataExames || String(d.consultaRegistradaEm || "").slice(0, 10) || d.dataConsulta, dica: "Cobrar o paciente: já fez os exames?" },
  { k: "prontos", t: "Exames prontos — falta o retorno com o cirurgião", etapas: ["exames_ok", "retorno"], alerta: 7,
    desde: (d) => d.dataExamesOk || String(d.atualizadoEm || "").slice(0, 10), dica: "Marcar o retorno com o cirurgião" },
  { k: "atendidos", t: "Atendidos sem próximo passo", etapas: ["compareceu"], alerta: 5,
    desde: (d) => d.dataConsulta || String(d.atualizadoEm || "").slice(0, 10), dica: "Ver com o cirurgião qual o próximo passo" },
  { k: "proposta", t: "Proposta enviada — aguardando decisão", etapas: ["proposta"], alerta: 7,
    desde: (d) => d.dataProposta || String(d.atualizadoEm || "").slice(0, 10), dica: "Retomar com o paciente sobre a proposta" },
  { k: "convenio", t: "Convênio / autorização em andamento", etapas: ["docs_conv", "autorizacao", "autorizado"], alerta: 10,
    desde: (d) => String(d.atualizadoEm || "").slice(0, 10), dica: "Ver o andamento com o convênio e marcar a cirurgia" },
  { k: "marcadas", t: "Cirurgias marcadas", etapas: ["cir_marcada"], alerta: 99999,
    desde: (d) => String(d.atualizadoEm || "").slice(0, 10), dica: "" },
];
async function chaveComercial(): Promise<string> {
  const r = await dbs("funil_config?select=v&k=eq.comercial_chave");
  return r.ok ? ((await r.json())[0]?.v || "") : "";
}
async function relatorioComercial() {
  const etapas = GRUPOS_COM.flatMap((g) => g.etapas);
  const [rf, rp] = await Promise.all([
    dbs(`funil_pacientes?select=id,dados,cirurgiao_email&dados->>etapa=in.(${etapas.join(",")})&limit=2000`),
    dbs("perfis?select=email,nome,whatsapp,papel"),
  ]);
  const fichas: any[] = rf.ok ? await rf.json() : [];
  const perfis: any[] = rp.ok ? await rp.json() : [];
  const pf = new Map(perfis.map((x: any) => [x.email, x]));
  const ana = perfis.find((x: any) => x.email === "acytgiroldo@gmail.com")?.whatsapp || "";
  const hoje = hojeBR(), dias = (a: string) => a && /^\d{4}-\d{2}-\d{2}/.test(a) ? Math.max(0, Math.round((Date.parse(hoje) - Date.parse(a.slice(0, 10))) / 864e5)) : null;
  const grupos = GRUPOS_COM.map((g) => {
    const casos = fichas.filter((f) => !f.dados?.demo && g.etapas.includes(f.dados?.etapa)).map((f) => {
      const d = f.dados || {}, cir: any = pf.get(f.cirurgiao_email) || {};
      const hist = Array.isArray(d.historico) ? d.historico : [];
      const ult = hist[hist.length - 1] || {};
      const conv = d.convenio === "Sim" ? (d.nomeConvenio || "convênio") : d.convenio === "Não" ? "particular" : "";
      const n = g.k === "marcadas" ? (d.dataCirurgia ? -dias(d.dataCirurgia)! : null) : dias(g.desde(d));
      return { id: f.id, nome: d.nome || "Sem nome", cirurgiao: cir.nome || "Sem cirurgião", cirurgiaoWhats: cir.whatsapp || "",
        convenio: conv, cidade: d.cidade || "", etapa: d.etapa, dias: n, alerta: n !== null && n >= g.alerta,
        ultima: ult.texto ? `${String(ult.data || "").split("-").reverse().join("/")} · ${String(ult.texto).slice(0, 140)}` : "",
        proxima: d.proximaAcao || "", valor: Number(d.valorProposta) || Number(d.opme) || 0,
        dataCirurgia: d.dataCirurgia || "", hospital: d.hospital || "", tratamento: d.tratamento || "" };
    }).sort((a, b) => g.k === "marcadas" ? String(a.dataCirurgia).localeCompare(String(b.dataCirurgia)) : (b.dias ?? -1) - (a.dias ?? -1));
    return { k: g.k, titulo: g.t, dica: g.dica, alertaDias: g.alerta, casos };
  });
  return { ok: true, gerado: new Date().toISOString(), anaWhats: ana, grupos };
}
async function resumoComercial() {
  const rc = await dbs("funil_config?select=k,v&k=in.(comercial_whatsapp,comercial_chave)");
  const cfg = Object.fromEntries((rc.ok ? await rc.json() : []).map((x: any) => [x.k, x.v]));
  if (!cfg.comercial_whatsapp) return { ok: false, motivo: "sem número" };
  const r = await relatorioComercial();
  const brl = (v: number) => "R$ " + Math.round(v).toLocaleString("pt-BR");
  const linhas: string[] = ["📊 *Relatório comercial — Alinha Face*", ""];
  for (const g of r.grupos) {
    if (!g.casos.length) continue;
    const atras = g.casos.filter((c: any) => c.alerta).length;
    linhas.push(`*${g.titulo}:* ${g.casos.length}` + (atras ? ` (⚠ ${atras} parado${atras > 1 ? "s" : ""})` : ""));
    for (const c of g.casos.slice(0, 3)) {
      linhas.push(`• ${c.nome} — ${c.cirurgiao}` + (g.k === "marcadas" ? (c.dataCirurgia ? ` · ${c.dataCirurgia.split("-").reverse().join("/")}` : "") : (c.dias !== null ? ` · ${c.dias} dia${c.dias === 1 ? "" : "s"}` : "")));
    }
    if (g.casos.length > 3) linhas.push(`  … e mais ${g.casos.length - 3}`);
    linhas.push("");
  }
  const pot = r.grupos.filter((g: any) => g.k !== "marcadas").flatMap((g: any) => g.casos).reduce((a: number, c: any) => a + (c.valor || 0), 0);
  if (pot) linhas.push(`Potencial em proposta/OPME: *${brl(pot)}*`, "");
  linhas.push("Lista completa, com botões para cobrar a Ana e sinalizar o cirurgião:");
  linhas.push("https://funil-alinhaface.pages.dev/comercial.html?k=" + cfg.comercial_chave);
  await dbs("funil_avisos_medico", { method: "POST", headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ email: "comercial@alinhaface", telefone: cfg.comercial_whatsapp, tipo: "alerta", texto: linhas.join("\n") }) });
  return { ok: true, casos: r.grupos.reduce((a: number, g: any) => a + g.casos.length, 0) };
}

// ---------- análise da IA para o diretor: lê os casos com potencial e diz onde agir ----------
const ETAPA_TXT: Record<string, string> = {
  compareceu: "consultou, sem próximo passo", exames_sol: "exames pedidos", exames_ok: "exames prontos",
  retorno: "retorno com o cirurgião", proposta: "proposta enviada", docs_conv: "documentos para o convênio",
  autorizacao: "aguardando autorização do convênio", autorizado: "autorizado pelo convênio",
};
async function analiseIA(quem: string) {
  const etapas = Object.keys(ETAPA_TXT);
  const [rf, rp] = await Promise.all([
    dbs(`funil_pacientes?select=id,dados,cirurgiao_email&dados->>etapa=in.(${etapas.join(",")})&limit=2000`),
    dbs("perfis?select=email,nome"),
  ]);
  const fichas: any[] = (rf.ok ? await rf.json() : []).filter((f: any) => !f.dados?.demo);
  const nomeCir = new Map(((rp.ok ? await rp.json() : []) as any[]).map((x: any) => [x.email, x.nome]));
  if (!fichas.length) return { ok: false, erro: "não há casos em andamento para analisar" };
  const hoje = hojeBR();
  const dias = (a: string) => a && /^\d{4}-\d{2}-\d{2}/.test(a) ? Math.max(0, Math.round((Date.parse(hoje) - Date.parse(a.slice(0, 10))) / 864e5)) : null;
  const curto = (s: unknown, n: number) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);
  const casos = fichas.map((f, i) => {
    const d = f.dados || {};
    const hist = (Array.isArray(d.historico) ? d.historico : []).slice(-4);
    const conv = d.convenio === "Sim" ? (d.nomeConvenio || "convênio") : d.convenio === "Não" ? "particular" : "não informado";
    return { cod: "C" + (i + 1), id: f.id, nome: d.nome || "Sem nome", cirurgiao: nomeCir.get(f.cirurgiao_email) || "sem cirurgião", etapa: d.etapa,
      texto: [
        `C${i + 1} | ${curto(d.nome, 40) || "sem nome"} | ${nomeCir.get(f.cirurgiao_email) || "sem cirurgião"} | etapa: ${ETAPA_TXT[d.etapa] || d.etapa}`
          + ` | parado há ${dias(String(d.atualizadoEm || "")) ?? "?"} dias | convênio: ${conv} | tratamento: ${curto(d.tratamento, 40) || "?"}`
          + (Number(d.valorProposta) ? ` | proposta R$ ${Math.round(Number(d.valorProposta))}` : "") + (d.cidade ? ` | ${curto(d.cidade, 30)}` : ""),
        d.resumoCaso ? "  caso: " + curto(d.resumoCaso, 260) : "",
        d.resumoConsulta ? "  consulta: " + curto(d.resumoConsulta, 380) : "",
        d.proximaAcao ? `  próxima ação: ${curto(d.proximaAcao, 120)}${d.dataProximaAcao ? " (" + d.dataProximaAcao + ")" : ""}` : "",
        hist.length ? "  histórico: " + hist.map((h: any) => `${h.data || ""} ${curto(h.texto, 110)}`).join(" / ") : "",
      ].filter(Boolean).join("\n"),
    };
  });
  const contexto = "TAREFA DIFERENTE (não é resumo de consulta): ANÁLISE COMERCIAL PARA O DIRETOR\n\n"
    + "Você é um analista comercial da Alinha Face, empresa que conecta pacientes com problemas de mordida/face (cirurgia ortognática, ATM etc.) "
    + "a cirurgiões parceiros e cuida do caminho até a cirurgia (consulta, exames, retorno, proposta, convênio). A Ana Clara é a atendente; o diretor é o Claudemir.\n"
    + `Hoje é ${hoje}. Use só o que está escrito; não invente fatos. Não cite diagnósticos de saúde mental nem outros dados sensíveis no texto.\n\n`;
  // lê o JSON da resposta (mesmo se vier cortado ou com texto em volta)
  const lerJson = (txt: string) => {
    const bruto = txt.replace(/```(json)?/g, "");
    let visao = "", itens: any[] = [];
    try {
      const j = JSON.parse(bruto.slice(bruto.indexOf("{"), bruto.lastIndexOf("}") + 1));
      visao = String(j.visao || ""); itens = Array.isArray(j.casos) ? j.casos : [];
    } catch {
      visao = (bruto.match(/"visao"\s*:\s*"((?:[^"\\]|\\.)*)"/) || [])[1] || "";
      for (const m of bruto.matchAll(/\{[^{}]*"cod"[^{}]*\}/g)) { try { itens.push(JSON.parse(m[0])); } catch { /* pula */ } }
    }
    return { visao, itens };
  };
  // 1) avalia TODOS os casos, em lotes de 10 (em paralelo)
  const lotes: typeof casos[] = [];
  for (let i = 0; i < casos.length && i < 120; i += 10) lotes.push(casos.slice(i, i + 10));
  const respostas = await Promise.all(lotes.map((l, n) => perguntarIA("IA" + n + "x" + Date.now(), contexto
    + "Avalie CADA um dos casos abaixo (todos, sem pular nenhum). Responda SOMENTE com um JSON válido, sem texto antes ou depois:\n"
    + '{"casos":[{"cod":"C1","chance":"alta|média|baixa","nota":0,"motivo":"até 120 caracteres","acao":"até 90 caracteres","quem":"Ana|Cirurgião|Diretor|Paciente"}]}\n'
    + "chance = chance de virar cirurgia. nota = 0 a 100, quanto este caso merece a atenção do diretor AGORA (alta chance de operar ou risco de esfriar/perder = nota alta). "
    + "motivo = por que pode operar ou por que está em risco. acao = a próxima ação concreta.\n\nCasos:\n" + l.map((c) => c.texto).join("\n"))));
  const itens = respostas.flatMap((t) => t ? lerJson(t).itens : []);
  if (!itens.length) return { ok: false, erro: "a IA não respondeu a tempo; tente de novo em um minuto" };
  const porCod = new Map(casos.map((c) => [c.cod, c]));
  const saida = itens.map((x: any) => {
    const c = porCod.get(String(x.cod || "").trim().toUpperCase());
    if (!c) return null;
    return { id: c.id, nome: c.nome, cirurgiao: c.cirurgiao, etapa: c.etapa, chance: curto(x.chance, 10), nota: Math.max(0, Math.min(100, Number(x.nota) || 0)),
      motivo: curto(x.motivo, 220), acao: curto(x.acao, 160), quem: curto(x.quem, 20) };
  }).filter(Boolean).filter((x: any, i: number, a: any[]) => a.findIndex((y: any) => y.id === x.id) === i)
    .sort((a: any, b: any) => b.nota - a.nota);
  // 2) visão geral da carteira a partir das avaliações
  let visao = "";
  const tv = await perguntarIA("IAV" + Date.now(), contexto
    + "Abaixo, a avaliação de cada caso em andamento (etapa · cirurgião · chance · nota de atenção · motivo). Escreva a visão geral para o diretor. "
    + 'Responda SOMENTE com um JSON válido: {"visao":"4 a 6 frases curtas: como está a carteira, onde está o gargalo (etapa ou cirurgião), quais casos atacar primeiro e o que fazer esta semana"}\n\n'
    + saida.map((x: any) => `${x.nome.split(" ")[0]} · ${ETAPA_TXT[x.etapa] || x.etapa} · ${x.cirurgiao} · ${x.chance} · ${x.nota} · ${x.motivo}`).join("\n"));
  if (tv) visao = lerJson(tv).visao || "";
  const res = { ok: true, em: new Date().toISOString(), por: quem, total: casos.length, visao: visao.replace(/\\n/g, "\n"), casos: saida };
  await dbs("funil_config?on_conflict=k", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ k: "analise_ia", v: JSON.stringify(res) }) });
  return res;
}
// manda um pedido ao agente "Resumo de Consultas" numa conversa auxiliar, espera a resposta e apaga a conversa
async function perguntarIA(_ctx: string, prompt: string): Promise<string> {
  try { return await claude(SYS_TAREFAS, prompt, 4000); } catch { return ""; }
}

// ---------- auditoria da Bia (02/12/2026): lê conversas reais e aponta os erros dela (Claude) ----------
const CATEGORIAS_BIA = ["Repetiu pergunta ou ignorou o paciente", "Horários soltos ou pediu e-mail", "Informação errada",
  "Apresentação ou quiz na hora errada", "Transferiu sem necessidade", "Não transferiu quando devia", "Falou de sistema ou instrução interna",
  "Prometeu o que não pode", "Perdeu o agendamento", "Mensagem longa ou robótica", "Não soube responder (falta conhecimento)", "Mensagem automática indevida", "Outro"];
const SYS_AUDITORIA = "Você audita o atendimento da Bia, assistente de WhatsApp da Alinha Face (cirurgia bucomaxilofacial). "
  + "Recebe o COMPORTAMENTO (regras) da Bia e várias conversas reais (P = paciente, B = Bia, E = equipe humana/avisos). "
  + "Aponte só erros reais da Bia, com impacto no paciente ou no agendamento: repetir pergunta já respondida, ignorar o que o paciente disse, "
  + "apresentação ou quiz para quem já é paciente, informação errada (endereço, médico, horário, preço, convênio), não agendar quando podia, "
  + "transferir sem necessidade, não transferir quando devia, falar de sistema/erro/instrução, mensagem longa ou robótica, prometer o que não pode, "
  + "responder o cirurgião ou a equipe, perguntar cidade no lead de implante, oferecer lista de horários em vez de faixa, "
  + "não saber responder uma pergunta do paciente (anote a pergunta e qual resposta a Bia deveria ter dado). "
  + "Também aponte, na categoria \"Mensagem automática indevida\", mensagem automática do sistema (Lembrete/Aviso automático, Bia (pesquisa), Bia (retomada), régua do exame, pedido de opinião) "
  + "que saiu para quem já tinha dito que não quer seguir, que repetiu a mesma mensagem, ou que não combinava com o que o paciente já tinha falado (no como_deveria, diga qual regra o sistema deveria seguir). "
  + "Responda SÓ um JSON: {\"achados\":[{\"conversa\":\"C3\",\"categoria\":\"...\",\"o_que_aconteceu\":\"1 frase\",\"trecho\":\"citação curta, sem nomes nem telefones\",\"como_deveria\":\"resposta ideal da Bia, pronta\"}],\"boas\":[\"C5\"]}. "
  + "Sem nomes de pacientes nem telefones. No máximo 3 achados por conversa.";
async function comportamentoBia() {
  try { return await (await fetch("https://raw.githubusercontent.com/claudemirjunior1986-cyber/FunilAlinhaFace/main/docs/bia_ia365_prompt.txt")).text(); } catch { return ""; }
}
async function gmGPT(path: string, init: RequestInit = {}) {
  const t = Deno.env.get("GPTMAKER_TOKEN");
  if (!t) throw new Error("sem GPTMAKER_TOKEN");
  const r = await fetch("https://api.gptmaker.ai/v2" + path, { ...init, headers: { Authorization: "Bearer " + t, "Content-Type": "application/json", ...(init.headers || {}) } });
  if (!r.ok) throw new Error("GPT Maker " + r.status + ": " + (await r.text()).slice(0, 150));
  const tx = await r.text(); try { return JSON.parse(tx); } catch { return tx; }
}
async function gmVelho(path: string) {
  const t = Deno.env.get("GPTMAKER_TOKEN");
  if (!t) throw new Error("sem GPTMAKER_TOKEN");
  const r = await fetch("https://api.gptmaker.ai/v2" + path, { headers: { Authorization: "Bearer " + t } });
  if (!r.ok) throw new Error("GPT Maker " + r.status + ": " + (await r.text()).slice(0, 150));
  return await r.json();
}
function linhasConversa(ms: any[], corte = 0) {
  // corte: mensagens antes dele entram como contexto (marcadas com "· ") e não são julgadas
  return ms.filter((m: any) => m.texto || m.transcricao).sort((a: any, b: any) => String(a.em).localeCompare(String(b.em)))
    .map((m: any) => (corte && Date.parse(String(m.em)) < corte ? "· " : "") + (m.de === "paciente" ? "P: " : m.de === "equipe" ? "E: " : m.de === "sistema" ? "S: " : "B: ")
      + String(m.texto || m.transcricao || "").replace(/\d{8,}/g, "#").replace(/\s+/g, " ").slice(0, 500)).join("\n");
}
async function auditoriaBia(p: any) {
  const fonte = p.fonte === "ia365" ? "ia365" : "gptmaker";
  const pagina = Math.max(Number(p.pagina) || 1, 1), tam = Math.min(Math.max(Number(p.tamanho) || 10, 1), 25);
  const desde = Date.parse(String(p.desde || "2026-10-01T00:00:00-03:00"));
  const chats: any[] = fonte === "ia365"
    ? await gm(`/workspace/x/chats?page=${pagina}&pageSize=${tam}`)
    : await gmVelho(`/workspace/${WORKSPACE}/chats?page=${pagina}&pageSize=${tam}`);
  const lista = (Array.isArray(chats) ? chats : []).filter((c: any) => !c.isGroup && c.agentId !== AGENTE_RESUMO);
  const textos: string[] = [], ids: string[] = [];
  let antigos = 0;
  for (const c of lista) {
    if ((Number(c.time) || 0) < desde) { antigos++; continue; }
    try {
      const brutas = fonte === "ia365" ? await gm(`/chat/${encodeURIComponent(c.id)}/messages?page=1&pageSize=60`)
        : await gmVelho(`/chat/${encodeURIComponent(c.id)}/messages?page=1&pageSize=60`);
      const ms = (Array.isArray(brutas) ? brutas : []).map(mensagem).filter(Boolean);
      if (ms.filter((m: any) => m.de === "paciente").length < 2) continue;      // só conversas de verdade
      if (p.soNovas && !ms.some((m: any) => m.de === "bia" && Date.parse(String(m.em)) >= desde)) continue;   // a Bia não falou nada no período
      textos.push("### C" + (textos.length + 1) + "\n" + linhasConversa(ms, p.soNovas ? desde : 0).slice(-5000));
      ids.push(String(c.id));
    } catch { /* pula */ }
  }
  const fim = lista.length < tam || antigos === lista.length;
  if (!textos.length) return { ok: true, fonte, pagina, lidas: lista.length, analisadas: 0, achados: [], fim };
  const regras = await comportamentoBia();
  const ACH = { type: "object", properties: { conversa: { type: "string" }, categoria: { type: "string", enum: CATEGORIAS_BIA }, o_que_aconteceu: { type: "string" }, trecho: { type: "string" }, como_deveria: { type: "string" } }, required: ["conversa", "categoria", "o_que_aconteceu", "como_deveria"] };
  let j: any = {};
  try {
    j = await claudeJSON(SYS_AUDITORIA.replace(/Responda SÓ um JSON:[^]*?"boas":\["C5"\]\}\. /, "Registre os achados chamando OBRIGATORIAMENTE a ferramenta registrar (uma única chamada com todos os achados). "),
      "COMPORTAMENTO DA BIA:\n" + regras.slice(0, 20000) + "\n\nCONVERSAS:\n"
        + (p.soNovas ? "(Linhas que começam com \"· \" são de dias anteriores: servem só de contexto, não aponte erros nelas.)\n" : "") + textos.join("\n\n"),
      { type: "object", properties: { achados: { type: "array", items: ACH }, boas: { type: "array", items: { type: "string" } } }, required: ["achados"] }, 12000);
  } catch (e) { j = { erro_json: String((e as Error).message).slice(0, 200) }; }
  return { ok: true, fonte, pagina, lidas: lista.length, analisadas: textos.length, conversas: ids, achados: j.achados || [], boas: (j.boas || []).length, erro_json: j.erro_json || null, fim };
}
async function auditoriaGrupo(grupo: string, achados: any[]) {
  const regras = await comportamentoBia();
  const txt = achados.slice(0, 160).map((a: any) => `- ${String(a.o_que_aconteceu || "").slice(0, 220)} | ideal: ${String(a.como_deveria || "").slice(0, 200)}`).join("\n");
  return await claudeJSON(SYS_TAREFAS + " Chame OBRIGATORIAMENTE a ferramenta registrar.",
    `Grupo de erros da Bia: "${grupo}" (${achados.length} ocorrências em conversas de out-dez/2026). Compare com o COMPORTAMENTO ATUAL e diga se o erro já está coberto por alguma regra (e só precisa reforço) ou se falta regra. `
    + "Escreva a regra nova/ajuste em texto pronto e curto para colar no comportamento, e até 4 exemplos de treinamento (P: mensagem do paciente / R: resposta ideal da Bia), sem nomes nem telefones.\n\n"
    + "COMPORTAMENTO ATUAL:\n" + regras.slice(0, 20000) + "\n\nOCORRÊNCIAS:\n" + txt,
    { type: "object", properties: {
      padrao: { type: "string", description: "o erro em 1 frase" }, cobertura: { type: "string", enum: ["falta regra", "regra existe, precisa reforço", "já resolvido"] },
      regra: { type: "string" }, exemplos: { type: "array", items: { type: "object", properties: { p: { type: "string" }, r: { type: "string" } }, required: ["p", "r"] } } },
      required: ["padrao", "cobertura", "regra", "exemplos"] }, 4000);
}
// reescreve o comportamento da Bia juntando as lições da auditoria; grava em envios/bia/ e devolve link assinado
async function reescreverComportamento(licoes: string, auth: string) {
  const atual = await comportamentoBia();
  const novo = await claude("Você reescreve prompts de sistema de assistentes de atendimento. Responda SÓ com o texto final do prompt, sem comentários.",
    "Reescreva o COMPORTAMENTO da Bia (assistente de WhatsApp da Alinha Face, agora no Claude Sonnet 5.5) incorporando as LIÇÕES DA AUDITORIA de conversas reais. "
    + "Regras: mantenha TODO o conteúdo factual atual (endereços, médicos, dias, convênio, roteiros, apresentação e quiz copiados exatamente, intenções e seus nomes exatos, seção 9 TREINAMENTOS inteira). "
    + "Integre cada lição na seção certa, sem duplicar o que já existe (funda regras parecidas em uma só). Frases curtas e diretas, numeração de seções mantida. Não invente fatos novos.\n\n"
    + "COMPORTAMENTO ATUAL:\n" + atual + "\n\nLIÇÕES DA AUDITORIA:\n" + licoes.slice(0, 30000), 24000);
  const caminho = "bia/comportamento_" + Date.now() + ".txt";
  const up = await fetch(SB_URL + "/storage/v1/object/envios/" + caminho, { method: "POST", headers: { apikey: SB_KEY, Authorization: auth, "Content-Type": "text/plain; charset=utf-8" }, body: novo });
  if (!up.ok) throw new Error("upload " + up.status);
  const sg = await fetch(SB_URL + "/storage/v1/object/sign/envios/" + caminho, { method: "POST", headers: { apikey: SB_KEY, Authorization: auth, "Content-Type": "application/json" }, body: JSON.stringify({ expiresIn: 86400 }) });
  const sj: any = await sg.json().catch(() => ({}));
  return { tamanho: novo.length, url: sj?.signedURL ? SB_URL + "/storage/v1" + sj.signedURL : null };
}
async function auditoriaResumo(achados: any[]) {
  const txt = achados.map((a: any) => `- [${a.categoria}] ${a.o_que_aconteceu} | trecho: ${a.trecho} | ideal: ${a.como_deveria}`).join("\n").slice(0, 120000);
  const regras = await comportamentoBia();
  return await claude(SYS_TAREFAS, "Abaixo estão erros reais da Bia (assistente de WhatsApp da Alinha Face) encontrados em conversas de outubro a dezembro de 2026, e o comportamento atual dela.\n"
    + "Faça em português: 1) RANKING dos tipos de erro (quantidade aproximada e impacto); 2) para cada tipo, a REGRA nova ou o ajuste exato a colocar no comportamento (texto pronto, curto); "
    + "3) 15 a 25 EXEMPLOS de treinamento no formato P: <mensagem do paciente> / R: <resposta ideal da Bia>, cobrindo os erros mais frequentes, sem nomes nem telefones. "
    + "Responda em JSON: {\"ranking\":[{\"tipo\":\"\",\"qtd\":0,\"impacto\":\"\"}],\"regras\":[\"\"],\"exemplos\":[{\"p\":\"\",\"r\":\"\",\"categoria\":\"\"}]}.\n\n"
    + "COMPORTAMENTO ATUAL:\n" + regras.slice(0, 20000) + "\n\nERROS ENCONTRADOS:\n" + txt, 8000);
}

// ================= 02/12/2026: webhook do IA365, retomada gentil de leads parados, auditoria semanal =================
async function foraDoFunil(): Promise<Set<string>> {
  const [pf, ig] = await Promise.all([
    dbs("perfis?select=whatsapp&whatsapp=not.is.null").then((r) => r.ok ? r.json() : []),
    dbs("funil_ignorados?select=id").then((r) => r.ok ? r.json() : []),
  ]);
  return new Set<string>([...pf.map((x: any) => so8(x.whatsapp)), ...ig.map((x: any) => String(x.id).replace(/^k/, ""))]);
}
async function hmacConfere(corpo: string, assinatura: string) {
  const seg = Deno.env.get("IA365_WEBHOOK_SECRET");
  if (!seg || !assinatura) return false;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(seg), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(corpo)));
  const hex = [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
  const b64 = btoa(String.fromCharCode(...sig));
  const a = assinatura.trim().replace(/^sha256=/i, "");
  return a.toLowerCase() === hex || a === b64;
}
// webhook: atualiza a conversa na hora (o gatilho do banco cria a ficha das conversas novas)
// 26/12/2026: frases de raciocínio interno que a Bia não pode mandar ao paciente
const RACIOCINIO = /(sigo o roteiro|ofere[cç]o (as|a|o|os) [^.]{0,40}(unidade|op[cç]|hor[aá]r)|como o plano (j[aá] )?(é|e) conhecido|n[aã]o (é|e) (amil|bradesco)\b|\(\s*[^)]{0,30}, n[aã]o (amil|bradesco)\s*\)|ent[aã]o a unidade (é|e)|vou (oferecer|seguir o roteiro|chamar a inten|consultar a inten)|a inten[cç][aã]o (devolveu|retornou)|segundo a regra|pela regra)/i;
// 23/12/2026: frases do paciente em andamento que pedem ação da equipe (ordem = prioridade)
const SITUACAO = [
  { k: "dificuldade", e: "🆘", t: "Paciente com dificuldade", a: "falar com o paciente e destravar (valor, plano, onde fazer, documentos).",
    re: /(dificuldade|n[aã]o (estou |t[oô] |to )?consegu|n[aã]o consegui|n[aã]o tenho (como|dinheiro|condi)|sem condi[cç]|muito caro|t[aá] caro|est[aá] caro|complicad|plano (n[aã]o|negou|recusou)|negad[oa]|n[aã]o (foi )?autoriz|n[aã]o cobre|n[aã]o aceita)/i },
  { k: "aguardando", e: "⏳", t: "Paciente aguardando", a: "ver o que ele espera (autorização, resultado, retorno) e cobrar quem precisa.",
    re: /(aguardando|esperando|ainda n[aã]o (saiu|liberou|autorizou|chegou|retornou|responderam|me ligaram|deram retorno)|em an[aá]lise|demorando|sem resposta|sem retorno|ningu[eé]m (me )?(ligou|retornou|respondeu))/i },
  { k: "agendou", e: "📅", t: "Paciente disse que já agendou", a: "anotar a data na ficha (exame/consulta/cirurgia) e acompanhar.",
    re: /(j[aá] (agendei|marquei|est[aá] (agendad|marcad))|agendei|marquei|consegui (agendar|marcar)|t[aá] (agendad|marcad)|est[aá] (agendad|marcad)|(tenho|tem) (hora|hor[aá]rio|data) marcad|(vou fazer|fa[cç]o|vou realizar) (o exame |a tomografia |a resson[aâ]ncia )?(dia|em|no dia|na semana|semana que vem|m[eê]s que vem|janeiro|fevereiro|mar[cç]o|abril))/i },
];
const ETAPAS_ANDAMENTO = new Set(["compareceu", "exames_sol", "exames_ok", "retorno", "proposta", "docs_conv", "autorizacao", "autorizado", "cir_marcada"]);
const ETAPA_NOME: Record<string, string> = { compareceu: "já consultou", exames_sol: "exames pedidos", exames_ok: "exames entregues", retorno: "retorno feito",
  proposta: "proposta enviada", docs_conv: "documentos do convênio", autorizacao: "aguardando autorização", autorizado: "autorizado", cir_marcada: "cirurgia marcada" };
async function webhookIA365(p: any) {
  const c = p?.conversation || {};
  if (!c.id) return { ok: true, ignorado: "sem conversa" };
  const tel = digitos(c.phone || String(c.id).split("@")[0]);
  const t8 = tel.slice(-8);
  if (t8.length === 8 && (await foraDoFunil()).has(t8)) return { ok: true, ignorado: "equipe/ignorado" };
  const linha: any = { chat_id: c.id, tel8: t8 || null, telefone: tel, humano: c.status === "human" || c.status === "waiting", atualizado_em: new Date().toISOString() };
  if (c.name) linha.nome = c.name;
  const m = p.message;
  // a equipe escreveu pelo WhatsApp do celular/computador: a Bia sai da conversa na hora
  if (p.event === "message.created" && digitadaNoCelular(m) && c.status !== "human") {
    try { await ia("/conversations/" + encodeURIComponent(c.id) + "/human", { method: "POST", body: "{}" }); linha.humano = true; } catch { /* a sincronização tenta de novo */ }
  }
  if (p.event === "message.created" && m) {
    linha.ultima = String(m.text || (m.type && m.type !== "text" ? "[" + m.type + "]" : "")).replace(/\s+/g, " ").slice(0, 160);
    linha.ultima_de = m.from === "customer" ? "user" : "assistant";
    linha.ultima_em = m.at || new Date().toISOString();
  }
  const ex = await dbs("funil_whats?select=chat_id&chat_id=eq." + encodeURIComponent(c.id) + "&limit=1");
  const existe = ex.ok && (await ex.json()).length > 0;
  if (existe) {
    await dbs("funil_whats?chat_id=eq." + encodeURIComponent(c.id), { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify(linha) });
  } else {
    linha.criado_em = new Date().toISOString();
    await dbs("funil_whats", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify(linha) });
  }
  // 23/12/2026: o paciente disse que não quer seguir? desliga as mensagens automáticas na hora.
  // Se ele estava desligado e voltou a querer, religa. A IA confirma (a frase sozinha pode enganar).
  if (p.event === "message.created" && m?.from === "customer" && t8.length === 8) {
    const txt = String(m.text || m.transcription || "").trim();
    if (txt) {
      try {
        const fl: any[] = await dbs(`funil_whats?select=nao_contatar_em&tel8=eq.${t8}&nao_contatar_em=not.is.null&limit=1`).then((r) => r.ok ? r.json() : []);
        if (!fl.length && RECUSA.test(txt)) {
          const x = await recusaConfirmada("P: " + txt);
          if (x.recusou) await marcarNaoContatar(t8, x.frase || txt, x.motivo);
        } else if (fl.length && !RECUSA.test(txt) && /\b(quero|vamos|bora|retomar|continuar|seguir|agendar|marcar|remarcar|consulta|exame|sim)\b/i.test(txt)) {
          const x = await recusaConfirmada("P (antes): disse que não queria seguir\nP (agora): " + txt + "\n\n(Pergunta: com a mensagem de AGORA, o paciente ainda NÃO quer seguir? recusou=false se ele voltou a querer.)");
          if (!x.recusou) await desmarcarNaoContatar(t8, txt);
        }
      } catch { /* a trava confere de novo antes de cada campanha */ }
    }
  }
  // 26/12/2026 (casos Ellen 3722 e Thayná 9…): a Bia às vezes escreve o próprio raciocínio para o paciente
  // ("Como o plano já é conhecido (Biovida, não Amil), ofereço as 3 unidades."). Não dá para barrar antes de sair
  // (o IA365 manda direto), então avisa o Junior e a Ana na hora para apagarem "para todos" no WhatsApp.
  if (p.event === "message.created" && m?.from === "ai") {
    const txt = String(m.text || "").replace(/\s+/g, " ").trim();
    if (txt && RACIOCINIO.test(txt)) {
      try {
        const novo = await rpc("abrir_alerta", { p_tipo: "bia_frase", p_chave: "raciocinio:" + c.id + ":" + String(m.id || txt.slice(0, 40)),
          p_titulo: "Bia escreveu raciocínio interno para " + (c.name || "paciente"), p_detalhe: txt.slice(0, 400), p_chat: c.id });
        if (novo) await avisarJuniorAna("⚠️ *A Bia escreveu um comentário interno para o paciente*"
          + "\nPaciente: " + (c.name || "sem nome") + (t8.length === 8 ? " · (" + t8.slice(0, 4) + "-" + t8.slice(4) + ")" : "")
          + "\nTrecho: \"" + (txt.match(RACIOCINIO)?.[0] || "").slice(0, 120) + "…\""
          + "\nAção: apaguem essa mensagem \"para todos\" no WhatsApp (a parte certa pode ser reenviada à mão).");
      } catch (e) { console.log("raciocinio: erro", String(e)); }
    }
  }
  // 23/12/2026 (regra do Junior, caso Thaiz 9657): paciente em andamento (consultou em diante) diz que já agendou/marcou,
  // que está com dificuldade ou aguardando algo → avisa o Junior e a Ana Clara na hora para agirem
  if (p.event === "message.created" && m?.from === "customer" && t8.length === 8) {
    const txt = String(m.text || m.transcription || "").replace(/\s+/g, " ").trim();
    const tipo = SITUACAO.find((x) => x.re.test(txt));
    if (txt && tipo) {
      try {
        const fr: any[] = await dbs(`funil_pacientes?select=id,dados,cirurgiao_email&dados->>telefone=like.*${t8}&order=atualizado_em.desc&limit=1`).then((r) => r.ok ? r.json() : []);
        const f = fr[0], et = String(f?.dados?.etapa || "");
        if (f && ETAPAS_ANDAMENTO.has(et)) {
          let cir = "";
          if (f.cirurgiao_email) {
            const pf: any[] = await dbs(`perfis?select=nome&email=eq.${encodeURIComponent(String(f.cirurgiao_email).split("#")[0])}&limit=1`).then((r) => r.ok ? r.json() : []);
            cir = pf[0]?.nome || "";
          }
          const novo = await rpc("abrir_alerta", { p_tipo: "paciente_situacao", p_chave: "sit-" + tipo.k + ":" + c.id + ":" + new Date().toISOString().slice(0, 10),
            p_titulo: tipo.t + ": " + (f.dados?.nome || c.name || "paciente") + (cir ? " (" + cir + ")" : ""), p_detalhe: txt.slice(0, 300), p_chat: c.id, p_paciente: f.id });
          if (novo) await avisarJuniorAna(tipo.e + " *" + tipo.t + "*"
            + "\nPaciente: " + (f.dados?.nome || c.name || "sem nome") + " · (" + t8.slice(0, 4) + "-" + t8.slice(4) + ")"
            + (cir ? "\nCirurgião: " + cir : "") + "\nEtapa no funil: " + (ETAPA_NOME[et] || et)
            + "\nMensagem: \"" + txt.slice(0, 220) + "\""
            + "\nAção: " + tipo.a + "\nPainel: https://funil-alinhaface.pages.dev/painel.html");
        }
      } catch (e) { console.log("situacao: erro", String(e)); }
    }
  }
  return { ok: true, conversa: c.id, nova: !existe };
}

// ---------- retomada gentil: leads que pararam de responder (sem forçar) ----------
const SYS_RETOMADA = "Você é a Bia, da Alinha Face (avaliação cortesia com cirurgião bucomaxilofacial: ATM, ortognática, ronco, estética do rosto; e Alinha Implantes). "
  + "Recebe uma conversa de WhatsApp que parou (P = paciente, B = Bia, E = equipe). Decida se vale mandar UMA mensagem de retomada e escreva-a. "
  + "Regras: gentil, leve, sem pressão, sem urgência, sem 'última chance', sem prazo de cortesia, sem link, sem negrito. 1 ou 2 frases curtas, no máximo 1 emoji, chame pelo primeiro nome se souber. "
  + "Continue EXATAMENTE de onde parou (ex.: se a Bia perguntou a cidade, retome isso; se ofereceu horários, ofereça ver novos horários; se o paciente perguntou algo e ficou sem resposta, responda primeiro). "
  + "Termine com uma pergunta simples, fácil de responder. Não repita a mensagem anterior da Bia nem a apresentação. "
  + "PROIBIDO dizer que reservou, separou, marcou ou agendou qualquer horário: aqui você não agenda. Se a conversa parou na escolha de horário, pergunte só se a pessoa quer que você veja os horários livres de novo. "
  + "Não dê informação nova (preço, endereço, médico, cobertura). Alinha Implantes (dentes, dentadura, implante, protocolo): NUNCA pergunte cidade ou estado; retome a pergunta do quiz em que parou ou pergunte se quer continuar. "
  + "NÃO envie (enviar=false) se: o paciente recusou, disse que vai pensar/ver depois/outro momento, pediu para parar, já agendou ou foi encaminhado, a conversa é com médico/equipe/fornecedor, é assunto fora da clínica, número errado, ou a última mensagem foi da equipe. "
  + "Chame OBRIGATORIAMENTE a ferramenta registrar.";
async function reengajar(p: any) {
  const agora = new Date();
  const hSP = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", hour: "numeric", hour12: false }).format(agora));
  const dow = new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", weekday: "short" }).format(agora);
  if (!p.forcar && (dow === "Sun" || hSP < 9 || hSP >= 19 || (dow === "Sat" && hSP >= 13))) return { ok: true, fora_do_horario: true };
  const limite = Math.min(Number(p.limite) || 8, 15);
  const ate = new Date(agora.getTime() - 20 * 3600e3).toISOString(), de = new Date(agora.getTime() - 8 * 86400e3).toISOString();
  const r = await dbs(`funil_whats?select=chat_id,telefone,tel8,nome,ultima_de,ultima_em,humano,reengajes,reengaje_em&humano=eq.false&ultima_em=lt.${ate}&ultima_em=gt.${de}&order=ultima_em.desc&limit=120`);
  const cands: any[] = r.ok ? await r.json() : [];
  const fora = await foraDoFunil();
  const out = { ok: true, avaliadas: 0, enviadas: 0, puladas: [] as string[] };
  for (const w of cands) {
    if (out.enviadas >= limite || out.avaliadas >= limite * 2) break;
    const tel = digitos(w.telefone);
    if (tel.length < 12 || tel.length > 13 || fora.has(so8(tel))) continue;
    const n = Number(w.reengajes) || 0, ult = w.reengaje_em ? Date.parse(w.reengaje_em) : 0;
    const conversaSeguiu = ult && Date.parse(w.ultima_em) > ult + 5 * 60e3;
    if (!conversaSeguiu) {
      if (n >= 2) continue;
      if (n === 1 && agora.getTime() - ult < 48 * 3600e3) continue;
    }
    // ficha: só quem ainda não agendou
    const fr = await dbs(`funil_pacientes?select=dados&dados->>telefone=like.*${so8(tel)}&order=atualizado_em.desc&limit=1`);
    const fi = fr.ok ? (await fr.json())[0] : null;
    const etapa = fi?.dados?.etapa || "";
    if (fi && (String(fi.dados?.demo || "") === "true" || !["", "triagem", "lead"].includes(etapa))) continue;
    out.avaliadas++;
    let ms: any[] = [];
    try { ms = (await gm(`/chat/${encodeURIComponent(w.chat_id)}/messages?page=1&pageSize=30`)).map(mensagem).filter(Boolean); } catch { continue; }
    ms.sort((a: any, b: any) => String(a.em).localeCompare(String(b.em)));
    if (!ms.some((m: any) => m.de === "paciente")) continue;
    if (ms.length && ms[ms.length - 1].de === "equipe") { out.puladas.push("equipe"); continue; }
    const texto = linhasConversa(ms).slice(-4000);
    let d: any = {};
    try {
      d = await claudeJSON(SYS_RETOMADA, "Nome no WhatsApp: " + (w.nome || "(sem nome)") + "\nRetomada nº " + ((conversaSeguiu ? 0 : n) + 1) + " (a 2ª, se houver, é 2 dias depois da 1ª; seja ainda mais leve).\n\nCONVERSA:\n" + texto,
        { type: "object", properties: { enviar: { type: "boolean" }, motivo: { type: "string" }, texto: { type: "string" } }, required: ["enviar", "motivo"] }, 600);
    } catch { continue; }
    if (!d.enviar || !String(d.texto || "").trim()) { out.puladas.push(String(d.motivo || "não").slice(0, 60)); if (!d.enviar) await dbs("funil_whats?chat_id=eq." + encodeURIComponent(w.chat_id), { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ reengajes: 2, reengaje_em: agora.toISOString() }) }); continue; }
    const msg = String(d.texto).replace(/\*/g, "").trim().slice(0, 600);
    if (p.simular) { out.puladas.push("simulado: " + msg.slice(0, 80)); continue; }
    try {
      const env = await ia365(tel, { type: "text", text: msg, authorName: "Bia (retomada)" });
      if (foiPulado(env)) { out.puladas.push("trava: " + env.pulado); await dbs("funil_whats?chat_id=eq." + encodeURIComponent(w.chat_id), { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ reengajes: 2, reengaje_em: agora.toISOString() }) }); continue; }
      await dbs("funil_whats?chat_id=eq." + encodeURIComponent(w.chat_id), { method: "PATCH", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ reengajes: (conversaSeguiu ? 0 : n) + 1, reengaje_em: agora.toISOString(), ultima: msg.slice(0, 160), ultima_de: "assistant", ultima_em: agora.toISOString() }) });
      await dbs("funil_whats_envios", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ chat_id: w.chat_id, texto: msg, por: "retomada@alinhaface", por_nome: "Bia (retomada)" }) });
      out.enviadas++;
    } catch (e) { out.puladas.push("erro envio: " + String((e as Error).message).slice(0, 60)); }
  }
  return out;
}

// ---------- 14/12/2026: a Bia ofereceu horários e a pessoa não escolheu: UMA mensagem gentil 40 min depois ----------
// Só na fase de escolha de horário, uma vez por oferta (a própria mensagem não traz horário, então não se repete).
const OFERTA_HORARIO = /\b(tenho|temos|hor[aá]rios?|livres?|dispon[ií]ve(l|is)|consigo)\b.{0,120}\b\d{1,2}h(\d{2})?\b|\b\d{1,2}h(\d{2})?\b.{0,40}\b(ou|às|as|a|até)\b.{0,20}\b\d{1,2}h/i;
const primeiroNomeBom = (n: unknown) => { const x = String(n || "").trim().split(/\s+/)[0] || "";
  return /^[A-Za-zÀ-ÿ]{2,20}$/.test(x) && !/^(alinha|bia|dr|dra|equipe|cliente|paciente)$/i.test(x) ? x.charAt(0).toUpperCase() + x.slice(1).toLowerCase() : ""; };
const textoRetomadaHorario = (nome: string) => (nome ? "Oi, " + nome + "! " : "Oi! ")
  + "Percebi que você ainda não escolheu o horário 😊 Algum dos que te mandei fica bom para você, ou prefere que eu veja outras opções? Fico no aguardo, sem pressa.";
async function retomadaHorario(p: any) {
  const agora = new Date();
  const hSP = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", hour: "numeric", hour12: false }).format(agora));
  const dow = new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", weekday: "short" }).format(agora);
  if (!p.forcar && (dow === "Sun" || hSP < 8 || hSP >= 20 || (dow === "Sat" && hSP >= 14))) return { ok: true, fora_do_horario: true };
  const ate = new Date(agora.getTime() - 40 * 60e3).toISOString(), de = new Date(agora.getTime() - 8 * 3600e3).toISOString();   // ofertas do mesmo dia
  const r = await dbs(`funil_whats?select=chat_id,telefone,nome,ultima,ultima_de,ultima_em,humano,retomada_horario_em&humano=eq.false&ultima_de=eq.assistant&ultima_em=lt.${ate}&ultima_em=gt.${de}&order=ultima_em.asc&limit=40`);
  const cands: any[] = r.ok ? await r.json() : [];
  const fora = await foraDoFunil();
  const out = { ok: true, avaliadas: 0, enviadas: 0, lista: [] as any[] };
  for (const w of cands) {
    if (!OFERTA_HORARIO.test(String(w.ultima || ""))) continue;
    if (w.retomada_horario_em && Date.parse(w.retomada_horario_em) >= Date.parse(w.ultima_em)) continue;
    const tel = digitos(w.telefone);
    if (tel.length < 12 || tel.length > 13 || fora.has(so8(tel))) continue;
    const fr = await dbs(`funil_pacientes?select=dados&dados->>telefone=like.*${so8(tel)}&order=atualizado_em.desc&limit=1`);
    const fi = fr.ok ? (await fr.json())[0] : null;
    const etapa = fi?.dados?.etapa || "";
    if (fi && (String(fi.dados?.demo || "") === "true" || !["", "triagem", "lead", "noshow"].includes(etapa) || fi.dados?.dataConsulta && fi.dados.dataConsulta >= agora.toISOString().slice(0, 10))) continue;
    out.avaliadas++;
    const msg = textoRetomadaHorario(primeiroNomeBom(fi?.dados?.nome) || primeiroNomeBom(w.nome));
    out.lista.push({ nome: fi?.dados?.nome || w.nome, tel8: so8(tel), oferta_em: w.ultima_em, msg });
    if (p.simular) continue;
    try {
      const env = await ia365(tel, { type: "text", text: msg, authorName: "Bia (retomada)" });
      if (foiPulado(env)) { await dbs("funil_whats?chat_id=eq." + encodeURIComponent(w.chat_id), { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ retomada_horario_em: agora.toISOString() }) }); continue; }
      await dbs("funil_whats?chat_id=eq." + encodeURIComponent(w.chat_id), { method: "PATCH", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ retomada_horario_em: agora.toISOString(), ultima: msg.slice(0, 160), ultima_de: "assistant", ultima_em: agora.toISOString() }) });
      await dbs("funil_whats_envios", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ chat_id: w.chat_id, texto: msg, por: "retomada@alinhaface", por_nome: "Bia (retomada do horário)" }) });
      out.enviadas++;
    } catch (e) { out.lista[out.lista.length - 1].erro = String((e as Error).message).slice(0, 80); }
  }
  return out;
}

// ---------- completar fichas pela conversa (nome, cidade, tratamento, convênio, origem, queixa) ----------
// Só preenche o que está vazio ou genérico; nunca mexe em etapa travada, próxima ação, exames, voucher ou cirurgia.
const SYS_FICHA = "Você lê a conversa de WhatsApp entre um contato e a Bia (assistente da Alinha Face, que agenda consultas de DTM/ATM e cirurgia ortognática; às vezes também implantes dentários) e extrai dados para a ficha do paciente. "
  + "Use SÓ o que o PACIENTE disse ou o que veio no formulário do quiz (mensagem com campos *Nome:*, *Cidade:* etc.). A Bia cita 'ortognática e ATM' em quase toda conversa: isso não conta como queixa. "
  + "Deixe vazio o que não foi dito. Nunca invente. "
  + "nome: nome que a pessoa informou (não o do contato do WhatsApp), com iniciais maiúsculas. "
  + "cidade: SEMPRE no formato 'Cidade/UF' (ex.: 'Campinas/SP', 'Porto Alegre/RS'); se a pessoa disse só a cidade, complete a UF você mesmo quando a cidade for conhecida e não ambígua; se disse só o estado, responda só a UF (ex.: 'RS'). Ficha atual pode trazer a cidade sem UF: devolva com a UF. "
  + "tratamento: 'DTM / ATM' (dor na mandíbula, têmporas, cabeça, estalo, bruxismo, placa, travamento, dificuldade de abrir a boca), 'Ortognática' (mordida errada, perfil do rosto, queixo, mandíbula para frente/trás, ronco/apneia), 'DTM + Ortognática' se os dois, 'A definir' se nada disso (ex.: implantes, dentes, outro assunto). "
  + "convenio: 'Sim' se tem plano de saúde, 'Não' se não tem, vazio se não falou; nomeConvenio: o nome do plano. "
  + "origem: 'Quiz do site' se a primeira mensagem é o formulário do quiz; 'Clique na foto (Instagram)' se começa com 'Olá! Posso ter mais informações sobre isso?'; 'Anúncio (clique no WhatsApp)' se começa com 'Olá, tenho interesse em marcar uma consulta'; senão vazio. "
  + "queixa: uma frase curta com a queixa principal nas palavras do paciente (ex.: 'dor na ATM há 2 anos, estalo ao abrir a boca'); inclua 'implantes' se o assunto for dentes/implante. "
  + "interessado: true se é claramente alguém interessado em consulta/tratamento. "
  + "nao_paciente: true SÓ se tiver certeza de que não é paciente (empresa, fornecedor, banco, robô, engano, profissional oferecendo serviço); motivo curto em nao_paciente_motivo.";
const SCHEMA_FICHA = { type: "object", properties: {
  nome: { type: "string" }, cidade: { type: "string" },
  tratamento: { type: "string", enum: ["DTM / ATM", "Ortognática", "DTM + Ortognática", "A definir", ""] },
  convenio: { type: "string", enum: ["Sim", "Não", ""] }, nomeConvenio: { type: "string" },
  origem: { type: "string", enum: ["Quiz do site", "Clique na foto (Instagram)", "Anúncio (clique no WhatsApp)", ""] },
  queixa: { type: "string" }, interessado: { type: "boolean" },
  nao_paciente: { type: "boolean" }, nao_paciente_motivo: { type: "string" },
}, required: ["tratamento", "interessado", "nao_paciente"] };
const OPME_TRAT: Record<string, number> = { "DTM / ATM": 11400, "Ortognática": 25000, "DTM + Ortognática": 36400, "A definir": 0 };
const ETAPAS_ABERTAS = ["", "triagem", "lead", "agendou"];
const vazio = (v: unknown) => !String(v ?? "").trim();
function fichaPrecisa(d: any) {
  if (!d || String(d.demo || "") === "true" || !ETAPAS_ABERTAS.includes(String(d.etapa || ""))) return false;
  const nomeRuim = vazio(d.nome) || /^sem nome$/i.test(String(d.nome)) || /nome do contato/.test(String(d.observacoes || ""));
  const cidadeSemUF = !vazio(d.cidade) && !/\/\s*[A-Z]{2}\s*$/.test(String(d.cidade));
  return nomeRuim || vazio(d.cidade) || cidadeSemUF || vazio(d.tratamento) || d.tratamento === "A definir" || vazio(d.convenio) || d.convenio === "Não sabe" || vazio(d.origem);
}
async function conversaDoTelefone(tel: string) {
  const t8 = so8(tel);
  const wr = await dbs(`funil_whats?select=chat_id&tel8=eq.${t8}&order=ultima_em.desc&limit=4`);
  const ids: string[] = wr.ok ? (await wr.json()).map((x: any) => String(x.chat_id)) : [];
  const d = digitos(tel);
  if (!ids.length && d.length >= 12 && d.length <= 13) ids.push(d);
  let ms: any[] = [];
  for (const id of ids) {
    try {
      const v = /^\d+(@(s\.whatsapp\.net|lid))?$/.test(id) ? await gm(`/chat/${encodeURIComponent(id)}/messages?page=1&pageSize=60`)
        : await gmVelho(`/chat/${encodeURIComponent(id)}/messages?page=1&pageSize=80`);
      if (Array.isArray(v)) ms.push(...v.map(mensagem).filter(Boolean));
    } catch { /* conversa sem histórico */ }
  }
  const vistos = new Set<string>();
  ms = ms.filter((m: any) => { const k = m.de + "|" + String(m.texto || "").slice(0, 60) + "|" + String(m.em || "").slice(0, 16); if (vistos.has(k)) return false; vistos.add(k); return true; })
    .sort((a: any, b: any) => String(a.em).localeCompare(String(b.em)));
  return ms;
}
async function preencherFichas(p: any) {
  const inicio = Date.now();
  const limite = Math.min(Number(p.limite) || 6, 15);
  const out = { ok: true, avaliadas: 0, preenchidas: 0, sem_conversa: 0, nao_paciente: 0, restantes: 0, exemplos: [] as string[], erros: [] as string[] };
  // candidatas: fichas abertas, com campo faltando, que ainda não passaram pela IA depois da última mensagem
  const lista: any[] = [];
  for (let de = 0; ; de += 1000) {
    const r = await dbs(`funil_pacientes?select=id,dados&order=atualizado_em.desc&offset=${de}&limit=1000`);
    const arr = r.ok ? await r.json() : [];
    lista.push(...arr);
    if (arr.length < 1000) break;
  }
  const cands = lista.filter((f: any) => fichaPrecisa(f.dados) && digitos(f.dados.telefone).length >= 10
      && (p.refazer || !f.dados.iaFichaEm || String(f.dados.ultimaMensagemEm || "") > String(f.dados.iaFichaEm)))
    .sort((a: any, b: any) => String(b.dados.ultimaMensagemEm || b.dados.criadoEm || "").localeCompare(String(a.dados.ultimaMensagemEm || a.dados.criadoEm || "")));
  out.restantes = cands.length;
  const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
  for (const f of cands) {
    if (out.avaliadas >= limite || Date.now() - inicio > 110000) break;
    out.avaliadas++;
    const d = f.dados;
    const agoraIso = new Date().toISOString();
    try {
      const ms = await conversaDoTelefone(String(d.telefone));
      if (!ms.some((m: any) => m.de === "paciente")) {
        out.sem_conversa++;
        if (!p.simular) await dbs("funil_pacientes?id=eq." + encodeURIComponent(f.id), { method: "PATCH", headers: { Prefer: "return=minimal", "x-origem": "Claude (ficha pela conversa)" }, body: JSON.stringify({ dados: { ...d, iaFichaEm: agoraIso } }) });
        continue;
      }
      const texto = linhasConversa(ms);
      const x = await claudeJSON(SYS_FICHA, "Nome do contato no WhatsApp: " + (d.nome || "(sem nome)") + (d.cidade ? "\nCidade hoje na ficha: " + d.cidade : "") + "\n\nCONVERSA (P = paciente, B = Bia, E = equipe):\n" + (texto.length > 9000 ? texto.slice(0, 3000) + "\n…\n" + texto.slice(-6000) : texto), SCHEMA_FICHA, 1200, CLAUDE_BARATO);
      if (x.erro_json) throw new Error(x.erro_json);
      const novo = { ...d }, mud: string[] = [];
      const nomeRuim = vazio(d.nome) || /^sem nome$/i.test(String(d.nome)) || /nome do contato/.test(String(d.observacoes || ""));
      const nomeIA = String(x.nome || "").trim();
      if (nomeIA && nomeRuim && nomeIA.length >= 2 && nomeIA.length <= 60) {
        novo.nome = nomeIA; mud.push("nome");
        novo.observacoes = String(novo.observacoes || "").replace(/;?\s*nome do contato/, "").replace(/^⚠ ficha criada sozinha quando a conversa chegou no WhatsApp\s*$/, "⚠ ficha criada sozinha quando a conversa chegou no WhatsApp").trim();
      }
      const cidIA = String(x.cidade || "").trim().slice(0, 60);
      if (cidIA && (vazio(d.cidade) || (!/\/\s*[A-Z]{2}\s*$/.test(String(d.cidade)) && /\/\s*[A-Z]{2}\s*$/.test(cidIA)))) { novo.cidade = cidIA; mud.push("cidade/UF"); }
      if (x.tratamento && x.tratamento !== "A definir" && (vazio(d.tratamento) || d.tratamento === "A definir")) {
        novo.tratamento = x.tratamento; mud.push("tratamento");
        if (!Number(d.opme)) novo.opme = OPME_TRAT[x.tratamento] || 0;
      } else if (vazio(d.tratamento)) novo.tratamento = "A definir";
      if (x.convenio && (vazio(d.convenio) || d.convenio === "Não sabe")) {
        novo.convenio = x.convenio; mud.push("convênio");
        if (vazio(d.pagamento) || d.pagamento === "A definir") novo.pagamento = x.convenio === "Sim" ? "Pelo convênio" : "Particular parcelado";
      }
      if (x.nomeConvenio && vazio(d.nomeConvenio)) { novo.nomeConvenio = String(x.nomeConvenio).trim().slice(0, 60); if (!mud.includes("convênio")) mud.push("convênio"); }
      if (x.origem && vazio(d.origem)) { novo.origem = x.origem; mud.push("origem"); }
      const q = String(x.queixa || "").replace(/\s+/g, " ").trim().slice(0, 200);
      if (q && !String(d.observacoes || "").includes("Queixa:")) { novo.observacoes = (String(novo.observacoes || "").trim() + (novo.observacoes ? "\n" : "") + "Queixa: " + q).trim(); mud.push("queixa"); }
      if (x.interessado && (d.etapa === "triagem" || vazio(d.etapa))) { novo.etapa = "lead"; mud.push("etapa A classificar → Lead"); }
      if (x.nao_paciente) {
        out.nao_paciente++;
        if (!String(d.observacoes || "").includes("parece não ser paciente")) novo.observacoes = (String(novo.observacoes || "").trim() + "\n⚠ Claude: parece não ser paciente (" + String(x.nao_paciente_motivo || "").slice(0, 80) + ")").trim();
        mud.push("não é paciente?");
      }
      const ult = ms[ms.length - 1];
      if (ult?.em && String(ult.em) > String(d.ultimaMensagemEm || "")) { novo.ultimaMensagem = String(ult.texto || "").replace(/\s+/g, " ").slice(0, 120); novo.ultimaMensagemEm = ult.em; }
      novo.iaFichaEm = new Date(Math.max(Date.now(), Date.parse(novo.ultimaMensagemEm || "") || 0) + 1000).toISOString();
      if (mud.length) {
        novo.historico = [...(Array.isArray(d.historico) ? d.historico : []), { data: hoje, por: "Claude", texto: "Ficha completada pela conversa do WhatsApp: " + mud.join(", ") }];
        novo.atualizadoEm = agoraIso;
        out.preenchidas++;
        if (out.exemplos.length < 8) out.exemplos.push((novo.nome || "?") + ": " + mud.join(", ") + (q ? " — " + q.slice(0, 70) : ""));
      }
      if (!p.simular) {
        const w = await dbs("funil_pacientes?id=eq." + encodeURIComponent(f.id), { method: "PATCH", headers: { Prefer: "return=minimal", "x-origem": "Claude (ficha pela conversa)" }, body: JSON.stringify({ dados: novo }) });
        if (!w.ok) throw new Error("banco " + w.status);
      }
    } catch (e) { out.erros.push(String(d.nome || f.id).slice(0, 20) + ": " + String((e as Error).message).slice(0, 80)); }
  }
  out.restantes = Math.max(0, out.restantes - out.avaliadas);
  return out;
}

// ---------- recuperar quem faltou (etapa "Faltou"): 1ª mensagem no dia seguinte, 2ª 3 dias depois ----------
// Aprende com o que funcionou: as mensagens que trouxeram o paciente de volta (reagendou) entram como exemplo no prompt.
const SYS_FALTOU = "Você é a Bia, da Alinha Face (avaliação cortesia com cirurgião bucomaxilofacial). O paciente tinha consulta marcada e NÃO compareceu. "
  + "Escreva UMA mensagem de WhatsApp curta (1 ou 2 frases), acolhedora e sem cobrança: nada de 'você faltou', 'não apareceu' ou culpa. "
  + "Mostre que imprevistos acontecem e ofereça remarcar, terminando com uma pergunta simples (ex.: se prefere esta semana ou a próxima, manhã ou tarde). "
  + "Chame pelo primeiro nome se souber. Sem link, sem negrito, no máximo 1 emoji. PROIBIDO dizer que já reservou ou marcou horário. "
  + "Se for a 2ª tentativa, seja ainda mais leve e deixe a porta aberta (ex.: 'quando for um bom momento, é só me chamar'). "
  + "Leia a conversa: se o paciente já explicou o motivo, já pediu para remarcar, disse que desistiu, pediu para parar, ou a equipe já está tratando disso, NÃO envie (enviar=false). "
  + "Chame OBRIGATORIAMENTE a ferramenta registrar.";
async function recuperarFaltosos(p: any) {
  const agora = new Date();
  const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(agora);
  const dia = (iso: string) => Math.floor((Date.parse(hoje) - Date.parse(String(iso).slice(0, 10))) / 86400000);
  const out = { ok: true, avaliadas: 0, enviadas: 0, puladas: [] as string[] };
  const r = await dbs(`funil_pacientes?select=id,dados&dados->>etapa=eq.noshow&dados->>dataConsulta=gte.${new Date(agora.getTime() - 15 * 86400000).toISOString().slice(0, 10)}`);
  const lista: any[] = r.ok ? await r.json() : [];
  // exemplos que funcionaram: fichas que receberam retomada de falta e voltaram a agendar/comparecer
  let exemplos = "";
  try {
    const ok = await dbs(`funil_pacientes?select=dados&dados->retomadasFalta=not.is.null&dados->>etapa=in.(agendou,compareceu,exames_sol,exames_ok,retorno,proposta)&limit=30`).then((x) => x.ok ? x.json() : []);
    const txts = (ok as any[]).flatMap((f) => (f.dados?.retomadasFalta || []).map((x: any) => String(x.texto || ""))).filter(Boolean).slice(-4);
    if (txts.length) exemplos = "\n\nMensagens que JÁ FUNCIONARAM (o paciente voltou e remarcou) — inspire-se no tom, sem copiar:\n- " + txts.join("\n- ");
  } catch { /* sem exemplos ainda */ }
  const limite = Math.min(Number(p.limite) || 6, 12);
  for (const f of lista) {
    if (out.avaliadas >= limite) break;
    const d = f.dados || {};
    if (String(d.demo || "") === "true" || !d.dataConsulta) continue;
    const feitas: any[] = Array.isArray(d.retomadasFalta) ? d.retomadasFalta.filter((x: any) => String(x.consulta || "") === String(d.dataConsulta)) : [];
    const desde = dia(d.dataConsulta);
    if (desde < 1) continue;
    if (feitas.length === 0 && desde > 7) continue;                       // muito tempo depois: deixa para a equipe
    if (feitas.length === 1 && dia(feitas[0].em) < 3) continue;           // 2ª só 3 dias depois da 1ª
    if (feitas.length >= 2) continue;
    const tel = digitos(d.telefone);
    if (tel.length < 12 || tel.length > 13) continue;
    out.avaliadas++;
    let ms: any[] = [];
    try { ms = await conversaDoTelefone(tel); } catch { /* sem conversa */ }
    const ult = ms[ms.length - 1];
    if (ult && ult.de === "equipe" && Date.now() - Date.parse(ult.em) < 24 * 3600000) { out.puladas.push("equipe falou há pouco"); continue; }
    if (ult && ult.de === "paciente" && Date.now() - Date.parse(ult.em) < 24 * 3600000) { out.puladas.push("paciente falando agora"); continue; }
    let x: any = {};
    try {
      x = await claudeJSON(SYS_FALTOU + exemplos, "Primeiro nome: " + (String(d.nome || "").split(/\s+/)[0] || "(não sei)") + "\nConsulta perdida: " + d.dataConsulta + " " + (d.horaConsulta || "")
        + "\nTentativa nº " + (feitas.length + 1) + "\n\nCONVERSA (P = paciente, B = Bia, E = equipe):\n" + linhasConversa(ms).slice(-4000),
        { type: "object", properties: { enviar: { type: "boolean" }, motivo: { type: "string" }, texto: { type: "string" } }, required: ["enviar", "motivo"] }, 600);
    } catch { continue; }
    const novo = { ...d };
    if (!x.enviar || !String(x.texto || "").trim()) {
      novo.retomadasFalta = [...(Array.isArray(d.retomadasFalta) ? d.retomadasFalta : []), { consulta: d.dataConsulta, em: hoje, pulou: String(x.motivo || "").slice(0, 120) }, { consulta: d.dataConsulta, em: hoje, pulou: "-" }];
      if (!p.simular) await dbs("funil_pacientes?id=eq." + encodeURIComponent(f.id), { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ dados: novo }) });
      out.puladas.push(String(x.motivo || "não").slice(0, 60)); continue;
    }
    const msg = String(x.texto).replace(/\*/g, "").trim().slice(0, 600);
    if (p.simular) { out.puladas.push("simulado: " + msg.slice(0, 90)); continue; }
    try {
      const env = await ia365(tel, { type: "text", text: msg, authorName: "Bia (remarcar falta)" });
      if (foiPulado(env)) {
        novo.retomadasFalta = [...(Array.isArray(d.retomadasFalta) ? d.retomadasFalta : []), { consulta: d.dataConsulta, em: hoje, pulou: "trava: " + env.pulado }, { consulta: d.dataConsulta, em: hoje, pulou: "-" }];
        await dbs("funil_pacientes?id=eq." + encodeURIComponent(f.id), { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ dados: novo }) });
        out.puladas.push("trava: " + env.pulado); continue;
      }
      novo.retomadasFalta = [...(Array.isArray(d.retomadasFalta) ? d.retomadasFalta : []), { consulta: d.dataConsulta, em: hoje, texto: msg }];
      novo.historico = [...(Array.isArray(d.historico) ? d.historico : []), { data: hoje, por: "Bia", texto: "Mensagem para remarcar a consulta perdida (" + (feitas.length + 1) + "ª): " + msg.slice(0, 140) }];
      novo.atualizadoEm = new Date().toISOString();
      await dbs("funil_pacientes?id=eq." + encodeURIComponent(f.id), { method: "PATCH", headers: { Prefer: "return=minimal", "x-origem": "Bia (remarcar falta)" }, body: JSON.stringify({ dados: novo }) });
      const cw = await dbs("funil_whats?select=chat_id&tel8=eq." + so8(tel) + "&order=ultima_em.desc&limit=1").then((r) => r.ok ? r.json() : []);
      if (cw[0]?.chat_id) await dbs("funil_whats_envios", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ chat_id: cw[0].chat_id, texto: msg, por: "faltou@alinhaface", por_nome: "Bia (remarcar falta)" }) });
      out.enviadas++;
    } catch (e) { out.puladas.push("erro envio: " + String((e as Error).message).slice(0, 60)); }
  }
  return out;
}

// ---------- pesquisa com quem consultou e parou (combinado com o Junior em 08/12/2026) ----------
// Etapas compareceu / exames pedidos / exames entregues, consulta há 21+ dias (ou sem data) e conversa parada há 14+ dias.
// Cada paciente recebe 1 vez a cada 90 dias. A Bia continua a conversa (regra "PESQUISA DE QUEM PAROU" no prompt).
async function pesquisaParados(p: { simular?: boolean; limite?: number; ids?: string[] } = {}) {
  const out: any = { simular: !!p.simular, candidatos: [], enviadas: 0, puladas: [] };
  const agora = new Date(); const hSP = (agora.getUTCHours() + 21) % 24; const dSP = new Date(agora.getTime() - 3 * 3600000).getUTCDay();
  if (!p.simular && !p.ids && (dSP === 0 || dSP === 6 || hSP < 9 || hSP >= 18)) return { ...out, fora_do_horario: true };
  const saud = hSP < 12 ? "bom dia" : hSP < 18 ? "boa tarde" : "boa noite";
  const fs: any[] = await dbs("funil_pacientes?select=id,dados&dados->>etapa=in.(compareceu,exames_sol,exames_ok)&limit=500").then((r) => r.ok ? r.json() : []);
  const tels = [...new Set(fs.map((f) => so8(String(f.dados?.telefone || ""))).filter(Boolean))];
  const ws: any[] = tels.length ? await dbs(`funil_whats?select=tel8,chat_id,ultima_em&tel8=in.(${tels.join(",")})&order=ultima_em.desc`).then((r) => r.ok ? r.json() : []) : [];
  const W = new Map<string, any>(); for (const w of ws) if (!W.has(w.tel8)) W.set(w.tel8, w);
  const dias = (s: string) => s ? (Date.now() - Date.parse(s)) / 86400000 : 9999;
  for (const f of fs) {
    const d = f.dados || {}; const t8 = so8(String(d.telefone || "")); if (!t8) continue;
    if (p.ids && !p.ids.includes(f.id)) continue;
    const w = W.get(t8);
    if (!p.ids) {
      if (d.dataConsulta && dias(d.dataConsulta) < 21) continue;
      if (w && dias(w.ultima_em) < 14) continue;
      if (d.pesquisaParadoEm && dias(d.pesquisaParadoEm) < 90) continue;
      if (d.reguaExame?.d4 && dias(d.reguaExame.d4) < 60) continue;   // já está na régua do exame (071)
      if (d.naoContatar?.em) continue;                                  // disse que não quer seguir (23/12/2026)
    }
    out.candidatos.push({ id: f.id, nome: d.nome, tel: t8.slice(-4) });
  }
  const lote = out.candidatos.slice(0, p.limite || 15);
  for (const c of lote) {
    const f = fs.find((x) => x.id === c.id); const d = f.dados || {};
    const pn = String(d.nome || "").trim().split(/\s+/)[0] || "";
    const nome = pn ? pn.charAt(0).toUpperCase() + pn.slice(1).toLowerCase() : "";
    const msg = `Olá${nome ? ", " + nome : ""}, ${saud}! Tudo bem? Aqui é da Alinha Face 😊\n\nVi que você passou em avaliação com nossa equipe e o seu atendimento acabou não seguindo adiante.\n\nQueremos sempre melhorar, então a sua opinião é muito importante para nós. O que aconteceu?\n1️⃣ Faltou retorno da nossa parte\n2️⃣ Decidi não seguir com o tratamento agora\n3️⃣ Questão de valor ou do plano de saúde\n4️⃣ Fiz ou vou fazer em outro lugar\n5️⃣ Outro motivo\nE se ainda quiser seguir, é só me dizer que retomamos de onde paramos!`;
    if (p.simular) { out.puladas.push("simulado: " + (nome || "(sem nome)") + " " + c.tel); continue; }
    try {
      const tel = String(d.telefone || "").replace(/\D/g, "");
      const env = await ia365(tel.startsWith("55") ? tel : "55" + tel, { type: "text", text: msg, authorName: "Bia (pesquisa)" });
      const hoje = new Date().toISOString();
      if (foiPulado(env)) {
        // marca como feita para não tentar todo dia (a trava já desligou as automáticas de quem não quer)
        await dbs("funil_pacientes?id=eq." + encodeURIComponent(c.id), { method: "PATCH", headers: { Prefer: "return=minimal", "x-origem": "Bia (pesquisa)" }, body: JSON.stringify({ dados: { ...d, pesquisaParadoEm: hoje } }) });
        out.puladas.push("trava " + c.tel + ": " + env.pulado); continue;
      }
      const novo = { ...d, pesquisaParadoEm: hoje, atualizadoEm: hoje,
        historico: [...(Array.isArray(d.historico) ? d.historico : []), { data: hoje.slice(0, 10), por: "Bia", texto: "Pesquisa de quem parou enviada (por que não seguiu adiante)." }] };
      await dbs("funil_pacientes?id=eq." + encodeURIComponent(c.id), { method: "PATCH", headers: { Prefer: "return=minimal", "x-origem": "Bia (pesquisa)" }, body: JSON.stringify({ dados: novo }) });
      const w = W.get(so8(tel));
      if (w?.chat_id) await dbs("funil_whats_envios", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ chat_id: w.chat_id, texto: msg, por: "pesquisa@alinhaface", por_nome: "Bia (pesquisa)" }) });
      out.enviadas++;
      await new Promise((r) => setTimeout(r, 1500));
    } catch (e) { out.puladas.push("erro " + c.tel + ": " + String((e as Error).message).slice(0, 60)); }
  }
  return out;
}

// ---------- 23/12/2026: fichas duplicadas do mesmo paciente (com e sem o 9º dígito, ficha feita à mão, etc.) ----------
// Junta na ficha mais avançada no funil: o que estiver vazio nela é completado pela outra, e os históricos se somam.
// A outra NÃO é apagada: vai para "Encerrado" com o motivo "Ficha duplicada", fica ligada à principal e sai de todas as
// mensagens automáticas. Grupos em que as duas fichas têm consulta futura ou evento no Google ficam para a equipe decidir.
const ORDEM_ETAPA = ["perdido", "noshow", "", "triagem", "lead", "agendou", "compareceu", "exames_sol", "exames_ok", "retorno", "proposta",
  "docs_conv", "autorizacao", "autorizado", "cir_marcada", "cir_feita", "posop"];
const rankEtapa = (e: unknown) => Math.max(0, ORDEM_ETAPA.indexOf(String(e || "")));
async function unificarFichas(p: { simular?: boolean; limite?: number } = {}) {
  const out: any = { simular: p.simular !== false, grupos: 0, unidas: 0, para_equipe: [] as string[], feitas: [] as string[] };
  const todas: any[] = [];
  for (let de = 0; ; de += 1000) {
    const arr: any[] = await dbs(`funil_pacientes?select=id,dados,atualizado_em&order=atualizado_em.desc&offset=${de}&limit=1000`).then((r) => r.ok ? r.json() : []);
    todas.push(...arr);
    if (arr.length < 1000) break;
  }
  const G = new Map<string, any[]>();
  for (const f of todas) {
    const d = f.dados || {};
    if (String(d.demo || "") === "true" || d.duplicadaDe) continue;
    const tel = digitos(d.telefone);
    if (tel.length < 10 || /@lid/.test(String(d.telefone || ""))) continue;
    const t8 = tel.slice(-8);
    if (!G.has(t8)) G.set(t8, []);
    G.get(t8)!.push(f);
  }
  const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
  for (const [t8, fs] of G) {
    if (fs.length < 2) continue;
    out.grupos++;
    if (out.unidas >= (p.limite || 50)) break;
    fs.sort((a, b) => rankEtapa(b.dados.etapa) - rankEtapa(a.dados.etapa) || String(b.atualizado_em).localeCompare(String(a.atualizado_em)));
    const [princ, ...resto] = fs;
    const nomeP = String(princ.dados.nome || "?").split(/\s+/)[0];
    const futuras = fs.filter((f) => f.dados.dataConsulta && f.dados.dataConsulta >= hoje && ["agendou"].includes(f.dados.etapa));
    const comGoogle = resto.filter((f) => f.dados.googleEventId);
    if (futuras.length > 1 || comGoogle.length) { out.para_equipe.push(nomeP + " (final " + t8.slice(-4) + "): " + (futuras.length > 1 ? "2 consultas futuras" : "evento no Google na ficha repetida")); continue; }
    const novo: any = { ...princ.dados };
    const hist: any[] = [...(Array.isArray(novo.historico) ? novo.historico : [])];
    for (const r of resto) {
      const d = r.dados || {};
      for (const [k, v] of Object.entries(d)) {
        if (["historico", "etapa", "id", "atualizadoEm", "criadoEm"].includes(k)) continue;
        const atual = novo[k];
        const vazioAtual = atual === undefined || atual === null || atual === "" || atual === "A definir" || atual === "Não sabe" || atual === 0 || /^sem nome$/i.test(String(atual));
        if (vazioAtual && v !== undefined && v !== null && v !== "" && v !== "A definir" && v !== "Não sabe") novo[k] = v;
      }
      if (d.criadoEm && (!novo.criadoEm || String(d.criadoEm) < String(novo.criadoEm))) novo.criadoEm = d.criadoEm;
      for (const h of (Array.isArray(d.historico) ? d.historico : [])) if (!hist.some((x) => x.data === h.data && x.texto === h.texto)) hist.push(h);
    }
    hist.sort((a, b) => String(a.data || "").localeCompare(String(b.data || "")));
    hist.push({ data: hoje, por: "Sistema", texto: "Ficha duplicada unida a esta: " + resto.map((r) => r.id).join(", ") + " (mesmo telefone)." });
    novo.historico = hist.slice(-80);
    novo.atualizadoEm = new Date().toISOString();
    out.feitas.push(nomeP + " (final " + t8.slice(-4) + "): " + fs.length + " fichas → " + princ.id);
    if (out.simular) { out.unidas++; continue; }
    const w = await dbs("funil_pacientes?id=eq." + encodeURIComponent(princ.id), { method: "PATCH", headers: { Prefer: "return=minimal", "x-origem": "Sistema (unir fichas)" }, body: JSON.stringify({ dados: novo }) });
    if (!w.ok) { out.para_equipe.push(nomeP + ": erro ao salvar " + w.status); continue; }
    for (const r of resto) {
      const d = r.dados || {};
      const enc = { ...d, etapa: "perdido", motivoPerda: "Ficha duplicada (unida à ficha " + princ.id + ")", duplicadaDe: princ.id, proximaAcao: "", dataProximaAcao: "",
        reguaExame: { ...(d.reguaExame || {}), encerrada: hoje }, atualizadoEm: new Date().toISOString(),
        historico: [...(Array.isArray(d.historico) ? d.historico : []), { data: hoje, por: "Sistema", texto: "Ficha repetida do mesmo telefone: unida à ficha " + princ.id + ". Use a outra." }] };
      await dbs("funil_pacientes?id=eq." + encodeURIComponent(r.id), { method: "PATCH", headers: { Prefer: "return=minimal", "x-origem": "Sistema (unir fichas)" }, body: JSON.stringify({ dados: enc }) });
      // avisos ainda na fila da ficha repetida não saem
      await dbs("funil_avisos_medico?paciente_id=eq." + encodeURIComponent(r.id) + "&situacao=eq.fila", { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ situacao: "substituido", erro: "ficha duplicada unida a " + princ.id }) });
    }
    out.unidas++;
  }
  return out;
}

// ---------- reativação única dos leads de implantes que pararam no quiz antigo (09/12/2026) ----------
// A lista (id da ficha, nome, telefone) é gravada pelo painel em funil_config k='reativar_implantes' e é apagada
// depois do envio. Pula quem teve qualquer conversa nova depois que a lista foi montada.
async function reativarImplantes(p: { simular?: boolean } = {}) {
  const out: any = { simular: !!p.simular, enviadas: 0, puladas: [] as string[] };
  const cfg: any[] = await dbs("funil_config?select=v&k=eq.reativar_implantes").then((r) => r.ok ? r.json() : []);
  if (!cfg[0]?.v) return { ...out, sem_lista: true };
  const L = typeof cfg[0].v === "string" ? JSON.parse(cfg[0].v) : cfg[0].v;
  const criado = Date.parse(L.criadoEm || "") || 0;
  const hSP = (new Date().getUTCHours() + 21) % 24;
  const saud = hSP < 12 ? "Bom dia" : hSP < 18 ? "Boa tarde" : "Boa noite";
  for (const c of (L.lista || []) as any[]) {
    const t8 = so8(String(c.tel || ""));
    const w: any[] = await dbs(`funil_whats?select=chat_id,ultima_em&tel8=eq.${t8}&order=ultima_em.desc&limit=1`).then((r) => r.ok ? r.json() : []);
    if (w[0]?.ultima_em && Date.parse(w[0].ultima_em) > criado) { out.puladas.push("conversa nova " + t8.slice(-4)); continue; }
    const msg = `Oi${c.nome ? ", " + c.nome : ""}! ${saud} 😊 Aqui é a Bia, da Alinha Implantes. Você falou com a gente sobre dentes fixos e acabamos não continuando. Esta semana ainda tenho horários para a avaliação cortesia, on-line ou presencial em Salvador, e nela o especialista mostra as condições especiais do 13º. Quer que eu reserve um horário para você?`;
    if (p.simular) { out.puladas.push("simulado: " + (c.nome || "(sem nome)") + " " + t8.slice(-4)); continue; }
    try {
      const tel = String(c.tel).replace(/\D/g, "");
      const env = await ia365(tel.startsWith("55") ? tel : "55" + tel, { type: "text", text: msg, authorName: "Bia (retomada)" });
      if (foiPulado(env)) { out.puladas.push("trava: " + env.pulado); continue; }
      if (w[0]?.chat_id) await dbs("funil_whats_envios", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ chat_id: w[0].chat_id, texto: msg, por: "retomada@alinhaface", por_nome: "Bia (retomada)" }) });
      if (c.id) {
        const f: any[] = await dbs("funil_pacientes?select=dados&id=eq." + encodeURIComponent(c.id)).then((r) => r.ok ? r.json() : []);
        if (f[0]) { const d = f[0].dados || {}; const hoje = new Date().toISOString();
          await dbs("funil_pacientes?id=eq." + encodeURIComponent(c.id), { method: "PATCH", headers: { Prefer: "return=minimal", "x-origem": "Bia (retomada)" },
            body: JSON.stringify({ dados: { ...d, atualizadoEm: hoje, historico: [...(Array.isArray(d.historico) ? d.historico : []), { data: hoje.slice(0, 10), por: "Bia", texto: "Reativação dos leads de implantes enviada (convite para agendar)." }] } }) }); }
      }
      out.enviadas++;
      await new Promise((r) => setTimeout(r, 1500));
    } catch (e) { out.puladas.push("erro " + t8.slice(-4) + ": " + String((e as Error).message).slice(0, 60)); }
  }
  if (!p.simular) {
    await dbs("funil_config?k=eq.reativar_implantes", { method: "DELETE", headers: { Prefer: "return=minimal" } });
    const erros = out.puladas.filter((x: string) => x.startsWith("erro")).length;
    await avisarJuniorAna(`🦷 *Reativação implantes*: ${out.enviadas} mensagens enviadas` + (out.puladas.length ? ` · ${out.puladas.length - erros} pulados (já tinham voltado a conversar)` + (erros ? ` · ${erros} com erro` : "") : "") + ". Quem responder segue com a Bia no fluxo novo.");
  }
  return out;
}

// ---------- resumo diário (19h) só para o Junior ----------
async function resumoDiario(teste = false) {
  const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
  const amanha = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date(Date.now() + 86400000));
  const iniUTC = new Date(hoje + "T03:00:00Z").toISOString();
  const fs: any[] = [];
  for (let de = 0; ; de += 1000) { const r = await dbs(`funil_pacientes?select=id,dados&offset=${de}&limit=1000`); const a = r.ok ? await r.json() : []; fs.push(...a); if (a.length < 1000) break; }
  const vivos = fs.filter((f) => String(f.dados?.demo || "") !== "true");
  const h = (f: any) => (Array.isArray(f.dados?.historico) ? f.dados.historico : []).filter((x: any) => x.data === hoje).map((x: any) => String(x.texto || ""));
  const novos = vivos.filter((f) => String(f.dados?.criadoEm || "") >= iniUTC).length;
  const agendou = vivos.filter((f) => h(f).some((t) => /agendou consulta|consulta lançada|marcada para/i.test(t))).length;
  const consHoje = vivos.filter((f) => f.dados?.dataConsulta === hoje);
  const compareceu = consHoje.filter((f) => ["compareceu", "exames_sol", "exames_ok", "retorno", "proposta"].includes(f.dados?.etapa)).length;
  const faltou = consHoje.filter((f) => f.dados?.etapa === "noshow").length;
  const consAmanha = vivos.filter((f) => f.dados?.dataConsulta === amanha && !["perdido", "noshow"].includes(f.dados?.etapa)).length;
  const exames = vivos.filter((f) => h(f).some((t) => /exame.*(entreg|recebid|chegou)|resultado/i.test(t))).length;
  const remarcaram = vivos.filter((f) => h(f).some((t) => /remarc/i.test(t))).length;
  const conta = async (q: string) => { const r = await dbs(q, { headers: { Prefer: "count=exact", Range: "0-0" } }); return Number((r.headers.get("content-range") || "/0").split("/")[1]) || 0; };
  const conversas = await conta(`funil_whats?select=chat_id&ultima_em=gte.${iniUTC}&ultima_de=eq.user`);
  const retomadas = await conta(`funil_whats_envios?select=id&por=eq.retomada@alinhaface&em=gte.${iniUTC}`);
  const faltaMsgs = await conta(`funil_whats_envios?select=id&por=eq.faltou@alinhaface&em=gte.${iniUTC}`);
  const transf = await conta(`funil_alertas?select=id&tipo=eq.transferencia&criado_em=gte.${iniUTC}`);
  const semResp = await conta(`funil_alertas?select=id&tipo=eq.bia_sem_resposta&criado_em=gte.${iniUTC}`);
  const quedas = await conta(`funil_alertas?select=id&tipo=eq.canal&criado_em=gte.${iniUTC}`);
  const aguardando = await conta(`funil_whats?select=chat_id&humano=eq.true&ultima_de=eq.user&ultima_em=gte.${new Date(Date.now() - 24 * 3600000).toISOString()}`);
  const dataBR = hoje.split("-").reverse().slice(0, 2).join("/");
  const L = [
    "📊 *Resumo do dia — " + dataBR + "*", "",
    "👥 " + novos + " lead(s) novo(s) · " + conversas + " conversa(s) com mensagem de paciente",
    "📅 " + agendou + " consulta(s) agendada(s) hoje" + (remarcaram ? " · " + remarcaram + " remarcação(ões)" : ""),
    "🩺 Consultas de hoje: " + consHoje.length + (consHoje.length ? " (" + compareceu + " compareceu · " + faltou + " faltou · " + (consHoje.length - compareceu - faltou) + " sem registro)" : ""),
    "🗓️ Amanhã: " + consAmanha + " consulta(s)",
    exames ? "🧾 " + exames + " paciente(s) com exame entregue/recebido" : "",
    "🔁 Retomadas gentis: " + retomadas + (faltaMsgs ? " · remarcar faltas: " + faltaMsgs : ""),
    "", "*Atenção:*",
    (aguardando ? "⚠️ " : "✅ ") + aguardando + " paciente(s) com a equipe esperando resposta",
    (transf ? "🙋 " : "✅ ") + transf + " transferência(s) da Bia para a equipe",
    (semResp ? "⚠️ " : "✅ ") + semResp + " vez(es) a Bia demorou e foi retomada",
    (quedas ? "⚠️ " : "✅ ") + quedas + " alerta(s) de WhatsApp parado",
    "", "Painel: https://funil-alinhaface.pages.dev/painel.html",
  ].filter((x) => x !== "");
  const texto = L.join("\n");
  const cf = await dbs("funil_config?select=v&k=eq.diretor_whatsapp");
  const tel = cf.ok ? ((await cf.json())[0]?.v || "") : "";
  if (teste || !tel) return { ok: !!tel, teste, texto };
  await dbs("funil_avisos_medico", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ email: "diretor", telefone: tel, tipo: "alerta", texto }) });
  return { ok: true, texto };
}
// ---------- terças e quintas: pendências por cirurgião, para a Ana cobrar (uma mensagem por cirurgião, pronta para encaminhar) ----------
async function relatorioCobranca(teste = false) {
  const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
  const dias = (iso: string) => Math.max(0, Math.floor((Date.parse(hoje) - Date.parse(String(iso).slice(0, 10))) / 86400000));
  const dBR = (iso: string) => String(iso).slice(0, 10).split("-").reverse().slice(0, 2).join("/");
  const sa = (t: unknown) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const cirs: any[] = await dbs("perfis?select=email,nome&papel=eq.cirurgiao").then((r) => r.ok ? r.json() : []);
  const fs: any[] = [];
  for (let de = 0; ; de += 1000) { const r = await dbs(`funil_pacientes?select=id,dados,cirurgiao_email&offset=${de}&limit=1000`); const a = r.ok ? await r.json() : []; fs.push(...a); if (a.length < 1000) break; }
  const msgs: { cir: string; texto: string; n: number }[] = [];
  for (const c of cirs) {
    if (/teste/i.test(c.nome || "")) continue;
    const email = String(c.email).toLowerCase();
    const chave = sa(String(c.nome || "").replace(/^dr[a]?\.?\s*/i, "").split(/\s+/)[0]);
    const meus = fs.filter((f) => String(f.dados?.demo || "") !== "true" && !["perdido", "noshow"].includes(f.dados?.etapa)
      && (String(f.cirurgiao_email || f.dados?.cirurgiao || "").toLowerCase() === email));
    const nome = (f: any) => String(f.dados?.nome || "Paciente").split(/\s+/).slice(0, 3).join(" ");
    const pres = meus.filter((f) => f.dados?.presencialEncaminhado && !f.dados?.dataConsulta)
      .map((f) => "• " + nome(f) + (f.dados?.local ? " (" + f.dados.local + ")" : "") + " — encaminhado em " + dBR(f.dados.presencialEncaminhado) + ", há " + dias(f.dados.presencialEncaminhado) + " dia(s)");
    const semReg = meus.filter((f) => f.dados?.etapa === "agendou" && f.dados?.dataConsulta && f.dados.dataConsulta < hoje && dias(f.dados.dataConsulta) <= 30 && !f.dados?.consultaRegistradaEm)
      .map((f) => "• " + nome(f) + " — consulta em " + dBR(f.dados.dataConsulta) + (f.dados?.horaConsulta ? " às " + f.dados.horaConsulta : "") + ": compareceu? pediu exames?");
    const aguardando = fs.filter((f) => !["perdido", "noshow"].includes(f.dados?.etapa) && String(f.dados?.demo || "") !== "true"
      && !(f.dados?.presencialEncaminhado && !f.dados?.dataConsulta)
      && f.dados?.dataProximaAcao && f.dados.dataProximaAcao <= hoje
      && (() => { const a = sa(f.dados?.proximaAcao); return a.startsWith("cobrar") && (a.includes(chave) || (a.includes("retorno do dr") && String(f.cirurgiao_email || f.dados?.cirurgiao || "").toLowerCase() === email)); })())
      .sort((a, b) => String(b.dados.dataProximaAcao).localeCompare(String(a.dados.dataProximaAcao)));
    const recentes = aguardando.filter((f) => dias(f.dados.dataProximaAcao) <= 45);
    const antigos = aguardando.length - recentes.length;
    const retorno = recentes.map((f) => {
      const det = String(f.dados.proximaAcao).replace(/^cobrar\s*(o|a)?\s*(dr[a]?\.?\s*\S+|retorno d[oa] [^:]+|\S+)?\s*:?\s*/i, "").trim();
      return "• " + nome(f) + " — " + (det.length > 3 ? det.slice(0, 110) : "retorno sobre o caso") + " (desde " + dBR(f.dados.dataProximaAcao) + ")";
    });
    if (antigos) retorno.push("• + " + antigos + " caso(s) mais antigo(s), de mais de 45 dias — estão na sua área do site");
    const n = pres.length + semReg.length + recentes.length;
    if (!n) continue;
    const partes = [c.nome + ", tudo bem? Pendências da Alinha Face (" + dBR(hoje) + "):"];
    if (pres.length) partes.push("", "*Presencial — a secretária já marcou?*", ...pres);
    if (semReg.length) partes.push("", "*Consultas sem registro*", ...semReg);
    if (retorno.length) partes.push("", "*Aguardando seu retorno*", ...retorno);
    partes.push("", "Pode responder por aqui ou pela sua área no site. Obrigada! 😊");
    msgs.push({ cir: c.nome, texto: partes.join("\n"), n });
  }
  if (teste) return { ok: true, teste: true, mensagens: msgs };
  // vai só para a Ana: uma mensagem de abertura + uma por cirurgião (para ela encaminhar)
  const pf = await dbs("perfis?select=email,whatsapp&nome=ilike.ana%20clara*&whatsapp=not.is.null&limit=1").then((r) => r.ok ? r.json() : []);
  const cf = await dbs("funil_config?select=v&k=eq.ana_whatsapp").then((r) => r.ok ? r.json() : []);
  const tel = cf[0]?.v || pf[0]?.whatsapp;
  if (!tel) return { ok: false, motivo: "sem WhatsApp da Ana" };
  const lote = [{ email: "ana-cobranca", telefone: tel, tipo: "alerta",
    texto: msgs.length ? "📋 *Cobrança dos cirurgiões — " + dBR(hoje) + "*\nAs próximas mensagens são uma por cirurgião, prontas para você encaminhar a cada um." : "📋 *Cobrança dos cirurgiões — " + dBR(hoje) + "*\nNenhuma pendência com os cirurgiões hoje. ✅" },
    ...msgs.map((m) => ({ email: "ana-cobranca", telefone: tel, tipo: "alerta", texto: m.texto.slice(0, 3500) }))];
  for (const a of lote) {   // um por vez, para manter a ordem
    await dbs("funil_avisos_medico", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify(a) });
    await new Promise((r) => setTimeout(r, 1100));
  }
  return { ok: true, cirurgioes: msgs.map((m) => m.cir + ": " + m.n) };
}
// ---------- auditoria semanal automática (segunda de manhã): conversas dos últimos 7 dias ----------
async function auditoriaSemanalPasso() {
  const sem = (() => { const d = new Date(); const j = new Date(Date.UTC(d.getUTCFullYear(), 0, 1)); return d.getUTCFullYear() + "-" + Math.ceil(((d.getTime() - j.getTime()) / 86400e3 + j.getUTCDay() + 1) / 7); })();
  const cr = await dbs("funil_config?select=v&k=eq.auditoria_semanal");
  let st: any = {};
  try { st = JSON.parse((cr.ok ? (await cr.json())[0]?.v : "") || "{}"); } catch { st = {}; }
  if (st.semana !== sem) st = { semana: sem, pagina: 1, achados: [], analisadas: 0, fim: false, enviado: false };
  if (st.enviado) return { ok: true, ja_enviado: true };
  if (!st.fim) {
    const desde = new Date(Date.now() - 7 * 86400e3).toISOString();
    const r: any = await auditoriaBia({ fonte: "ia365", pagina: st.pagina, tamanho: 10, desde });
    st.analisadas += r.analisadas || 0;
    st.achados.push(...(r.achados || []).map((a: any) => ({ c: a.categoria, o: String(a.o_que_aconteceu || "").slice(0, 200), i: String(a.como_deveria || "").slice(0, 200) })));
    st.pagina++;
    if (r.fim || st.pagina > 15) st.fim = true;
  } else {
    const txt = st.achados.map((a: any) => `- [${a.c}] ${a.o}`).join("\n").slice(0, 40000);
    let resumo = "";
    try {
      resumo = st.achados.length ? await claude(SYS_TAREFAS, "Erros da Bia (assistente de WhatsApp da Alinha Face) encontrados nas conversas desta semana. Escreva uma mensagem de WhatsApp para o diretor, até 900 caracteres, sem markdown além de *negrito* simples: "
        + "total de conversas lidas (" + st.analisadas + ") e de erros (" + st.achados.length + "), os 3 a 5 tipos que mais apareceram com 1 exemplo curto cada (sem nomes nem telefones) e, no fim, a frase: 'Peça ao Claude para aplicar as correções da auditoria semanal.'\n\nERROS:\n" + txt, 800)
        : "";
    } catch { resumo = ""; }
    if (!resumo) resumo = `*Auditoria semanal da Bia*\nConversas lidas: ${st.analisadas}. Erros encontrados: ${st.achados.length}.` + (st.achados.length ? "\nPeça ao Claude para aplicar as correções da auditoria semanal." : " Nenhum erro relevante 👏");
    const cf = await dbs("funil_config?select=v&k=eq.diretor_whatsapp");
    const tel = cf.ok ? String((await cf.json())[0]?.v || "") : "";
    if (tel) await dbs("funil_avisos_medico", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ email: "diretor", telefone: tel, tipo: "alerta", texto: resumo.slice(0, 1500) }) });
    st.enviado = true;
  }
  await dbs("funil_config?on_conflict=k", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ k: "auditoria_semanal", v: JSON.stringify(st) }) });
  return { ok: true, pagina: st.pagina, achados: st.achados.length, fim: st.fim, enviado: st.enviado };
}

// ---------- aprendizado contínuo da Bia (03/12/2026) ----------
// Todo dia de manhã: lê as conversas das últimas 24 h, grava cada erro em funil_bia_aprendizados,
// junta os erros novos por tipo e prepara as correções prontas (regra + exemplos) em funil_config bia_pacote_melhoria.
// Na segunda, manda ao diretor o resumo da semana. Um passo por chamada (o agendador chama a cada 5 min).
async function aprendizadoDiarioPasso() {
  const dia = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
  const cr = await dbs("funil_config?select=v&k=eq.aprendizado_diario");
  let st: any = {};
  try { st = JSON.parse((cr.ok ? (await cr.json())[0]?.v : "") || "{}"); } catch { st = {}; }
  if (st.dia !== dia) st = { dia, pagina: 1, fim: false, analisadas: 0, achados: 0, grupos: null, gi: 0, pacote: [], pronto: false };
  if (st.pronto) return { ok: true, ja_feito: true, dia };
  const salvaSt = () => dbs("funil_config?on_conflict=k", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ k: "aprendizado_diario", v: JSON.stringify(st) }) });
  if (!st.fim) {
    const desde = new Date(Date.now() - 24 * 3600e3).toISOString();
    const r: any = await auditoriaBia({ fonte: "ia365", pagina: st.pagina, tamanho: 10, desde, soNovas: true });
    const linhas = (r.achados || []).map((a: any) => {
      const n = Number(String(a.conversa || "").replace(/\D/g, "")) || 0;
      return { dia, chat_id: (r.conversas || [])[n - 1] || null, categoria: CATEGORIAS_BIA.includes(a.categoria) ? a.categoria : "Outro",
        o_que_aconteceu: String(a.o_que_aconteceu || "").slice(0, 400), trecho: String(a.trecho || "").slice(0, 300), como_deveria: String(a.como_deveria || "").slice(0, 600) };
    });
    if (linhas.length) await dbs("funil_bia_aprendizados", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify(linhas) });
    st.analisadas += r.analisadas || 0; st.achados += linhas.length; st.pagina++;
    if (r.fim || st.pagina > 15) st.fim = true;
  } else if (!st.grupos) {
    const desde30 = new Date(Date.now() - 30 * 86400e3).toISOString().slice(0, 10);
    const rr = await dbs("funil_bia_aprendizados?select=categoria&status=eq.novo&dia=gte." + desde30 + "&limit=2000");
    const cont = new Map<string, number>();
    for (const x of (rr.ok ? await rr.json() : []) as any[]) cont.set(x.categoria, (cont.get(x.categoria) || 0) + 1);
    st.grupos = [...cont.entries()].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([c]) => c);
    st.gi = 0; st.pacote = [];
  } else if (st.gi < st.grupos.length) {
    const g = st.grupos[st.gi];
    const desde30 = new Date(Date.now() - 30 * 86400e3).toISOString().slice(0, 10);
    const rr = await dbs("funil_bia_aprendizados?select=id,o_que_aconteceu,como_deveria&status=eq.novo&dia=gte." + desde30 + "&categoria=eq." + encodeURIComponent(g) + "&order=id.desc&limit=160");
    const ach = rr.ok ? await rr.json() : [];
    try {
      const res = await auditoriaGrupo(g, ach);
      st.pacote.push({ grupo: g, qtd: ach.length, ids: ach.map((a: any) => a.id), padrao: res.padrao || "", cobertura: res.cobertura || "", regra: res.regra || "", exemplos: (res.exemplos || []).slice(0, 4) });
    } catch (e) { st.pacote.push({ grupo: g, qtd: ach.length, ids: ach.map((a: any) => a.id), erro: String((e as Error).message).slice(0, 150) }); }
    st.gi++;
  } else {
    await dbs("funil_config?on_conflict=k", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ k: "bia_pacote_melhoria", v: JSON.stringify({ em: new Date().toISOString(), dia, analisadas: st.analisadas, achados_hoje: st.achados, grupos: st.pacote }) }) });
    const semana = new Date(new Date().toLocaleString("en-US", { timeZone: "America/Sao_Paulo" })).getDay() === 1;
    if (semana) {
      const d7 = new Date(Date.now() - 7 * 86400e3).toISOString().slice(0, 10);
      const rr = await dbs("funil_bia_aprendizados?select=categoria&dia=gte." + d7 + "&limit=3000");
      const cont = new Map<string, number>();
      for (const x of (rr.ok ? await rr.json() : []) as any[]) cont.set(x.categoria, (cont.get(x.categoria) || 0) + 1);
      const tot = [...cont.values()].reduce((a, b) => a + b, 0);
      const top = [...cont.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([c, n]) => "• " + c + ": " + n).join("\n");
      const texto = "*Bia — aprendizados da semana*\nErros encontrados nas conversas dos últimos 7 dias: " + tot + (top ? "\n" + top : "")
        + "\n\nAs correções prontas estão no funil, em *🧠 Aprendizados da Bia*. Peça ao Claude para aplicar as correções da Bia.";
      const cf = await dbs("funil_config?select=v&k=eq.diretor_whatsapp");
      const tel = cf.ok ? String((await cf.json())[0]?.v || "") : "";
      if (tel && tot) await dbs("funil_avisos_medico", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ email: "diretor", telefone: tel, tipo: "alerta", texto: texto.slice(0, 1500) }) });
    }
    st.pronto = true;
  }
  await salvaSt();
  return { ok: true, dia, pagina: st.pagina, analisadas: st.analisadas, achados: st.achados, grupos: st.grupos, gi: st.gi, pronto: st.pronto };
}

// ---------- comercial: confere se a conversa/telefone é de um paciente dele ----------
const ACOES_COMERCIAL = ["mensagens", "enviar", "assumir", "devolver", "iniciar"];
async function podeComercial(auth: string, p: any): Promise<boolean> {
  // comercial (Joaquim) e secretária (Jéssica Vidal): só conversas dos pacientes que cada um enxerga no funil
  const acoes = [...ACOES_COMERCIAL, "arquivo"];
  if (!acoes.includes(p.acao)) return false;
  for (const quem of ["comercial", "secretaria"]) {
    if (quem === "comercial" && p.acao === "arquivo") continue;
    const r = p.acao === "iniciar"
      ? await rest(auth, `rpc/${quem}_pode_tel`, { method: "POST", body: JSON.stringify({ p_tel: String(p.telefone || "") }) })
      : await rest(auth, `rpc/${quem}_pode_chat`, { method: "POST", body: JSON.stringify({ p_chat: String(p.chatId || "") }) });
    if (r.ok && (await r.json()) === true) return true;
  }
  return false;
}

async function telDoChat(auth: string, chatId: string) {
  const r = await rest(auth, "funil_whats?select=telefone,tel8&chat_id=eq." + encodeURIComponent(chatId) + "&limit=1");
  const l = r.ok ? (await r.json())[0] : null;
  const t = telBR(l?.telefone);
  if (t.length < 12) throw new Error("não achei o telefone desta conversa");
  return t;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  leiturasIA = 0;
  if (req.method !== "POST") return json({ erro: "use POST" }, 405);

  // fila de avisos aos cirurgiões: chamado pelo agendador do banco a cada minuto.
  // Não recebe conteúdo de fora: só envia o que o próprio banco colocou na fila.
  const corpoTxt = await req.text();
  let p: any = {};
  try { p = corpoTxt ? JSON.parse(corpoTxt) : {}; } catch { /* corpo vazio */ }
  // webhook do IA365 (assinado com IA365_WEBHOOK_SECRET)
  const assin = req.headers.get("x-ia365-signature") || "";
  if (assin) {
    if (!(await hmacConfere(corpoTxt, assin))) return json({ erro: "assinatura inválida" }, 401);
    try { return json(await webhookIA365(p)); } catch (e) { return json({ erro: String((e as Error).message || e) }, 500); }
  }
  if (p.acao === "preencher_fichas") {
    try { return json(await preencherFichas({ limite: 8 })); } catch (e) { return json({ erro: String((e as Error).message || e) }, 500); }
  }
  if (p.acao === "relatorio_cobranca") {
    try { return json(await relatorioCobranca(false)); } catch (e) { return json({ erro: String((e as Error).message || e) }, 500); }
  }
  if (p.acao === "pesquisa_parados") {
    try { return json(await pesquisaParados({})); } catch (e) { return json({ erro: String((e as Error).message || e) }, 500); }
  }
  // 23/12/2026: junta fichas repetidas do mesmo telefone (agendador diário). Não recebe dados de fora.
  if (p.acao === "unificar_fichas") {
    try { return json(await unificarFichas({ simular: false })); } catch (e) { return json({ erro: String((e as Error).message || e) }, 500); }
  }
  if (p.acao === "reativar_implantes") {
    try { return json(await reativarImplantes({})); } catch (e) { return json({ erro: String((e as Error).message || e) }, 500); }
  }
  if (p.acao === "resumo_diario") {
    try { return json(await resumoDiario(false)); } catch (e) { return json({ erro: String((e as Error).message || e) }, 500); }
  }
  if (p.acao === "reengajar") {
    try { const a = await reengajar({}); let b: any = null; if (!a.fora_do_horario) { try { b = await recuperarFaltosos({}); } catch (e) { b = { erro: String((e as Error).message) }; } } return json({ ...a, faltosos: b }); } catch (e) { return json({ erro: String((e as Error).message || e) }, 500); }
  }
  // (21/12) retomar conversas que ficaram sem resposta enquanto a Bia esteve parada (créditos da Anthropic).
  // Não recebe lista de fora: o próprio sistema escolhe as conversas (paciente esperando há 30 min a 4 dias, conversa com a Bia).
  // {"acao":"retomar_pendentes"} só lista; com "executar":true a Bia responde cada uma (respond_pending), até 15.
  if (p.acao === "retomar_pendentes") {
    try {
      const SRp = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
      const hdrP = { apikey: SRp, Authorization: "Bearer " + SRp };
      const ate = new Date(Date.now() - 30 * 60000).toISOString(), desde = new Date(Date.now() - 4 * 86400000).toISOString();
      const lista: any[] = await fetch(SB_URL + `/rest/v1/funil_whats?select=chat_id,nome,tel8,ultima,ultima_em,humano&ultima_de=eq.user&ultima_em=gte.${desde}&ultima_em=lte.${ate}&order=ultima_em.asc&limit=40`, { headers: hdrP }).then((r) => r.ok ? r.json() : []);
      const pf: any[] = await fetch(SB_URL + "/rest/v1/perfis?select=whatsapp", { headers: hdrP }).then((r) => r.ok ? r.json() : []);
      const fora = new Set(pf.map((x: any) => so8(x.whatsapp)).filter(Boolean));
      const alvo = lista.filter((c) => !c.humano && c.tel8 && !fora.has(c.tel8) && String(c.ultima || "").trim() && !ehFecho(c.ultima)).slice(0, 15);
      const feitos: any[] = [];
      if (p.executar === true) {
        for (const c of alvo) {
          try { await biaRetomaAgora(c.chat_id, "Bia (retomada após parada)"); feitos.push({ nome: c.nome, fim: String(c.tel8).slice(-4), ok: true }); }
          catch (e) { feitos.push({ nome: c.nome, fim: String(c.tel8).slice(-4), ok: false, erro: String((e as Error).message || e).slice(0, 120) }); }
          await new Promise((r) => setTimeout(r, 1500));
        }
      }
      return json({ ok: true, executou: p.executar === true, alvo: alvo.map((c) => ({ nome: c.nome, fim: String(c.tel8).slice(-4), em: c.ultima_em })), feitos });
    } catch (e) { return json({ erro: String((e as Error).message || e) }, 500); }
  }
  if (p.acao === "retomada_horario") {
    try { return json(await retomadaHorario({})); } catch (e) { return json({ erro: String((e as Error).message || e) }, 500); }
  }
  if (p.acao === "aprendizado_diario_passo") {
    try { return json(await aprendizadoDiarioPasso()); } catch (e) { return json({ erro: String((e as Error).message || e) }, 500); }
  }
  if (p.acao === "auditoria_semanal_passo") {
    try { return json(await auditoriaSemanalPasso()); } catch (e) { return json({ erro: String((e as Error).message || e) }, 500); }
  }
  if (p.acao === "sincronizar") {
    // chamado pelo agendador a cada 2 min: traz as conversas recentes do GPT Maker para o site
    // (o gatilho do banco cria a ficha das conversas novas). Não recebe dados de fora.
    try {
      const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
      const lista = await gm(`/workspace/${WORKSPACE}/chats?page=1&pageSize=50`);
      const brutos = (Array.isArray(lista) ? lista : []).filter((c: any) => !c.isGroup && c.channelId && c.agentId !== AGENTE_RESUMO);
      const arr = brutos.map(linhaDoChat);
      const canalDaBia = brutos.find((c: any) => c.agentId === AGENTE_BIA)?.channelId || brutos[0]?.channelId || null;
      const hdrS = { apikey: SR, Authorization: "Bearer " + SR };
      const [pfS, igS] = await Promise.all([
        fetch(SB_URL + "/rest/v1/perfis?select=whatsapp&whatsapp=not.is.null", { headers: hdrS }).then((r) => r.ok ? r.json() : []),
        fetch(SB_URL + "/rest/v1/funil_ignorados?select=id", { headers: hdrS }).then((r) => r.ok ? r.json() : []),
      ]);
      const foraS = new Set<string>([...pfS.map((x: any) => so8(x.whatsapp)), ...igS.map((x: any) => String(x.id).replace(/^k/, ""))]);
      // quando alguém da equipe escreve numa conversa, a Bia sai dela na hora (fica com a equipe até alguém clicar "Devolver para a Bia")
      const ultimaHumana = async (chatId: string) => {
        try {
          const ms = (await gm(`/chat/${encodeURIComponent(chatId)}/messages?page=1&pageSize=30`) || []).map(mensagem).filter(Boolean);
          const env = await dbs(`funil_whats_envios?select=texto&chat_id=eq.${encodeURIComponent(chatId)}&por=in.(avisos@alinhaface,bia@alinhaface,retomada@alinhaface,faltou@alinhaface,pesquisa@alinhaface)&order=em.desc&limit=30`)
            .then((r) => r.ok ? r.json() : []).catch(() => []);
          const auto = new Set((env as any[]).map((x) => String(x.texto || "").trim().slice(0, 120)));
          return ms.filter((m: any) => m.de === "equipe" && m.em && !/^(Lembrete automático|Aviso automático|Funil|Bia \(retomada\)|Bia \(remarcar falta\)|Bia \(pesquisa\))$/.test(String(m.quem || "")) && !auto.has(String(m.texto || "").trim().slice(0, 120)))
            .map((m: any) => Date.parse(m.em)).sort((a: number, b: number) => b - a)[0] || 0;
        } catch { return -1; }
      };
      let assumidas = 0;
      // quem clicou "Devolver para a Bia" manda: mensagens da equipe ANTES da devolução não tiram a Bia de novo
      const devolvidoEm = new Map<string, number>();
      try {
        const dv = await fetch(SB_URL + `/rest/v1/funil_whats?select=chat_id,devolvido_em&devolvido_em=gte.${new Date(Date.now() - 60 * 60000).toISOString()}`, { headers: hdrS }).then((r) => r.ok ? r.json() : []);
        for (const x of dv as any[]) devolvidoEm.set(x.chat_id, Date.parse(x.devolvido_em));
      } catch { /* sem a coluna: segue como antes */ }
      for (const c of arr.filter((c: any) => !c.humano && c.ultima_em && Date.now() - Date.parse(c.ultima_em) < 10 * 60000).slice(0, 15)) {
        if (!c.tel8 || foraS.has(c.tel8)) continue;
        const t = await ultimaHumana(c.chat_id);
        if (t > 0 && Date.now() - t < 10 * 60000 && t > (devolvidoEm.get(c.chat_id) || 0)) {
          try { await gm(`/chat/${encodeURIComponent(c.chat_id)}/start-human`, { method: "PUT" }); c.humano = true; assumidas++; } catch { /* próxima rodada */ }
        }
      }
      // conversa que está com a equipe volta para a Bia quando o paciente está esperando e ninguém da equipe está cuidando:
      //  - ninguém da equipe escreveu nela (ex.: a Bia transferiu e ninguém respondeu): fora do horário da Ana na hora;
      //    no horário da Ana, depois de 30 min sem ninguém assumir
      //  - alguém da equipe escreveu, mas há mais de 12 h (a conversa ficou "presa" com a equipe)
      // Mensagens automáticas do funil (lembretes, régua, avisos) não contam como "alguém da equipe".
      let devolvidas = 0;
      if (arr.some((c: any) => c.humano)) {
        const foraDoHorario = !horarioDaEquipe();
        for (const c of arr) {
          if (!c.humano || !c.tel8 || foraS.has(c.tel8)) continue;               // cirurgiões e contatos ignorados ficam com a equipe
          if (c.ultima_de !== "user" || !c.ultima_em) continue;                   // só paciente esperando
          if (ehFecho(c.ultima)) continue;                                        // "👍/obrigado" não pede resposta
          if (!String(c.ultima || "").trim()) continue;                           // áudio/foto sem texto: a Bia não ouve; o Junior e a Ana são avisados (abaixo)
          const espera = Date.now() - Date.parse(c.ultima_em);
          // regra do Junior (02/12, 21/12: 7 -> 5 min): paciente esperando 5 min sem resposta da equipe -> a Bia assume com base na conversa
          if (espera < 5 * 60000 || espera > 6 * 3600000) continue;
          const t = await ultimaHumana(c.chat_id);
          if (t < 0) continue;                                                    // não deu para conferir
          if (t > Date.parse(c.ultima_em) - 1000) continue;                       // a equipe respondeu depois da última mensagem do paciente
          void foraDoHorario;
          try {
            await gm(`/chat/${encodeURIComponent(c.chat_id)}/stop-human`, { method: "PUT" }); c.humano = false; devolvidas++;
            if (devolvidas <= 5) emSegundoPlano(biaRetoma(c.chat_id, "Bia (retomou sozinha)"));
          } catch { /* tenta na próxima */ }
          if (devolvidas >= 10) break;
        }
      }
      // rede de segurança do presencial: a Bia disse "a secretária vai entrar em contato" e não acionou a intenção
      let presenciais = 0;
      const AT = Deno.env.get("AGENDA_TOKEN") || "";
      const dezMin = Date.now() - 10 * 60000;
      for (const c of arr) {
        if (!AT || c.ultima_de !== "assistant" || !c.ultima_em || Date.parse(c.ultima_em) < dezMin) continue;
        const disseSecretaria = /secret[aá]ria/i.test(c.ultima) && /(contato|chamar|ligar|falar com voc)/i.test(c.ultima);
        // a Bia tentou encaminhar o presencial e a intenção falhou ("não consegui encaminhar", "falha no sistema")
        const falhou = /(n[aã]o consegui (encaminhar|registrar)|falha no sistema|sistema (ainda )?n[aã]o conseguiu|erro no sistema)/i.test(c.ultima)
          && /(presencial|unidade|secret[aá]ria|encaminh)/i.test(c.ultima);
        if (!disseSecretaria && !falhou) continue;
        const hdr = { apikey: SR, Authorization: "Bearer " + SR };
        const fichas = await fetch(SB_URL + `/rest/v1/funil_pacientes?select=id&dados->>telefone=like.*${c.tel8}`, { headers: hdr }).then((r) => r.ok ? r.json() : []);
        const ids = fichas.map((x: any) => x.id);
        if (ids.length) {
          const desde = new Date(Date.now() - 24 * 3600000).toISOString();
          const ja = await fetch(SB_URL + `/rest/v1/funil_avisos_medico?select=id&tipo=eq.presencial&criado_em=gte.${desde}&paciente_id=in.(${ids.map((i: string) => '"' + i + '"').join(",")})`, { headers: hdr }).then((r) => r.ok ? r.json() : []);
          if (ja.length) continue;
        }
        try {
          const rr = await fetch(SB_URL + "/functions/v1/agenda", { method: "POST", headers: { "Content-Type": "application/json", "x-agenda-token": AT },
            body: JSON.stringify({ acao: "presencial_auto", chat_id: c.chat_id, telefone: c.telefone }) });
          const jr: any = await rr.json().catch(() => ({}));
          presenciais++;
          if (falhou) {
            // a paciente ouviu que deu erro: avisa que deu certo (ou deixa para a equipe se não deu)
            if (jr?.ok && !jr?.ja_enviado && jr?.medico) {
              const texto = "Pronto, " + (String(c.nome || "").split(/\s+/)[0] || "tudo certo") + "! Consegui passar seu caso para o " + jr.medico
                + ". A secretária dele vai entrar em contato para marcar o melhor dia e horário da sua consulta presencial. 😊";
              await gm(`/chat/${encodeURIComponent(c.chat_id)}/send-message`, { method: "POST", body: JSON.stringify({ message: texto }) });
              await dbs("funil_whats_envios", { method: "POST", headers: { Prefer: "return=minimal" },
                body: JSON.stringify({ chat_id: c.chat_id, texto, por: "bia@alinhaface", por_nome: "Bia (correção automática)" }) });
            } else {
              await rpc("abrir_alerta", { p_tipo: "bia_frase", p_chave: "falha-presencial:" + c.chat_id + ":" + c.ultima_em,
                p_titulo: "Bia não conseguiu encaminhar o presencial de " + (c.nome || "paciente") + " — encaminhe pelo funil",
                p_detalhe: c.ultima, p_chat: c.chat_id });
            }
          }
        } catch { /* tenta de novo na próxima rodada */ }
      }
      // a Bia não soube responder e disse que vai passar para a equipe: avisa o Junior e a Ana no WhatsApp (1 vez por conversa a cada 6 h)
      try {
        const TRANSF = /(vou (te )?(passar|transferir|encaminhar)[^.]{0,40}(ana|equipe|time|atendente|algu[eé]m)|j[aá] te transferi|vou chamar a (ana|equipe)|a equipe (j[aá] )?(vai|vai te) (responder|retornar))/i;
        for (const c of arr) {
          if (c.ultima_de !== "assistant" || !c.ultima_em || Date.now() - Date.parse(c.ultima_em) > 5 * 60000) continue;
          if (!c.tel8 || foraS.has(c.tel8) || !TRANSF.test(String(c.ultima || ""))) continue;
          const novo = await rpc("abrir_alerta", { p_tipo: "transferencia", p_chave: "transf:" + c.chat_id + ":" + new Date().toISOString().slice(0, 10) + ":" + Math.floor(new Date().getUTCHours() / 6),
            p_titulo: "Bia passou " + (c.nome || "paciente") + " para a equipe", p_detalhe: c.ultima, p_chat: c.chat_id });
          if (novo) await avisarJuniorAna("🙋 *A Bia passou um paciente para a equipe*\nPaciente: " + (c.nome || "sem nome") + " · (" + c.tel8.slice(0, 4) + "-" + c.tel8.slice(4) + ")"
            + "\nÚltima mensagem da Bia: \"" + String(c.ultima).slice(0, 200) + "\"\nResponda pelo painel: https://funil-alinhaface.pages.dev/painel.html");
        }
      } catch (e) { console.log("transferencia: erro", String(e)); }
      // a Bia mandou a APRESENTAÇÃO de contato novo para quem já é paciente (tem ficha andando): avisa o Junior e a Ana na hora
      try {
        const APRES = /obrigad[oa] pelo seu contato com a alinha face/i;
        const hdrA = { apikey: SR, Authorization: "Bearer " + SR };
        for (const c of arr) {
          if (c.ultima_de !== "assistant" || !c.ultima_em || Date.now() - Date.parse(c.ultima_em) > 5 * 60000) continue;
          if (!c.tel8 || foraS.has(c.tel8) || !APRES.test(String(c.ultima || ""))) continue;
          const fr = await fetch(SB_URL + `/rest/v1/funil_pacientes?select=id,dados&dados->>telefone=like.*${c.tel8}&limit=1`, { headers: hdrA }).then((r) => r.ok ? r.json() : []);
          const d = fr[0]?.dados; if (!d) continue;
          const antiga = d.criadoEm && Date.now() - Date.parse(d.criadoEm) > 2 * 86400000;
          if (!antiga && ["", "novo", "triagem"].includes(String(d.etapa || ""))) continue;
          const novo = await rpc("abrir_alerta", { p_tipo: "bia_frase", p_chave: "apresentacao:" + c.chat_id + ":" + new Date().toISOString().slice(0, 10),
            p_titulo: "Bia tratou " + (c.nome || "paciente") + " como contato novo — responda pelo funil", p_detalhe: c.ultima, p_chat: c.chat_id });
          if (novo) await avisarJuniorAna("⚠️ *A Bia tratou uma paciente da casa como contato novo*\nPaciente: " + (d.nome || c.nome || "sem nome") + " · (" + c.tel8.slice(0, 4) + "-" + c.tel8.slice(4) + ")"
            + (d.proximaAcao ? "\nNa ficha: " + String(d.proximaAcao).slice(0, 120) : "")
            + "\nEla mandou a apresentação padrão. Responda você pelo painel: https://funil-alinhaface.pages.dev/painel.html");
        }
      } catch (e) { console.log("apresentacao: erro", String(e)); }
      // paciente mandou ÁUDIO: a Bia não ouve áudio. Avisa o Junior e a Ana no WhatsApp para ouvirem e tocarem o assunto (1 vez por áudio)
      try {
        for (const c of arr) {
          if (c.ultima_de !== "user" || !c.ultima_em || Date.now() - Date.parse(c.ultima_em) > 10 * 60000) continue;
          if (!c.tel8 || foraS.has(c.tel8) || String(c.ultima || "").trim()) continue;   // só mensagem sem texto
          const ms = (await gm(`/chat/${encodeURIComponent(c.chat_id)}/messages?page=1&pageSize=8`) || []).map(mensagem).filter(Boolean)
            .filter((m: any) => m.em).sort((a: any, b: any) => Date.parse(a.em) - Date.parse(b.em));
          const ult = ms[ms.length - 1];
          if (!ult || ult.de !== "paciente" || !(String(ult.tipo || "").toUpperCase() === "AUDIO" || ult.audio)) continue;
          const novo = await rpc("abrir_alerta", { p_tipo: "audio", p_chave: "audio:" + c.chat_id + ":" + (ult.id || ult.em),
            p_titulo: "Áudio de " + (c.nome || "paciente") + " — ouvir e responder", p_detalhe: "Paciente mandou áudio", p_chat: c.chat_id });
          if (novo) await avisarJuniorAna("🎤 *Paciente mandou áudio*\nPaciente: " + (c.nome || "sem nome") + " · (" + c.tel8.slice(0, 4) + "-" + c.tel8.slice(4) + ")"
            + "\nA Bia não ouve áudio. Ouçam e toquem o assunto pelo painel: https://funil-alinhaface.pages.dev/painel.html");
        }
      } catch (e) { console.log("audio: erro", String(e)); }
      // (21/12) a Bia vazou texto interno de ferramenta ("[Ferramenta ... resultado não recebido]") — casos Felipe 0532 e Lucimara 8826:
      // avisa o Junior e a Ana na hora, porque o paciente pode ter recebido confirmação de algo que não aconteceu
      try {
        const VAZOU = /(\[ferramenta|resultado n[aã]o recebido|chamada com (data|campos|os dados|par[aâ]metros))/i;
        for (const c of arr) {
          if (c.ultima_de !== "assistant" || !c.ultima_em || Date.now() - Date.parse(c.ultima_em) > 15 * 60000) continue;
          if (!c.tel8 || !VAZOU.test(String(c.ultima || ""))) continue;
          const novo = await rpc("abrir_alerta", { p_tipo: "bia_frase", p_chave: "vazou:" + c.chat_id + ":" + c.ultima_em,
            p_titulo: "Bia mandou texto interno para " + (c.nome || "paciente") + " — conferir agenda", p_detalhe: c.ultima, p_chat: c.chat_id });
          if (novo) await avisarJuniorAna("🚨 *A Bia mandou texto interno da ferramenta para o paciente*\nPaciente: " + (c.nome || "sem nome") + " · (" + c.tel8.slice(0, 4) + "-" + c.tel8.slice(4) + ")"
            + "\nA agenda pode NÃO ter registrado o que ela confirmou (marcar/desmarcar). Confiram a ficha e falem com o paciente: https://funil-alinhaface.pages.dev/painel.html");
        }
      } catch (e) { console.log("vazou: erro", String(e)); }
      // (21/12, regra do Junior — caso Silva 9108) paciente avisou que o exame ficou pronto ou mandou login/senha do laboratório:
      // avisa o Junior e a Ana com o cirurgião que pediu o exame, para repassarem o acesso
      try {
        const EXAME = /(exame|resultado|laudo|tomografia|tomo\b|resson[aâ]ncia|raio[ -]?x|rx\b|panor[aâ]mica)/i;
        const PRONTO = /(pront[oa]s?|sa[ií](u|ram)|fiz\b|fez\b|feitos?\b|fizemos|cheg(ou|aram)|j[aá] tenho|retirei|peguei|liberad[oa]s?|dispon[ií]ve(l|is))/i;
        const ACESSO = /(senha|login|usu[aá]rio|protocolo|c[oó]digo de acesso)/i;
        const hdrX = { apikey: SR, Authorization: "Bearer " + SR };
        for (const c of arr) {
          if (c.ultima_de !== "user" || !c.ultima_em || Date.now() - Date.parse(c.ultima_em) > 10 * 60000) continue;
          if (!c.tel8 || foraS.has(c.tel8)) continue;
          const t = String(c.ultima || "");
          const pronto = EXAME.test(t) && PRONTO.test(t), acesso = ACESSO.test(t);
          if (!pronto && !acesso) continue;
          const fr = await fetch(SB_URL + `/rest/v1/funil_pacientes?select=id,dados,cirurgiao_email&dados->>telefone=like.*${c.tel8}&order=atualizado_em.desc&limit=1`, { headers: hdrX }).then((r) => r.ok ? r.json() : []);
          const f = fr[0];
          if (acesso && !pronto && !f) continue;                                   // "senha" solta de quem não é paciente: ignora
          let cir = "";
          if (f?.cirurgiao_email) {
            const pf = await fetch(SB_URL + `/rest/v1/perfis?select=nome&email=eq.${encodeURIComponent(f.cirurgiao_email)}&limit=1`, { headers: hdrX }).then((r) => r.ok ? r.json() : []);
            cir = pf[0]?.nome || f.cirurgiao_email;
          }
          const tipo = acesso ? "acesso" : "pronto";
          const novo = await rpc("abrir_alerta", { p_tipo: "exame_pronto", p_chave: "exame-" + tipo + ":" + c.chat_id + ":" + new Date().toISOString().slice(0, 10),
            p_titulo: (acesso ? "Acesso do exame de " : "Exame pronto de ") + (f?.dados?.nome || c.nome || "paciente") + (cir ? " — repassar para " + cir : ""),
            p_detalhe: acesso ? "Paciente mandou o acesso do laboratório (ver na conversa)" : t.slice(0, 300), p_chat: c.chat_id, p_paciente: f?.id || null });
          if (novo) await avisarJuniorAna((acesso ? "🔑 *Paciente mandou o acesso do exame*" : "🧪 *Paciente avisou que o exame ficou pronto*")
            + "\nPaciente: " + (f?.dados?.nome || c.nome || "sem nome") + " · (" + c.tel8.slice(0, 4) + "-" + c.tel8.slice(4) + ")"
            + (cir ? "\nCirurgião que pediu: " + cir : "")
            + (acesso ? "\nO login/senha está na conversa. Repassem para o cirurgião analisar." : "\nMensagem: \"" + t.slice(0, 200) + "\"\nA Bia já pediu o login e a senha do laboratório.")
            + "\nPainel: https://funil-alinhaface.pages.dev/painel.html");
        }
      } catch (e) { console.log("exame_pronto: erro", String(e)); }
      // (21/12) Bia PARADA: 2 ou mais pacientes esperando resposta dela ao mesmo tempo (ex.: créditos da Anthropic acabaram, 19–20/12)
      try {
        const esperando = arr.filter((c: any) => !c.humano && c.tel8 && !foraS.has(c.tel8) && c.ultima_de === "user" && c.ultima_em
          && String(c.ultima || "").trim() && !ehFecho(c.ultima)
          && Date.now() - Date.parse(c.ultima_em) > 8 * 60000 && Date.now() - Date.parse(c.ultima_em) < 3 * 3600000);
        if (esperando.length >= 2) {
          const bloco = new Date().toISOString().slice(0, 13).replace(/T(\d\d)/, (_m: string, h: string) => "T" + String(Math.floor(+h / 3) * 3).padStart(2, "0"));
          const novo = await rpc("abrir_alerta", { p_tipo: "bia_parada", p_chave: "bia_parada:" + bloco,
            p_titulo: "Bia parada: " + esperando.length + " pacientes sem resposta", p_detalhe: esperando.map((c: any) => c.nome || c.tel8).join(", "), p_chat: null });
          void novo;   // (23/12, pedido do Junior) sem mensagem no WhatsApp: fica só o alerta no painel
        }
      } catch (e) { console.log("bia_parada: erro", String(e)); }
      // régua do exame (071): o paciente respondeu à pergunta do exame → marca na ficha (a régua para) e avisa o Junior e a Ana.
      // A Bia já responde com a solução do motivo, pelo comportamento dela.
      try {
        const hdrE = { apikey: SR, Authorization: "Bearer " + SR, "Content-Type": "application/json", "x-origem": "Sistema do WhatsApp (régua do exame)" };
        const recentes = arr.filter((c: any) => c.tel8 && c.ultima_em && Date.now() - Date.parse(c.ultima_em) < 15 * 60000);
        if (recentes.length) {
          const fr: any[] = await fetch(SB_URL + "/rest/v1/funil_pacientes?select=id,dados&dados->reguaExame->>d4=not.is.null&dados->reguaExame->>respondeu=is.null&limit=300", { headers: hdrE }).then((r) => r.ok ? r.json() : []);
          const T = new Map<string, any>(); for (const f of fr) { const t8 = so8(f.dados?.telefone); if (t8) T.set(t8, f); }
          for (const c of recentes) {
            const f = T.get(c.tel8); if (!f) continue;
            const rg = f.dados.reguaExame || {};
            const envio = Math.max(...["d4_em", "d7_em", "d14_em"].map((k) => Date.parse(rg[k] || "") || 0));
            if (!envio || Date.parse(c.ultima_em) <= envio + 30000) continue;
            const ms = (await gm(`/chat/${encodeURIComponent(c.chat_id)}/messages?page=1&pageSize=10`) || []).map(mensagem).filter(Boolean);
            const resp = ms.filter((m: any) => m.de === "paciente" && m.em && Date.parse(m.em) > envio + 30000).sort((a: any, b: any) => Date.parse(a.em) - Date.parse(b.em));
            if (!resp.length) continue;
            const agoraE = new Date().toISOString();
            const texto = resp.map((m: any) => String(m.texto || "").trim() || "[" + String(m.tipo || "mídia").toLowerCase() + "]").join(" / ").slice(0, 300);
            const novoD = { ...f.dados, atualizadoEm: agoraE, reguaExame: { ...rg, respondeu: agoraE, resposta: texto },
              historico: [...(Array.isArray(f.dados.historico) ? f.dados.historico : []), { data: agoraE.slice(0, 10), por: "Bia", texto: "Respondeu à pergunta do exame: " + texto }] };
            await fetch(SB_URL + "/rest/v1/funil_pacientes?id=eq." + encodeURIComponent(f.id), { method: "PATCH", headers: { ...hdrE, Prefer: "return=minimal" }, body: JSON.stringify({ dados: novoD }) });
            const motivo: Record<string, string> = { "1": "valor do exame", "2": "plano/autorização", "3": "não sabe onde fazer", "4": "falta de tempo", "5": "já fez o exame", "6": "outro motivo" };
            const n1 = (texto.match(/^\s*([1-6])\b/) || [])[1];
            await avisarJuniorAna("📋 *Paciente respondeu sobre o exame*\nPaciente: " + (f.dados.nome || c.nome || "sem nome") + " · (" + c.tel8.slice(0, 4) + "-" + c.tel8.slice(4) + ")"
              + "\nResposta: \"" + texto + "\"" + (n1 ? " → " + motivo[n1] : "")
              + "\nA Bia já está ajudando com a solução; vale acompanhar: https://funil-alinhaface.pages.dev/painel.html");
          }
        }
      } catch (e) { console.log("regua_exame: erro", String(e)); }
      // pergunta de paciente sem resposta há 24h numa conversa "com a equipe": devolve para a Bia responder e avisa o Junior e a Ana
      try {
        const hdrH = { apikey: SR, Authorization: "Bearer " + SR, "Content-Type": "application/json" };
        const de = new Date(Date.now() - 7 * 86400000).toISOString(), ate = new Date(Date.now() - 24 * 3600000).toISOString();
        const hs: any[] = await fetch(SB_URL + `/rest/v1/funil_whats?select=chat_id,tel8,nome,ultima,ultima_em&humano=is.true&ultima_de=eq.user&ultima_em=gte.${de}&ultima_em=lte.${ate}&order=ultima_em.desc&limit=20`, { headers: hdrH }).then((r) => r.ok ? r.json() : []);
        let feitas = 0;
        for (const h of hs) {
          if (feitas >= 5) break;
          if (!h.tel8 || foraS.has(h.tel8) || !String(h.ultima || "").trim()) continue;   // áudio/foto: fica com a equipe (já tem alerta próprio)
          const u = String(h.ultima).trim(); if (ehFecho(u) || (u.length < 12 && !u.includes("?"))) continue;   // "ok", "obrigado"... não precisa de resposta
          const novo = await rpc("abrir_alerta", { p_tipo: "sem_resposta", p_chave: "sem_resposta_24h:" + h.chat_id + ":" + h.ultima_em,
            p_titulo: (h.nome || "Paciente") + " ficou 24h sem resposta — devolvido para a Bia", p_detalhe: h.ultima, p_chat: h.chat_id });
          if (!novo) continue;
          const id = encodeURIComponent(h.chat_id);
          await gm(`/chat/${id}/stop-human`, { method: "PUT" });
          await fetch(SB_URL + "/rest/v1/funil_whats?chat_id=eq." + id, { method: "PATCH", headers: { ...hdrH, Prefer: "return=minimal" }, body: JSON.stringify({ humano: false, devolvido_em: new Date().toISOString() }) });
          emSegundoPlano(biaRetoma(h.chat_id, "Bia (24h sem resposta)"));
          await avisarJuniorAna("⏰ *Paciente ficou 24h sem resposta*\nPaciente: " + (h.nome || "sem nome") + " · (" + h.tel8.slice(0, 4) + "-" + h.tel8.slice(4) + ")"
            + "\nÚltima mensagem: \"" + String(h.ultima).slice(0, 200) + "\"\nA conversa estava com a equipe; devolvi para a Bia responder. Se preferir assumir, é pelo painel: https://funil-alinhaface.pages.dev/painel.html");
          feitas++;
        }
      } catch (e) { console.log("sem_resposta_24h: erro", String(e)); }
      // lead que VOLTOU: conversa antiga (2+ dias) em que o paciente mandou de novo o quiz do site ou a mensagem do anúncio.
      // Marca na ficha e põe na Rotina da Ana (a Bia já responde retomando de onde parou, pelo comportamento dela).
      let voltaram = 0;
      try {
        const REVOLTA = /acabei de preencher|quero saber mais|tenho interesse|gostaria de (saber mais|agendar|uma avalia)|oportunidade do 13|vi (o|seu) an[uú]ncio/i;
        const hdrV = { apikey: SR, Authorization: "Bearer " + SR, "Content-Type": "application/json", "x-origem": "Sistema do WhatsApp (lead voltou)" };
        const hojeV = new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10);
        const cand = arr.filter((c: any) => c.tel8 && !foraS.has(c.tel8) && c.ultima_em && Date.now() - Date.parse(c.ultima_em) < 6 * 60000
          && c.criado_em && Date.now() - Date.parse(c.criado_em) > 2 * 86400000).slice(0, 8);
        for (const c of cand) {
          const ms = (await gm(`/chat/${encodeURIComponent(c.chat_id)}/messages?page=1&pageSize=30`) || []).map(mensagem).filter(Boolean)
            .filter((m: any) => m.em).sort((a: any, b: any) => Date.parse(a.em) - Date.parse(b.em));
          const pac = ms.filter((m: any) => m.de === "paciente");
          const k = pac.findIndex((m: any) => Date.now() - Date.parse(m.em) < 10 * 60000 && REVOLTA.test(m.texto || ""));
          if (k < 1) continue;                                                    // precisa ter conversa antes
          if (Date.parse(pac[k].em) - Date.parse(pac[k - 1].em) < 2 * 86400000) continue;
          const fr = await fetch(SB_URL + `/rest/v1/funil_pacientes?select=id,dados&dados->>telefone=like.*${c.tel8}&limit=1`, { headers: hdrV }).then((r) => r.ok ? r.json() : []);
          const f = fr[0]; if (!f) continue;
          const d = f.dados || {};
          if (d.voltouEm === hojeV) continue;
          const dias = Math.round((Date.parse(pac[k].em) - Date.parse(pac[k - 1].em)) / 86400000);
          d.voltouEm = hojeV;
          if (d.etapa === "perdido") d.etapa = "triagem";
          d.proximaAcao = "Lead voltou (clicou de novo depois de " + dias + " dias): acompanhar a conversa com a Bia";
          d.dataProximaAcao = hojeV;
          d.historico = (Array.isArray(d.historico) ? d.historico : []).concat([{ data: hojeV, texto: "Lead voltou: mandou de novo o quiz/anúncio depois de " + dias + " dias parado" }]).slice(-60);
          d.atualizadoEm = new Date().toISOString();
          await fetch(SB_URL + `/rest/v1/funil_pacientes?id=eq.${encodeURIComponent(f.id)}`, { method: "PATCH", headers: hdrV, body: JSON.stringify({ dados: d }) });
          voltaram++;
        }
      } catch (e) { console.log("voltaram: erro", String(e)); }
      if (arr.length) {
        const r = await fetch(SB_URL + "/rest/v1/funil_whats?on_conflict=chat_id", {
          method: "POST",
          headers: { apikey: SR, Authorization: "Bearer " + SR, "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" },
          body: JSON.stringify(arr),
        });
        if (!r.ok) return json({ erro: "banco: " + (await r.text()).slice(0, 200) }, 500);
      }
      let vigia: unknown = null;
      try { vigia = await vigiar(arr.map((c: any, i: number) => (i === 0 ? { ...c, canal: canalDaBia } : c)), foraS); } catch (e) { vigia = { erro: String((e as Error).message || e).slice(0, 200) }; }
      return json({ ok: true, conversas: arr.length, assumidas_pela_equipe: assumidas, devolvidas_para_bia: devolvidas, presenciais_automaticos: presenciais, leads_voltaram: voltaram, vigia });
    } catch (e) { return json({ erro: String((e as Error).message || e) }, 500); }
  }
  if (p.acao === "gastos_meta") {
    // chamado pelo agendador: só lê o gasto no Meta e grava no banco. Não recebe dados de fora além do número de dias.
    try { return json(await gastosMeta(Number(p.dias) || 3)); } catch (e) { return json({ erro: String((e as Error).message || e) }, 500); }
  }
  if (p.acao === "comercial_resumo") {
    // agendador (terças e quintas): manda o resumo para o WhatsApp do gerente comercial cadastrado em funil_config
    try { return json(await resumoComercial()); } catch (e) { return json({ erro: String((e as Error).message || e) }, 500); }
  }
  if (p.acao === "comercial" && p.k) {
    // página do relatório comercial aberta pelo link secreto (sem login)
    const ch = await chaveComercial();
    if (!ch || String(p.k) !== ch) return json({ erro: "link inválido" }, 403);
    try { return json(await relatorioComercial()); } catch (e) { return json({ erro: String((e as Error).message || e) }, 500); }
  }
  if (p.acao === "relatorio_semanal") {
    // agendador (segunda 8h): resumo da saúde do sistema no WhatsApp do diretor
    try { return json(await relatorioSemanal(p.teste === true)); } catch (e) { return json({ erro: String((e as Error).message || e) }, 500); }
  }
  if (p.acao === "processar_avisos") {
    try { return json(await processarAvisos()); } catch (e) { return json({ erro: String((e as Error).message || e) }, 500); }
  }

  let auth = req.headers.get("Authorization") || "";
  SB_KEY = req.headers.get("apikey") || SB_KEY;   // a chave pública que o site já manda
  const u = await fetch(SB_URL + "/auth/v1/user", { headers: { apikey: SB_KEY, Authorization: auth } });
  if (!u.ok) return json({ erro: "faça login de novo" }, 401);
  const eu = await u.json();
  // teleconsulta: o cirurgião também usa (o banco só deixa ele ver as salas dele)
  const livre = p.acao === "transcrever" || p.acao === "resumir";
  if (!livre) {
    const adm = await rest(auth, "rpc/eh_admin", { method: "POST", body: "{}" });
    if (!adm.ok || (await adm.json()) !== true) {
      // comercial (Joaquim): só a conversa de um paciente que ele já enxerga no funil
      // secretária (Jéssica Vidal): também usa a Análise da IA
      const secIA = p.acao === "analise_ia" && await rest(auth, "rpc/eh_secretaria", { method: "POST", body: "{}" }).then(async (r) => r.ok && (await r.json()) === true).catch(() => false);
      if (!secIA && !(await podeComercial(auth, p))) return json({ erro: "só administradores" }, 403);
      auth = "Bearer " + SRK();
      SB_KEY = SRK();
    }
  }

  try {
    switch (p.acao) {
      case "atualizar": {
        const paginas = Math.min(Math.max(Number(p.paginas) || 1, 1), 30);
        let total = 0;
        for (let pg = 1; pg <= paginas; pg++) {
          const lista = await gm(`/workspace/${WORKSPACE}/chats?page=${pg}&pageSize=100`);
          const arr = Array.isArray(lista) ? lista : [];
          await gravarChats(auth, arr.filter((c: any) => !c.isGroup && c.channelId && c.agentId !== AGENTE_RESUMO).map(linhaDoChat));
          total += arr.length;
          if (arr.length < 100) break;
        }
        return json({ ok: true, total });
      }
      case "mensagens": {
        if (!p.chatId) return json({ erro: "falta chatId" }, 400);
        const pg = Math.max(Number(p.pagina) || 1, 1);
        // IA365 (desde 01/12) + histórico antigo do GPT Maker (conversas que vieram de lá), em ordem cronológica
        let lista: any[] = [];
        try { lista = await gm(`/chat/${encodeURIComponent(p.chatId)}/messages?page=${pg}&pageSize=50`); } catch { lista = []; }
        // ids do IA365: "5511…@s.whatsapp.net" ou "123…@lid"; o resto é conversa antiga do GPT Maker
        const doIA365 = (id: string) => /^\d+@(s\.whatsapp\.net|lid)$/.test(id);
        const velhos = [String(p.chatId), ...(Array.isArray(p.velhos) ? p.velhos.map(String) : [])]
          .filter((id, i, a) => id && !doIA365(id) && a.indexOf(id) === i).slice(0, 3);
        let antigas: any[] = [];
        for (const id of velhos) {
          try { const v = await gmVelho(`/chat/${encodeURIComponent(id)}/messages?page=${pg}&pageSize=50`); if (Array.isArray(v)) antigas.push(...v); } catch { /* sem histórico antigo */ }
        }
        const vistos = new Set<string>();
        const arr: any[] = [...antigas, ...(Array.isArray(lista) ? lista : [])].map(mensagem).filter(Boolean)
          .filter((m: any) => { const k = String(m.de) + "|" + String(m.texto || "").trim().slice(0, 80) + "|" + String(m.em || "").slice(0, 16); if (vistos.has(k)) return false; vistos.add(k); return true; })
          .sort((a: any, b: any) => String(a.em || "").localeCompare(String(b.em || "")));
        lista = [...antigas, ...(Array.isArray(lista) ? lista : [])];
        // troca o nome do dono da chave pelo nome de quem enviou pelo site
        try {
          const ev = await rest(auth, "funil_whats_envios?select=texto,por_nome,em&order=em.desc&limit=300&chat_id=eq." + encodeURIComponent(p.chatId));
          const envios: any[] = ev.ok ? await ev.json() : [];
          const usados = new Set<number>();
          for (const m of arr) {
            if (m.de !== "equipe" || !m.em) continue;
            const t = new Date(m.em).getTime();
            const i = envios.findIndex((e, k) => !usados.has(k) && Math.abs(new Date(e.em).getTime() - t) < 180000 &&
              (String(e.texto || "").trim() === String(m.texto || "").trim() || m.imagem || m.documento));
            if (i >= 0) { usados.add(i); m.quem = envios[i].por_nome; }
          }
        } catch { /* segue com o nome do GPT Maker */ }
        return json({ ok: true, mensagens: arr, temMais: lista.length >= 45 });
      }
      case "enviar": {
        const texto = String(p.texto || "").trim();
        if (!p.chatId || !texto) return json({ erro: "falta conversa ou texto" }, 400);
        if (texto.length > 4000) return json({ erro: "mensagem longa demais" }, 400);
        const id = encodeURIComponent(p.chatId);
        await ia365(await telDoChat(auth, p.chatId), { manual: true, type: "text", text: texto.slice(0, 4000), pauseAI: true, authorName: String(eu.email || "Equipe") });
        await registrarEnvio(auth, p.chatId, texto, eu.email);
        await rest(auth, "funil_whats?chat_id=eq." + id, {
          method: "PATCH",
          body: JSON.stringify({
            humano: true, ultima: texto.replace(/\s+/g, " ").slice(0, 160), ultima_de: "assistant",
            ultima_em: new Date().toISOString(), visto_em: new Date().toISOString(), visto_por: eu.email,
          }),
        });
        return json({ ok: true });
      }
      case "arquivo": {
        const url = String(p.url || "");
        if (!p.chatId || !url) return json({ erro: "falta conversa ou arquivo" }, 400);
        if (!url.startsWith(SB_URL + "/storage/v1/object/sign/envios/")) return json({ erro: "arquivo fora do lugar permitido" }, 400);
        const id = encodeURIComponent(p.chatId);
        const legenda = String(p.legenda || "").trim().slice(0, 1000);
        const telA = await telDoChat(auth, p.chatId);
        if (p.tipo === "documento") {
          await ia365(telA, { manual: true, pauseAI: true, type: "document", mediaUrl: url, fileName: String(p.nome || "documento.pdf").slice(0, 120), caption: legenda || undefined });
        } else {
          await ia365(telA, { manual: true, pauseAI: true, type: "image", mediaUrl: url, caption: legenda || undefined });
        }
        await registrarEnvio(auth, p.chatId, legenda || String(p.nome || "arquivo"), eu.email);
        await rest(auth, "funil_whats?chat_id=eq." + id, {
          method: "PATCH",
          body: JSON.stringify({
            humano: true, ultima: (p.tipo === "documento" ? "📄 " : "📷 ") + (legenda || p.nome || "arquivo").replace(/\s+/g, " ").slice(0, 150),
            ultima_de: "assistant", ultima_em: new Date().toISOString(), visto_em: new Date().toISOString(), visto_por: eu.email,
          }),
        });
        return json({ ok: true });
      }
      case "iniciar": {
        let tel = String(p.telefone || "").replace(/\D/g, "");
        const texto = String(p.texto || "").trim();
        if (tel.length === 10 || tel.length === 11) tel = "55" + tel;
        if (tel.length < 12 || !texto) return json({ erro: "falta telefone ou mensagem" }, 400);
        await ia365Texto(tel, texto);
        const cw = await rest(auth, "funil_whats?select=chat_id&tel8=eq." + tel.slice(-8) + "&limit=1");
        const chatId: string | null = cw.ok ? ((await cw.json())[0]?.chat_id || null) : null;
        if (chatId) await registrarEnvio(auth, chatId, texto, eu.email);
        return json({ ok: true, chatId });
      }
      case "transcrever": {
        const sala = String(p.sala || ""), caminho = String(p.caminho || "");
        if (!/^[0-9a-f-]{36}$/i.test(sala) || !caminho.startsWith("tele/" + sala + "/")) return json({ erro: "trecho inválido" }, 400);
        const rr = await rest(auth, "funil_teleconsultas?select=id,consentimento,transcricao&id=eq." + sala);
        const linha = rr.ok ? (await rr.json())[0] : null;
        if (!linha) return json({ erro: "sala não encontrada" }, 404);
        // sem a autorização do paciente, só vale o áudio que tem apenas a voz do médico
        const soMedico = linha.consentimento !== true || /^(true|1|sim)$/i.test(String(p.soMedico || ""));
        if (linha.consentimento !== true && !/^(true|1|sim)$/i.test(String(p.soMedico || ""))) return json({ erro: "paciente não autorizou a gravação" }, 403);
        // link temporário do áudio, assinado com o login de quem pediu
        const sg = await fetch(SB_URL + "/storage/v1/object/sign/anexos/" + caminho, {
          method: "POST", headers: { apikey: SB_KEY, Authorization: auth, "Content-Type": "application/json" },
          body: JSON.stringify({ expiresIn: 3600 }),
        });
        if (!sg.ok) return json({ erro: "não achei o áudio" }, 404);
        const url = SB_URL + "/storage/v1" + (await sg.json()).signedURL;
        // transcrição pelo Whisper (OpenAI). O GPT Maker não é mais usado (07/12, decisão do Junior)
        let texto = "";
        if (Deno.env.get("OPENAI_API_KEY")) {
          const au = await fetch(url);
          if (!au.ok) return json({ erro: "não consegui baixar o áudio" }, 502);
          const blob = await au.blob();
          const fd = new FormData();
          fd.append("file", new File([blob], caminho.split("/").pop() || "trecho.webm", { type: blob.type || "audio/webm" }));
          fd.append("model", "whisper-1"); fd.append("language", "pt");
          const tw = await fetch("https://api.openai.com/v1/audio/transcriptions", { method: "POST", headers: { Authorization: "Bearer " + Deno.env.get("OPENAI_API_KEY") }, body: fd });
          const jw: any = await tw.json().catch(() => ({}));
          if (tw.ok) texto = String(jw?.text || "").trim();
        }
        if (!Deno.env.get("OPENAI_API_KEY")) return json({ erro: "transcrição indisponível: falta o segredo OPENAI_API_KEY (o áudio fica guardado)" }, 503);
        if (!texto) return json({ erro: "a transcrição não ficou pronta (o áudio fica guardado)" }, 504);   // áudio NÃO é apagado
        // transcrito: apaga o áudio do Storage (como antes)
        await fetch(SB_URL + "/storage/v1/object/anexos/" + caminho, { method: "DELETE", headers: { apikey: SB_KEY, Authorization: auth } });
        if (!texto) return json({ erro: "a transcrição não ficou pronta" }, 504);
        if (/não foi possível transcrever/i.test(texto)) texto = "[trecho sem fala reconhecível]";
        const n = (caminho.match(/\/(\d+)\.\w+$/) || [])[1] || "?";
        const nova = ((linha.transcricao || "") + "\n\n[Trecho " + n + (soMedico ? " · só a voz do médico" : "") + "]\n" + texto).trim();
        await rest(auth, "funil_teleconsultas?id=eq." + sala, { method: "PATCH", body: JSON.stringify({ transcricao: nova }) });
        return json({ ok: true, caracteres: texto.length });
      }
      case "resumir": {
        const sala = String(p.sala || "");
        if (!/^[0-9a-f-]{36}$/i.test(sala)) return json({ erro: "sala inválida" }, 400);
        const rr = await rest(auth, "funil_teleconsultas?select=id,transcricao,paciente_nome&id=eq." + sala);
        const linha = rr.ok ? (await rr.json())[0] : null;
        if (!linha) return json({ erro: "sala não encontrada" }, 404);
        const tr = String(linha.transcricao || "").trim();
        if (tr.length < 40) return json({ erro: "transcrição vazia ou curta demais para resumir" }, 400);
        const nomeRes = "RS" + sala.replace(/-/g, "").slice(0, 12) + Date.now();
        const r = { message: await claude(SYS_RESUMO_CONSULTA, "GERAR RESUMO\n\n" + (/só a voz do médico/.test(tr) ? "ATENÇÃO: o paciente não autorizou a gravação da voz dele; nos trechos marcados \"só a voz do médico\" só o médico foi gravado. Monte o resumo a partir do que o médico disse (perguntas, o que ele repetiu do paciente, explicações e conduta). Não invente respostas do paciente: o que não dá para saber, escreva \"não mencionado\".\n\n" : "") + "Observações: a transcrição é automática e pode errar palavras parecidas (ex.: \"a mil\"/\"a 1000\" = Amil, \"uni med\" = Unimed, \"bradesco saúde\", \"sul américa\", \"hap vida\" = Hapvida, \"notre dame\"/\"intermédica\"). Interprete pelo contexto. Use TUDO o que foi falado, inclusive em perguntas e respostas curtas (ex.: \"Qual seu plano? É a Amil\" = CONVÊNIO: Amil; \"Você tem dor de cabeça? Tenho\" = sintoma). Escreva \"não mencionado\" só quando o assunto realmente não apareceu.\n\nTranscrição da consulta (em trechos, na ordem):\n" + tr.slice(0, 60000), 3000) };
        let resumo = String(r?.message || "").trim();
        // às vezes a resposta não vem na hora: busca a resposta do agente na conversa
        for (let t = 0; t < 20 && !resumo; t++) {
          await espera(3000);
          try {
            const cs = await gm(`/workspace/${WORKSPACE}/chats?page=1&pageSize=3&query=${nomeRes}`);
            const c = (Array.isArray(cs) ? cs : []).find((x: any) => x.name === nomeRes);
            if (!c) continue;
            const ms = await gm(`/chat/${c.id}/messages?page=1&pageSize=5`);
            const a = (Array.isArray(ms) ? ms : []).find((m: any) => m.role === "assistant" && String(m.text || "").length > 40);
            if (a) resumo = String(a.text).trim();
          } catch { /* tenta de novo */ }
        }
        if (!resumo) return json({ erro: "o resumo não veio", detalhe: JSON.stringify(r).slice(0, 300) }, 502);
        await rest(auth, "funil_teleconsultas?id=eq." + sala, { method: "PATCH", body: JSON.stringify({ resumo_ia: resumo, resumo_em: new Date().toISOString() }) });
        // limpeza da conversa de resumo no GPT Maker
        try {
          const cs = await gm(`/workspace/${WORKSPACE}/chats?page=1&pageSize=3&query=${nomeRes}`);
          const c = (Array.isArray(cs) ? cs : []).find((x: any) => x.name === nomeRes);
          if (c) await gm(`/chat/${c.id}`, { method: "DELETE" });
        } catch { /* ok */ }
        return json({ ok: true, resumo });
      }
      case "limpar_resumo": {
        // apaga as conversas que ficaram no agente "Resumo de Consultas" (não tem paciente nelas)
        let apagadas = 0;
        for (let volta = 0; volta < 10; volta++) {
          const cs = await gm(`/workspace/${WORKSPACE}/chats?page=1&pageSize=50&agentId=${AGENTE_RESUMO}`);
          const lista = Array.isArray(cs) ? cs : [];
          const alvo = lista.filter((c: any) => c.agentId === AGENTE_RESUMO);
          if (!alvo.length) break;
          for (const c of alvo) {
            try { await gm(`/chat/${encodeURIComponent(c.id)}`, { method: "DELETE" }); apagadas++; } catch { /* segue */ }
            await rest(auth, "funil_whats?chat_id=eq." + encodeURIComponent(c.id), { method: "DELETE" });
          }
        }
        return json({ ok: true, apagadas });
      }
      case "comercial": return json(await relatorioComercial());
      case "analise_ia": return json(await analiseIA(String(eu.email || "")));
      case "auditoria_bia": return json(await auditoriaBia(p));
      case "gpt_recentes": {   // diagnóstico: conversas que ainda chegam pelo GPT Maker
        const desde = Date.now() - (Number(p.horas) || 48) * 3600e3;
        const chats: any[] = await gmVelho(`/workspace/${WORKSPACE}/chats?page=1&pageSize=60`);
        let canais: any = null; try { canais = await gmVelho(`/workspace/${WORKSPACE}/channels`); } catch (e) { canais = String((e as Error).message).slice(0, 100); }
        const rec = (Array.isArray(chats) ? chats : []).filter((c: any) => (Number(c.time) || 0) >= desde);
        const out: any[] = [];
        for (const c of rec.slice(0, 25)) {
          let ms: any[] = []; try { ms = (await gmVelho(`/chat/${encodeURIComponent(c.id)}/messages?page=1&pageSize=20`)).map(mensagem).filter(Boolean); } catch { /* */ }
          out.push({ id: String(c.id).slice(0, 40), nome: c.name || c.userName, agente: c.agentId, canal: c.channelId, humano: !!c.humanTalk, em: iso(c.time),
            paciente: ms.filter((m: any) => m.de === "paciente").length, bia: ms.filter((m: any) => m.de === "bia").length, equipe: ms.filter((m: any) => m.de === "equipe").length });
        }
        return json({ ok: true, total: rec.length, canais: Array.isArray(canais) ? canais.map((x: any) => ({ id: x.id, nome: x.name, tipo: x.type, agente: x.agentId, conectado: x.connected ?? x.status })) : canais, conversas: out });
      }
      case "faltosos_teste": return json(await recuperarFaltosos({ simular: p.simular !== false, limite: Number(p.limite) || 5 }));
      case "resumo_diario_teste": return json(await resumoDiario(true));
      case "unificar_fichas_teste": return json(await unificarFichas({ simular: p.simular !== false }));
      case "pesquisa_parados_teste": return json(await pesquisaParados({ simular: p.simular !== false, limite: Number(p.limite) || 15, ids: Array.isArray(p.ids) ? p.ids : undefined }));
      case "reativar_implantes_teste": return json(await reativarImplantes({ simular: true }));
      case "relatorio_cobranca_teste": return json(await relatorioCobranca(true));
      case "preencher_fichas_teste": return json(await preencherFichas({ simular: !!p.simular, limite: Number(p.limite) || 5, refazer: !!p.refazer }));
      case "retomada_horario_teste": return json(await retomadaHorario({ simular: p.simular !== false, forcar: !!p.forcar }));
      case "reengajar_teste": return json(await reengajar({ simular: p.simular !== false, forcar: true, limite: Number(p.limite) || 5 }));
      case "auditoria_grupo": return json({ ok: true, ...(await auditoriaGrupo(String(p.grupo || ""), Array.isArray(p.achados) ? p.achados : [])) });
      case "reescrever_comportamento": return json({ ok: true, ...(await reescreverComportamento(String(p.licoes || ""), auth)) });
      case "auditoria_resumo": return json({ ok: true, texto: await auditoriaResumo(Array.isArray(p.achados) ? p.achados : []) });
      case "situacao_canal": {
        const lista = await gm(`/workspace/${WORKSPACE}/chats?page=1&pageSize=5`);
        const canal = (Array.isArray(lista) ? lista : []).map((c: any) => c.channelId).find(Boolean);
        if (!canal) return json({ erro: "não achei o canal da Bia" }, 502);
        return json({ ok: true, canal, ...(await situacaoDoCanal(canal)) });
      }
      case "retomar": {   // diagnóstico: faz a Bia responder agora e devolve o resultado
        if (!p.chatId) return json({ erro: "falta chatId" }, 400);
        try { return json(await biaRetoma(p.chatId, "Bia (retomou)")); }
        catch (e) { return json({ ok: false, erro: String((e as Error)?.message || e).slice(0, 500) }); }
      }
      case "assumir":
      case "devolver": {
        if (!p.chatId) return json({ erro: "falta chatId" }, 400);
        const id = encodeURIComponent(p.chatId);
        await gm(`/chat/${id}/${p.acao === "assumir" ? "start-human" : "stop-human"}`, { method: "PUT" });
        await rest(auth, "funil_whats?chat_id=eq." + id, {
          method: "PATCH", body: JSON.stringify({ humano: p.acao === "assumir" }),
        });
        if (p.acao === "devolver") {   // guarda a hora da devolução (a sincronização respeita e não tira a Bia de novo)
          try { await dbs("funil_whats?chat_id=eq." + id, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ devolvido_em: new Date().toISOString() }) }); } catch { /* coluna ausente */ }
        }
        // devolveu para a Bia: ela lê o que ficou sem resposta e responde
        if (p.acao === "devolver") emSegundoPlano(biaRetoma(p.chatId, "Bia (retomou)"));
        return json({ ok: true });
      }
      default:
        return json({ erro: "ação desconhecida" }, 400);
    }
  } catch (e) {
    const msg = String((e as Error).message || e);
    return json({ erro: msg === "sem_chave" ? "sem_chave" : msg }, msg === "sem_chave" ? 503 : 502);
  }
});
