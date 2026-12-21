/* Ponte do app Painel SS (v5.0): notificações do Firebase, nome do aparelho e atalhos do ícone.
 * Roda antes do painel e entrega tudo em window.SS_APP. Quando algo muda, chama aplicarParamsApp() do painel. */
(function () {
  const C = self.PAINEL_CONFIG || {};
  const appUrl = location.origin + location.pathname.replace(/index\.html$/, '');
  const qs = new URLSearchParams(location.search);
  const S = window.SS_APP = { fcm: '', url: appUrl, status: 'sem-suporte', erro: '', aparelho: '', acao: qs.get('acao') || '' };
  if (S.acao) { try { history.replaceState(null, '', location.pathname); } catch (e) {} }

  const fbOk = !!(C.firebase && C.firebase.apiKey && C.vapidKey);
  const temPush = 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
  let swReg = null;
  let messaging = null;

  function guardado(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  function guardar(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function avisarPainel() { if (typeof window.aplicarParamsApp === 'function') { try { window.aplicarParamsApp(); } catch (e) { console.warn(e); } } }
  function toast(t, tipo) { if (typeof window.showToast === 'function') window.showToast(t, tipo || 'info'); }

  if (temPush) {
    const p = Notification.permission;
    S.status = p === 'granted' ? 'erro' : (p === 'denied' ? 'negado' : 'sem-permissao');
    if (p === 'granted') {
      S.erro = 'aguardando codigo';
      const salvo = guardado('fcm_token');
      if (salvo) { S.fcm = salvo; S.status = 'ok'; S.erro = ''; }
    }
  }

  function iniciarFirebase() {
    if (!fbOk || messaging || typeof firebase === 'undefined') return messaging;
    try {
      if (!firebase.apps.length) firebase.initializeApp(C.firebase); // o motor do Firestore pode já ter iniciado
      messaging = firebase.messaging();
      // Com o app aberto: mostra o aviso e já atualiza o painel (sem esperar a checagem de 45 s).
      messaging.onMessage((p) => {
        const n = p.notification || p.data || {};
        if (swReg) swReg.showNotification(n.title || 'Painel SS', { body: n.body || '', icon: 'icon-192.png', badge: 'badge-96.png', tag: 'painel-ss', renotify: true });
        if (typeof window.checarNovidades === 'function') window.checarNovidades();
      });
    } catch (e) { console.warn('Firebase não iniciado:', e); messaging = null; }
    return messaging;
  }

  async function obterCodigo() {
    if (!iniciarFirebase() || !swReg) { S.status = 'erro'; S.erro = fbOk ? 'service worker indisponivel' : 'config do Firebase ausente'; return ''; }
    try {
      const tk = await messaging.getToken({ vapidKey: C.vapidKey, serviceWorkerRegistration: swReg });
      if (tk) { guardar('fcm_token', tk); S.fcm = tk; S.status = 'ok'; S.erro = ''; }
      else { S.fcm = ''; S.status = 'erro'; S.erro = 'codigo vazio'; }
      return tk || '';
    } catch (e) {
      console.warn('Sem código de notificação:', e);
      S.fcm = ''; S.status = 'erro';
      S.erro = (String((e && (e.code || e.name)) || '') + ' ' + String((e && e.message) || e || '')).replace(/[^A-Za-z0-9 :._()\-]/g, ' ').slice(0, 110);
      return '';
    }
  }

  async function registrarSW() {
    if (swReg || !('serviceWorker' in navigator)) return swReg;
    try { swReg = await navigator.serviceWorker.register('firebase-messaging-sw.js', { scope: './' }); } catch (e) { console.warn(e); }
    return swReg;
  }

  // Botão "Ativar neste aparelho" (Configurações) e barra de convite.
  window.SS_ATIVAR_NOTIF = async function () {
    esconderBarra();
    if (!temPush) { S.status = 'sem-suporte'; avisarPainel(); toast('Este navegador não aceita notificações. Use o Google Chrome.', 'err'); return; }
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      S.status = perm === 'denied' ? 'negado' : 'sem-permissao'; S.fcm = '';
      avisarPainel();
      if (perm === 'denied') toast('Notificações bloqueadas. Libere nas configurações do Android.', 'err');
      return;
    }
    await registrarSW();
    const tk = await obterCodigo();
    avisarPainel();
    toast(tk ? '🔔 Notificações ativadas neste aparelho!' : '⚠️ Não consegui ativar: ' + S.erro, tk ? 'ok' : 'err');
  };

  let barra = null;
  function esconderBarra() { if (barra) barra.remove(); barra = null; }
  function mostrarBarra() {
    if (barra || !document.body) return;
    barra = document.createElement('div');
    barra.style.cssText = 'position:fixed;left:12px;right:12px;bottom:12px;z-index:9998;display:flex;align-items:center;gap:10px;padding:12px 14px;border-radius:14px;background:#fff;color:#00122f;box-shadow:0 10px 30px rgba(0,0,0,.35);font:14px/1.35 Inter,system-ui,sans-serif;';
    barra.innerHTML = '<span style="flex:1">🔔 Receber avisos de mensagens e novidades neste aparelho?</span>' +
      '<button type="button" style="border:0;border-radius:10px;padding:9px 12px;font-weight:700;background:#EEF2FF;color:#0C23AB">Agora não</button>' +
      '<button type="button" style="border:0;border-radius:10px;padding:9px 12px;font-weight:700;background:#003CFD;color:#fff">Ativar</button>';
    const [nao, sim] = barra.querySelectorAll('button');
    nao.onclick = () => { guardar('notif_adiada', String(Date.now())); esconderBarra(); };
    sim.onclick = () => window.SS_ATIVAR_NOTIF();
    document.body.appendChild(barra);
  }

  async function iniciar() {
    try {
      if (navigator.userAgentData && navigator.userAgentData.getHighEntropyValues) {
        const h = await Promise.race([navigator.userAgentData.getHighEntropyValues(['model']), new Promise(r => setTimeout(() => r({}), 400))]);
        S.aparelho = String(h.model || '').slice(0, 40);
      }
    } catch (e) {}
    await registrarSW();
    if (!temPush || !fbOk) { avisarPainel(); return; }
    if (Notification.permission === 'granted') {
      const antes = S.fcm;
      await obterCodigo();
      if (S.fcm !== antes || !S.fcm) avisarPainel();
    } else {
      avisarPainel();
      if (Notification.permission === 'default') {
        const adiada = Number(guardado('notif_adiada') || 0);
        if (Date.now() - adiada > 3 * 24 * 3600 * 1000) setTimeout(mostrarBarra, 4000);
      }
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar); else iniciar();
})();
