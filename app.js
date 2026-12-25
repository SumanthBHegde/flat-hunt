'use strict';
{
const L_ = Logic, $ = id => document.getElementById(id);
const MIN = 60000;

/* ---------- small helpers ---------- */
// Builds elements. Text always goes in as text, never as HTML, because notes and links come from other people.
function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k in e && k !== 'list') e[k] = v;
    else e.setAttribute(k, v);
  }
  e.append(...kids.flat().filter(k => k != null && k !== false));
  return e;
}
const clock = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const km = m => m < 950 ? Math.round(m / 10) * 10 + ' m' : (m / 1000).toFixed(1) + ' km';
const today = () => L_.dayOf(Date.now());
function dayName(d) {
  if (d === today()) return 'Today';
  if (d === L_.dayOf(Date.now() - 864e5)) return 'Yesterday';
  const [y, m, n] = d.split('-').map(Number);
  return new Date(y, m - 1, n).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
}
const rid = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => (b % 36).toString(36)).join('');
const count = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');

let toastTimer;
function toast(msg, label, fn) {
  const t = $('toast'), b = t.querySelector('button');
  t.firstElementChild.textContent = msg;
  b.hidden = !label; b.textContent = label || ''; b.onclick = () => { t.hidden = true; fn(); };
  // An open dialog sits above the page, so the message has to move inside it to be seen.
  ($('sheet').open ? $('sheet') : document.body).append(t);
  t.hidden = false; clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, label ? 8000 : 5000);
}

/* ---------- storage (IndexedDB, on this phone only) ---------- */
let db;
const openDb = () => new Promise((ok, no) => {
  const r = indexedDB.open('flat-hunt', 1);
  r.onupgradeneeded = () => { for (const s of ['segs', 'flats', 'events', 'kv']) r.result.createObjectStore(s, { keyPath: 'id' }); };
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
const all = s => new Promise((ok, no) => { const r = db.transaction(s).objectStore(s).getAll(); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
function write(s, fn) {
  return new Promise((ok, no) => { const t = db.transaction(s, 'readwrite'); fn(t.objectStore(s)); t.oncomplete = ok; t.onerror = t.onabort = () => no(t.error); })
    .catch(() => toast('Could not save. Your phone storage may be full.'));
}
const put = (s, v) => write(s, o => o.put(v)), del = (s, id) => write(s, o => o.delete(id));

/* ---------- state ---------- */
const S = { me: { id: '', name: '' }, segs: new Map(), flats: new Map(), events: [], live: null, view: 'map', day: null, past: true, follow: true, filter: 'All' };
let cover = new L_.Covered();
const repToday = new L_.Repeat(), repPast = new L_.Repeat();
let seg = null, cum = 0, fix = null, jumps = 0, watch = null, wake = null, hiddenAt = 0, hitToday = null, hitPast = null, geoError = '';

const setKv = (id, v) => put('kv', { id, v });
const flatsOf = d => [...S.flats.values()].filter(f => f.d === d).sort((a, b) => a.t - b.t);
const segsOf = d => [...S.segs.values()].filter(s => s.d === d);
const kmOf = d => segsOf(d).filter(s => s.o === S.me.id).reduce((n, s) => n + L_.length(s.p), 0);
function event(k, extra) { const t = Date.now(), e = { id: t + '-' + rid(4), t, d: L_.dayOf(t), k, ...extra }; S.events.push(e); put('events', e); }

function rebuildCover() {
  cover = new L_.Covered(); cum = 0;
  for (const s of S.segs.values()) cover.addLine(s.p, { d: s.d, n: s.o === S.me.id ? '' : s.n, cum: -1e9 });
}

/* ---------- map ---------- */
const map = L.map('map', { zoomControl: false, preferCanvas: true, maxZoom: 19 }).setView([20.6, 78.9], 5);
map.attributionControl.setPrefix(false);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, crossOrigin: 'anonymous', attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors' }).addTo(map);
const pastLayer = L.layerGroup().addTo(map), todayLayer = L.layerGroup().addTo(map), pinLayer = L.layerGroup().addTo(map);
let liveLine = null, meMark = null, meRing = null;
const TODAY = { color: '#1b3fae', weight: 7, opacity: .85 }, PAST = { color: '#86559c', weight: 5, opacity: .85, dashArray: '9 8', lineCap: 'butt' };

const pinText = f => L_.money(f.rent) || 'To let';
const pinEl = f => h('div', { className: 'pin ' + f.status.replace(' ', '') }, h('span', {}, pinText(f)));

function drawMap() {
  pastLayer.clearLayers(); todayLayer.clearLayers(); liveLine = null;
  const now = today(), d = S.day;
  for (const s of S.segs.values()) {
    if (d ? s.d !== d : s.d !== now && !S.past) continue;
    const isToday = s.d === now;
    const line = L.polyline(s.p, isToday ? TODAY : d ? { ...PAST, weight: 7 } : PAST).addTo(isToday ? todayLayer : pastLayer);
    if (seg && s.id === seg.id) liveLine = line;
  }
  drawPins();
}
function drawPins() {
  pinLayer.clearLayers();
  for (const f of S.flats.values()) {
    if (S.day ? f.d !== S.day : f.d !== today() && !S.past) continue;
    L.marker([f.lat, f.lng], { icon: L.divIcon({ className: '', html: pinEl(f), iconSize: [0, 0] }), title: title(f), alt: title(f) }).on('click', () => editFlat(f.id)).addTo(pinLayer);
  }
}
function drawMe() {
  if (!fix) return;
  const p = [fix.lat, fix.lng];
  if (!meMark) {
    meRing = L.circle(p, { radius: fix.acc, weight: 0, fillColor: '#1b3fae', fillOpacity: .12, interactive: false }).addTo(map);
    meMark = L.marker(p, { icon: L.divIcon({ className: 'me', iconSize: [22, 22] }), interactive: false, zIndexOffset: 1000 }).addTo(map);
  }
  meMark.setLatLng(p); meRing.setLatLng(p).setRadius(Math.min(fix.acc, 200));
  if (S.follow && !S.day) map.setView(p, Math.max(map.getZoom(), 17), { animate: true });
  $('centre').hidden = S.follow && !S.day;
}
map.on('dragstart', () => { S.follow = false; $('centre').hidden = !fix; });
$('centre').onclick = () => { S.follow = true; showDay(null); drawMe(); };
$('key').onclick = () => { S.past = !S.past; $('key-act').textContent = S.past ? 'Hide' : 'Show'; $('key').setAttribute('aria-pressed', S.past); drawMap(); };

function showDay(d) {
  S.day = d === today() ? null : d;
  $('viewing').hidden = !S.day; $('key').hidden = !!S.day;
  if (S.day) $('viewing').firstElementChild.textContent = dayName(d);
  drawMap(); renderBanner();
  if (d) {
    const pts = [...segsOf(d).flatMap(s => s.p.map(p => [p[0], p[1]])), ...flatsOf(d).map(f => [f.lat, f.lng])];
    S.follow = false; $('centre').hidden = !fix;
    go('map');
    if (pts.length) map.fitBounds(pts, { paddingTopLeft: [30, 90], paddingBottomRight: [30, 40], maxZoom: 17 });
  }
}
$('view-close').onclick = () => { S.follow = true; showDay(null); drawMe(); if (!fix) fitAll(); };
function fitAll() {
  const pts = [...S.segs.values()].filter(s => s.d === today()).flatMap(s => s.p.map(p => [p[0], p[1]]));
  const use = pts.length ? pts : [...S.segs.values()].flatMap(s => s.p.map(p => [p[0], p[1]])).concat([...S.flats.values()].map(f => [f.lat, f.lng]));
  if (use.length) map.fitBounds(use, { padding: [40, 40], maxZoom: 17 });
}

/* ---------- tracking ---------- */
function onFix(pos) {
  const c = pos.coords;
  fix = { lat: c.latitude, lng: c.longitude, acc: c.accuracy, t: Date.now() };
  geoError = '';
  if (S.live) record();
  drawMe(); renderDock();
}
function record() {
  const d = L_.dayOf(fix.t);
  if (seg && seg.d !== d) { seg = null; rebuildCover(); drawMap(); } // rode past midnight
  const last = seg && seg.p[seg.p.length - 1], v = L_.judge(last, fix, jumps);
  if (v === 'jump') { jumps++; return; }
  if (v !== 'add' && v !== 'new') return;
  jumps = 0;
  const p = [fix.lat, fix.lng, fix.t];
  if (v === 'new') { newSeg(d, [p]); return; }
  const step = L_.dist(last, p), pts = seg.p;
  cum += step; pts.push(p);
  const brg = L_.headingAt(pts, pts.length - 1) ?? L_.bearing(last, p);

  // The last 120 m do not count, or the street you are on would match itself.
  const now = cover.find(p, brg, m => m.d === d && cum - m.cum > 120), old = cover.find(p, brg, m => m.d !== d);
  hitToday = now || hitToday; hitPast = old || hitPast;
  const a = repToday.feed(step, now), b = repPast.feed(step, old);
  if (a === 'enter' && navigator.vibrate) navigator.vibrate([400, 150, 400]);
  if (a || b) renderBanner();

  cover.add(last, p, brg, { t: p[2], d, n: '', cum });
  put('segs', seg);
  if (liveLine) liveLine.addLatLng([p[0], p[1]]);
  if (pts.length >= 300) newSeg(d, pts.slice(-1)); // keeps each save small
}
function newSeg(d, p) {
  seg = { id: S.me.id + '-' + Date.now().toString(36) + rid(3), o: S.me.id, n: S.me.name, d, p };
  S.segs.set(seg.id, seg); put('segs', seg);
  if (!S.day) liveLine = L.polyline(p, TODAY).addTo(todayLayer);
}
function onGeoError(e) {
  geoError = e.code === 1 ? 'Location is blocked. Allow it in the site settings.' : 'Looking for GPS. Turn on Location if it is off.';
  if (e.code === 1 && S.live) stop();
  renderDock();
}
function watchOn() {
  if (watch != null) navigator.geolocation.clearWatch(watch);
  watch = navigator.geolocation.watchPosition(onFix, onGeoError, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
}
async function keepAwake() {
  try { if (S.live && navigator.wakeLock && document.visibilityState === 'visible') wake = await navigator.wakeLock.request('screen'); } catch { wake = null; }
}
function start(resumed) {
  if (!navigator.geolocation) return toast('This browser has no GPS access. Open the app in Chrome.');
  S.live = resumed || { t: Date.now() }; seg = null; jumps = 0; S.follow = true;
  if (!resumed) { event('start'); toast('Keep this app on screen. Tracking pauses if the phone locks.'); }
  setKv('live', S.live); if (S.day) showDay(null);
  watchOn(); keepAwake(); go('map'); renderDock();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
}
function stop() {
  event('stop'); S.live = null; setKv('live', null); seg = null; geoError = geoError.startsWith('Location') ? geoError : '';
  if (watch != null) navigator.geolocation.clearWatch(watch); watch = null;
  if (wake) wake.release().catch(() => {}); wake = null;
  repToday.on = repPast.on = false; repToday.run = repPast.run = 0;
  renderBanner(); renderDock(); unlock();
}
$('track').onclick = () => { if (S.live) { stop(); toast('Tracking stopped.', 'Resume', () => start()); } else start(); };

// Android stops GPS for a web app that is off screen. Say so plainly and log the gap.
document.addEventListener('visibilitychange', () => {
  if (!S.live) return;
  if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); setKv('live', { ...S.live, seen: hiddenAt }); return; }
  keepAwake(); watchOn(); gap(hiddenAt); hiddenAt = 0;
});
function gap(from) {
  const ms = Date.now() - from;
  if (!from || ms < MIN) return;
  event('gap', { from }); seg = null;
  toast(`Not tracked for ${Math.round(ms / MIN)} min while the app was off screen.`);
}

function renderBanner() {
  const b = $('banner'), on = S.live && !S.day && (repToday.on ? hitToday : repPast.on ? hitPast : null);
  b.hidden = !on; if (!on) return;
  const isToday = on.d === today();
  b.className = isToday ? '' : 'past';
  b.textContent = isToday ? `${on.n || 'You'} covered this street today at ${clock(on.t)}` : `${on.n || 'You'} came here on ${dayName(on.d)}`.replace('on Yesterday', 'yesterday');
}
function renderDock() {
  const d = today(), n = flatsOf(d).length, m = kmOf(d), live = !!S.live;
  document.body.classList.toggle('live', live);
  $('track').textContent = live ? 'Stop' : m ? 'Resume tracking' : 'Start tracking';
  $('lock').hidden = !live;
  $('stat-main').textContent = m || n || live ? km(m) : 'Nothing covered yet today';
  const sub = $('stat-sub'), weak = live && (!fix || fix.acc > 40);
  sub.className = geoError ? 'bad' : '';
  sub.textContent = geoError || (weak ? 'Waiting for a good GPS signal' : m || n || live ? count(n, 'board') + ' today' + (live && !wake && !navigator.wakeLock ? ', keep the screen on' : '') : '');
  $('dark-stat').textContent = km(m) + ', ' + count(n, 'board');
  $('dock').hidden = S.view !== 'map';
}

/* touch lock, for riding with the phone in a pocket */
let holdTimer;
$('lock').onclick = () => { $('dark').hidden = false; if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {}); };
function unlock() { $('dark').hidden = true; $('unlock').className = ''; if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); }
$('unlock').addEventListener('pointerdown', () => { $('unlock').className = 'on'; holdTimer = setTimeout(unlock, 900); });
for (const e of ['pointerup', 'pointercancel', 'pointerleave']) $('unlock').addEventListener(e, () => { clearTimeout(holdTimer); $('unlock').className = ''; });
$('unlock').addEventListener('keydown', e => { if (e.key === 'Enter') unlock(); });
$('dark').addEventListener('contextmenu', e => e.preventDefault());

/* ---------- boards ---------- */
const title = f => [f.size, L_.money(f.rent)].filter(Boolean).join(', ') || 'To-let board';
function saveFlat(f) { f.u = Date.now(); S.flats.set(f.id, f); put('flats', f); }

$('save').onclick = () => {
  const make = () => {
    const t = Date.now(), f = L_.cleanFlat({ id: S.me.id + '-' + t.toString(36) + rid(3), lat: fix.lat, lng: fix.lng, t, d: L_.dayOf(t), o: S.me.id, n: S.me.name });
    saveFlat(f); drawPins(); renderDock(); editFlat(f.id, true);
  };
  if (fix && Date.now() - fix.t < 15000) return make();
  if (!navigator.geolocation) return toast('This browser has no GPS access. Open the app in Chrome.');
  $('save').textContent = 'Finding you…'; $('save').disabled = true;
  const done = () => { $('save').textContent = 'Save board'; $('save').disabled = false; };
  navigator.geolocation.getCurrentPosition(p => { done(); onFix(p); make(); }, e => { done(); onGeoError(e); toast(geoError); }, { enableHighAccuracy: true, timeout: 15000 });
};

function chips(list, value, pick) {
  const box = h('div', { className: 'chips' });
  const draw = () => box.replaceChildren(...list.map(x => h('button', { type: 'button', 'aria-pressed': String(x === value), onclick: () => { value = pick(x) ?? x; draw(); } }, x)));
  draw(); return box;
}
function sheet(...kids) {
  const s = $('sheet'); if ($('toast').parentNode === s) document.body.append($('toast'));
  s.replaceChildren(h('div', { className: 'form' }, ...kids));
  if (!s.open) s.showModal(); s.scrollTop = 0; return s;
}
$('sheet').addEventListener('click', e => { if (e.target === $('sheet')) $('sheet').close(); });
$('sheet').addEventListener('close', () => { if ($('toast').parentNode === $('sheet')) document.body.append($('toast')); drawPins(); render(); });

function editFlat(id, fresh) {
  const f = S.flats.get(id); if (!f) return;
  const field = (k, label, props) => h('label', {}, label, h(props.rows ? 'textarea' : 'input', { id: 'f-' + k, value: f[k], ...props, oninput: e => { f[k] = props.inputMode === 'numeric' ? (n => n === '' ? '' : +n)(e.target.value.replace(/\D/g, '').slice(0, 9)) : e.target.value; saveFlat(f); if (k === 'phone') call(); } }));
  const callBox = h('div', { className: 'row' });
  function call() {
    const n = String(f.phone).replace(/[^\d+]/g, '');
    callBox.replaceChildren(...[
      n.length >= 6 && h('a', { className: 'act', href: 'tel:' + n }, 'Call ' + f.phone),
      !fresh && h('a', { className: 'act', target: '_blank', rel: 'noopener', href: `https://www.google.com/maps/dir/?api=1&destination=${f.lat},${f.lng}` }, 'Navigate here'),
    ].filter(Boolean));
    callBox.hidden = !callBox.childNodes.length;
  }
  call();
  sheet(
    h('div', {}, h('h2', {}, fresh ? 'Board saved here' : title(f)), h('p', { className: 'sub' }, fresh ? 'Fill in what you can, or close this and do it later.' : `${dayName(f.d)}, ${clock(f.t)}` + (f.o !== S.me.id && f.n ? `, found by ${f.n}` : ''))),
    !fresh && callBox,
    field('phone', 'Phone number', { type: 'tel', autocomplete: 'off', maxLength: 40 }),
    fresh && callBox,
    h('div', { className: 'two' }, field('rent', 'Rent per month (₹)', { inputMode: 'numeric' }), field('dep', 'Deposit (₹)', { inputMode: 'numeric' })),
    h('fieldset', {}, h('legend', {}, 'Size'), chips(L_.SIZES, f.size, x => { f.size = f.size === x ? '' : x; saveFlat(f); return f.size; })),
    h('fieldset', {}, h('legend', {}, 'Status'), chips(L_.STATUS, f.status, x => { f.status = x; saveFlat(f); })),
    field('note', 'Note', { rows: 2, maxLength: 1000 }),
    h('div', { className: 'row' },
      h('button', { type: 'button', onclick: () => moveFlat(f) }, 'Move on map'),
      h('button', { type: 'button', className: 'del', onclick: () => { S.flats.delete(f.id); del('flats', f.id); $('sheet').close(); toast('Board deleted.', 'Undo', () => { saveFlat(f); drawPins(); render(); }); } }, 'Delete')),
    h('div', { className: 'foot' }, h('button', { type: 'button', className: 'pri', onclick: () => $('sheet').close() }, 'Done')));
}

let moving = null;
function moveFlat(f) {
  moving = f; $('sheet').close(); if (S.day && S.day !== f.d) showDay(null); go('map');
  S.follow = false; map.setView([f.lat, f.lng], 18, { animate: false }); $('mover').hidden = false; $('centre').hidden = true;
}
function moveEnd() { $('mover').hidden = true; $('centre').hidden = !fix; moving = null; }
$('move-no').onclick = moveEnd;
$('move-ok').onclick = () => { const c = map.getCenter(); moving.lat = c.lat; moving.lng = c.lng; saveFlat(moving); drawPins(); moveEnd(); toast('Board moved.'); };

/* ---------- log and boards pages ---------- */
function go(v) {
  S.view = v; if (moving && v !== 'map') moveEnd();
  for (const x of ['map', 'log', 'flats']) $(x + '-view').hidden = x !== v;
  for (const b of document.querySelectorAll('nav button')) b.dataset.v === v ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current');
  render(); if (v === 'map') map.invalidateSize();
}
for (const b of document.querySelectorAll('nav button')) b.onclick = () => go(b.dataset.v);
function render() { renderDock(); if (S.view === 'log') renderLog(); if (S.view === 'flats') renderFlats(); }

function timeline(d) {
  const rows = S.events.filter(e => e.d === d).map(e => [e.t, e.k === 'gap'
    ? h('span', { className: 'gap' }, `Not tracked from ${clock(e.from)}, app was off screen`) : h('span', {}, e.k === 'start' ? 'Started tracking' : 'Stopped tracking')])
    .concat(flatsOf(d).map(f => [f.t, h('button', { onclick: () => editFlat(f.id) }, title(f) + (f.o !== S.me.id && f.n ? ` (${f.n})` : ''))]))
    .sort((a, b) => a[0] - b[0]);
  return rows.length ? h('ul', { className: 'log' }, rows.map(([t, e]) => h('li', {}, h('time', {}, clock(t)), e))) : null;
}
function dayBlock(d) {
  const others = [...new Set(segsOf(d).filter(s => s.o !== S.me.id).map(s => s.n))];
  return h('section', { className: 'day' }, h('h2', {}, dayName(d)),
    h('p', { className: 'sub' }, `${km(kmOf(d))}, ${count(flatsOf(d).length, 'board')}` + (others.length ? `, plus streets from ${others.join(' and ')}` : '')),
    h('div', { className: 'row' }, h('button', { onclick: () => showDay(d) }, 'Show on map'), h('button', { onclick: () => share(d) }, 'Share')),
    d === today() ? timeline(d) : h('details', {}, h('summary', { style: 'padding:12px 0;cursor:pointer' }, 'What happened'), timeline(d) || h('p', { className: 'sub' }, 'No entries.')));
}
function renderLog() {
  const days = [...new Set([today(), ...[...S.segs.values()].map(s => s.d), ...[...S.flats.values()].map(f => f.d)])].sort().reverse();
  $('log-view').replaceChildren(h('h1', {}, 'Log'), ...days.map(dayBlock),
    h('section', { className: 'day' }, h('h2', {}, 'Backup'), h('p', { className: 'sub' }, 'Everything is kept only on this phone. Save a copy before you change phones or clear Chrome data.'),
      h('div', { className: 'row' }, h('button', { onclick: backup }, 'Save a backup file'), h('button', { onclick: () => picker.click() }, 'Restore from file'))));
}
function renderFlats() {
  const list = [...S.flats.values()].sort((a, b) => b.t - a.t), opts = ['All', ...L_.STATUS], shown = list.filter(f => S.filter === 'All' || f.status === S.filter);
  $('flats-view').replaceChildren(h('h1', {}, 'Boards'),
    list.length ? h('div', {}, chips(opts, S.filter, x => { S.filter = x; renderFlats(); })) : '',
    ...(shown.length ? shown.map(f => h('button', { className: 'flat', onclick: () => editFlat(f.id) }, pinEl(f),
      h('span', {}, f.size || 'To-let board', h('small', {}, `${dayName(f.d)}, ${clock(f.t)}` + (f.note ? '. ' + f.note : ''))), h('em', {}, f.status)))
      : [h('p', { className: 'empty' }, list.length ? `No boards marked “${S.filter}”.` : 'When you pass a to-let board, tap “Save board” on the map. It shows up here with its location.')]));
}

/* ---------- sharing and backup ---------- */
async function share(d) {
  if (!S.me.name) {
    const i = h('input', { id: 'my-name', maxLength: 30, autocomplete: 'given-name' });
    sheet(h('h2', {}, 'Your name'), h('p', { className: 'sub' }, 'Your family or flatmates see it next to the streets you covered.'), h('label', {}, 'Name', i),
      h('button', { className: 'pri', onclick: () => { if (!i.value.trim()) return i.focus(); S.me.name = i.value.trim(); setKv('me', S.me); $('sheet').close(); share(d); } }, 'Continue'));
    return i.focus();
  }
  const mine = segsOf(d).filter(s => s.o === S.me.id), flats = flatsOf(d);
  if (!mine.some(s => s.p.length > 1) && !flats.length) return toast('Nothing to share for this day yet.');
  const url = location.href.split('#')[0] + '#d=' + await L_.pack(L_.makeShare(S.me, d, mine, flats));
  const text = `${S.me.name}'s flat hunt, ${dayName(d) === 'Today' ? 'today' : dayName(d)}: ${km(kmOf(d))} covered, ${count(flats.length, 'board')}. Open to add it to your map:`;
  const copy = () => navigator.clipboard.writeText(text + '\n' + url).then(() => toast('Link copied.'), () => toast('Could not copy the link.'));
  // A second tap is needed because Android only opens its share screen straight from a tap.
  sheet(h('h2', {}, `Share ${dayName(d) === 'Today' ? 'today' : dayName(d)}`),
    h('p', { className: 'sub' }, `${km(kmOf(d))} and ${count(flats.length, 'board')}. Anyone with the link can see your route, phone numbers and notes for this day.`),
    navigator.share && h('button', { className: 'pri', onclick: () => navigator.share({ text: text + '\n' + url }).then(() => $('sheet').close(), e => { if (e.name !== 'AbortError') copy(); }) }, 'Send on WhatsApp or another app'),
    h('button', { onclick: copy }, 'Copy link'));
}
function merge(segs, flats, events) {
  let n = 0;
  for (const g of segs) { S.segs.set(g.id, g); }
  for (const f of flats) { const old = S.flats.get(f.id); if (!old) n++; if (!old || f.u > old.u) S.flats.set(f.id, f); }
  write('segs', o => segs.forEach(g => o.put(g))); write('flats', o => flats.forEach(f => o.put(S.flats.get(f.id))));
  if (events) { const have = new Set(S.events.map(e => e.id)), add = events.filter(e => !have.has(e.id)); S.events.push(...add); write('events', o => add.forEach(e => o.put(e))); }
  rebuildCover(); drawMap(); render(); return n;
}
async function openLink() {
  const m = /^#d=([\w-]+)$/.exec(location.hash); if (!m) return;
  history.replaceState(null, '', location.pathname + location.search);
  let x;
  try { x = L_.readShare(await L_.unpack(m[1])); } catch { return toast('That link is damaged or incomplete. Ask them to send it again.'); }
  const own = x.o === S.me.id, segs = own ? [] : x.segs;
  sheet(h('h2', {}, own ? 'This is your own link' : `Add ${x.n}'s day?`),
    h('p', {}, `${dayName(x.d)}: ${km(x.segs.reduce((n, s) => n + L_.length(s.p), 0))} covered, ${count(x.flats.length, 'board')}.`),
    h('p', { className: 'sub' }, own ? 'It is already on this phone.' : x.d === today() ? 'Their streets count as covered today, so your phone buzzes there too.' : 'Their streets show with your earlier days.'),
    h('div', { className: 'foot' }, h('button', { onclick: () => $('sheet').close() }, own ? 'Close' : 'Not now'),
      !own && h('button', { className: 'pri', onclick: () => {
        // A newer link for the same day replaces the older one from that person.
        for (const s of segsOf(x.d)) if (s.o === x.o && !segs.some(g => g.id === s.id)) { S.segs.delete(s.id); del('segs', s.id); }
        merge(segs, x.flats); $('sheet').close(); toast(`${x.n}'s day added.`); if (!S.live) showDay(x.d);
      } }, 'Add to my map')));
}
addEventListener('hashchange', openLink);

function backup() {
  const blob = new Blob([JSON.stringify({ app: 'flat-hunt', v: 1, me: S.me, segs: [...S.segs.values()], flats: [...S.flats.values()], events: S.events })], { type: 'application/json' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `flat-hunt-backup-${today()}.json` });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
const picker = h('input', { type: 'file', accept: '.json,application/json', onchange: async () => {
  try {
    const x = JSON.parse(await picker.files[0].text()); if (x.app !== 'flat-hunt') throw 0;
    const ev = (x.events || []).filter(e => /^[\w-]{4,60}$/.test(e.id) && e.t > 0 && ['start', 'stop', 'gap'].includes(e.k)).map(e => ({ id: e.id, t: +e.t, d: L_.dayOf(+e.t), k: e.k, from: +e.from || +e.t }));
    // On a new phone, take over the old identity so old streets still count as yours.
    const segs = x.segs.map(L_.cleanSeg).filter(Boolean), flats = x.flats.map(L_.cleanFlat).filter(Boolean);
    if (x.me && /^[\w-]{4,60}$/.test(x.me.id) && !S.segs.size && !S.flats.size) { S.me = { id: x.me.id, name: String(x.me.name || '').slice(0, 30) }; setKv('me', S.me); }
    const n = merge(segs, flats, ev);
    toast(`Restored. ${count(n, 'new board')} added.`);
  } catch { toast('That file is not a flat hunt backup.'); }
  picker.value = '';
} });

/* ---------- start-up ---------- */
let lastDay = today();
setInterval(() => { if (today() !== lastDay) { lastDay = today(); rebuildCover(); drawMap(); render(); } }, 30000);

(async () => {
  try {
    db = await openDb();
    const [segs, flats, events, kv] = await Promise.all(['segs', 'flats', 'events', 'kv'].map(all));
    for (const s of segs) S.segs.set(s.id, s);
    for (const f of flats) S.flats.set(f.id, f);
    S.events = events;
    const get = id => (kv.find(k => k.id === id) || {}).v;
    S.me = get('me') || { id: rid(8), name: '' }; if (!get('me')) setKv('me', S.me);
    rebuildCover(); drawMap(); fitAll(); render();
    // If Android closed the app mid-ride, carry on with the same day.
    const live = get('live');
    if (live && L_.dayOf(live.t) === today()) { const lastPt = Math.max(live.seen || 0, live.t, ...segsOf(today()).filter(s => s.o === S.me.id).map(s => s.p[s.p.length - 1][2])); start({ t: live.t }); gap(lastPt); }
    else if (live) setKv('live', null);
    openLink();
  } catch (e) { console.error(e); toast('This browser is blocking storage. Open the app in Chrome, not in a private tab.'); }
})();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
}
