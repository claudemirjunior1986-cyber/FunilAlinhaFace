/* ============ Documentos do caso + envio para a Camila (portal Tá Autorizado) ============
   Na ficha do paciente (só admin: Claudemir e Ana Clara):
   - pasta "Documentos do caso": anexa arquivos do computador/celular ou escolhe os que o paciente mandou no WhatsApp;
   - botão "Enviar para a Camila": cria o caso no Tá Autorizado com dados, histórico e documentos;
   - andamento da autorização (recebido, protocolado, autorizado…) volta sozinho para a ficha.
   Arquivos no bucket privado "casos"; o trabalho pesado fica na função "camila" do Supabase.
   Usa do painel: el, toast, pacientes, FUNIL, EQUIPE, SEC, render, dataBR; do whats.js: waChamar, waChatPorTelefone. */

const CM_TIPOS = ["Documento com foto (RG/CNH)", "Carteirinha do convênio", "Pedido do cirurgião", "Laudo / relatório", "Ressonância", "Tomografia", "Outro exame de imagem", "Fotos", "Outro"];
const CM_COR = { recebido:"#2C5A93", em_montagem:"#34689E", protocolado:"#B4913F", em_analise:"#B4913F", segunda_opiniao:"#B4913F", pendencia:"#C0392B",
  autorizado:"#1f9d55", autorizado_parcial:"#1f9d55", negado:"#C0392B", agendado:"#1f9d55", realizado:"#1f9d55", cancelado:"#8B93A3", excluido:"#8B93A3" };
const CM_ROT = { recebido:"Recebido pela Camila", em_montagem:"Pedido em montagem", protocolado:"Protocolado no hospital", em_analise:"Em análise no convênio",
  segunda_opiniao:"Segunda opinião", pendencia:"Pendência", autorizado:"Autorizado", autorizado_parcial:"Autorizado parcialmente", negado:"Negado",
  agendado:"Cirurgia agendada", realizado:"Cirurgia realizada", cancelado:"Cancelado", excluido:"Excluído no Tá Autorizado" };

const cmPodeUsar = () => !(typeof EQUIPE !== "undefined" && EQUIPE) && !(typeof SEC !== "undefined" && SEC);

async function cmChamar(corpo){
  const { data, error } = await FUNIL.sb.functions.invoke("camila", { body: corpo });
  if(error){
    let msg = error.message || "erro";
    try{ const j = await error.context.json(); msg = j.erro || msg; }catch(e){}
    throw new Error(msg);
  }
  if(data && data.erro) throw new Error(data.erro);
  return data;
}
// relê a ficha do banco (a função "camila" grava direto lá) e redesenha a seção
async function cmRecarregar(pid){
  try{
    const { data } = await FUNIL.sb.from("funil_pacientes").select("dados").eq("id", pid).maybeSingle();
    if(data && data.dados){ const q = Object.assign({ id: pid }, data.dados); pacientes.set(pid, q); if(typeof render === "function") render(); return q; }
  }catch(e){}
  return pacientes.get(pid);
}
function cmTam(n){ n = Number(n)||0; return n > 1048576 ? (n/1048576).toFixed(1).replace(".",",")+" MB" : Math.max(1, Math.round(n/1024))+" KB"; }

function cmSecaoFicha(p){
  const fs = el("fieldset"); fs.id = "cmFicha";
  if(!cmPodeUsar()) return fs;
  cmDesenhar(fs, p);
  return fs;
}

function cmDesenhar(fs, p){
  fs.textContent = "";
  fs.append(el("div","legend","📁 Documentos do caso · Camila (Tá Autorizado)"));

  // ---- andamento na Camila ----
  const t = p.ta;
  if(t && t.casoId){
    const box = el("div");
    box.style.cssText = "border:1px solid var(--line);border-radius:10px;padding:10px 12px;margin-bottom:10px;background:var(--surface-2)";
    const st = t.status || "recebido";
    const tag = el("span", null, CM_ROT[st] || t.rotulo || st);
    tag.style.cssText = "display:inline-block;color:#fff;border-radius:99px;padding:2px 10px;font-size:12px;font-weight:700;background:"+(CM_COR[st]||"#2C5A93");
    const l1 = el("div"); l1.style.cssText = "display:flex;gap:8px;align-items:center;flex-wrap:wrap";
    l1.append(el("b", null, "Caso na Camila" + (t.numero ? " nº " + t.numero : "")), tag);
    box.appendChild(l1);
    const info = [];
    if(t.enviadoEm) info.push("Enviado em " + dataBR(String(t.enviadoEm).slice(0,10)) + (t.enviadoPor ? " por " + t.enviadoPor : ""));
    if(t.protocolo) info.push("Protocolo " + t.protocolo + (t.dataProtocolo ? " (" + dataBR(t.dataProtocolo) + ")" : ""));
    if(t.senha) info.push("Senha da autorização: " + t.senha);
    if(t.dataCirurgia) info.push("Cirurgia: " + dataBR(t.dataCirurgia));
    if(info.length) box.appendChild(el("div","hint", info.join(" · ")));
    if(t.pendencia && st !== "autorizado"){
      const pd = el("div", null, "⚠ Pendência: " + t.pendencia); pd.style.cssText = "margin-top:6px;color:#C0392B;font-weight:600;white-space:pre-wrap"; box.appendChild(pd);
    }
    if(t.atualizadoEm) box.appendChild(el("div","hint","Atualizado em " + new Date(t.atualizadoEm).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo",day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"}) + " · o andamento vem sozinho do Tá Autorizado quando o painel abre."));
    const bAt = el("button","btn btn-sm btn-ghost","↻ Atualizar agora"); bAt.type = "button"; bAt.style.marginTop = "6px";
    bAt.addEventListener("click", async ()=>{
      bAt.disabled = true; bAt.textContent = "Atualizando…";
      try{ await cmChamar({ acao:"status" }); const q = await cmRecarregar(p.id); cmDesenhar(fs, q); toast("Andamento atualizado."); }
      catch(e){ bAt.disabled = false; bAt.textContent = "↻ Atualizar agora"; toast("Não consegui atualizar: " + e.message); }
    });
    box.appendChild(bAt);
    fs.appendChild(box);
  }

  // ---- lista de documentos ----
  const docs = p.docsCaso || [];
  if(docs.length){
    const ul = el("div"); ul.style.cssText = "display:flex;flex-direction:column;gap:6px";
    docs.forEach(d=>{
      const li = el("div"); li.style.cssText = "display:flex;gap:8px;align-items:center;flex-wrap:wrap;border:1px solid var(--line);border-radius:8px;padding:6px 8px";
      const a = el("a", null, "📄 " + d.nome); a.href = "#"; a.style.cssText = "font-weight:600;word-break:break-all;flex:1;min-width:140px";
      a.title = "Abrir o arquivo";
      a.addEventListener("click", async e=>{
        e.preventDefault();
        const w = window.open("", "_blank");
        const { data, error } = await FUNIL.sb.storage.from("casos").createSignedUrl(d.caminho, 300);
        if(error || !data){ if(w) w.close(); toast("Não consegui abrir o arquivo."); return; }
        if(w) w.location = data.signedUrl; else window.open(data.signedUrl, "_blank");
      });
      const s = el("select"); s.style.cssText = "max-width:210px;font-size:13px";
      CM_TIPOS.forEach(x=>{ const o = el("option", null, x); o.value = x; if(x === d.tipo) o.selected = true; s.appendChild(o); });
      if(d.tipo && !CM_TIPOS.includes(d.tipo)){ const o = el("option", null, d.tipo); o.value = d.tipo; o.selected = true; s.appendChild(o); }
      s.disabled = !!d.enviadoTA;
      s.addEventListener("change", async ()=>{
        try{ await cmChamar({ acao:"tipo_doc", pacienteId:p.id, caminho:d.caminho, tipo:s.value }); d.tipo = s.value; await cmRecarregar(p.id); }
        catch(e){ toast("Não consegui mudar: " + e.message); }
      });
      li.append(a, s);
      const meta = el("span","hint", [d.origem === "whatsapp" ? "do WhatsApp" : "anexado", d.tamanho ? cmTam(d.tamanho) : ""].filter(Boolean).join(" · "));
      meta.style.margin = "0"; li.appendChild(meta);
      if(d.enviadoTA){
        const ok = el("span", null, "✔ com a Camila"); ok.style.cssText = "color:#1f9d55;font-size:12px;font-weight:700"; ok.title = "Enviado em " + dataBR(d.enviadoTA);
        li.appendChild(ok);
      }else{
        const rm = el("button","btn btn-sm btn-ghost","Tirar"); rm.type = "button"; rm.title = "Tira este arquivo da pasta";
        rm.addEventListener("click", async ()=>{
          if(!confirm("Tirar “" + d.nome + "” da pasta do caso?")) return;
          rm.disabled = true;
          try{ await cmChamar({ acao:"remover_doc", pacienteId:p.id, caminho:d.caminho }); const q = await cmRecarregar(p.id); cmDesenhar(fs, q); }
          catch(e){ rm.disabled = false; toast("Não consegui tirar: " + e.message); }
        });
        li.appendChild(rm);
      }
      ul.appendChild(li);
    });
    fs.appendChild(ul);
  }else{
    fs.appendChild(el("div","hint","Nenhum documento ainda. Junte aqui documento com foto, carteirinha, pedido do cirurgião, laudo e exames (ressonância, tomografia) — anexando o arquivo ou escolhendo o que o paciente mandou no WhatsApp."));
  }

  // ---- anexar / escolher do WhatsApp ----
  const bts = el("div","rc-ficha-bts"); bts.style.marginTop = "8px";
  const inpF = document.createElement("input"); inpF.type = "file"; inpF.multiple = true; inpF.hidden = true;
  inpF.accept = "application/pdf,image/*,.doc,.docx,.dcm,.zip";
  const bAn = el("button","btn btn-sm","📎 Anexar arquivo"); bAn.type = "button";
  bAn.addEventListener("click", ()=>inpF.click());
  inpF.addEventListener("change", async ()=>{
    const arqs = [...inpF.files]; inpF.value = "";
    if(!arqs.length) return;
    bAn.disabled = true;
    let foram = 0;
    for(const f of arqs){
      if(f.size > 25*1024*1024){ toast(f.name + " passa de 25 MB e ficou de fora."); continue; }
      bAn.textContent = "Enviando " + (foram+1) + "/" + arqs.length + "…";
      const nome = f.name.normalize("NFD").replace(/[̀-ͯ]/g,"").replace(/[^\w.\- ]+/g,"").replace(/\s+/g,"_").slice(-90) || "arquivo";
      const caminho = p.id + "/" + Date.now().toString(36) + "-" + nome;
      const up = await FUNIL.sb.storage.from("casos").upload(caminho, f, { contentType: f.type || undefined, upsert: false });
      if(up.error){ toast("Não consegui guardar " + f.name + ": " + up.error.message); continue; }
      try{ await cmChamar({ acao:"registrar", pacienteId:p.id, caminho, nome:f.name, tipo:cmAdivinhaTipo(f.name), tamanho:f.size }); foram++; }
      catch(e){ toast("Não consegui registrar " + f.name + ": " + e.message); }
    }
    const q = await cmRecarregar(p.id); cmDesenhar(fs, q);
    if(foram) toast(foram + " arquivo(s) na pasta do caso. Confira o tipo de cada um.");
  });
  const bWa = el("button","btn btn-sm","💬 Escolher do WhatsApp"); bWa.type = "button";
  bWa.addEventListener("click", ()=>cmEscolherWhats(fs, p, bWa));
  bts.append(bAn, bWa, inpF);
  fs.appendChild(bts);

  // ---- enviar para a Camila ----
  const novos = docs.filter(d=>!d.enviadoTA).length;
  const jaFoi = !!(t && t.casoId && t.status !== "excluido");
  const caixa = el("div"); caixa.style.cssText = "margin-top:12px;padding-top:10px;border-top:1px dashed var(--line)";
  const obs = el("textarea"); obs.rows = 2; obs.placeholder = jaFoi ? "Recado para a Camila junto com os documentos novos (opcional)" : "Recado para a Camila (opcional). Ex.: paciente tem urgência; cirurgião pediu hospital X.";
  const bEnv = el("button","btn btn-sm btn-primary", jaFoi ? "📨 Enviar documentos novos para a Camila" + (novos ? " (" + novos + ")" : "") : "📨 Enviar caso para a Camila");
  bEnv.type = "button"; bEnv.style.marginTop = "6px";
  if(jaFoi && !novos) bEnv.disabled = false;
  bEnv.addEventListener("click", async ()=>{
    const atual = pacientes.get(p.id) || p;
    if(jaFoi && !novos && !obs.value.trim()){ toast("Não há documento novo. Anexe o arquivo ou escreva um recado."); return; }
    const falta = [];
    if(!jaFoi){
      if(!atual.cirurgiao) falta.push("cirurgião responsável");
      if(atual.convenio !== "Sim" && atual.convenio !== "Não") falta.push("se tem convênio");
      if(!(atual.docsCaso||[]).length) falta.push("documentos");
    }
    const pergunta = jaFoi
      ? "Enviar para a Camila " + (novos ? novos + " documento(s) novo(s)" : "o recado") + " do caso de " + (atual.nome||"paciente") + "?"
      : "Criar o caso de " + (atual.nome||"paciente") + " no Tá Autorizado para a Camila, com " + (atual.docsCaso||[]).length + " documento(s), o histórico e os dados da ficha?"
        + (falta.length ? "\n\nAtenção: a ficha ainda está sem " + falta.join(", ") + ". Pode enviar assim mesmo e completar depois." : "");
    if(!confirm(pergunta)) return;
    bEnv.disabled = true; bEnv.textContent = "Enviando para a Camila…";
    try{
      const r = await cmChamar({ acao:"enviar", pacienteId:p.id, obs: obs.value.trim() });
      const q = await cmRecarregar(p.id); cmDesenhar(fs, q);
      if(r.erroDocs) toast("Caso criado" + (r.numero ? " (nº " + r.numero + ")" : "") + ", mas algum documento não foi: " + r.erroDocs + ". Clique em enviar de novo.");
      else toast(r.novo ? "Caso enviado para a Camila" + (r.numero ? " — nº " + r.numero : "") + " com " + r.docs + " documento(s)." : "Enviado para a Camila: " + (r.docs ? r.docs + " documento(s) novo(s)." : "recado."));
    }catch(e){
      bEnv.disabled = false; bEnv.textContent = jaFoi ? "📨 Enviar documentos novos para a Camila" : "📨 Enviar caso para a Camila";
      toast("Não consegui enviar: " + e.message);
    }
  });
  caixa.append(el("div","hint", jaFoi ? "O caso já está com a Camila. Documentos anexados depois aparecem como novos e vão com este botão."
    : "Vai para a Camila: nome, WhatsApp, cidade, tratamento, cirurgião, convênio, hospital, empresa do OPME, resumo da consulta, exames, dados pessoais e o histórico do funil, com todos os documentos da pasta."), obs, bEnv);
  fs.appendChild(caixa);
}

function cmAdivinhaTipo(nome){
  const n = String(nome||"").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g,"");
  if(/resson|rnm|\brm\b|mri/.test(n)) return "Ressonância";
  if(/tomog|\btc\b|cone|tcfc/.test(n)) return "Tomografia";
  if(/carteir|convenio|plano/.test(n)) return "Carteirinha do convênio";
  if(/\brg\b|cnh|identidade|documento/.test(n)) return "Documento com foto (RG/CNH)";
  if(/pedido|solicit|guia/.test(n)) return "Pedido do cirurgião";
  if(/laudo|relatorio/.test(n)) return "Laudo / relatório";
  if(/rx|raio|panoram|telerradio/.test(n)) return "Outro exame de imagem";
  return "Outro";
}

// lista o que o paciente (e a equipe) mandou de imagem/arquivo no WhatsApp e guarda os marcados na pasta do caso
async function cmEscolherWhats(fs, p, botao){
  const atual = pacientes.get(p.id) || p;
  const chat = await waChatPorTelefone(atual.telefone);
  if(!chat){ toast("Não achei conversa de WhatsApp com o número desta ficha."); return; }
  botao.disabled = true; botao.textContent = "Lendo a conversa…";
  let midias = [];
  try{
    const velhos = (typeof WA !== "undefined" && WA.chats.get(chat.chat_id) || {}).velhos || [];
    for(let pg = 1; pg <= 4; pg++){
      const r = await waChamar({ acao:"mensagens", chatId: chat.chat_id, velhos, pagina: pg });
      const ms = (r && r.mensagens) || [];
      ms.forEach(m=>{ const url = m.imagem || m.documento; if(url) midias.push({ url, nome: m.arquivo || "", em: m.em, de: m.de, img: !!m.imagem, texto: m.texto || "" }); });
      if(!r || !r.temMais) break;
    }
  }catch(e){ toast("Não consegui ler a conversa: " + e.message); }
  botao.disabled = false; botao.textContent = "💬 Escolher do WhatsApp";
  const vistos = new Set(); midias = midias.filter(m=>!vistos.has(m.url) && vistos.add(m.url)).sort((a,b)=>String(b.em||"").localeCompare(String(a.em||"")));
  if(!midias.length){ toast("Nenhuma imagem ou arquivo nesta conversa."); return; }
  const ja = new Set((atual.docsCaso||[]).map(d=>d.url).filter(Boolean));

  const scr = el("div"); scr.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9998";
  const md = el("div"); md.style.cssText = "position:fixed;z-index:9999;left:50%;top:50%;transform:translate(-50%,-50%);width:min(640px,94vw);max-height:86vh;overflow:auto;background:var(--surface,#fff);border-radius:14px;padding:16px;box-shadow:0 10px 40px rgba(0,0,0,.3)";
  const fechar = ()=>{ scr.remove(); md.remove(); };
  scr.addEventListener("click", fechar);
  md.append(el("h3", null, "Arquivos da conversa de " + (atual.nome||"paciente")), el("div","hint","Marque o que vai para a pasta do caso e escolha o tipo de cada um."));
  const lista = el("div"); lista.style.cssText = "display:flex;flex-direction:column;gap:8px;margin:10px 0";
  const linhas = [];
  midias.forEach(m=>{
    const li = el("label"); li.style.cssText = "display:flex;gap:10px;align-items:center;border:1px solid var(--line);border-radius:8px;padding:6px 8px;cursor:pointer";
    const cb = document.createElement("input"); cb.type = "checkbox"; cb.disabled = ja.has(m.url);
    let prev;
    if(m.img){ prev = document.createElement("img"); prev.src = m.url; prev.style.cssText = "width:64px;height:64px;object-fit:cover;border-radius:6px;flex:none"; prev.loading = "lazy"; }
    else { prev = el("div", null, "📄"); prev.style.cssText = "width:64px;height:64px;display:flex;align-items:center;justify-content:center;font-size:28px;background:var(--surface-2);border-radius:6px;flex:none"; }
    const tx = el("div"); tx.style.cssText = "flex:1;min-width:0";
    tx.append(el("div", null, m.nome || (m.img ? "Imagem" : "Arquivo")),
      el("div","hint", (m.de === "paciente" ? "Paciente" : "Equipe/Bia") + (m.em ? " · " + new Date(m.em).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo",day:"2-digit",month:"2-digit",year:"2-digit",hour:"2-digit",minute:"2-digit"}) : "") + (ja.has(m.url) ? " · já está na pasta" : "") + (m.texto ? " · " + m.texto.slice(0,60) : "")));
    const s = el("select"); s.style.cssText = "max-width:170px;font-size:13px";
    CM_TIPOS.forEach(x=>{ const o = el("option", null, x); o.value = x; s.appendChild(o); });
    s.value = cmAdivinhaTipo(m.nome + " " + m.texto) !== "Outro" ? cmAdivinhaTipo(m.nome + " " + m.texto) : (m.img ? "Fotos" : "Outro");
    s.addEventListener("click", e=>e.stopPropagation());
    li.append(cb, prev, tx, s); lista.appendChild(li);
    linhas.push({ m, cb, s });
  });
  md.appendChild(lista);
  const pe = el("div"); pe.style.cssText = "display:flex;gap:8px;justify-content:flex-end;position:sticky;bottom:0;background:inherit;padding-top:8px";
  const bC = el("button","btn btn-ghost btn-sm","Cancelar"); bC.type = "button"; bC.addEventListener("click", fechar);
  const bG = el("button","btn btn-primary btn-sm","Guardar marcados na pasta"); bG.type = "button";
  bG.addEventListener("click", async ()=>{
    const marc = linhas.filter(x=>x.cb.checked);
    if(!marc.length){ toast("Marque pelo menos um arquivo."); return; }
    bG.disabled = true; let foram = 0;
    for(const x of marc){
      bG.textContent = "Guardando " + (foram+1) + "/" + marc.length + "…";
      try{ await cmChamar({ acao:"guardar_whats", pacienteId:p.id, url:x.m.url, nome:x.m.nome, tipo:x.s.value }); foram++; }
      catch(e){ toast("Um arquivo não foi: " + e.message); }
    }
    fechar();
    const q = await cmRecarregar(p.id); cmDesenhar(fs, q);
    toast(foram + " arquivo(s) do WhatsApp na pasta do caso.");
  });
  pe.append(bC, bG); md.appendChild(pe);
  document.body.append(scr, md);
}

// ao abrir o painel (admin), traz o andamento dos casos que estão com a Camila
(function cmSincronizarAoAbrir(){
  let tent = 0;
  const ir = async () => {
    if(typeof FUNIL === "undefined" || !FUNIL.sb || typeof pacientes === "undefined" || !pacientes.size){ if(tent++ < 30) setTimeout(ir, 2000); return; }
    if(!cmPodeUsar()) return;
    const comCaso = [...pacientes.values()].filter(p=>p.ta && p.ta.casoId);
    if(!comCaso.length) return;
    try{
      const r = await cmChamar({ acao:"status" });
      if(r && r.mudaram) for(const p of comCaso) await cmRecarregar(p.id);
    }catch(e){ console.warn("camila status", e); }
  };
  setTimeout(ir, 4000);
  setInterval(()=>{ tent = 0; ir(); }, 60*60*1000);
})();
