// Função "camila": liga o funil da Alinha Face ao portal Tá Autorizado (taautorizado), onde a Camila
// dá entrada nos casos cirúrgicos no hospital/operadora e acompanha a autorização.
//
// Segredos (Edge Functions → Secrets do projeto do funil):
//   TA_SERVICE_KEY  -> chave "service_role" do projeto do Tá Autorizado (skmcnsyijmakuaguhtdy). Colada pelo Claudemir.
//   SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY / SUPABASE_ANON_KEY -> já existem em toda função.
//
// Ações (POST JSON {acao, ...}):
//   guardar_whats {pacienteId, url, nome?, tipo?}  -> baixa um arquivo que o paciente mandou no WhatsApp e guarda na
//                                                    pasta "Documentos do caso" (bucket "casos")           [admin]
//   registrar     {pacienteId, caminho, nome, tipo?, tamanho?} -> registra na ficha um arquivo já subido pelo painel [admin]
//   remover_doc   {pacienteId, caminho}             -> tira o arquivo da pasta (se ainda não foi para a Camila) [admin]
//   enviar        {pacienteId, obs?}                -> cria o caso no Tá Autorizado com dados, histórico e documentos;
//                                                    se o caso já existe, manda só os documentos novos     [admin]
//   status        {}                                -> traz de volta o andamento dos casos (agendador e painel)

const SB_URL = Deno.env.get("SUPABASE_URL")!;
// chaves do próprio funil: as antigas (service_role/anon) ou, se não existirem, as novas (SUPABASE_SECRET_KEYS / PUBLISHABLE_KEYS)
function chaveNova(nome: string) {
  try { const j = JSON.parse(Deno.env.get(nome) || "{}"); return String(j.default || Object.values(j)[0] || ""); } catch { return ""; }
}
const SR = () => Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || chaveNova("SUPABASE_SECRET_KEYS");
const ANON = () => Deno.env.get("SUPABASE_ANON_KEY") || chaveNova("SUPABASE_PUBLISHABLE_KEYS");
const TA_URL = "https://skmcnsyijmakuaguhtdy.supabase.co";
const TA_KEY = () => Deno.env.get("TA_SERVICE_KEY") || "";
const BUCKET = "casos";
const MAX_ARQ = 25 * 1024 * 1024;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

// ---------- acesso aos dois bancos ----------
function funil(path: string, init: RequestInit = {}) {
  return fetch(SB_URL + "/rest/v1/" + path, {
    ...init, headers: { apikey: SR(), Authorization: "Bearer " + SR(), "Content-Type": "application/json", ...(init.headers || {}) },
  });
}
function ta(path: string, init: RequestInit = {}) {
  return fetch(TA_URL + "/rest/v1/" + path, {
    ...init, headers: { apikey: TA_KEY(), Authorization: "Bearer " + TA_KEY(), "Content-Type": "application/json", ...(init.headers || {}) },
  });
}
async function ok(r: Response, onde: string) {
  if (!r.ok) throw new Error(onde + ": " + r.status + " " + (await r.text()).slice(0, 200));
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

async function lerPaciente(id: string) {
  const j = await ok(await funil("funil_pacientes?select=id,dados&id=eq." + encodeURIComponent(id)), "funil");
  if (!j || !j[0]) throw new Error("paciente não encontrado");
  return j[0].dados || {};
}
// grava só os campos mudados, partindo da versão que está AGORA no banco (não apaga o que outra pessoa salvou)
async function mudarPaciente(id: string, muda: (d: any) => void) {
  const d = await lerPaciente(id);
  muda(d);
  d.atualizadoEm = new Date().toISOString();
  await ok(await funil("funil_pacientes?id=eq." + encodeURIComponent(id), {
    method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ dados: d }),
  }), "funil (gravar)");
  return d;
}

const hoje = () => new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
const horaAgora = () => new Date().toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" });
const dataBR = (s: string) => { const m = String(s || "").match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]}` : String(s || ""); };
function historico(d: any, texto: string, por = "") {
  d.historico = (d.historico || []).concat([{ data: hoje(), hora: horaAgora(), texto, ...(por ? { por } : {}) }]).slice(-40);
}
const limpaNome = (s: string) => String(s || "arquivo").normalize("NFD").replace(/[̀-ͯ]/g, "")
  .replace(/[^\w.\- ]+/g, "").replace(/\s+/g, "_").slice(-90) || "arquivo";

// ---------- arquivos ----------
async function subirFunil(caminho: string, bytes: Uint8Array, mime: string) {
  const r = await fetch(SB_URL + "/storage/v1/object/" + BUCKET + "/" + caminho, {
    method: "POST", headers: { apikey: SR(), Authorization: "Bearer " + SR(), "Content-Type": mime || "application/octet-stream", "x-upsert": "true" }, body: bytes,
  });
  if (!r.ok) throw new Error("guardar arquivo: " + r.status + " " + (await r.text()).slice(0, 150));
}
async function baixarFunil(caminho: string) {
  const r = await fetch(SB_URL + "/storage/v1/object/" + BUCKET + "/" + caminho, { headers: { apikey: SR(), Authorization: "Bearer " + SR() } });
  if (!r.ok) throw new Error("ler arquivo " + caminho + ": " + r.status);
  return { bytes: new Uint8Array(await r.arrayBuffer()), mime: r.headers.get("content-type") || "application/octet-stream" };
}
async function baixarUrl(url: string) {
  if (!/^https:\/\//.test(url)) throw new Error("endereço do arquivo inválido");
  let r = await fetch(url);
  if (!r.ok && /ia365\.com\.br/.test(url) && Deno.env.get("IA365_API_KEY")) r = await fetch(url, { headers: { "x-api-key": Deno.env.get("IA365_API_KEY")! } });
  if (!r.ok) throw new Error("não consegui baixar o arquivo do WhatsApp (" + r.status + ")");
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (bytes.length > MAX_ARQ) throw new Error("arquivo maior que 25 MB");
  return { bytes, mime: (r.headers.get("content-type") || "application/octet-stream").split(";")[0] };
}
const EXT: Record<string, string> = { "application/pdf": ".pdf", "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/heic": ".heic" };

// ---------- quem está chamando ----------
async function ehAdmin(auth: string) {
  if (!auth.startsWith("Bearer ")) return null;
  const r = await fetch(SB_URL + "/rest/v1/rpc/eh_admin", { method: "POST", headers: { apikey: ANON() || SR(), Authorization: auth, "Content-Type": "application/json" }, body: "{}" });
  if (!r.ok || (await r.json()) !== true) return null;
  const u = await fetch(SB_URL + "/auth/v1/user", { headers: { apikey: ANON() || SR(), Authorization: auth } });
  const eu = u.ok ? await u.json() : {};
  const email = String(eu.email || "");
  let nome = email;
  try {
    const pr = await funil("perfis?select=nome&email=eq." + encodeURIComponent(email));
    const pj = pr.ok ? await pr.json() : [];
    if (pj[0]?.nome) nome = pj[0].nome;
  } catch { /* fica o e-mail */ }
  return { email, nome };
}

// ---------- montar o caso ----------
const TIPO: Record<string, string> = { "DTM / ATM": "ATM", "Ortognática": "Ortognática", "DTM + Ortognática": "Ortognática" };
const PROC: Record<string, string> = { "DTM / ATM": "Cirurgia de ATM", "Ortognática": "Cirurgia ortognática", "DTM + Ortognática": "Cirurgia ortognática + ATM" };
const FORN: Record<string, string> = { Rimedualc: "Rimedualc", Moch: "Moch Group", Vertrauen: "Vertrauen" };
const norm = (s: string) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

async function nomeCirurgiao(email: string) {
  if (!email) return "";
  const r = await funil("perfis?select=nome&email=eq." + encodeURIComponent(email));
  const j = r.ok ? await r.json() : [];
  return j[0]?.nome || email;
}
// os casos da Alinha Face entram na conta "Alinha Face" do Tá Autorizado (alinhaface@gmail.com);
// o nome do cirurgião vai no histórico e nas notas internas do caso
const TA_CONTA_ALINHA = "alinhaface@gmail.com";
async function contaAlinhaNoTA() {
  const j = await ok(await ta("perfis?select=id&email=eq." + encodeURIComponent(TA_CONTA_ALINHA)), "Tá Autorizado (perfis)");
  return j?.[0]?.id || null;
}

function textoClinico(d: any, cir: string) {
  const l: string[] = [];
  if (d.resumoConsulta) l.push("Resumo da consulta" + (cir ? " (" + cir + ")" : "") + ": " + d.resumoConsulta);
  if (d.resumoCaso) l.push("Resumo do caso: " + d.resumoCaso);
  const ex = [...(d.examesTipos || []), d.examesPedidos].filter(Boolean).join(", ");
  if (ex) l.push("Exames pedidos: " + ex + (d.exameRealizadoEm ? " (feitos em " + dataBR(d.exameRealizadoEm) + ")" : ""));
  if (d.observacoes) l.push("Observações: " + d.observacoes);
  return l.join("\n\n").slice(0, 6000);
}
function textoInterno(d: any, cir: string, quem: string, obs: string) {
  const conv = d.convenio === "Sim" ? (d.nomeConvenio || "Convênio (qual?)") : d.convenio === "Não" ? "Particular" : "Não informado";
  const l = [
    "📨 Caso enviado pela Alinha Face em " + dataBR(hoje()) + " às " + horaAgora() + (quem ? " por " + quem : ""),
    "",
    "Paciente: " + (d.nome || "—"),
    "WhatsApp: " + (d.telefone || "—"),
    "Cidade: " + (d.cidade || "—"),
    "Tratamento: " + (d.tratamento || "—"),
    "Cirurgião: " + (cir || "—"),
    "Convênio: " + conv,
    "Hospital: " + (d.hospital || "—"),
    "Material OPME por: " + (d.empresaOpme || "—"),
    "Consulta: " + (d.dataConsulta ? dataBR(d.dataConsulta) + (d.horaConsulta ? " " + d.horaConsulta : "") + " · " + (d.modalidade || "") : "—"),
  ];
  if (obs) l.push("", "Recado de quem enviou: " + obs);
  if (d.dadosExame) l.push("", "Dados pessoais enviados pelo paciente:", d.dadosExame);
  const h = (d.historico || []).slice(-15);
  if (h.length) l.push("", "Últimos registros no funil:", ...h.map((x: any) => "• " + dataBR(x.data) + (x.hora ? " " + x.hora : "") + " — " + x.texto + (x.por ? " (" + x.por + ")" : "")));
  return l.join("\n").slice(0, 12000);
}

async function mandarDocs(casoId: string, docs: any[], quemNome: string) {
  const enviados: string[] = [];
  for (const doc of docs) {
    const { bytes, mime } = await baixarFunil(doc.caminho);
    const caminhoTA = casoId + "/" + Date.now().toString(36) + "-" + limpaNome(doc.nome);
    const up = await fetch(TA_URL + "/storage/v1/object/documentos/" + caminhoTA, {
      method: "POST", headers: { apikey: TA_KEY(), Authorization: "Bearer " + TA_KEY(), "Content-Type": mime, "x-upsert": "true" }, body: bytes,
    });
    if (!up.ok) throw new Error("enviar " + doc.nome + ": " + up.status + " " + (await up.text()).slice(0, 150));
    await ok(await ta("documentos", {
      method: "POST", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ caso_id: casoId, nome: doc.nome, caminho: caminhoTA, tamanho: bytes.length, tipo_doc: doc.tipo || "Outro", enviado_por_nome: "Alinha Face" + (quemNome ? " · " + quemNome : "") }),
    }), "Tá Autorizado (documento)");
    enviados.push(doc.caminho);
  }
  return enviados;
}

async function enviar(pid: string, eu: { email: string; nome: string }, obs: string) {
  if (!TA_KEY()) throw new Error("falta ligar o Tá Autorizado (segredo TA_SERVICE_KEY)");
  const d = await lerPaciente(pid);
  const docs = (d.docsCaso || []) as any[];
  const novos = docs.filter((x) => !x.enviadoTA);
  const cir = await nomeCirurgiao(d.cirurgiao || "");

  // caso já existe na Camila: manda só os documentos novos (e o recado, se houver)
  if (d.ta?.casoId) {
    const existe = await ok(await ta("casos?select=id&id=eq." + d.ta.casoId), "Tá Autorizado");
    if (existe && existe[0]) {
      if (!novos.length && !obs) return { ok: true, novo: false, docs: 0, numero: d.ta.numero };
      const foram = await mandarDocs(d.ta.casoId, novos, eu.nome);
      await ok(await ta("eventos", {
        method: "POST", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ caso_id: d.ta.casoId, titulo: "Alinha Face enviou " + (foram.length ? foram.length + " documento(s) novo(s)" : "um recado"), descricao: obs || null, tipo: "info", autor_nome: "Alinha Face · " + eu.nome }),
      }), "Tá Autorizado (histórico)");
      await mudarPaciente(pid, (q) => {
        (q.docsCaso || []).forEach((x: any) => { if (foram.includes(x.caminho)) x.enviadoTA = hoje(); });
        historico(q, "Enviado para a Camila: " + (foram.length ? foram.length + " documento(s) novo(s)" : "recado") + (obs ? " · " + obs : ""), eu.nome);
      });
      return { ok: true, novo: false, docs: foram.length, numero: d.ta.numero };
    }
  }

  const caso: any = {
    paciente: d.nome || "Paciente sem nome",
    paciente_telefone: d.telefone || null,
    tipo: TIPO[d.tratamento] || "Cirurgias diversas",
    procedimento: PROC[d.tratamento] || null,
    cirurgiao_id: await contaAlinhaNoTA(),
    criado_por: await contaAlinhaNoTA(),
    hospital: d.hospital || null,
    convenio: d.convenio === "Sim" ? (d.nomeConvenio || "Convênio") : d.convenio === "Não" ? "Particular" : null,
    fornecedor: FORN[d.empresaOpme] || null,
    valor: Number(d.opme) || null,
    observacoes_cirurgiao: textoClinico(d, cir) || null,
    status: "recebido",
  };
  const criado = await ok(await ta("casos", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(caso) }), "Tá Autorizado (caso)");
  const novo = criado[0];
  try {
    await ok(await ta("notas_internas", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ caso_id: novo.id, texto: textoInterno(d, cir, eu.nome, obs) }) }), "Tá Autorizado (notas)");
    await ok(await ta("eventos", {
      method: "POST", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ caso_id: novo.id, titulo: "Caso recebido da Alinha Face", descricao: (cir ? "Cirurgião: " + cir + ". " : "") + "Enviado por " + eu.nome + (obs ? ". Recado: " + obs : ""), tipo: "ok", autor_nome: "Alinha Face" }),
    }), "Tá Autorizado (histórico)");
  } catch (e) { console.error(e); }
  let foram: string[] = [];
  let erroDocs = "";
  try { foram = await mandarDocs(novo.id, novos, eu.nome); } catch (e) { erroDocs = String((e as Error).message || e); }

  await mudarPaciente(pid, (q) => {
    q.ta = { casoId: novo.id, numero: novo.numero ?? null, status: "recebido", enviadoEm: new Date().toISOString(), enviadoPor: eu.nome, atualizadoEm: new Date().toISOString() };
    (q.docsCaso || []).forEach((x: any) => { if (foram.includes(x.caminho)) x.enviadoTA = hoje(); });
    historico(q, "Caso enviado para a Camila (Tá Autorizado" + (novo.numero ? " nº " + novo.numero : "") + ") com " + foram.length + " documento(s)" + (obs ? " · " + obs : ""), eu.nome);
    if (["compareceu", "exames_sol", "exames_ok", "retorno", "proposta", "agendou", "lead", "triagem"].includes(q.etapa)) {
      historico(q, "Etapa → Documentos do convênio");
      q.etapa = "docs_conv"; q.dataEtapaCir = hoje();
    }
  });
  return { ok: true, novo: true, numero: novo.numero, docs: foram.length, erroDocs: erroDocs || undefined };
}

// ---------- andamento de volta para o funil ----------
const ROTULO: Record<string, string> = {
  recebido: "Recebido pela Camila", em_montagem: "Pedido em montagem", protocolado: "Protocolado no hospital", em_analise: "Em análise no convênio",
  segunda_opiniao: "Segunda opinião", pendencia: "Pendência", autorizado: "Autorizado", autorizado_parcial: "Autorizado parcialmente",
  negado: "Negado", agendado: "Cirurgia agendada", realizado: "Cirurgia realizada", cancelado: "Cancelado",
};
const ORDEM = ["triagem", "lead", "agendou", "compareceu", "exames_sol", "exames_ok", "retorno", "proposta", "docs_conv", "autorizacao", "autorizado", "cir_marcada", "cir_feita", "posop"];
function etapaDoStatus(s: string) {
  if (["protocolado", "em_analise", "segunda_opiniao", "pendencia"].includes(s)) return "autorizacao";
  if (["autorizado", "autorizado_parcial"].includes(s)) return "autorizado";
  if (s === "agendado") return "cir_marcada";
  if (s === "realizado") return "cir_feita";
  return "";
}

async function status() {
  if (!TA_KEY()) return { ok: false, motivo: "sem TA_SERVICE_KEY" };
  const lista = await ok(await funil("funil_pacientes?select=id,dados&dados->ta->>casoId=not.is.null&limit=500"), "funil");
  if (!lista?.length) return { ok: true, casos: 0, mudaram: 0 };
  const ids = lista.map((x: any) => x.dados.ta.casoId);
  const casos = await ok(await ta("casos?select=id,numero,status,pendencia,protocolo,data_protocolo,senha_autorizacao,data_cirurgia,hospital,atualizado_em&id=in.(" + ids.join(",") + ")"), "Tá Autorizado");
  const porId = new Map((casos || []).map((c: any) => [c.id, c]));
  let mudaram = 0;
  for (const linha of lista) {
    const t = linha.dados.ta;
    const c: any = porId.get(t.casoId);
    if (!c) {
      if (t.status !== "excluido") { await mudarPaciente(linha.id, (q) => { q.ta = { ...q.ta, status: "excluido", atualizadoEm: new Date().toISOString() }; historico(q, "O caso foi excluído no Tá Autorizado"); }); mudaram++; }
      continue;
    }
    const igual = t.status === c.status && (t.pendencia || "") === (c.pendencia || "") && (t.protocolo || "") === (c.protocolo || "")
      && (t.dataCirurgia || "") === (c.data_cirurgia || "") && (t.senha || "") === (c.senha_autorizacao || "") && (t.numero ?? null) === (c.numero ?? null);
    if (igual) continue;
    await mudarPaciente(linha.id, (q) => {
      const antes = q.ta || {};
      q.ta = { ...antes, numero: c.numero ?? null, status: c.status, rotulo: ROTULO[c.status] || c.status, pendencia: c.pendencia || "", protocolo: c.protocolo || "",
        dataProtocolo: c.data_protocolo || "", senha: c.senha_autorizacao || "", dataCirurgia: c.data_cirurgia || "", atualizadoEm: new Date().toISOString() };
      if (antes.status !== c.status) historico(q, "Tá Autorizado: " + (ROTULO[c.status] || c.status) + (c.pendencia && c.status === "pendencia" ? " — " + c.pendencia : ""));
      else if (c.pendencia && c.pendencia !== antes.pendencia) historico(q, "Tá Autorizado: pendência — " + c.pendencia);
      // a etapa do funil só anda para frente; nunca volta
      const alvo = etapaDoStatus(c.status);
      if (alvo && ORDEM.indexOf(alvo) > ORDEM.indexOf(q.etapa) && ORDEM.includes(q.etapa)) {
        historico(q, "Etapa → " + ({ autorizacao: "Aguardando autorização", autorizado: "Autorizado — agendar", cir_marcada: "Cirurgia marcada", cir_feita: "Cirurgia realizada" } as any)[alvo]);
        q.etapa = alvo;
        if (["autorizacao", "autorizado"].includes(alvo)) q.dataEtapaCir = hoje();
      }
      if (["autorizacao", "autorizado", "cir_marcada", "cir_feita"].includes(q.etapa) && !q.dataGuiaEnviada && c.data_protocolo) q.dataGuiaEnviada = c.data_protocolo;
      if (["autorizado", "autorizado_parcial"].includes(c.status) && !q.dataAutorizado) q.dataAutorizado = hoje();
      if (c.data_cirurgia) { q.dataCirurgia = c.data_cirurgia; if (q.etapa === "cir_marcada" && !q.dataCirurgiaMarcada) q.dataCirurgiaMarcada = hoje(); }
      if (c.hospital && !q.hospital) q.hospital = c.hospital;
    });
    mudaram++;
  }
  return { ok: true, casos: lista.length, mudaram };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ erro: "use POST" }, 405);
  let p: any = {};
  try { p = await req.json(); } catch { /* vazio */ }
  try {
    if (p.acao === "status") return json(await status());   // só traz o andamento; não recebe nada de fora

    const eu = await ehAdmin(req.headers.get("authorization") || "");
    if (!eu) return json({ erro: "só administradores" }, 403);
    const pid = String(p.pacienteId || "");
    if (!pid) return json({ erro: "falta pacienteId" }, 400);

    switch (p.acao) {
      case "guardar_whats": {
        const url = String(p.url || "");
        const { bytes, mime } = await baixarUrl(url);
        let nome = limpaNome(String(p.nome || "") || url.split("?")[0].split("/").pop() || "arquivo");
        if (!/\.[a-z0-9]{2,5}$/i.test(nome)) nome += EXT[mime] || "";
        const caminho = pid + "/" + Date.now().toString(36) + "-" + nome;
        await subirFunil(caminho, bytes, mime);
        const doc = { caminho, nome, tipo: String(p.tipo || "Outro"), tamanho: bytes.length, origem: "whatsapp", em: new Date().toISOString(), por: eu.nome };
        await mudarPaciente(pid, (q) => { q.docsCaso = (q.docsCaso || []).filter((x: any) => x.url !== url).concat([{ ...doc, url }]); });
        return json({ ok: true, doc });
      }
      case "registrar": {
        const caminho = String(p.caminho || "");
        if (!caminho.startsWith(pid + "/")) return json({ erro: "arquivo fora da pasta do paciente" }, 400);
        const doc = { caminho, nome: String(p.nome || "arquivo").slice(0, 120), tipo: String(p.tipo || "Outro"), tamanho: Number(p.tamanho) || 0, origem: "upload", em: new Date().toISOString(), por: eu.nome };
        await mudarPaciente(pid, (q) => { q.docsCaso = (q.docsCaso || []).filter((x: any) => x.caminho !== caminho).concat([doc]); });
        return json({ ok: true, doc });
      }
      case "tipo_doc": {
        const caminho = String(p.caminho || "");
        await mudarPaciente(pid, (q) => { (q.docsCaso || []).forEach((x: any) => { if (x.caminho === caminho) x.tipo = String(p.tipo || "Outro"); }); });
        return json({ ok: true });
      }
      case "remover_doc": {
        const caminho = String(p.caminho || "");
        const d = await lerPaciente(pid);
        const doc = (d.docsCaso || []).find((x: any) => x.caminho === caminho);
        if (!doc) return json({ ok: true });
        if (doc.enviadoTA) return json({ erro: "esse documento já foi para a Camila; para tirar de lá, peça a ela" }, 400);
        await fetch(SB_URL + "/storage/v1/object/" + BUCKET, { method: "DELETE", headers: { apikey: SR(), Authorization: "Bearer " + SR(), "Content-Type": "application/json" }, body: JSON.stringify({ prefixes: [caminho] }) });
        await mudarPaciente(pid, (q) => { q.docsCaso = (q.docsCaso || []).filter((x: any) => x.caminho !== caminho); });
        return json({ ok: true });
      }
      case "enviar": return json(await enviar(pid, eu, String(p.obs || "").trim().slice(0, 1000)));
      default: return json({ erro: "ação desconhecida" }, 400);
    }
  } catch (e) {
    return json({ erro: String((e as Error).message || e) }, 500);
  }
});
