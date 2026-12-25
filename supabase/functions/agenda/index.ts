// Função "agenda": a porta por onde a Bia (GPT Maker, Intenções) consulta e marca horários
// do Dr. Afonso e do Dr. Victor no funil. O Dr. Gustavo continua no Google Agenda.
//
// Proteção: toda chamada precisa do token guardado como segredo AGENDA_TOKEN no Supabase,
// no cabeçalho "x-agenda-token" (ou ?token= na URL). Publicar com "Verify JWT" DESLIGADO.
//
// Aceita GET (parâmetros na URL) ou POST (JSON). Campos:
//   acao        "horarios" | "agendar"
//   estado      UF ou nome do estado onde o paciente mora (SP, BA, "Bahia"...)
//   modalidade  "online" | "presencial"
//   data        (agendar) dia escolhido: 2026-10-29, 29/10 ou 29/10/2026
//               (horarios) opcional: a partir de que dia procurar
//   hora        (agendar) horário escolhido: 14:00, 14h...
//   nome        (agendar) nome do paciente
//   telefone    (agendar) WhatsApp do paciente (variável do contato no GPT Maker)
//   chat_id     (agendar) id da conversa no IA365 ({{conversation_id}}, opcional)
//   observacao  (agendar) queixa principal, em poucas palavras (opcional)
//
// Regra de distribuição (decidida pelo Claudemir, out/2026):
//   - Bahia e todo o Nordeste -> Dr. Victor (online ou presencial em Salvador)
//   - São Paulo presencial    -> Dr. Afonso, sempre
//   - SP ONLINE (26/11/2026)  -> dividido: 80% Victor, 20% Afonso (medicoSPOnline); Gustavo não recebe on-line de SP
//   - Online de RS e demais estados -> Dr. Gustavo (agenda do Google, como já é feito)
//   - PRESENCIAL (nov/2026): a Bia não marca. acao=presencial manda o caso por WhatsApp ao cirurgião
//     (Nordeste -> Victor; SP -> Mooca = Dr. Afonso, Vila Mariana = Equipe Clínica Bucomaxilofacial (Roberta marca); RS -> Gustavo).
//     13/12/2026: Moema saiu (Dra. Kathye e Dr. Gustavo às quartas).
//     Campos: estado, local (unidade), nome, preferencia (dias/períodos), resumo, telefone, chat_id
//   - Presencial em outros estados -> não existe; a Bia oferece online

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const TOKEN = Deno.env.get("AGENDA_TOKEN") || "";

const NORDESTE = ["BA", "SE", "AL", "PE", "PB", "RN", "CE", "PI", "MA"];
const ESTADOS: Record<string, string> = {
  acre: "AC", alagoas: "AL", amapa: "AP", amazonas: "AM", bahia: "BA", ceara: "CE",
  "distrito federal": "DF", brasilia: "DF", "espirito santo": "ES", goias: "GO", maranhao: "MA",
  "mato grosso": "MT", "mato grosso do sul": "MS", "minas gerais": "MG", minas: "MG", para: "PA",
  paraiba: "PB", parana: "PR", pernambuco: "PE", piaui: "PI", "rio de janeiro": "RJ",
  "rio grande do norte": "RN", "rio grande do sul": "RS", rondonia: "RO", roraima: "RR",
  "santa catarina": "SC", "sao paulo": "SP", sergipe: "SE", tocantins: "TO",
  // capitais que costumam vir no lugar do estado
  salvador: "BA", recife: "PE", fortaleza: "CE", natal: "RN", "joao pessoa": "PB", maceio: "AL",
  aracaju: "SE", teresina: "PI", "sao luis": "MA", "porto alegre": "RS", poa: "RS",
};
const SIGLAS = new Set(Object.values(ESTADOS).concat(["AC","AP","AM","ES","GO","MT","MS","MG","PA","PR","RJ","RO","RR","SC","TO"]));
const DIAS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

const semAcento = (s: string) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });

function uf(v: string): string {
  const s = semAcento(v).replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
  if (!s) return "";
  if (s.length === 2 && SIGLAS.has(s.toUpperCase())) return s.toUpperCase();
  if (ESTADOS[s]) return ESTADOS[s];
  // "salvador ba", "moro em sao paulo capital"...
  const sig = s.split(" ").reverse().find((w) => w.length === 2 && SIGLAS.has(w.toUpperCase()));
  if (sig) return sig.toUpperCase();
  const nome = Object.keys(ESTADOS).sort((a, b) => b.length - a.length).find((k) => s.includes(k));
  return nome ? ESTADOS[nome] : "";
}
const modalidade = (v: string) => {
  const s = semAcento(v);
  if (!s) return "";
  return s.startsWith("presen") || s.includes("consultorio") || s.includes("pessoalmente") ? "Presencial" : "Online";
};

function hojeSP(): string {
  return new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);
}
// "2026-10-29", "29/10", "29/10/2026", "29-10" -> "2026-10-29"
function data(v: string): string {
  const s = String(v || "").trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})(?:[\/\-.](\d{2,4}))?/);
  if (!m) return "";
  const hoje = hojeSP();
  let ano = m[3] ? Number(m[3].length === 2 ? "20" + m[3] : m[3]) : Number(hoje.slice(0, 4));
  let iso = `${ano}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  if (!m[3] && iso < hoje) { ano += 1; iso = `${ano}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`; }
  return iso;
}
const quando = (d: string, h: string) => {
  const dt = new Date(d + "T12:00:00Z");
  return `${DIAS[dt.getUTCDay()]}, ${d.slice(8, 10)}/${d.slice(5, 7)} às ${h}`;
};

// presencial: a Bia não marca; o caso vai por WhatsApp para o cirurgião, que passa à secretária
const MEDICOS: Record<string, { nome: string; email: string; unidades: string }> = {
  victor: { nome: "Dr. Victor", email: "admvictorssa@gmail.com", unidades: "Salvador" },
  afonso: { nome: "Dr. Afonso", email: "dr.aptrindadefilho@gmail.com", unidades: "Mooca" },
  gustavo: { nome: "Dr. Gustavo", email: "gu.martins00@gmail.com", unidades: "Porto Alegre" },
  bucomaxilo: { nome: "Equipe Clínica Bucomaxilofacial", email: "clinicabucomaxilofacial@alinhaface.com.br", unidades: "Vila Mariana (Vila Clementino)" },
  magno: { nome: "Dr. Magno Liberato", email: "magnoliberato@hotmail.com", unidades: "Moema" },
};
// SP presencial (25/12/2026): Amil → só Vila Mariana; demais planos ou sem plano → Moema (Dr. Magno), Vila Mariana ou Mooca (Dr. Afonso), à escolha
const MOEMA = "SP · Moema (Al. dos Jurupis, 455)";
const ehMooca = (t: string) => /mooca|paes de barros/.test(semAcento(t || ""));
const ehMoema = (t: string) => /moema|jurupis/.test(semAcento(t || ""));
// SP presencial (13/12/2026): Mooca (Dr. Afonso) ou Vila Mariana/Vila Clementino (Equipe Clínica Bucomaxilofacial; a Roberta escolhe o cirurgião e marca)
const VILA_MARIANA = "SP · Vila Mariana (R. Botucatu, 591, cj 122 – Vila Clementino)";
const ehVilaMariana = (t: string) => /vila mariana|clementino|botucatu|santa cruz|hospital sao paulo|saint paul/.test(semAcento(t || ""));
function medicoPresencial(estado: string, local: string, _pref = ""): string | null {
  if (NORDESTE.includes(estado)) return "victor";
  if (estado === "SP") return ehMoema(local) ? "magno" : ehVilaMariana(local) ? "bucomaxilo" : ehMooca(local) ? "afonso" : "magno";
  if (estado === "RS") return "gustavo";
  return null;
}
function unidadesDe(estado: string) {
  if (NORDESTE.includes(estado)) return "Salvador";
  if (estado === "SP") return "em São Paulo há 3 unidades presenciais (regra de 25/12/2026): MOEMA, com o Dr. Magno Liberato (Alameda dos Jurupis, 455, 10º andar; segunda à tarde e quinta à tarde e à noite; sempre cite o Instagram dele: instagram.com/drmagnoliberato), "
    + "VILA MARIANA (Vila Clementino, Rua Botucatu, 591, conjunto 122, pertinho do metrô Hospital São Paulo, com a Equipe Clínica Bucomaxilofacial) e MOOCA (Av. Paes de Barros, 3399, com o Dr. Afonso). "
    + "Plano AMIL → somente Vila Mariana (não ofereça as outras). Qualquer outro plano, particular ou sem plano → ofereça as 3 e deixe a pessoa escolher.";
  if (estado === "RS") return "Porto Alegre";
  return "";
}
// mensagem de avaliação do site ("*Principal incômodo:* ... *Há quanto tempo...:* ...") -> linhas "• campo: valor"
function quizDe(textos: string[]): string {
  const t = textos.find((x) => /avalia[cç][aã]o no site|avalia[cç][aã]o do site|site da alinha face/i.test(x));
  if (!t) return "";
  const linhas: string[] = [];
  for (const m of t.matchAll(/\*([^*:]{2,60}):\*\s*([^*]+)/g)) {
    const campo = m[1].trim(), valor = m[2].replace(/\s+/g, " ").trim();
    if (!valor || /^nome$/i.test(campo)) continue;
    linhas.push("• " + campo + ": " + valor.replace(/\s*(Gostaria de|Olá|Oi)\b.*$/i, "").trim());
  }
  if (linhas.length) return linhas.join("\n");
  return t.replace(/\s+/g, " ").slice(0, 500);
}
// Conversa no IA365 (desde 01/12/2026): aceita o id da conversa ou o telefone com 55. Chave: segredo IA365_API_KEY.
const IA365_BASE = "https://app.ia365.com.br/api/v1/agents/f31c4c00-a7ac-4bd7-834d-944bbbad912c";
function convDe(tel: string, chatId: string) {
  let t = String(tel || "").replace(/\D/g, "");
  if (t.length === 10 || t.length === 11) t = "55" + t;
  return t.length >= 12 ? t : String(chatId || "");
}
async function mensagensIA365(conv: string): Promise<any[]> {
  const k = Deno.env.get("IA365_API_KEY");
  if (!k || !conv) return [];
  try {
    const r = await fetch(`${IA365_BASE}/conversations/${encodeURIComponent(conv)}/messages?limit=100`, { headers: { "x-api-key": k } });
    const j = r.ok ? await r.json() : null;
    return Array.isArray(j?.data) ? j.data : [];
  } catch { return []; }
}
async function textosDoPaciente(conv: string): Promise<string[]> {
  return (await mensagensIA365(conv)).filter((m: any) => m.from === "customer" && m.text).map((m: any) => String(m.text));
}
async function mensagensDoChat(conv: string): Promise<{ de: string; texto: string }[]> {
  return (await mensagensIA365(conv)).filter((m: any) => m.text && m.from !== "system")
    .sort((a: any, b: any) => String(a.at).localeCompare(String(b.at)))
    .map((m: any) => ({ de: m.from === "customer" ? "p" : "b", texto: String(m.text) }));
}
// resposta do paciente logo depois de uma pergunta da Bia que case com o padrão
function respostaA(ms: { de: string; texto: string }[], pergunta: RegExp) {
  for (let i = ms.length - 1; i >= 0; i--) {
    if (ms[i].de === "b" && pergunta.test(ms[i].texto)) {
      const r = ms.slice(i + 1).find((m) => m.de === "p");
      if (r) return r.texto;
    }
  }
  return "";
}
async function chatPorTelefone(tel: string): Promise<string> {
  const t8 = String(tel || "").replace(/\D/g, "").slice(-8);
  if (t8.length < 8) return "";
  const r = await fetch(`${SB_URL}/rest/v1/funil_whats?select=chat_id&tel8=eq.${t8}&limit=1`,
    { headers: { apikey: SR, Authorization: `Bearer ${SR}` } });
  return r.ok ? ((await r.json())[0]?.chat_id || "") : "";
}

// ================= Agenda do Google do Dr. Gustavo <-> funil (só casos Alinha Face) =================
// Um Apps Script na conta Google que edita a agenda do Gustavo chama acao=google a cada 5 minutos com os
// eventos da Alinha Face (título = id da conversa da Bia, ou título com "Alinha Face"). Aqui:
//  - evento novo da Bia/equipe -> ficha ganha data, hora e cirurgião (cria a ficha se não existir);
//  - evento mudou de horário no Google -> ficha acompanha; ficha mudou no funil -> evento é movido;
//  - consulta do Gustavo lançada no funil sem evento -> o script cria o evento no Google;
//  - evento apagado no Google -> a ficha perde a data (e fica avisado na próxima ação);
//  - ficha perdeu a data / foi para "perdido" / trocou de cirurgião -> o evento é apagado.
const GUSTAVO = "gu.martins00@gmail.com";
// (21/12) a mesma sincronização serve para mais de um médico: o Apps Script de cada um manda "medico" (gustavo | magno).
// Fichas ligadas guardam dados.googleAgenda = chave do médico (as antigas, sem o campo, são do Gustavo).
const AGENDAS_GOOGLE: Record<string, string> = { gustavo: GUSTAVO, magno: "magnoliberato@hotmail.com" };
let G_MED = "gustavo", G_EMAIL = GUSTAVO, G_NOME = "Dr. Gustavo";
function escolheAgenda(p: any) {
  G_MED = AGENDAS_GOOGLE[String(p?.medico || "")] ? String(p.medico) : "gustavo";
  G_EMAIL = AGENDAS_GOOGLE[G_MED];
  G_NOME = G_MED === "gustavo" ? "Dr. Gustavo" : (MEDICOS[G_MED]?.nome || G_MED);
}
const daAgenda = (f: any) => f.cirurgiao_email === G_EMAIL || (!!f.dados?.googleEventId && (f.dados.googleAgenda || "gustavo") === G_MED);
const PREFIXO_CHAT = "3F6791F13320F0B1D9489ADC800E9477-";
function quandoSP(iso: string) {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso));
  const g = (t: string) => f.find((x) => x.type === t)!.value;
  return { data: `${g("year")}-${g("month")}-${g("day")}`, hora: `${g("hour")}:${g("minute")}` };
}
// "2026-11-05" + "10:15" (hora de Brasília) -> ISO em UTC
function isoSP(d: string, h: string, somaMin = 0) {
  const x = new Date(`${d}T${(h || "09:00").slice(0, 5)}:00-03:00`);
  return new Date(x.getTime() + somaMin * 60000).toISOString();
}
// origem das alterações nas fichas (auditoria 058): vai no cabeçalho x-origem (só ASCII)
let ORIGEM = "Bia (WhatsApp)";
const dbg = (path: string, init: RequestInit = {}) => fetch(`${SB_URL}/rest/v1/${path}`, {
  ...init, headers: { apikey: SR, Authorization: `Bearer ${SR}`, "Content-Type": "application/json", "x-origem": ORIGEM, ...(init.headers || {}) },
});
const semAc2 = (s: string) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
function histAdd(d: any, texto: string) {
  const h = Array.isArray(d.historico) ? d.historico : [];
  h.push({ data: new Date().toISOString().slice(0, 10), texto });
  d.historico = h.slice(-40);
}
function eventoDaFicha(p: any) {
  const d = p.dados, online = (d.modalidade || "Online") !== "Presencial";
  const conv = d.convenio === "Sim" ? (d.nomeConvenio || "sim") : d.convenio === "Não" ? "particular" : "a confirmar";
  return {
    paciente_id: p.id,
    titulo: `Alinha Face — ${d.nome || "Paciente"} (${online ? "on-line" : "presencial"})`,
    inicio: isoSP(d.dataConsulta, d.horaConsulta), fim: isoSP(d.dataConsulta, d.horaConsulta, online ? 15 : 30),
    local: online ? "Online" : (d.local || "Presencial"),
    desc: [`Paciente: ${d.nome || ""}`, d.telefone ? `WhatsApp: ${d.telefone}` : "", `Convênio: ${conv}`,
      d.tratamento ? `Queixa/tratamento: ${d.tratamento}` : "", d.resumoCaso ? `Resumo: ${d.resumoCaso}` : "",
      "", `Ficha: ${p.id}`, "Lançado pelo funil Alinha Face (sincronizado)."].filter((x) => x !== null).join("\n"),
  };
}
let SIMULAR = false;   // acao=google com simular=true: só diz o que faria, não grava
async function salvarFicha(id: string, dados: any) {
  if (SIMULAR) return;
  dados.atualizadoEm = new Date().toISOString();
  const r = await dbg(`funil_pacientes?id=eq.${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ dados }) });
  if (!r.ok) throw new Error("salvar ficha " + id + ": " + (await r.text()).slice(0, 200));
}
async function gravarOcupadosGoogle(ocupados: any[], de: string) {
  // só início e fim (sem título); substitui os bloqueios "google" do Gustavo a partir de 'de'
  const iniDe = quandoSP(de);
  await dbg(`agenda_bloqueios?medico=eq.${G_MED}&motivo=eq.google&inicio=gte.${encodeURIComponent(iniDe.data + "T00:00:00")}`, { method: "DELETE" });
  const linhas = ocupados.filter((o: any) => o && o.inicio && o.fim).slice(0, 2000).map((o: any) => {
    const a = quandoSP(o.inicio), b = quandoSP(o.fim);
    return { medico: G_MED, inicio: `${a.data}T${a.hora}:00`, fim: `${b.data}T${b.hora}:00`, motivo: "google" };
  }).filter((l: any) => l.fim > l.inicio);
  if (linhas.length) await dbg("agenda_bloqueios", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify(linhas) });
  return linhas.length;
}
async function googleSync(p: any) {
  escolheAgenda(p);
  const eventos: any[] = Array.isArray(p.eventos) ? p.eventos : [];
  let ocupadosGravados = 0;
  if (Array.isArray(p.ocupados) && String(p.simular || "") !== "true") { try { ocupadosGravados = await gravarOcupadosGoogle(p.ocupados, new Date().toISOString()); } catch (e) { console.error("ocupados", e); } }
  const hoje = quandoSP(new Date().toISOString()).data;
  const de = quandoSP(p.de).data, ate = quandoSP(p.ate).data;
  const out = { criar: [] as any[], mover: [] as any[], apagar: [] as string[], fichas_atualizadas: 0, fichas_novas: 0, avisos: [] as string[] };

  // fichas do Gustavo + todas que já têm evento ligado
  const rf = await dbg(`funil_pacientes?select=id,dados,cirurgiao_email&or=(cirurgiao_email.eq."${G_EMAIL}",dados->>googleEventId.not.is.null)`);
  const fichas: any[] = (rf.ok ? await rf.json() : []).filter(daAgenda);
  const porEvento = new Map<string, any>();
  for (const f of fichas) if (f.dados.googleEventId) porEvento.set(f.dados.googleEventId, f);
  let todosNomes: any[] | null = null;
  const vistos = new Set<string>();
  const ligados = new Set<string>();
  const idsRecebidos = new Set<string>(eventos.map((e: any) => e.id));
  SIMULAR = String(p.simular || "") === "true";

  for (const ev of eventos) {
    vistos.add(ev.id);
    const q = quandoSP(ev.inicio);
    const titulo = String(ev.titulo || ""), desc = String(ev.desc || "");
    const online = !/presencial/i.test(titulo + " " + (ev.local || "")) ;
    let f = porEvento.get(ev.id);
    let nova = false;
    if (!f) {
      // 1) evento criado pelo funil: "Ficha: ID" na descrição
      const mf = desc.match(/Ficha:\s*([\w-]+)/);
      if (mf) { const r = await dbg(`funil_pacientes?select=id,dados,cirurgiao_email&id=eq.${encodeURIComponent(mf[1])}`); f = r.ok ? (await r.json())[0] : null; }
      // 2) evento da Bia: título = id da conversa, que termina no telefone
      const tel = titulo.startsWith(PREFIXO_CHAT) ? titulo.slice(PREFIXO_CHAT.length).replace(/\D/g, "") : (desc.match(/(?:whats\w*|tel\w*)\D{0,3}([\d ()+-]{10,})/i)?.[1] || "").replace(/\D/g, "");
      if (!f && tel.length >= 8) {
        const r = await dbg(`funil_pacientes?select=id,dados,cirurgiao_email&dados->>telefone=like.*${tel.slice(-8)}&order=atualizado_em.desc&limit=1`);
        f = r.ok ? (await r.json())[0] : null;
      }
      // 3) lançado à mão com "Alinha Face" no título: procura pelo nome (só se for único)
      if (!f && !titulo.startsWith(PREFIXO_CHAT)) {
        if (!todosNomes) { const r = await dbg("funil_pacientes?select=id,nome:dados->>nome&limit=5000"); todosNomes = r.ok ? await r.json() : []; }
        const t = semAc2(titulo);
        const cands = todosNomes!.filter((x) => {
          const pal = semAc2(x.nome).split(/\s+/).map((w: string) => w.replace(/[^a-z0-9]/g, "")).filter((w: string) => w.length >= 3);
          return pal.length >= 2 && pal.slice(0, 2).every((w: string) => new RegExp(`\\b${w}\\b`).test(t));
        });
        if (cands.length === 1) { const r = await dbg(`funil_pacientes?select=id,dados,cirurgiao_email&id=eq.${encodeURIComponent(cands[0].id)}`); f = r.ok ? (await r.json())[0] : null; }
      }
      // ligado a outro evento? não mexe (evita duas consultas brigando pela mesma ficha)
      // ligada a outro evento que ainda existe? não mexe. Se o outro sumiu, foi remarcação: liga neste.
      // evento que já passou nunca é ligado a uma ficha (caso Thays 30/11: uma consulta antiga voltou a ser "a consulta" da ficha)
      if (f && q.data < hoje) continue;
      if (f && f.dados.googleEventId && f.dados.googleEventId !== ev.id && idsRecebidos.has(f.dados.googleEventId)) { out.avisos.push(`ficha ${f.id} já ligada a outro evento`); continue; }
      if (!f) {
        if (q.data < hoje) continue;                    // não importa o passado
        const t8 = tel.slice(-8);
        const nome = titulo.startsWith(PREFIXO_CHAT)
          ? ((desc.match(/nome[^:\n]*:\s*([^\n]+)/i)?.[1] || desc.split("\n")[0] || "Paciente").trim())
          : titulo.replace(/alinha\s*face/ig, "").replace(/(^|\s)(1a|1º|1°|1ª|c|r|retorno|online|on-line|consulta|sem custo|dd)(?=\s|$)/ig, " ").replace(/[-–—|]+/g, " ").replace(/\s+/g, " ").trim();
        const id = "gc" + q.data.replace(/-/g, "") + "-" + (t8 || Math.random().toString(36).slice(2, 10));
        f = { id, dados: { nome: nome || "Paciente", telefone: tel || "", etapa: "lead", tratamento: "A definir", convenio: "Não sabe",
          pagamento: "A definir", origem: "Outro", fonte: `Agenda Google (${G_NOME})`, opme: 0, valorProposta: 0, historico: [],
          observacoes: `⚠ ficha criada pela agenda do Google do ${G_NOME}; conferir nome e telefone` + (desc ? "\n" + desc.slice(0, 400) : ""),
          criadoEm: new Date().toISOString() } };
        nova = true;
      }
      // liga e copia o horário do Google
      const d = f.dados;
      d.googleEventId = ev.id; d.googleQuando = `${q.data} ${q.hora}`; d.googleAgenda = G_MED; delete d.googleApagado;
      if (/^(Consulta apagada|Paciente desmarcou)/.test(String(d.proximaAcao || ""))) { d.proximaAcao = ""; d.dataProximaAcao = ""; }
      if (d.dataConsulta !== q.data || (d.horaConsulta || "").slice(0, 5) !== q.hora) histAdd(d, `Consulta na agenda do Google do ${G_NOME}: ${q.data.split("-").reverse().join("/")} às ${q.hora}`);
      d.dataConsulta = q.data; d.horaConsulta = q.hora; d.cirurgiao = G_EMAIL;
      // o evento do Google só preenche a modalidade quando a ficha não tem; nunca troca Presencial por Online
      if (!d.modalidade) d.modalidade = online ? "Online" : "Presencial";
      else if (d.modalidade === "Online" && !online) d.modalidade = "Presencial";
      if (d.modalidade === "Online") d.local = "Online";
      else if (!d.local || d.local === "Online") d.local = "";
      if (["triagem", "lead", "noshow", "perdido", undefined, ""].includes(d.etapa) && q.data >= hoje) d.etapa = "agendou";
      ligados.add(f.id);
      if (nova && SIMULAR) { out.fichas_novas++; out.avisos.push("nova ficha: " + d.nome + " " + q.data + " " + q.hora); }
      else if (nova) {
        const r = await dbg("funil_pacientes", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ id: f.id, dados: d }) });
        if (!r.ok) { out.avisos.push("criar ficha: " + (await r.text()).slice(0, 150)); continue; }
        out.fichas_novas++;
      } else { await salvarFicha(f.id, d); out.fichas_atualizadas++; }
      porEvento.set(ev.id, f);
      continue;
    }

    // já ligado: quem mudou?
    ligados.add(f.id);
    const d = f.dados;
    const doGoogle = `${q.data} ${q.hora}`;
    const doFunil = d.dataConsulta && d.horaConsulta ? `${d.dataConsulta} ${String(d.horaConsulta).slice(0, 5)}` : "";
    const ultimo = d.googleQuando || "";
    const valida = doFunil && f.cirurgiao_email === G_EMAIL && d.etapa !== "perdido";
    if (!valida) {
      // o funil desmarcou (sem data, perdido ou outro cirurgião): apaga o evento futuro
      if (q.data >= hoje) out.apagar.push(ev.id);
      delete d.googleEventId; delete d.googleQuando;
      histAdd(d, `Consulta tirada da agenda do Google do ${G_NOME} (desmarcada no funil)`);
      await salvarFicha(f.id, d); out.fichas_atualizadas++;
      continue;
    }
    if (doGoogle !== ultimo && (doFunil === ultimo || doFunil === doGoogle)) {
      // mudou no Google
      d.dataConsulta = q.data; d.horaConsulta = q.hora; d.googleQuando = doGoogle;
      histAdd(d, `Consulta remarcada na agenda do Google: ${q.data.split("-").reverse().join("/")} às ${q.hora}`);
      await salvarFicha(f.id, d); out.fichas_atualizadas++;
    } else if (doFunil !== ultimo && doGoogle === ultimo) {
      // mudou no funil: move o evento
      const e = eventoDaFicha(f);
      out.mover.push({ evento_id: ev.id, paciente_id: f.id, inicio: e.inicio, fim: e.fim, titulo: e.titulo });
      d.googleQuando = doFunil;
      await salvarFicha(f.id, d); out.fichas_atualizadas++;
    } else if (doGoogle !== doFunil) {
      // os dois mudaram: vale o Google
      d.dataConsulta = q.data; d.horaConsulta = q.hora; d.googleQuando = doGoogle;
      histAdd(d, `Consulta ajustada pela agenda do Google: ${q.data.split("-").reverse().join("/")} às ${q.hora}`);
      await salvarFicha(f.id, d); out.fichas_atualizadas++;
    }
  }

  // fichas ligadas cujo evento sumiu do Google (apagado lá) e fichas do Gustavo sem evento (criar no Google)
  for (const f of fichas) {
    if (ligados.has(f.id)) continue;
    const d = f.dados;
    const temData = d.dataConsulta && d.horaConsulta && d.dataConsulta >= hoje && d.dataConsulta <= ate;
    if (d.googleEventId && !vistos.has(d.googleEventId)) {
      const [gd] = String(d.googleQuando || "").split(" ");
      if (eventos.length && gd && gd >= hoje && gd >= de && gd <= ate) {
        histAdd(d, `Consulta apagada da agenda do Google do ${G_NOME} (era ${gd.split("-").reverse().join("/")} ${String(d.googleQuando).split(" ")[1] || ""})`);
        delete d.googleEventId; delete d.googleQuando;
        if (d.dataConsulta === gd) { d.dataConsulta = ""; d.horaConsulta = ""; }
        d.googleApagado = true;
        d.proximaAcao = `Consulta apagada da agenda do Google do ${G_NOME} — confirmar com o paciente / remarcar`;
        d.dataProximaAcao = hoje;
        await salvarFicha(f.id, d); out.fichas_atualizadas++;
      }
      continue;
    }
    if (!d.googleEventId && !d.googleApagado && f.cirurgiao_email === G_EMAIL && temData && !["perdido", "noshow"].includes(d.etapa)) {
      out.criar.push(eventoDaFicha(f));
    }
  }
  return { ...out, ocupados: ocupadosGravados, simulado: SIMULAR };
}
function vistosOuFuturo(f: any) { return !!f.dados.googleQuando; }
async function googleVincular(p: any) {
  SIMULAR = false;
  escolheAgenda(p);
  const lista: any[] = Array.isArray(p.vinculos) ? p.vinculos : [];
  let n = 0;
  for (const v of lista) {
    const r = await dbg(`funil_pacientes?select=id,dados&id=eq.${encodeURIComponent(v.paciente_id)}`);
    const f = r.ok ? (await r.json())[0] : null;
    if (!f) continue;
    const q = quandoSP(v.inicio);
    f.dados.googleEventId = v.evento_id; f.dados.googleQuando = `${q.data} ${q.hora}`; f.dados.googleAgenda = G_MED;
    histAdd(f.dados, `Consulta lançada na agenda do Google do ${G_NOME}: ${q.data.split("-").reverse().join("/")} às ${q.hora}`);
    await salvarFicha(f.id, f.dados); n++;
  }
  return { ok: true, ligados: n };
}

// quem atende este paciente
function rota(estado: string, mod: string) {
  if (!estado) return { tipo: "perguntar", instrucao: "Mande no campo estado a CIDADE que a pessoa disse (o sistema descobre o estado sozinho) e use esta intenção de novo, sem perguntar nada à pessoa. Se ela ainda não disse a cidade, pergunte só a cidade. Nunca pergunte o estado." };
  if (!mod) {
    // oferece só o presencial mais perto (nunca Salvador/Porto Alegre para quem mora em SP, por exemplo)
    const perto = estado === "SP" ? "São Paulo" : NORDESTE.includes(estado) ? "Salvador" : estado === "RS" ? "Porto Alegre" : "";
    return { tipo: "perguntar", instrucao: perto
      ? `Pergunte, em 1 frase, se a pessoa prefere consulta on-line (por vídeo) ou presencial em ${perto}. Não cite outras cidades.`
      : "Ofereça a consulta on-line (por vídeo, sem sair de casa) e siga para os horários. Não cite cidades com presencial, a não ser que a pessoa peça presencial." };
  }
  if (mod === "Presencial") {
    if (!medicoPresencial(estado, "")) return { tipo: "perguntar", instrucao: "No estado da pessoa não há consulta presencial. Ofereça a consulta on-line (por vídeo, sem sair de casa). Só se ela insistir no presencial, diga que existe em São Paulo, Salvador e Porto Alegre." };
    return { tipo: "presencial", instrucao:
      "Consulta presencial NÃO é marcada por você e não tem horário para oferecer. "
      + `Unidades para esta pessoa: ${unidadesDe(estado)}. Se ainda não souber, pergunte qual unidade e quais dias e períodos ela prefere. `
      + "Depois use a intenção \"Agendar consulta on-line ou encaminhar presencial ao cirurgião\" com modalidade presencial, SEM data e hora, nome, local (unidade), preferencia e em observacao um resumo curto da conversa. "
      + "Não envie link da Ana Clara e não transfira." };
  }
  if (NORDESTE.includes(estado)) {
    if (mod === "Presencial" && estado !== "BA") {
      return { tipo: "funil", medico: "victor", aviso: "A consulta presencial do Nordeste é em Salvador (BA). Confirme se a pessoa consegue ir até Salvador; se não, ofereça a consulta online." };
    }
    return { tipo: "funil", medico: "victor" };
  }
  // São Paulo: on-line 80% Magno / 10% Gustavo / 10% Victor (medicoSPOnline); presencial Moema, Vila Mariana ou Mooca
  if (estado === "SP") return { tipo: "funil", medico: "magno" };
  // on-line dos demais estados (RS etc.): Dr. Gustavo pela agenda do funil (só :15 e :45; ocupados vêm do Google dele)
  if (mod === "Online") return { tipo: "funil", medico: "gustavo" };
  if (estado === "RS") {
    return { tipo: "ana_clara", instrucao: "Consulta presencial em Porto Alegre: siga como sempre e envie o link do WhatsApp da Ana Clara para ela marcar." };
  }
  return { tipo: "perguntar", instrucao: "No estado da pessoa não há consulta presencial. Ofereça a consulta on-line (por vídeo, sem sair de casa). Só se ela insistir no presencial, diga que existe em São Paulo, Salvador e Porto Alegre." };
}

// Divisão das consultas ON-LINE de SP (decisão do Claudemir, 23/11/2026): 50% Dr. Victor, 30% Dr. Gustavo, 20% Dr. Afonso.
// Vai para quem está mais abaixo da sua meta, contando as consultas on-line de pacientes de SP dos últimos 30 dias
// (e as futuras). A escolha só muda quando entra uma consulta nova, então "consultar" e "agendar" caem no mesmo médico.
// 16/12/2026: on-line de SP = Dr. Magno Liberato SEMPRE primeiro (seg e qui à tarde). Quando a pessoa pede outro dia
// ou não pode nos horários dele, o rodízio é entre Dr. Victor (80%) e Dr. Gustavo (20%). Dr. Afonso não faz on-line.
const META_SP_ONLINE: Record<string, number> = { victor: 0.8, gustavo: 0.2, magno: 0, afonso: 0 };
const EMAIL_CHAVE: Record<string, string> = { "admvictorssa@gmail.com": "victor", "gu.martins00@gmail.com": "gustavo", "dr.aptrindadefilho@gmail.com": "afonso", "magnoliberato@hotmail.com": "magno" };
async function medicoSPOnline(_semGustavo = false): Promise<{ chave: string; ordem: string[]; contagem: Record<string, number> }> {
  // conta a partir de 26/11/2026 (início da divisão 80/20), no máximo os últimos 30 dias — assim o Victor não recebe
  // uma fila de "atrasados" de antes da regra
  const d30 = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  const desde = d30 > "2026-12-15" ? d30 : "2026-12-15";   // contagem recomeça com a regra 80/10/10
  const conta: Record<string, number> = { victor: 0, gustavo: 0, afonso: 0, magno: 0 };
  try {
    const r = await dbg(`funil_pacientes?select=cirurgiao_email,cidade:dados->>cidade,tel:dados->>telefone&dados->>modalidade=eq.Online&dados->>dataConsulta=gte.${desde}`);
    const lista: any[] = r.ok ? await r.json() : [];
    for (const f of lista) {
      const ch = EMAIL_CHAVE[f.cirurgiao_email || ""]; if (!ch) continue;
      const c = String(f.cidade || ""); let t = String(f.tel || "").replace(/\D/g, "");
      if (t.startsWith("55") && t.length >= 12) t = t.slice(2);
      const ehSP = /(^|[^a-z])sp\b|s[aã]o paulo/i.test(c) || (/^1[1-9]/.test(t) && !/\b(RS|BA|PR|SC|MG|RJ|GO|DF|PE|CE)\s*$/i.test(c));
      if (ehSP) conta[ch]++;
    }
  } catch { /* sem contagem: segue a meta pura */ }
  // Magno primeiro, sempre; depois Victor/Gustavo na ordem de quem está mais longe da meta 80/20
  const total = conta.victor + conta.gustavo;
  const resto = ["victor", "gustavo"].map((ch) => ({ ch, f: META_SP_ONLINE[ch] * (total + 1) - conta[ch] }))
    .sort((a, b) => b.f - a.f).map((x) => x.ch);
  const ordem = ["magno", ...resto];
  return { chave: "magno", ordem, contagem: conta };
}

async function rpc(fn: string, body: unknown) {
  const r = await fetch(`${SB_URL}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: SR, Authorization: `Bearer ${SR}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`${fn}: ${r.status} ${t.slice(0, 300)}`);
  return t ? JSON.parse(t) : null;
}

function min(h: string) { const [a, b] = h.split(":").map(Number); return a * 60 + (b || 0); }
function hm(m: number) { const h = Math.floor(m / 60), x = m % 60; return x ? `${h}h${String(x).padStart(2, "0")}` : `${h}h`; }
// faixas contínuas do dia: ["08:00","08:15",...,"13:45"] -> "das 8h às 14h"
function faixas(hs: string[]) {
  const ms = hs.map(min).sort((a, b) => a - b);
  let passo = 60;
  for (let i = 1; i < ms.length; i++) if (ms[i] - ms[i - 1] > 0) passo = Math.min(passo, ms[i] - ms[i - 1]);
  const blocos: [number, number][] = [];
  for (const m of ms) {
    const u = blocos[blocos.length - 1];
    if (u && m - u[1] <= passo) u[1] = m; else blocos.push([m, m]);
  }
  // grade do Dr. Gustavo (só :15/:45, consultas de 15 min): a faixa termina 15 min depois do último horário
  const fim = hs.length && hs.every((h) => /:(15|45)$/.test(h)) ? 15 : passo;
  return blocos.map(([a, b]) => a === b ? `às ${hm(a)}` : `das ${hm(a)} às ${hm(b + fim)}`).join(" e ");
}

// até 6 horários em até 3 dias, espalhados ao longo do dia (manhã, tarde, noite) para a Bia oferecer
function escolher(slots: { data: string; hora: string }[]) {
  const porDia = new Map<string, string[]>();
  // o banco nem sempre devolve em ordem: ordena por dia e hora antes de escolher
  const ord = [...slots].sort((x, y) => (x.data + x.hora).localeCompare(y.data + y.hora));
  for (const s of ord) {
    if (!porDia.has(s.data)) { if (porDia.size >= 3) continue; porDia.set(s.data, []); }
    porDia.get(s.data)!.push(s.hora);
  }
  const out: { data: string; hora: string; texto: string }[] = [];
  for (const [d, hs] of porDia) {
    const pega: string[] = [];
    // em cada período pega o horário mais perto de um "bom horário" (não o primeiro, que dava sempre 8h e 12h)
    for (const [de, ate, alvo] of [["00:00", "12:00", "10:00"], ["12:00", "17:00", "14:30"], ["17:00", "24:00", "18:30"]]) {
      const cand = hs.filter((x) => x >= de && x < ate && !pega.includes(x));
      if (!cand.length) continue;
      cand.sort((a, b) => Math.abs(min(a) - min(alvo)) - Math.abs(min(b) - min(alvo)));
      pega.push(cand[0]);
    }
    for (const h of pega.slice(0, 2)) out.push({ data: d, hora: h, texto: quando(d, h) });
  }
  return out;
}

// ================= Ficha do paciente para a Bia (intenção "Consultar ficha do paciente", 02/12/2026) =================
// Só a ficha do próprio número que está conversando (telefone = {{user_id}} do IA365). Nunca de outro paciente.
const ETAPA_BIA: Record<string, string> = {
  triagem: "conversa nova", lead: "lead (ainda não agendou)", agendou: "consulta agendada", noshow: "faltou à consulta",
  compareceu: "já consultou", exames_sol: "já consultou; exames pedidos", exames_ok: "exames entregues; aguardando retorno do cirurgião",
  retorno: "retorno com o cirurgião feito", proposta: "proposta de tratamento enviada", docs_conv: "juntando documentos para o convênio",
  autorizacao: "aguardando autorização do convênio", autorizado: "cirurgia autorizada pelo convênio; falta marcar a data",
  cir_marcada: "cirurgia marcada", cir_feita: "cirurgia realizada", posop: "pós-operatório", perdido: "atendimento encerrado",
};
const dataBR = (d: string) => { const m = String(d || "").match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]}` : ""; };
function medicoPorEmail(e: string) { const m = Object.values(MEDICOS).find((x) => x.email === String(e || "").split("#")[0]); return m?.nome || ""; }
// estado quando a Bia não mandou: ficha do paciente (cidade ou médico da consulta) e, por último, o DDD do telefone
const DDD_UF: Record<string, string> = { "11":"SP","12":"SP","13":"SP","14":"SP","15":"SP","16":"SP","17":"SP","18":"SP","19":"SP","21":"RJ","22":"RJ","24":"RJ","27":"ES","28":"ES",
  "31":"MG","32":"MG","33":"MG","34":"MG","35":"MG","37":"MG","38":"MG","41":"PR","42":"PR","43":"PR","44":"PR","45":"PR","46":"PR","47":"SC","48":"SC","49":"SC",
  "51":"RS","53":"RS","54":"RS","55":"RS","61":"DF","62":"GO","64":"GO","63":"TO","65":"MT","66":"MT","67":"MS","68":"AC","69":"RO",
  "71":"BA","73":"BA","74":"BA","75":"BA","77":"BA","79":"SE","81":"PE","87":"PE","82":"AL","83":"PB","84":"RN","85":"CE","88":"CE","86":"PI","89":"PI",
  "91":"PA","93":"PA","94":"PA","92":"AM","97":"AM","95":"RR","96":"AP","98":"MA","99":"MA" };
// estado pela CIDADE que a pessoa disse (tabela funil_cidades, 5.570 municípios do IBGE). A Bia nunca pergunta o estado.
// Ordem: sigla escrita ("Campinas/SP") → nome do estado ou capital → cidade (nome igual ou contido na frase) → estado citado no texto.
// Cidade com o mesmo nome em mais de um estado: desempata pelo DDD do telefone.
async function ufInteligente(texto: string, tel: string): Promise<{ uf: string; cidade?: string; duvida?: string[] }> {
  const s = semAcento(texto).replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
  if (!s) return { uf: "" };
  if (s.length === 2 && SIGLAS.has(s.toUpperCase())) return { uf: s.toUpperCase() };
  const sig = s.split(" ").reverse().find((w) => w.length === 2 && SIGLAS.has(w.toUpperCase()));
  if (sig && s.split(" ").length > 1) return { uf: sig.toUpperCase() };
  if (ESTADOS[s]) return { uf: ESTADOS[s] };
  const limpo = s.replace(/^(eu )?(moro|resido|sou|estou|fico|vivo)( aqui)?( em| de| no| na)? /, "").replace(/^(cidade de|municipio de|aqui em|em|de) /, "").trim();
  try {
    const r = await fetch(SB_URL + "/rest/v1/rpc/cidades_no_texto", { method: "POST",
      headers: { apikey: SR, Authorization: "Bearer " + SR, "Content-Type": "application/json" }, body: JSON.stringify({ p_texto: limpo }) });
    const rows: any[] = r.ok ? await r.json() : [];
    if (rows.length) {
      const top = rows.filter((x) => x.exata === rows[0].exata && String(x.nome).length === String(rows[0].nome).length);
      const ufs = [...new Set(top.map((x) => x.uf))];
      if (ufs.length === 1) return { uf: ufs[0], cidade: top[0].nome };
      const d = String(tel || "").replace(/\D/g, "");
      const pelaDDD = d.length >= 12 && d.startsWith("55") ? DDD_UF[d.slice(2, 4)] : "";
      if (pelaDDD && ufs.includes(pelaDDD)) return { uf: pelaDDD, cidade: top[0].nome };
      return { uf: "", cidade: top[0].nome, duvida: ufs };
    }
  } catch { /* sem a tabela: segue */ }
  return { uf: uf(s) };
}
async function estadoPorTelefone(tel: string): Promise<string> {
  const d = String(tel || "").replace(/\D/g, "");
  const t8 = d.slice(-8);
  if (t8.length === 8) {
    try {
      const r = await dbg(`funil_pacientes?select=dados,cirurgiao_email&dados->>telefone=like.*${t8}&order=atualizado_em.desc&limit=1`);
      const f = r.ok ? (await r.json())[0] : null;
      const e = uf(String(f?.dados?.cidade || ""));
      if (e) return e;
      if (/gu\.martins00/.test(String(f?.cirurgiao_email || f?.dados?.cirurgiao || ""))) return "RS";
    } catch { /* segue pelo DDD */ }
  }
  if (d.length >= 12 && d.startsWith("55")) return DDD_UF[d.slice(2, 4)] || "";
  return "";
}
// primeiro nome "chamável" a partir do nome do perfil do WhatsApp ou da ficha (23/12: a Bia não recebe o nome do perfil do IA365)
const NAO_NOME = new Set(["sem","nome","familia","família","clinica","clínica","dr","dra","doutor","doutora","sr","sra","mae","mãe","pai","amor","vida","oficial","studio","loja","store","contato","cliente","paciente","whatsapp","business","the","eu","meu","minha","deus","jesus","fe","fé","advogado","advogada","consultorio","consultório","atendimento","empresa","bebe","bebê","boss","filho","filha","tia","tio","vo","vó","vô"]);
function primeiroNome(n: string): string {
  const w = String(n || "").normalize("NFC").replace(/[^\p{L}\s'-]/gu, " ").trim().split(/\s+/)[0] || "";
  if (w.length < 2 || w.length > 20 || NAO_NOME.has(w.toLowerCase())) return "";
  if (/^(.)\1+$/i.test(w)) return "";
  return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
}
async function nomeDoWhats(t8: string): Promise<string> {
  try {
    const r = await fetch(`${SB_URL}/rest/v1/funil_whats?select=nome&tel8=eq.${t8}&order=ultima_em.desc.nullslast&limit=1`, { headers: { apikey: SR, Authorization: `Bearer ${SR}` } });
    return r.ok ? String((await r.json())[0]?.nome || "") : "";
  } catch { return ""; }
}
const INSTR_NOME = (n: string) => n
  ? `"${n}" é só o nome do perfil do WhatsApp/ficha. Use-o na primeira mensagem e não pergunte o nome. MAS se, na conversa, a pessoa disser outro nome ("sou o Bruno", "meu nome é…", "pode me chamar de…") ou disser que fala por outra pessoa, use o nome que ela disse em TODAS as mensagens, inclusive na confirmação da consulta, e passe esse nome ao agendar.`
  : "O perfil não tem um nome de pessoa: se precisar, pergunte como pode chamar.";
async function fichaParaBia(telefone: string) {
  const t8 = String(telefone || "").replace(/\D/g, "").slice(-8);
  if (t8.length < 8) return { ok: false, motivo: "sem_telefone", instrucao: "Não identifiquei o número desta conversa. Siga o atendimento normal; se a pessoa já for paciente, transfira para a equipe." };
  const r = await dbg(`funil_pacientes?select=id,dados,cirurgiao_email,atualizado_em&dados->>telefone=like.*${t8}&order=atualizado_em.desc&limit=5`);
  const fs = (r.ok ? await r.json() : []).filter((f: any) => String(f.dados?.demo || "") !== "true");
  const nomeW = await nomeDoWhats(t8);
  const d0 = fs[0]?.dados || {};
  const chamar = primeiroNome(d0.nome && !/^sem nome$/i.test(d0.nome) ? d0.nome : "") || primeiroNome(nomeW);
  if (!fs.length || (d0.etapa === "triagem" && !d0.dataConsulta)) return { ok: true, encontrado: false, chamar_de: chamar,
    instrucao: "Não há atendimento deste número no funil: é um contato novo. Siga a apresentação e o roteiro normal. " + INSTR_NOME(chamar) };
  const d = d0;
  const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
  const consulta = d.dataConsulta ? {
    data: dataBR(d.dataConsulta), hora: d.horaConsulta || "", modalidade: d.modalidade || "", local: d.modalidade === "Presencial" ? (d.local || "") : "on-line (o link chega 30 min antes)",
    situacao: String(d.dataConsulta) > hoje ? "futura" : String(d.dataConsulta) === hoje ? "hoje" : "já passou",
  } : null;
  const exames = (d.consultaPediuExames || d.examesPedidosEm || (d.examesTipos || []).length || d.examesPedidos) ? {
    pedidos: [...(Array.isArray(d.examesTipos) ? d.examesTipos : []), d.examesPedidos].filter(Boolean).join(" · ") || "exames de imagem pedidos pelo cirurgião",
    pedidos_em: dataBR(d.examesPedidosEm), agendado_para: dataBR(d.exameAgendadoPara), realizado_em: dataBR(d.exameRealizadoEm), resultado_entregue_em: dataBR(d.resultadoEntregueEm),
  } : null;
  let voucher: any = null;
  if (d.voucherEmitido) {
    const ate = new Date(String(d.voucherEmitido).slice(0, 10) + "T12:00:00Z"); ate.setUTCDate(ate.getUTCDate() + (Number(d.voucherValidade) || 5));
    const iso = ate.toISOString().slice(0, 10);
    voucher = { clinica: d.voucherParceiro || "clínica parceira", codigo: d.voucherCodigo || "", exames: d.voucherExames || "", emitido_em: dataBR(d.voucherEmitido), valido_ate: dataBR(iso), vencido: iso < hoje, situacao: d.voucherStatus || "" };
    if (/oral imagem/i.test(voucher.clinica)) voucher.endereco = "Av. Antônio Carlos Magalhães, 413 — Itaigara, Salvador/BA · (71) 3565-1333 · WhatsApp (71) 99281-3277 · seg. a sex. 8h às 18h, sáb. 8h às 12h";
  }
  const cirurgia = d.dataCirurgia ? { data: dataBR(d.dataCirurgia), hospital: d.hospital || "" } : null;
  return {
    ok: true, encontrado: true, chamar_de: chamar,
    paciente: { nome: d.nome || "", etapa: ETAPA_BIA[d.etapa] || d.etapa || "", cirurgiao: medicoPorEmail(fs[0].cirurgiao_email || d.cirurgiao) || "",
      convenio: d.nomeConvenio || (d.convenio === "Sim" ? "tem convênio" : d.convenio === "Não" ? "particular" : ""), consulta, exames, voucher, cirurgia },
    instrucao: INSTR_NOME(chamar) + " Esta é a ficha do PRÓPRIO paciente desta conversa. Use só para responder o que ele perguntou, com naturalidade, sem dizer que consultou ficha ou sistema. "
      + "Não dê diagnóstico, opinião clínica, valores ou previsão de autorização: isso é com o cirurgião ou a equipe. "
      + "Se a pergunta depender de algo que não está aqui (resultado de exame, valor, documento do convênio, data de cirurgia ainda não marcada), diga que vai passar para a equipe e transfira.",
  };
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  let p: Record<string, any> = Object.fromEntries(url.searchParams.entries());
  if (req.method === "POST") {
    try {
      const b = await req.json();
      if (b && typeof b === "object") p = { ...p, ...Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v == null ? "" : (typeof v === "object" ? v : String(v))])) } as any;
    } catch { /* corpo vazio */ }
  } else if (req.method !== "GET") return json({ erro: "use GET ou POST" }, 405);

  const tk = req.headers.get("x-agenda-token") || p.token || "";
  if (!TOKEN || tk !== TOKEN) return json({ erro: "acesso negado" }, 401);

  // contato "@lid" (o WhatsApp esconde o número): o telefone vem vazio ou como código; pega o número real pela conversa
  const telOk = (t: string) => /^\+?[\d\s()-]{10,}$/.test(String(t || "").trim());
  if (!telOk(p.telefone) && (p.chat_id || /@lid/.test(String(p.telefone || "")))) {
    try {
      const cid = p.chat_id || "";
      const r0 = await fetch(`${SB_URL}/rest/v1/funil_whats?select=telefone&chat_id=eq.${encodeURIComponent(cid)}&limit=1`,
        { headers: { apikey: SR, Authorization: `Bearer ${SR}` } });
      const t0 = r0.ok ? (await r0.json())[0]?.telefone : "";
      if (telOk(t0)) p.telefone = t0;
    } catch { /* segue sem */ }
  }
  let acao = semAcento(p.acao || (p.hora ? "agendar" : "horarios"));
  if (acao === "ficha") {
    try { return json(await fichaParaBia(telOk(p.telefone) ? p.telefone : String(p.chat_id || "").split("@")[0])); }
    catch { return json({ ok: false, instrucao: "Não consegui consultar agora. Se a pessoa já for paciente, transfira para a equipe." }); }
  }
  ORIGEM = /^google/.test(acao) ? (p.medico === "magno" ? "Agenda Google do Dr. Magno" : "Agenda Google do Dr. Gustavo") : acao === "presencial_auto" ? "Sistema (presencial automatico)" : "Bia (WhatsApp)";
  const telP = p.telefone || p.contact_phone || p.phone || String(p.chat_id || "").split("@")[0];
  const achou = await ufInteligente([p.cidade, p.estado, p.uf].filter(Boolean).join(" "), telP);
  let est = achou.uf;
  if (!est && achou.duvida?.length && ["horarios", "agendar", "presencial"].includes(acao)) {
    return json({ ok: false, motivo: "cidade_em_mais_de_um_estado", cidade: achou.cidade, estados: achou.duvida,
      instrucao: `Existe ${achou.cidade} em ${achou.duvida.join(", ")}. Pergunte só: "${achou.cidade} de qual estado?" e use esta intenção de novo com a resposta.` });
  }
  if (!est && ["horarios", "agendar"].includes(acao)) est = await estadoPorTelefone(telP);
  const mod = modalidade(p.modalidade || "");
  // a intenção de agendar também serve para DESMARCAR (cancelar = "sim")
  if (/^s/i.test(String(p.cancelar || "").trim()) || acao === "cancelar") {
    const tel = p.telefone || p.contact_phone || p.phone || "";
    const res = await rpc("cancelar_consulta", { p_telefone: tel, p_motivo: p.observacao || p.motivo || "" });
    if (!res?.ok) return json({ ok: false, motivo: res?.motivo,
      instrucao: res?.motivo === "sem_consulta_marcada" ? "Não encontrei consulta futura marcada para esse número. Pergunte a data da consulta e diga que a equipe vai conferir." : "Não consegui desmarcar agora. Diga que a equipe vai confirmar o cancelamento." });
    return json({ ok: true, desmarcada: res.era, medico: res.medico,
      instrucao: `Consulta de ${res.era} desmarcada no sistema (o cirurgião é avisado automaticamente). `
        + (/remarc|reagend|outro (dia|hor)/i.test(String(p.observacao || p.motivo || ""))
          ? `A pessoa quer remarcar: chame AGORA "Consultar horários" (sem perguntar estado nem nada) e, numa única mensagem, acolha em 1 frase e ofereça a próxima faixa livre e uma alternativa. Quando ela escolher, use esta intenção com a nova data e hora.`
          : `Confirme o cancelamento com gentileza e pergunte se a pessoa quer remarcar agora. Se quiser, use "Consultar horários" e depois esta intenção com a nova data e hora.`) });
  }
  // a intenção de agendar também serve para o presencial (sem data e hora): vira encaminhamento ao cirurgião
  if (acao === "agendar" && mod === "Presencial") acao = "presencial";
  let r: any = rota(est, mod);
  // on-line de SP: 80% Victor, 20% Afonso (ver medicoSPOnline)
  if (est === "SP" && mod === "Online" && r.tipo === "funil" && !["google", "google_vincular"].includes(acao)) {
    // no "agendar" a Bia já recebeu horários do funil (Victor ou Afonso): escolhe só entre os dois
    const esc = await medicoSPOnline(acao === "agendar");
    r = { tipo: "funil", medico: esc.chave, ordemSP: esc.ordem };
  }

  try {
    if (acao === "google") return json({ ok: true, ...(await googleSync(p)) });
    if (acao === "google_vincular") return json(await googleVincular(p));
    // rede de segurança: a Bia disse que a secretária vai chamar mas não acionou a intenção.
    // A função "whats" percebe e chama isto; aqui o caso é montado a partir da conversa.
    if (acao === "presencial_auto") {
      const chatId = p.chat_id || await chatPorTelefone(p.telefone || "");
      const ms = await mensagensDoChat(convDe(p.telefone || "", chatId));
      if (!ms.length) return json({ ok: false, motivo: "sem_conversa" });
      const pac = ms.filter((m) => m.de === "p").map((m) => m.texto);
      const cidade = respostaA(ms, /cidade|estado|onde (voc[eê] )?mora/i);
      const est2 = (await ufInteligente(cidade, p.telefone || "")).uf || uf(p.estado || "");
      const tudo = pac.join(" ");
      const pref = respostaA(ms, /dias|per[ií]odo|hor[áa]rio/i);
      // SP (15/12/2026): Moema (Dr. Magno Liberato) por padrão; Vila Mariana ou Mooca só se a pessoa escolheu
      const unidadeSP = ehMoema(tudo) ? "Moema" : (ehVilaMariana(tudo) && !ehMooca(tudo)) ? "Vila Mariana" : (ehMooca(tudo) && !ehVilaMariana(tudo)) ? "Mooca" : "Moema";
      const chave = medicoPresencial(est2, unidadeSP, pref);
      const local = chave === "bucomaxilo" ? VILA_MARIANA : chave === "magno" ? MOEMA : chave === "afonso" ? "SP · Mooca (Av. Paes de Barros, 3399)" : "";
      if (!chave) return json({ ok: false, motivo: "sem_estado", cidade });
      const med = MEDICOS[chave];
      const quiz = quizDe(pac);
      const nome = (pac.join(" ").match(/\*Nome:\*\s*([^*\n]+)/)?.[1] || p.nome || "").trim();
      const res = await rpc("encaminhar_presencial", {
        p_email: med.email, p_medico: med.nome, p_nome: nome, p_telefone: p.telefone || "", p_chat_id: chatId,
        p_local: local || (chave === "gustavo" ? "Porto Alegre" : chave === "victor" ? "Salvador" : ""),
        p_preferencia: pref.slice(0, 200),
        p_resumo: `Pediu consulta presencial${cidade ? ". Mora em " + cidade.slice(0, 60) : ""}. (Enviado automaticamente: a Bia confirmou o presencial pelo WhatsApp.)`,
        p_quiz: quiz,
      });
      return json({ ok: !!res?.ok, medico: med.nome, ...res });
    }
    if (acao === "presencial") {
      const pref0 = p.preferencia || p.preferencia_horario || "";
      // SP (15/12/2026): o local que a Bia mandou (Moema, Vila Mariana ou Mooca); sem local → Moema (Dr. Magno Liberato)
      const chave = medicoPresencial(est, p.local || p.unidade || "", pref0);
      const local0 = p.local || p.unidade || "";
      const equipe = chave === "bucomaxilo";
      const local = equipe ? VILA_MARIANA : chave === "magno" ? MOEMA : chave === "afonso" ? "SP · Mooca (Av. Paes de Barros, 3399)" : local0;
      if (!chave) return json({ ok: false, instrucao: rota(est, "Presencial").instrucao });
      const med = MEDICOS[chave];
      const tel = p.telefone || p.contact_phone || p.phone || "";
      if (!tel) return json({ ok: false, instrucao: "Faltou o telefone do contato na configuração da intenção. Transfira para a Ana Clara." });
      const chatId = p.chat_id || await chatPorTelefone(tel);
      const quiz = quizDe(await textosDoPaciente(convDe(tel, chatId)));
      const res = await rpc("encaminhar_presencial", {
        p_email: med.email, p_medico: med.nome, p_nome: p.nome || "", p_telefone: tel, p_chat_id: chatId || null,
        p_local: local, p_preferencia: p.preferencia || p.preferencia_horario || "", p_resumo: p.resumo || p.observacao || "", p_quiz: quiz,
      });
      if (!res?.ok) return json({ ok: false, motivo: res?.motivo, instrucao: "Não consegui encaminhar agora. Transfira para a Ana Clara." });
      return json({ ok: true, medico: med.nome,
        instrucao: equipe
          ? "Pronto, o caso foi enviado. Diga à pessoa, em 1 mensagem: \"Pronto, [Nome]! Encaminhei seu pedido de avaliação presencial para a nossa equipe da Vila Mariana (Rua Botucatu, 591, cj 122, Vila Clementino, pertinho do metrô Hospital São Paulo).\" "
            + "Não ofereça horários, não fale de secretária nem prometa contato em dia ou horário. "
          : `Pronto, o caso foi enviado ao ${med.nome}. Diga à pessoa: "Passei seu caso para o ${med.nome}${chave === "magno" ? ", na nossa unidade de Moema (Alameda dos Jurupis, 455, 10º andar)" : ""}. `
          + "A secretária dele vai entrar em contato para marcar o melhor dia e horário da sua consulta presencial.\" "
          + "Não ofereça horários nem envie link da Ana Clara." });
    }
    if (r.tipo !== "funil") return json({ ok: false, encaminhar: r.tipo, instrucao: r.instrucao, estado: est, modalidade: mod });

    if (acao === "horarios") {
      const de = data(p.data || p.data_preferida || "") || null;
      let slots: { data: string; hora: string; endereco: string }[] = (await rpc("agenda_slots", { p_chave: r.medico, p_modalidade: mod, p_de: de })) || [];
      // on-line de SP (16/12/2026): Dr. Magno Liberato primeiro. Se a pessoa pediu um dia em que ele não atende
      // (ou não quer os horários dele), vai para o rodízio Victor 80% / Gustavo 20%.
      let outrosDias = "";
      let outrosLivres: any = undefined;
      if (r.ordemSP) {
        const recusou = /^s/i.test(String(p.outro_cirurgiao || p.outro || "").trim())
          || /n[aã]o (posso|consigo|d[aá])|outro (dia|hor)|nenhum/i.test(String(p.observacao || ""));
        const temNoDia = (ss: any[]) => de ? ss.some((x) => String(x.data) === de) : ss.some((x) => String(x.data) <= new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10));
        if (recusou || !temNoDia(slots)) {
          for (const ch of r.ordemSP) {
            if (ch === "magno") continue;
            const s2 = (await rpc("agenda_slots", { p_chave: ch, p_modalidade: mod, p_de: de })) || [];
            if (temNoDia(s2) || (!de && s2.length)) { slots = s2; r = { ...r, medico: ch }; break; }
          }
        } else {
          // já manda junto os horários do rodízio (Victor/Gustavo) para a Bia oferecer se a pessoa não puder com o Magno
          let alt: any[] = [], altCh = "";
          for (const ch of r.ordemSP) {
            if (ch === "magno") continue;
            const s2 = (await rpc("agenda_slots", { p_chave: ch, p_modalidade: mod, p_de: de })) || [];
            if (s2.length) { alt = s2; altCh = ch; break; }
          }
          if (alt.length) {
            const pd = new Map<string, string[]>();
            for (const x of [...alt].sort((a: any, b: any) => (a.data + a.hora).localeCompare(b.data + b.hora))) {
              if (!pd.has(x.data)) { if (pd.size >= 6) continue; pd.set(x.data, []); }
              pd.get(x.data)!.push(x.hora);
            }
            outrosLivres = [...pd].map(([d, hs]) => ({ data: d, dia: quando(d, "").replace(/ às $/, ""), faixa: faixas(hs), horas: hs.join(", ") }));
            outrosDias = "Dr. Magno Liberato atende on-line só às segundas e quintas à tarde. OFEREÇA PRIMEIRO os horários dele (campo 'livres'). "
              + "Se a pessoa não puder nesses horários ou pedir outro dia/período (sexta, terça, de manhã…), NUNCA diga que não tem atendimento: "
              + "ofereça os horários do campo 'outros_livres' (outro cirurgião da equipe, " + (MEDICOS[altCh]?.nome || "Dr. Victor") + "), sem explicar a troca. "
              + (altCh === "gustavo" ? "Nos horários de 'outros_livres' o médico só atende em :15 e :45. " : "")
              + "Para marcar qualquer um deles use a intenção de agendar normalmente com a data e a hora escolhidas. ";
          }
        }
      }
      const ord = [...slots].sort((x, y) => (x.data + x.hora).localeCompare(y.data + y.hora));
      const opcoes = escolher(ord);
      const local = mod === "Presencial" && ord[0] ? ord[0].endereco : null;
      // TODOS os horários livres dos 3 primeiros dias: se a pessoa pedir um horário que está aqui, ele serve
      const porDia = new Map<string, string[]>();
      for (const s of ord) {
        if (!porDia.has(s.data)) { if (porDia.size >= 3) continue; porDia.set(s.data, []); }
        porDia.get(s.data)!.push(s.hora);
      }
      const livres = [...porDia].map(([d, hs]) => ({ data: d, dia: quando(d, "").replace(/ às $/, ""), faixa: faixas(hs), horas: hs.join(", ") }));
      // a pessoa já disse um horário? confere esse horário exato
      const hp = String(p.hora || p.hora_preferida || "").replace(/h$/i, ":00").replace(/^(\d{1,2})$/, "$1:00").replace(/^(\d):/, "0$1:");
      const diaPedido = de || (ord[0] ? ord[0].data : "");
      // qualquer minuto serve: livre se o bloco de 15 min que começa nesse horário está todo livre
      let pedidoLivre: boolean | null = null;
      if (/^\d{2}:\d{2}$/.test(hp)) {
        const doDiaP = new Set(ord.filter((s) => s.data === diaPedido).map((s) => s.hora));
        const hhmm = (m: number) => String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
        const mm = min(hp), base = mm - (mm % 15);
        pedidoLivre = doDiaP.has(hhmm(base)) && (mm === base || doDiaP.has(hhmm(base + 15)));
      }
      // dia pedido apertado (menos de 2 h livres)? oferece também o mesmo dia da semana seguinte
      let tambem: any = undefined;
      if (de) {
        const doDia = ord.filter((s) => s.data === de).map((s) => s.hora);
        if (doDia.length < 8) {
          const d7 = new Date(de + "T12:00:00Z"); d7.setUTCDate(d7.getUTCDate() + 7);
          const prox = d7.toISOString().slice(0, 10);
          const hs7 = ord.filter((s) => s.data === prox).map((s) => s.hora);
          if (hs7.length) tambem = { data: prox, dia: quando(prox, "").replace(/ às $/, ""), faixa: faixas(hs7), horas: hs7.join(", ") };
        }
      }
      return json({
        ok: true, medico: (MEDICOS[r.medico]?.nome || "Dr. Victor"), modalidade: mod, estado: est,
        horarios: opcoes, livres, outros_livres: outrosLivres, endereco: local,
        horario_pedido: pedidoLivre === null ? undefined : { data: diaPedido, hora: hp, livre: pedidoLivre },
        tambem,
        instrucao: !ord.length
          ? "Não há horário livre nas próximas duas semanas. Avise que a equipe vai entrar em contato para encaixar e transfira para a Ana Clara."
          : "Ofereça pela FAIXA do dia (campo 'faixa' em 'livres'), não só 2 horários soltos. Ex.: 'Amanhã, sábado, tenho horários das 8h às 14h. Qual horário fica melhor para você?'. "
            + "Se a pessoa pediu um dia/horário, procure em 'livres' (campo 'horas' tem todos os horários livres): se estiver lá, ESTÁ DISPONÍVEL — confirme esse horário. "
            + "Nunca diga que um horário não existe se ele aparece em 'livres'. Se a pessoa pedir OUTRO horário, nunca repita os que já ofereceu: diga a faixa inteira do dia ou outros horários de 'horas'. "
            + "Os exemplos em 'horarios' são só sugestões. "
            + (tambem ? `O dia pedido tem poucos horários: ofereça também ${tambem.dia}, ${tambem.faixa} (campo 'tambem'). Ex.: 'Na quarta, 11/11, tenho das 18h às 20h. Se preferir mais cedo, na quarta, 18/11, tenho das 13h às 18h.' ` : "")
            + (r.medico === "gustavo"
              ? "Este médico (Dr. Gustavo) só atende em :15 e :45 (ex.: 14:15, 14:45). Se a pessoa pedir um horário cheio ou meia hora (14h, 14h30), marque o :15 ou :45 livre mais próximo, sem explicar a regra. Use só os horários de 'horas'. "
              : "Este médico atende em qualquer horário livre da faixa: hora cheia, meia ou quebrada (10:00, 10:15, 10:25, 10:30, 10:50...). A regra de só :15/:45 é EXCLUSIVA do Dr. Gustavo e não vale aqui. Se a pessoa pedir um horário dentro da faixa livre, aceite e marque esse horário exato. ")
            + outrosDias
            + "Confirme com a pessoa antes de marcar. "
            + (mod === "Online" ? "Consulta online por vídeo, 15 minutos." : "Consulta presencial no endereço informado.")
            + (r.aviso ? " " + r.aviso : ""),
      });
    }

    if (acao === "agendar") {
      const d = data(p.data || "");
      const tel = p.telefone || p.contact_phone || p.phone || "";
      if (!d || !p.hora) return json({ ok: false, instrucao: "Faltou o dia ou o horário escolhido. Confirme com a pessoa e tente de novo." });
      if (!tel) return json({ ok: false, instrucao: "Faltou o telefone do contato na configuração da intenção." });
      let res = await rpc("agenda_agendar", {
        p_chave: r.medico, p_modalidade: mod, p_data: d, p_hora: p.hora,
        p_nome: p.nome || "", p_telefone: tel, p_chat_id: p.chat_id || null, p_obs: p.observacao || null,
      });
      // on-line de SP: se o horário não estiver livre para o escolhido, tenta o outro médico do funil
      if (!res?.ok && est === "SP" && mod === "Online" && r.ordemSP) {
        for (const outro of r.ordemSP) {
          if (outro === r.medico) continue;
          const res2 = await rpc("agenda_agendar", {
            p_chave: outro, p_modalidade: mod, p_data: d, p_hora: p.hora,
            p_nome: p.nome || "", p_telefone: tel, p_chat_id: p.chat_id || null, p_obs: p.observacao || null,
          });
          if (res2?.ok) { res = res2; r = { ...r, medico: outro }; break; }
        }
      }
      if (res?.ok) {
        return json({
          ...res,
          instrucao: `Consulta marcada: ${res.quando} (${res.modalidade.toLowerCase()}) com ${res.medico}. `
            + (res.modalidade === "Presencial" ? `Envie o endereço: ${res.endereco}. ` : "")
            + "Confirme em 1 frase curta (dia, hora e médico; é cortesia). NÃO fale de link, lembretes nem avisos: o sistema já manda a confirmação com o link sozinho.",
        });
      }
      const sug = (res?.sugestoes || []).slice(0, 3).map((s: any) => quando(s.data, s.hora));
      return json({
        ok: false, motivo: res?.motivo || "erro",
        sugestoes: sug,
        instrucao: res?.motivo === "horario_indisponivel"
          ? "Esse horário acabou de ser ocupado. Peça desculpas e ofereça: " + (sug.join("; ") || "outro horário (consulte de novo)") + "."
          : "Não consegui marcar. Transfira para a Ana Clara.",
      });
    }
    return json({ ok: false, erro: "acao desconhecida" }, 400);
  } catch (e) {
    console.error(e);
    return json({ ok: false, erro: "falha interna", instrucao: "Não consegui consultar a agenda agora. Transfira para a Ana Clara." }, 500);
  }
});
