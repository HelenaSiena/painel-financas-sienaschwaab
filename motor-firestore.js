/* Motor de dados do Painel SS (v6.0): guarda tudo no Cloud Firestore, em tempo real.
 * O painel continua usando as mesmas funções (addLancamento, addMensagem...). Elas mexem
 * numa cópia em memória (SS_FS.db) e SS_FS.salvar() grava no Firestore só o que mudou.
 * O Apps Script fica só para o que precisa de servidor: notificações, leitura de arquivos e
 * a cópia inicial da planilha. */
(function () {
  const C = self.PAINEL_CONFIG || {};
  if (C.modo !== 'firestore' || !C.firebase || typeof firebase === 'undefined' || !firebase.firestore || !firebase.auth) return;
  if (!firebase.apps.length) firebase.initializeApp(C.firebase);
  const auth = firebase.auth();
  const fs = firebase.firestore();
  try { fs.enablePersistence({ synchronizeTabs: true }).catch(() => {}); } catch (e) {}

  const COLS = ['lancamentos', 'comentarios', 'mensagens', 'emprestimos', 'metas', 'tetos', 'economias', 'anexos', 'importacao', 'caixinhas'];
  const db = { config: {}, listas: {} };
  COLS.forEach(c => { db[c] = []; });
  const sinc = {};          // "colecao/id" -> JSON estável do que está no Firestore
  let desligar = [];
  let pronto = null;
  let aoMudarCb = null;
  let timerMudanca = null;
  let notif = { ativo: true, mostrarTexto: false, firebaseOk: false, projeto: '', appUrl: '', aparelhos: [], pessoaAparelho: '' };

  const estavel = (v) => {
    if (Array.isArray(v)) return '[' + v.map(estavel).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + estavel(v[k])).join(',') + '}';
    return JSON.stringify(v === undefined ? null : v);
  };
  const limpo = (o) => JSON.parse(JSON.stringify(o));
  const docId = (id) => String(id).replace(/[\/]/g, '_').slice(0, 300);

  function pessoaDoEmail(email) {
    const e = String(email || '').toLowerCase();
    const cfg = db.config || {};
    if (cfg.Email_Eduardo && e === String(cfg.Email_Eduardo).toLowerCase()) return 'Eduardo';
    if (cfg.Email_Helena && e === String(cfg.Email_Helena).toLowerCase()) return 'Helena';
    return /schwaab|scwaab|eduardo/.test(e) ? 'Eduardo' : 'Helena';
  }

  function avisarMudanca() {
    clearTimeout(timerMudanca);
    timerMudanca = setTimeout(() => { if (aoMudarCb) try { aoMudarCb(); } catch (e) { console.warn(e); } }, 120);
  }

  // Resolve quando cada coleção já respondeu uma vez, mesmo que só com a cópia guardada no aparelho.
  let comCache = null, avisarCache = null, faltamCache = 0;
  const marcarCache = () => { if (--faltamCache === 0 && avisarCache) avisarCache(); };
  function ligar() {
    if (pronto) return pronto;
    faltamCache = COLS.length + 1;
    comCache = new Promise(res => { avisarCache = res; });
    pronto = new Promise((resolve) => {
      let faltam = COLS.length + 1;
      const marcar = () => { if (--faltam === 0) resolve(); };
      setTimeout(resolve, 6000); // sem internet: abre com o que estiver guardado no aparelho
      COLS.forEach(col => {
        let primeira = true, primeiraCache = true;
        // Mensagens: só as 300 mais recentes (a conversa cresce sem parar e cada abertura do app conta leituras no Firebase).
        const consulta = col === 'mensagens' ? fs.collection(col).orderBy('_o', 'desc').limit(300) : fs.collection(col);
        desligar.push(consulta.onSnapshot({ includeMetadataChanges: true }, snap => {
          const lista = snap.docs.map(d => d.data()).sort((a, b) => (a._o || 0) - (b._o || 0));
          Object.keys(sinc).forEach(k => { if (k.indexOf(col + '/') === 0) delete sinc[k]; });
          snap.docs.forEach(d => { sinc[col + '/' + d.id] = estavel(d.data()); });
          db[col] = lista;
          if (primeiraCache) { primeiraCache = false; marcarCache(); }
          // Só conta como "carregado" quando a resposta veio do servidor (não só da cópia do aparelho).
          if (primeira) { if (!snap.metadata.fromCache || navigator.onLine === false) { primeira = false; marcar(); } else avisarMudanca(); }
          else if (!snap.metadata.hasPendingWrites) avisarMudanca();
        }, err => { console.error('Firestore', col, err); if (primeiraCache) { primeiraCache = false; marcarCache(); } if (primeira) { primeira = false; marcar(); } avisarErro(err); }));
      });
      let primeiraP = true, primeiraPCache = true;
      desligar.push(fs.collection('painel').onSnapshot({ includeMetadataChanges: true }, snap => {
        snap.docs.forEach(d => {
          const v = (d.data() || {}).v || {};
          if (d.id === 'config') db.config = v;
          if (d.id === 'listas') db.listas = v;
          sinc['painel/' + d.id] = estavel(v);
        });
        if (primeiraPCache) { primeiraPCache = false; marcarCache(); }
        if (primeiraP) { if (!snap.metadata.fromCache || navigator.onLine === false) { primeiraP = false; marcar(); } else avisarMudanca(); }
        else if (!snap.metadata.hasPendingWrites) avisarMudanca();
      }, err => { console.error('Firestore painel', err); if (primeiraPCache) { primeiraPCache = false; marcarCache(); } if (primeiraP) { primeiraP = false; marcar(); } avisarErro(err); }));
    });
    return pronto;
  }

  let erroAvisado = false;
  function avisarErro(err) {
    if (erroAvisado || typeof window.showToast !== 'function') return;
    erroAvisado = true;
    const permissao = /permission/i.test(String(err && (err.code || err.message)));
    window.showToast(permissao ? '🔒 O Firebase recusou o acesso: confira as Regras do Firestore.' : '⚠️ Erro ao ler o Firebase: ' + (err.message || err), 'err');
  }

  function parar() { desligar.forEach(f => { try { f(); } catch (e) {} }); desligar = []; pronto = null; }

  /** Grava no Firestore só o que mudou desde a última leitura. */
  function salvar() {
    const ops = [];
    COLS.forEach(col => {
      const vistos = {};
      (db[col] || []).forEach((o, i) => {
        if (!o || !o.ID) return;
        if (o._o === undefined) o._o = Date.now() + i / 1000;
        const id = docId(o.ID);
        vistos[id] = true;
        const j = estavel(limpo(o));
        if (sinc[col + '/' + id] !== j) { ops.push({ t: 'set', ref: fs.collection(col).doc(id), v: limpo(o) }); sinc[col + '/' + id] = j; }
      });
      Object.keys(sinc).forEach(k => {
        if (k.indexOf(col + '/') !== 0) return;
        const id = k.slice(col.length + 1);
        if (!vistos[id]) { ops.push({ t: 'del', ref: fs.collection(col).doc(id) }); delete sinc[k]; }
      });
    });
    ['config', 'listas'].forEach(nome => {
      const j = estavel(limpo(db[nome] || {}));
      if (sinc['painel/' + nome] !== j) { ops.push({ t: 'set', ref: fs.collection('painel').doc(nome), v: { v: limpo(db[nome] || {}) } }); sinc['painel/' + nome] = j; }
    });
    const promessas = [];
    for (let i = 0; i < ops.length; i += 400) {
      const b = fs.batch();
      ops.slice(i, i + 400).forEach(op => { if (op.t === 'set') b.set(op.ref, op.v); else b.delete(op.ref); });
      promessas.push(b.commit());
    }
    return Promise.all(promessas).catch(err => {
      console.error('Falha ao gravar no Firestore:', err);
      if (typeof window.showToast === 'function') window.showToast('⚠️ Não consegui salvar no Firebase: ' + (err.message || err), 'err');
      throw err;
    });
  }

  /* ---------- Apps Script (servidor de apoio) ---------- */
  async function tokenAS() {
    const u = auth.currentUser;
    if (!u) throw new Error('Faça login de novo.');
    return 'fb:' + await u.getIdToken();
  }
  async function chamarAS(fn, ...args) {
    if (!C.execUrl) throw new Error('Falta o endereço do Apps Script no config.js.');
    const corpo = JSON.stringify({ fn, args: [await tokenAS()].concat(args) });
    const r = await fetch(C.execUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: corpo, redirect: 'follow' });
    if (!r.ok) throw new Error('O Apps Script respondeu ' + r.status + '.');
    let res = await r.text();
    try { res = JSON.parse(res); } catch (e) { throw new Error('Resposta inválida do Apps Script.'); }
    if (res && typeof res === 'object' && 'ok' in res && !('kpis' in res)) {
      if (!res.ok) throw new Error(res.message || 'Erro no Apps Script.');
      return res.data;
    }
    return res;
  }
  function guardarNotif(payload) {
    if (payload && payload.notificacoes) notif = Object.assign({}, notif, payload.notificacoes);
  }
  function infoNotificacoes() {
    const cfg = db.config || {};
    return Object.assign({}, notif, {
      ativo: String(cfg.Notif_Ativo || 'Sim') !== 'Não',
      mostrarTexto: String(cfg.Notif_Mostrar_Texto || 'Não') === 'Sim',
      pessoaAparelho: SS_FS.pessoa()
    });
  }

  /** Manda o aviso para o celular da outra pessoa (sem segurar a tela). */
  function notificar(titulo, texto, detalhe, urgente) {
    const cfg = db.config || {};
    if (String(cfg.Notif_Ativo || 'Sim') === 'Não') return;
    const mostrar = String(cfg.Notif_Mostrar_Texto || 'Não') === 'Sim';
    chamarAS('notificarFb', { titulo, texto: (mostrar && detalhe) ? detalhe : texto, urgente: !!urgente, excluir: SS_FS.pessoa() }).catch(e => console.warn('Aviso não enviado:', e));
  }
  const valor = (v) => 'R$ ' + Number(v || 0).toFixed(2).replace('.', ',');

  /** Depois de cada ação do painel: avisos iguais aos do Apps Script. */
  function aposAcao(fn, args) {
    const p = args[0] || {};
    const eu = SS_FS.pessoa();
    if (fn === 'addLancamento') notificar((String(p.tipo) === 'Receita' ? '💰 Nova entrada de ' : '🧾 Nova despesa de ') + (p.usuario || eu), 'Toque para ver no painel.', String(p.descricao || '') + ' • ' + valor(p.valor));
    else if (fn === 'addMensagem') notificar(p.tipo === 'Pedido de Apoio' ? '🙏 Pedido de apoio de ' + (p.autor || eu) : '🥜 ' + (p.autor || eu) + ' no Juntos Somos Nozes', p.tipo === 'Pedido de Apoio' ? 'Toque para ver o pedido.' : 'Nova mensagem. Toque para abrir.', String(p.texto || ''), p.tipo === 'Pedido de Apoio');
    else if (fn === 'addComentario') notificar('💬 ' + (p.autor || eu) + ' comentou um lançamento', 'Toque para ver.', String(p.texto || ''));
    else if (fn === 'addMeta') notificar('🎯 Nova meta no painel', 'Toque para ver as metas.', String(p.objetivo || '') + ' • ' + valor(p.valorMeta));
    else if (fn === 'addEmprestimo') notificar('🏦 Novo empréstimo cadastrado', 'Toque para ver.', String(p.origem || '') + ' • ' + valor(p.valorParcela) + '/mês');
    else if (fn === 'marcarApoioPago') notificar('✅ Apoio pago', (p.autor || eu) + ' marcou o apoio como pago. Obrigada! 💜');
    else if (fn === 'addCaixinha') notificar(Number(p.valor) >= 0 ? '🐷 ' + (p.pessoa || eu) + ' guardou ' + valor(p.valor) : '↩️ ' + (p.pessoa || eu) + ' resgatou ' + valor(-Number(p.valor)), 'Caixinha: ' + String(p.caixinha || '') + '.');
    else if (fn === 'addEconomia') notificar('💪 ' + (p.pessoa || eu) + ' economizou ' + valor(p.valor), 'Deixou de gastar com ' + String(p.item || '').replace(/^[^A-Za-zÀ-ú]+/, '') + '.');
    else if (fn === 'confirmarImportacao') notificar('📥 ' + (args[0] || []).length + ' lançamento(s) importado(s)', 'Toque para conferir.');
  }

  function novoId(prefixo) { return prefixo + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); }
  function hoje() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  function agoraBr() {
    const d = new Date(); const z = n => String(n).padStart(2, '0');
    return `${z(d.getDate())}/${z(d.getMonth() + 1)}/${d.getFullYear()} ${z(d.getHours())}:${z(d.getMinutes())}`;
  }

  /** Texto sem acento/maiúscula, para comparar descrições. */
  const norm = t => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  /** Duas primeiras palavras "de verdade" da descrição (ex.: "ifood restaurante"), para achar a categoria no histórico. */
  const chaveDesc = t => norm(t).split(' ').filter(w => w.length > 2 && !/^\d+$/.test(w)).slice(0, 2).join(' ');
  const diasEntre = (a, b) => Math.abs((Date.parse(a) - Date.parse(b)) / 864e5);
  /** "3/10" e "03/10" são a mesma parcela; se um dos lados não tem parcela, não impede. */
  function mesmaParcela(a, b) {
    const pa = String(a || '').match(/(\d+)\s*\/\s*(\d+)/), pb = String(b || '').match(/(\d+)\s*\/\s*(\d+)/);
    if (!pa || !pb || Number(pa[2]) <= 1 || Number(pb[2]) <= 1) return true;
    return Number(pa[1]) === Number(pb[1]) && Number(pa[2]) === Number(pb[2]);
  }

  /**
   * Envio de arquivo: o Apps Script guarda no Drive e lê as linhas. Aqui cada linha é comparada com o que já existe:
   * mesmo valor, data até 3 dias de diferença e mesma parcela = já lançado (se estava Pendente, vira Fatura Aberta/Realizado).
   * O resto é novo: ganha a categoria escolhida ou a do histórico e é lançado direto (ou vai para revisão sem categoria).
   */
  async function enviarAnexo(p) {
    // 1º tenta ler no próprio aparelho (mais rápido e o conteúdo não sai do celular para ser lido).
    // O arquivo vai para o Drive em segundo plano, só para ficar guardado como comprovante.
    let r = null;
    if (p.lerLinhas && p.arquivo && window.SS_LEITOR) {
      try { r = await window.SS_LEITOR.ler(p.arquivo, window.SS_AO_PROGRESSO); }
      catch (e) { console.warn('Leitura no aparelho falhou, tentando no servidor:', e); r = null; }
    }
    const lidoAqui = !!r || !p.lerLinhas;
    if (!r && p.lerLinhas) r = await chamarAS('lerArquivoFb', { nome: p.nome, mimeType: p.mimeType, base64: p.base64, lerLinhas: true });
    if (!r) r = { linhas: [], ext: String(p.nome || '').split('.').pop(), obs: '' };
    const anexoId = novoId('A-');
    const linhas = r.linhas || [];
    const categoria = String(p.categoria || '');
    const fonte = String(p.fontePagamento || 'Cartão de Crédito');
    const meio = String(p.meioPagamento || '');
    const autor = String(p.usuario || SS_FS.pessoa());
    const entradas = (db.listas.Categoria_Entrada || []);
    const catHist = {};
    db.lancamentos.forEach(l => { const k = chaveDesc(l.Descricao); if (k && l.Categoria) catHist[k] = l.Categoria; });
    const usados = {};
    const res = { lancados: 0, atualizados: 0, jaTinha: 0, revisar: 0 };
    const lancadosAgora = [];
    linhas.forEach((ln, i) => {
      const v = Math.abs(Number(ln.valor || 0));
      const candidatos = db.lancamentos.filter(l => !usados[l.ID] && Math.abs(Math.abs(Number(l.Valor || 0)) - v) < 0.005 &&
        ln.data && l.Data && diasEntre(String(l.Data).slice(0, 10), ln.data) <= 3 && mesmaParcela(l.Parcela, ln.parcela));
      const dup = candidatos.find(l => chaveDesc(l.Descricao) && chaveDesc(l.Descricao) === chaveDesc(ln.descricao)) || candidatos[0];
      if (dup) {
        usados[dup.ID] = true;
        if (String(dup.Status) === 'Pendente') {
          dup.Status = (fonte === 'Cartão de Crédito' && dup.Tipo !== 'Receita') ? 'Fatura Aberta' : 'Realizado';
          if (!dup.Meio_Pagamento && meio) dup.Meio_Pagamento = meio;
          res.atualizados++;
        } else res.jaTinha++;
        return;
      }
      const naRevisao = db.importacao.find(x => x.Status === 'A revisar' && x.Data === ln.data && Math.abs(Math.abs(Number(x.Valor || 0)) - v) < 0.005 && norm(x.Descricao) === norm(ln.descricao));
      if (naRevisao) { res.jaTinha++; return; }
      const cat = categoria || catHist[chaveDesc(ln.descricao)] || '';
      const linha = { ID: anexoId.replace('A-', 'I-') + '-' + (i + 1), Anexo_ID: anexoId, Data: ln.data, Descricao: ln.descricao, Valor: ln.valor, Parcela: ln.parcela || '1/1', Meio_Pagamento: meio, Fonte_Pagamento: fonte, Usuario: autor, Status: 'A revisar', Duplicado_De: '', Categoria: cat };
      if (p.lancarDireto && cat) {
        const tipo = (entradas.indexOf(cat) >= 0 || ln.valor < 0) ? 'Receita' : 'Despesa';
        const novo = { ID: novoId('L-'), Data: ln.data, Usuario: autor, Email: '', Tipo: tipo, Categoria: cat, Descricao: ln.descricao, Valor: v, Meio_Pagamento: meio, Fonte_Pagamento: fonte, Parcela: ln.parcela || '1/1', Status: fonte === 'Cartão de Crédito' && tipo === 'Despesa' ? 'Fatura Aberta' : 'Realizado', Observacao: 'Importado de ' + anexoId, Criado_Em: Date.now() };
        db.lancamentos.push(novo);
        usados[novo.ID] = true;
        lancadosAgora.push(novo);
        linha.Status = 'Importado';
        res.lancados++;
      } else res.revisar++;
      db.importacao.push(linha);
    });
    SS_FS.ultimoEnvio = res;
    const resumo = [res.lancados ? res.lancados + ' novo(s)' : '', res.atualizados ? res.atualizados + ' atualizado(s)' : '', res.jaTinha ? res.jaTinha + ' já lançado(s)' : '', res.revisar ? res.revisar + ' para revisar' : ''].filter(Boolean).join(', ');
    db.anexos.push({ ID: anexoId, Data_Hora: agoraBr(), Autor: autor, Nome: p.nome, Tipo_Arquivo: String(r.ext || '').toUpperCase(), Link: r.link || (lidoAqui ? 'enviando' : ''), Meio_Pagamento: meio, Lancamento_ID: String(p.lancamentoId || ''), Linhas_Lidas: linhas.length, Observacao: r.obs || (resumo ? resumo + '.' : '') });
    db.config.Ultima_Atualizacao = agoraBr();
    await salvar();
    if (lidoAqui) guardarNoDrive(anexoId, p);
    if (lancadosAgora.length === 1 && !res.atualizados) notificar('🧾 ' + lancadosAgora[0].Categoria + ': ' + valor(lancadosAgora[0].Valor), autor + ' lançou pelo envio de arquivo.', String(lancadosAgora[0].Descricao || ''));
    else if (res.lancados || res.atualizados) notificar('📥 Fatura atualizada por ' + autor, resumo + '.');
  }

  /** Manda o arquivo para a pasta do Drive sem segurar a tela; quando termina, põe o link no anexo. */
  function guardarNoDrive(anexoId, p) {
    chamarAS('lerArquivoFb', { nome: p.nome, mimeType: p.mimeType, base64: p.base64, lerLinhas: false })
      .then(res => { const a = db.anexos.find(x => x.ID === anexoId); if (a) { a.Link = (res && res.link) || ''; return salvar().then(avisarMudanca); } })
      .catch(e => { console.warn('Arquivo não foi para o Drive:', e); const a = db.anexos.find(x => x.ID === anexoId); if (a) { a.Link = ''; a.Observacao = (a.Observacao ? a.Observacao + ' ' : '') + 'O arquivo não foi guardado no Drive.'; salvar().catch(() => {}); } });
  }

  /** Copia a planilha antiga para o Firestore (mantém os mesmos IDs; pode rodar de novo sem duplicar). */
  async function importarPlanilha() {
    const r = await chamarAS('exportarPlanilhaFb');
    const t = r.tabelas || {};
    COLS.forEach(col => {
      const vindos = (t[col] || []).map((o, i) => Object.assign({}, o, { _o: i }));
      const ids = {};
      vindos.forEach(o => { ids[docId(o.ID)] = true; });
      db[col] = vindos.concat((db[col] || []).filter(o => !ids[docId(o.ID)]));
    });
    db.config = Object.assign({}, db.config || {}, r.config || {});
    db.listas = Object.assign({}, r.listas || {}, db.listas || {});
    await salvar();
    const total = COLS.reduce((a, c) => a + (t[c] || []).length, 0);
    return total;
  }

  const ESPECIAIS = ['getDashboardData', 'sincronizarPainel', 'verificarNovidades', 'enviarAvisosPendentes', 'definirAparelho',
    'registrarDispositivo', 'configurarFirebase', 'enviarNotificacaoTeste', 'enviarAnexo', 'encerrarSessao', 'verifyPin'];

  const SS_FS = window.SS_FS = {
    ativo: true,
    db,
    salvar,
    aposAcao,
    importarPlanilha,
    especial: (fn) => ESPECIAIS.indexOf(fn) >= 0,
    vazio: () => !COLS.some(c => (db[c] || []).length) && !Object.keys(db.listas || {}).length,
    email: () => (auth.currentUser && auth.currentUser.email) || '',
    pessoa: () => pessoaDoEmail(auth.currentUser && auth.currentUser.email),
    notificacoes: infoNotificacoes,
    aoMudar: (cb) => { aoMudarCb = cb; },
    /** Espera o Firebase dizer se já há login guardado neste aparelho. */
    usuarioAtual: () => new Promise(res => { const off = auth.onAuthStateChanged(u => { off(); res(u); }); }),
    async entrar(email, senha) {
      try { await auth.signInWithEmailAndPassword(String(email || '').trim(), String(senha || '')); }
      catch (e) {
        const c = String(e.code || '');
        if (/invalid-credential|wrong-password|user-not-found|invalid-email|invalid-login/.test(c)) throw new Error('E-mail ou senha incorretos.');
        if (/too-many-requests/.test(c)) throw new Error('Muitas tentativas. Espere alguns minutos.');
        if (/network/.test(c)) throw new Error('Sem internet. Tente de novo.');
        throw e;
      }
      await ligar();
    },
    async preparar() { await ligar(); },
    /** Ao reabrir o app: mostra logo o que está guardado no aparelho; as novidades chegam depois. */
    async prepararRapido() {
      const tudo = ligar();
      await Promise.race([comCache, tudo]);
      if (SS_FS.vazio()) await tudo; // nada guardado (1ª vez neste aparelho): espera o servidor
    },
    async sair() { parar(); await auth.signOut(); },
    /** Apaga a conversa inteira (inclusive as mensagens antigas que não estão carregadas). */
    async apagarMensagens() {
      const snap = await fs.collection('mensagens').get();
      const refs = snap.docs.map(d => d.ref);
      for (let i = 0; i < refs.length; i += 400) { const b = fs.batch(); refs.slice(i, i + 400).forEach(ref => b.delete(ref)); await b.commit(); }
      Object.keys(sinc).forEach(k => { if (k.indexOf('mensagens/') === 0) delete sinc[k]; });
      db.mensagens = [];
      avisarMudanca();
      return refs.length;
    },
    async redefinirSenha(email) { await auth.sendPasswordResetEmail(String(email || '').trim()); },
    async chamar(fn, args) {
      await ligar();
      if (fn === 'enviarAnexo') { await enviarAnexo(args[0] || {}); return null; }
      if (fn === 'registrarDispositivo' || fn === 'configurarFirebase' || fn === 'enviarNotificacaoTeste') {
        guardarNotif(await chamarAS(fn, ...args));
        return null;
      }
      if (fn === 'verificarNovidades') return { mudou: false };
      if (fn === 'getDashboardData' || fn === 'sincronizarPainel') {
        // Busca a lista de aparelhos no Apps Script sem segurar a tela.
        chamarAS('getDashboardData').then(guardarNotif).then(() => avisarMudanca()).catch(() => {});
      }
      return null; // o painel monta os dados com buildDashboardFromDb(SS_FS.db)
    }
  };
})();
