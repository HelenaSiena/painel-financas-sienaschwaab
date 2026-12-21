/* Service worker do app Painel SS: recebe as notificações do Firebase e guarda a "casca" para abrir rápido. */
const VERSAO_CASCA = 'painel-ss-v7-0';
// Leitores de PDF/foto (libs/): ficam guardados à parte e não são baixados de novo a cada atualização do app.
const CACHE_LIBS = 'painel-ss-libs-v1';
const ARQUIVOS = ['./', 'index.html', 'config.js', 'app-ponte.js', 'motor-firestore.js', 'leitor-local.js', 'firebase-auth-compat.js', 'firebase-firestore-compat.js', 'manifest.webmanifest',
  'firebase-app-compat.js', 'firebase-messaging-compat.js',
  'icon-192.png', 'icon-512.png', 'maskable-512.png', 'badge-96.png'];

importScripts('config.js', 'firebase-app-compat.js', 'firebase-messaging-compat.js');

// Toque na notificação: abre (ou traz para frente) o app.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const alvo = new URL('./', self.registration.scope).href;
  event.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then((lista) => {
    for (const c of lista) { if (c.url.startsWith(alvo) && 'focus' in c) return c.focus(); }
    return clients.openWindow(alvo);
  }));
});

try {
  const cfg = self.PAINEL_CONFIG || {};
  if (cfg.firebase && cfg.firebase.apiKey) {
    firebase.initializeApp(cfg.firebase);
    const messaging = firebase.messaging();
    // Mensagens com "notification" já aparecem sozinhas; este trecho cobre as que vierem só com dados.
    messaging.onBackgroundMessage((payload) => {
      if (payload.notification) return;
      const d = payload.data || {};
      self.registration.showNotification(d.title || 'Painel SS', {
        body: d.body || 'Toque para abrir o painel.', icon: 'icon-192.png', badge: 'badge-96.png', tag: 'painel-ss'
      });
    });
  }
} catch (e) {
  console.warn('Firebase não iniciado no service worker:', e);
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(VERSAO_CASCA).then((c) => c.addAll(ARQUIVOS)).catch(() => {}));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((ks) => Promise.all(ks.filter((k) => k !== VERSAO_CASCA && k !== CACHE_LIBS).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Arquivos do app: abre na hora com a cópia guardada e busca a versão nova em segundo plano
// (a atualização aparece na próxima vez que o app for aberto). Sem cópia, vai direto à internet.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  if (new URL(req.url).pathname.indexOf('/libs/') >= 0) {
    event.respondWith(caches.open(CACHE_LIBS).then((c) => c.match(req).then((g) => g || fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()); return res; }))));
    return;
  }
  event.respondWith(caches.open(VERSAO_CASCA).then((cache) => cache.match(req, { ignoreSearch: true }).then((guardada) => {
    const daRede = fetch(req).then((res) => {
      if (res.ok) cache.put(req, res.clone());
      return res;
    });
    if (guardada) { event.waitUntil(daRede.catch(() => {})); return guardada; }
    return daRede.catch(() => cache.match('index.html'));
  })));
});
