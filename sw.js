/* ModeWallet v9 · Service Worker
   - Cachea la app para que abra sin conexión
   - Mantiene la notificación «Registro rápido» (Gasto / Ingreso) y procesa sus botones */
const CACHE = 'modewallet-v9-1';
const ASSETS = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './apple-touch-icon.png', './badge-96.png'];
const ICON = 'icon-192.png', BADGE = 'badge-96.png';

/* ---------- almacén (IndexedDB compartido con la app) ---------- */
function idbOpen() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('modewallet-quick', 1);
    r.onupgradeneeded = () => { const d = r.result; if (!d.objectStoreNames.contains('pending')) d.createObjectStore('pending', { keyPath: 'id' }); if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta'); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function idbRun(store, mode, fn) {
  const d = await idbOpen();
  return new Promise((res, rej) => { const t = d.transaction(store, mode); const out = fn(t.objectStore(store)); t.oncomplete = () => { d.close(); res(out && out.result); }; t.onerror = () => rej(t.error); });
}
const realStore = {
  put: (s, v, k) => idbRun(s, 'readwrite', o => k === undefined ? o.put(v) : o.put(v, k)),
  get: (s, k) => idbRun(s, 'readonly', o => o.get(k)),
};
const store = () => self.__store || realStore;   // inyectable para pruebas

/* ---------- interpretar el texto escrito en la notificación ---------- */
function parseNum(s) {
  s = String(s).replace(/[^\d.,]/g, '');
  const hasDot = s.includes('.'), hasCom = s.includes(',');
  if (hasDot && hasCom) { const dec = s.lastIndexOf('.') > s.lastIndexOf(',') ? '.' : ','; const th = dec === '.' ? ',' : '.'; s = s.split(th).join('').replace(dec, '.'); }
  else if (hasDot || hasCom) { const sep = hasDot ? '.' : ','; const p = s.split(sep); s = (p.length > 2 || p[p.length - 1].length === 3) ? p.join('') : p.join('.'); }
  return parseFloat(s);
}
function parseQuick(text) {
  const t = String(text || '').trim();
  const m = t.match(/(\d[\d.,]*)\s*([kK])?(?![\p{L}\d])/u) || t.match(/(\d[\d.,]*)\s*([kK])?/);
  if (!m) return null;
  let monto = parseNum(m[1]); if (!(monto > 0)) return null;
  if (m[2]) monto *= 1000;
  const desc = (t.slice(0, m.index) + ' ' + t.slice(m.index + m[0].length)).replace(/\s+/g, ' ').trim();
  return { monto, desc };
}
const pad2 = n => String(n).padStart(2, '0');
const localDate = () => { const d = new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); };
const money = n => '$' + Number(n).toLocaleString('es-CO', { maximumFractionDigits: 2 });
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

/* ---------- notificación permanente ---------- */
async function showQuick() {
  if (!(await store().get('meta', 'quickOn'))) return;
  /* Chrome en Android suele mostrar 2 botones; si el teléfono admite 3, se añade «Abrir» al inicio */
  const max = (typeof Notification !== 'undefined' && Notification.maxActions) || 2;
  const actions = [
    { action: 'ingreso', title: '＋ Ingresos', type: 'text', placeholder: 'Ej. 1500000 salario' },
    { action: 'gasto', title: '＋ Gastos', type: 'text', placeholder: 'Ej. 25000 almuerzo' }
  ];
  if (max >= 3) actions.unshift({ action: 'home', title: '🏠 Abrir' });
  return self.registration.showNotification('ModeWallet', {
    body: 'Toca para abrir · o anota un ingreso o un gasto',
    tag: 'mw-quick', renotify: false, requireInteraction: true, silent: true, icon: ICON, badge: BADGE,
    actions
  });
}
async function broadcast(msg) {
  const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  list.forEach(c => c.postMessage(msg)); return list;
}
async function focusOrOpen(tipo, text) {
  const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (list.length) { const c = list[0]; try { await c.focus(); } catch (e) {} c.postMessage({ type: 'quick', tipo, text: text || '' }); return; }
  const q = tipo ? '?quick=' + tipo + (text ? '&text=' + encodeURIComponent(text) : '') : '';
  return self.clients.openWindow('./' + q);
}

async function handleClick(e) {
  const n = e.notification, a = e.action;
  n.close();
  if (n.tag !== 'mw-quick') { await focusOrOpen(null); return; }
  if (a === 'gasto' || a === 'ingreso') {
    const p = e.reply ? parseQuick(e.reply) : null;
    if (p) {
      await store().put('pending', { id: uid(), tipo: a, monto: p.monto, desc: p.desc || (a === 'gasto' ? 'Gasto rápido' : 'Ingreso rápido'), fecha: localDate(), ts: Date.now() });
      await broadcast({ type: 'import' });
      await self.registration.showNotification('✅ ' + (a === 'gasto' ? 'Gasto' : 'Ingreso') + ' registrado', { body: money(p.monto) + (p.desc ? ' · ' + p.desc : ''), tag: 'mw-ok', silent: true, icon: ICON, badge: BADGE });
    } else {
      await focusOrOpen(a, e.reply || '');      // sin texto válido (o sin campo de texto): abre el formulario rápido
    }
  } else {
    await focusOrOpen(null);                    // toque en el cuerpo de la notificación
  }
  await showQuick();                            // la notificación vuelve a quedar disponible
  if (e.reply) { await new Promise(r => setTimeout(r, 4500)); (await self.registration.getNotifications({ tag: 'mw-ok' })).forEach(x => x.close()); }
}

/* ---------- ciclo de vida ---------- */
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== CACHE).map(x => caches.delete(x)))).then(() => self.clients.claim()).then(showQuick)); });
self.addEventListener('fetch', e => {
  const req = e.request; if (req.method !== 'GET') return;
  const url = new URL(req.url); if (url.origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(async c => {
    const hit = await c.match(req, { ignoreSearch: true });
    const net = fetch(req).then(r => { if (r && r.ok) c.put(req, r.clone()); return r; }).catch(() => hit);
    return hit || net;
  }));
});
self.addEventListener('notificationclick', e => e.waitUntil(handleClick(e)));
/* si la deslizan para quitarla, vuelve a aparecer (solo se va con «Desactivar» dentro de la app) */
self.addEventListener('notificationclose', e => { if (e.notification.tag === 'mw-quick') e.waitUntil(showQuick()); });
self.addEventListener('message', e => {
  const d = e.data || {};
  if (d.type === 'showQuick') e.waitUntil(showQuick());
  if (d.type === 'skipWaiting') self.skipWaiting();
});
if (typeof module !== 'undefined') module.exports = { parseQuick, parseNum, handleClick, showQuick, money };
