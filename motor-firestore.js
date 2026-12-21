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

  const COLS = ['lancamentos', 'comentarios', 'mensagens', 'emprestimos', 'metas', 'tetos', 'economias', 'anexos', 'importacao'];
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

  function ligar() {
    if (pronto) return pronto;
    pronto = new Promise((resolve) => {
      let faltam = COLS.length + 1;
      const marcar = () => { if (--faltam === 0) resolve(); };
      setTimeout(resolve, 6000); // sem internet: abre com o que estiver guardado no aparelho
      COLS.forEach(col => {
        let primeira = true;
        desligar.push(fs.collection(col).onSnapshot({ includeMetadataChanges: true }, snap => {
          const lista = snap.docs.map(d => d.data()).sort((a, b) => (a._o || 0) - (b._o || 0));
          Object.keys(sinc).forEach(k => { if (k.indexOf(col + '/') === 0) delete sinc[k]; });
          snap.docs.forEach(d => { sinc[col + '/' + d.id] = estavel(d.data()); });
          db[col] = lista;
          // Só conta como "carregado" quando a resposta veio do servidor (não só da cópia do aparelho).
          if (primeira) { if (!snap.metadata.fromCache || navigator.onLine === false) { primeira = false; marcar(); } else avisarMudanca(); }
          else if (!snap.metadata.hasPendingWrites) avisarMudanca();
        }, err => { console.error('Firestore', col, err); if (primeira) { primeira = false; marcar(); } avisarErro(err); }));
      });
      let primeiraP = true;
      desligar.push(fs.collection('painel').onSnapshot({ includeMetadataChanges: true }, snap => {
        snap.docs.forEach(d => {
          const v = (d.data() || {}).v || {};
          if (d.id === 'config') db.config = v;
          if (d.id === 'listas') db.listas = v;
          sinc['painel/' + d.id] = estavel(v);
        });
        if (primeiraP) { if (!snap.metadata.fromCache || navigator.onLine === false) { primeiraP = false; marcar(); } else avisarMudanca(); }
        else if (!snap.metadata.hasPendingWrites) avisarMudanca();
      }, err => { console.error('Firestore painel', err); if (primeiraP) { primeiraP = false; marcar(); } avisarErro(err); }));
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
    else if (fn === 'atualizarApoioEmprestimo') notificar('🙏 Pedido de apoio em empréstimo', 'Toque para ver.', '', true);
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

  /** Envio de arquivo: o Apps Script guarda no Drive e lê; aqui as linhas vão para a revisão (ou viram lançamento). */
  async function enviarAnexo(p) {
    const r = await chamarAS('lerArquivoFb', { nome: p.nome, mimeType: p.mimeType, base64: p.base64, lerLinhas: p.lerLinhas });
    const anexoId = novoId('A-');
    const linhas = r.linhas || [];
    const categoria = String(p.categoria || '');
    const fonte = String(p.fontePagamento || 'Cartão de Crédito');
    const meio = String(p.meioPagamento || '');
    const autor = String(p.usuario || SS_FS.pessoa());
    const entradas = (db.listas.Categoria_Entrada || []);
    let lancados = 0;
    linhas.forEach((ln, i) => {
      const dup = db.lancamentos.find(l => String(l.Data).slice(0, 10) === ln.data && Math.abs(Math.abs(Number(l.Valor)) - Math.abs(ln.valor)) < 0.005);
      const linha = { ID: anexoId.replace('A-', 'I-') + '-' + (i + 1), Anexo_ID: anexoId, Data: ln.data, Descricao: ln.descricao, Valor: ln.valor, Parcela: ln.parcela || '1/1', Meio_Pagamento: meio, Fonte_Pagamento: fonte, Usuario: autor, Status: 'A revisar', Duplicado_De: dup ? dup.ID : '', Categoria: categoria };
      if (p.lancarDireto && categoria && !dup) {
        const tipo = (entradas.indexOf(categoria) >= 0 || ln.valor < 0) ? 'Receita' : 'Despesa';
        db.lancamentos.push({ ID: novoId('L-'), Data: ln.data, Usuario: autor, Email: '', Tipo: tipo, Categoria: categoria, Descricao: ln.descricao, Valor: Math.abs(ln.valor), Meio_Pagamento: meio, Fonte_Pagamento: fonte, Parcela: ln.parcela || '1/1', Status: fonte === 'Cartão de Crédito' && tipo === 'Despesa' ? 'Fatura Aberta' : 'Realizado', Observacao: 'Importado de ' + anexoId });
        linha.Status = 'Importado';
        lancados++;
      }
      db.importacao.push(linha);
    });
    db.anexos.push({ ID: anexoId, Data_Hora: agoraBr(), Autor: autor, Nome: p.nome, Tipo_Arquivo: String(r.ext || '').toUpperCase(), Link: r.link || '', Meio_Pagamento: meio, Lancamento_ID: String(p.lancamentoId || ''), Linhas_Lidas: linhas.length, Observacao: r.obs || (lancados ? lancados + ' lançado(s) direto' + (categoria ? ' em ' + categoria : '') + '.' : '') });
    db.config.Ultima_Atualizacao = agoraBr();
    await salvar();
    if (lancados) notificar(lancados === 1 ? '🧾 ' + categoria + ': ' + valor(Math.abs(linhas[0].valor)) : '📥 ' + lancados + ' lançamentos (' + categoria + ')', autor + ' lançou pelo envio de arquivo.', lancados === 1 ? String(linhas[0].descricao || '') : '');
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
    async sair() { parar(); await auth.signOut(); },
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
