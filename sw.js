// Lets the app open without internet, and keeps map areas you have already looked at.
const APP = 'app-1', TILES = 'tiles-1', MAX_TILES = 2000;
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'logic.js', 'leaflet.js', 'leaflet.css', 'baloo.woff2', 'mukta-400.woff2', 'mukta-600.woff2', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => e.waitUntil(caches.open(APP).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n !== APP && n !== TILES).map(n => caches.delete(n)))).then(() => self.clients.claim())));

async function trim(c) { const k = await c.keys(); if (k.length > MAX_TILES) await Promise.all(k.slice(0, k.length - MAX_TILES + 200).map(r => c.delete(r))); }
async function tile(req) {
  const c = await caches.open(TILES), old = await c.match(req);
  try { // Chrome's own cache answers this without the network while a tile is still fresh
    const r = await fetch(req);
    if (r.ok) { await c.put(req, r.clone()); if (Math.random() < .02) trim(c); }
    return r.ok || !old ? r : old;
  } catch (err) { if (old) return old; throw err; }
}
// Newest version when online, saved copy when offline or slow.
async function app(req) {
  const c = await caches.open(APP), old = await c.match(req, { ignoreSearch: true });
  const net = fetch(req, { cache: 'no-cache' }).then(r => { if (r.ok) c.put(req, r.clone()); return r; });
  if (!old) return net;
  net.catch(() => {});
  return Promise.race([net.catch(() => old), new Promise(r => setTimeout(() => r(old), 1500))]);
}
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (u.hostname === 'tile.openstreetmap.org') e.respondWith(tile(e.request));
  else if (u.origin === location.origin) e.respondWith(app(e.request));
});
