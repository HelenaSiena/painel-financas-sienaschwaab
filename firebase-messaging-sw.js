/* Service worker do app Painel SS: recebe as notificações do Firebase e guarda a "casca" para abrir rápido. */
const VERSAO_CASCA = 'painel-ss-v2';
const ARQUIVOS = ['./', 'index.html', 'config.js', 'manifest.webmanifest',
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
    .then((ks) => Promise.all(ks.filter((k) => k !== VERSAO_CASCA).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Arquivos da casca: tenta a internet primeiro (pega atualizações) e usa a cópia guardada se estiver sem sinal.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(fetch(req).then((res) => {
    if (res.ok) { const copia = res.clone(); caches.open(VERSAO_CASCA).then((c) => c.put(req, copia)); }
    return res;
  }).catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match('index.html'))));
});
