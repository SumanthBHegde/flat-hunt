/* Pure logic: distances, GPS filtering, covered-street detection, share links.
   No DOM in here, so it can be tested on its own with Node. */
(function (root) {
  'use strict';
  const RAD = Math.PI / 180, M = 111195; // metres per degree of latitude

  // Points are [lat, lng, time].
  function dist(a, b) {
    const x = (b[1] - a[1]) * Math.cos((a[0] + b[0]) / 2 * RAD), y = b[0] - a[0];
    return Math.hypot(x, y) * M;
  }
  // Direction of travel in degrees, 0-180, because riding a street the other way is still the same street.
  function bearing(a, b) {
    const x = (b[1] - a[1]) * Math.cos(a[0] * RAD), y = b[0] - a[0];
    return (Math.atan2(x, y) / RAD + 360) % 180;
  }
  function angleGap(p, q) { const d = Math.abs(p - q) % 180; return Math.min(d, 180 - d); }

  function toEdge(p, a, b) {
    const k = Math.cos(p[0] * RAD);
    const ax = (a[1] - p[1]) * k * M, ay = (a[0] - p[0]) * M;
    const bx = (b[1] - p[1]) * k * M, by = (b[0] - p[0]) * M;
    const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
    return Math.hypot(ax + t * dx, ay + t * dy);
  }

  /* Decide what to do with a new GPS fix, given the last point we kept.
     'add' extends the line, 'new' starts a separate line, the rest are ignored. */
  function judge(last, fix, jumps) {
    if (fix.acc > 40) return 'weak';
    if (!last) return 'new';
    const d = dist(last, [fix.lat, fix.lng]), s = Math.max(1, (fix.t - last[2]) / 1000);
    if (d / s > 40) return jumps >= 3 ? 'new' : 'jump';
    if (d < Math.max(10, fix.acc * 0.5)) return 'still';
    if (d > 250 || (s > 60 && d > 80)) return 'new'; // we did not see this stretch, so do not draw it
    return 'add';
  }

  // Direction at point i, measured over 20 m or more so that GPS wobble matters less.
  function headingAt(pts, i) {
    let j = i;
    while (j > 0 && dist(pts[j], pts[i]) < 20) j--;
    if (j === i || dist(pts[j], pts[i]) < 8) return null;
    return bearing(pts[j], pts[i]);
  }

  /* A grid of every stretch already ridden, so a lookup stays fast after months of use. */
  const CELL = 0.0005;
  class Covered {
    constructor() { this.cells = new Map(); }
    add(a, b, brg, meta) {
      const e = { a, b, brg, meta }, n = Math.max(1, Math.ceil(dist(a, b) / 25)), seen = new Set();
      for (let i = 0; i <= n; i++) {
        const k = Math.floor((a[0] + (b[0] - a[0]) * i / n) / CELL) + ':' + Math.floor((a[1] + (b[1] - a[1]) * i / n) / CELL);
        if (seen.has(k)) continue;
        seen.add(k);
        if (!this.cells.has(k)) this.cells.set(k, []);
        this.cells.get(k).push(e);
      }
    }
    addLine(pts, meta) {
      for (let i = 1; i < pts.length; i++) {
        const h = headingAt(pts, i);
        this.add(pts[i - 1], pts[i], h === null ? bearing(pts[i - 1], pts[i]) : h, Object.assign({ t: pts[i][2] }, meta));
      }
    }
    // Newest matching stretch: close by, and running the same way (so crossing a street does not count).
    find(p, brg, ok) {
      const x = Math.floor(p[0] / CELL), y = Math.floor(p[1] / CELL);
      let best = null;
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
        for (const e of this.cells.get((x + i) + ':' + (y + j)) || []) {
          if (best && e.meta.t <= best.t) continue;
          if (!ok(e.meta) || angleGap(e.brg, brg) > 35) continue;
          if (toEdge(p, e.a, e.b) <= 16) best = e.meta;
        }
      }
      return best;
    }
  }

  /* Turns a stream of matches into one 'enter' and one 'leave', ignoring brief matches at junctions. */
  class Repeat {
    constructor() { this.on = false; this.run = 0; this.miss = 0; }
    feed(step, hit) {
      if (hit) { this.run += step; this.miss = 0; } else { this.miss += step; if (this.miss > 25) this.run = 0; }
      if (!this.on && hit && this.run >= 30) { this.on = true; return 'enter'; }
      if (this.on && this.miss >= 40) { this.on = false; this.run = 0; return 'leave'; }
      return null;
    }
  }

  function length(pts) { let d = 0; for (let i = 1; i < pts.length; i++) d += dist(pts[i - 1], pts[i]); return d; }

  function simplify(pts, tol) {
    if (pts.length < 3) return pts.slice();
    const keep = new Uint8Array(pts.length), stack = [[0, pts.length - 1]];
    keep[0] = keep[pts.length - 1] = 1;
    while (stack.length) {
      const [i, j] = stack.pop();
      let far = 0, at = -1;
      for (let k = i + 1; k < j; k++) { const d = toEdge(pts[k], pts[i], pts[j]); if (d > far) { far = d; at = k; } }
      if (far > tol) { keep[at] = 1; stack.push([i, at], [at, j]); }
    }
    return pts.filter((_, i) => keep[i]);
  }

  // Google's polyline format: compact text for a list of coordinates.
  function encodeLine(pts) {
    let out = '', la = 0, lo = 0;
    const put = v => { v = v < 0 ? ~(v << 1) : v << 1; while (v >= 32) { out += String.fromCharCode((32 | (v & 31)) + 63); v >>= 5; } out += String.fromCharCode(v + 63); };
    for (const p of pts) { const a = Math.round(p[0] * 1e5), b = Math.round(p[1] * 1e5); put(a - la); put(b - lo); la = a; lo = b; }
    return out;
  }
  function decodeLine(s) {
    const out = []; let i = 0, la = 0, lo = 0;
    const get = () => { let r = 0, sh = 0, c; do { c = s.charCodeAt(i++) - 63; if (!(c >= 0)) throw Error('bad line'); r |= (c & 31) << sh; sh += 5; } while (c >= 32); return r & 1 ? ~(r >> 1) : r >> 1; };
    while (i < s.length) { la += get(); lo += get(); out.push([la / 1e5, lo / 1e5]); }
    return out;
  }

  async function pipe(bytes, stream) { return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer()); }
  async function pack(obj) {
    const z = await pipe(new TextEncoder().encode(JSON.stringify(obj)), new CompressionStream('deflate-raw'));
    let s = ''; for (const b of z) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  async function unpack(text) {
    const s = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    return JSON.parse(new TextDecoder().decode(await pipe(Uint8Array.from(s, c => c.charCodeAt(0)), new DecompressionStream('deflate-raw'))));
  }

  const STATUS = ['To call', 'Called', 'Visited', 'Shortlisted', 'Rejected'];
  const SIZES = ['Room', '1 RK', '1 BHK', '2 BHK', '3 BHK', '4+ BHK'];

  function makeShare(me, day, segs, flats) {
    const s = segs.filter(g => g.p.length > 1).map(g => {
      const q = simplify(g.p, 5);
      return [g.id, Math.round(q[0][2] / 1000), Math.round(q[q.length - 1][2] / 1000), encodeLine(q)];
    });
    const f = flats.map(x => [x.id, +x.lat.toFixed(5), +x.lng.toFixed(5), Math.round(x.t / 1000), x.phone, x.rent, x.dep, x.size, x.note, STATUS.indexOf(x.status), Math.round(x.u / 1000), x.o, x.n]);
    return { v: 1, o: me.id, n: me.name, d: day, s, f };
  }

  const str = (v, n) => String(v == null ? '' : v).slice(0, n);
  const num = v => (v === '' || v == null || !isFinite(+v) || +v < 0 ? '' : Math.min(+v, 1e9));
  const ID = /^[\w-]{4,60}$/, DAY = /^\d{4}-\d\d-\d\d$/;
  const okAt = (a, b) => isFinite(a) && isFinite(b) && Math.abs(a) <= 85 && Math.abs(b) <= 180;

  // Links and backups come from outside, so nothing in them is trusted: every value is checked here.
  function cleanFlat(x) {
    if (!x || !ID.test(x.id) || !okAt(x.lat, x.lng) || !DAY.test(x.d) || !(x.t > 0)) return null;
    return { id: x.id, lat: +x.lat, lng: +x.lng, t: +x.t, d: x.d, phone: str(x.phone, 40), rent: num(x.rent), dep: num(x.dep), size: SIZES.includes(x.size) ? x.size : '', note: str(x.note, 1000), status: STATUS.includes(x.status) ? x.status : STATUS[0], u: +x.u || +x.t, o: ID.test(x.o) ? x.o : 'unknown', n: str(x.n, 30) };
  }
  function cleanSeg(g) {
    if (!g || !ID.test(g.id) || !ID.test(g.o) || !DAY.test(g.d) || !Array.isArray(g.p) || g.p.length > 20000) return null;
    const p = g.p.filter(q => Array.isArray(q) && okAt(q[0], q[1]) && q[2] > 0).map(q => [+q[0], +q[1], +q[2]]);
    return p.length ? { id: g.id, o: g.o, n: str(g.n, 30), d: g.d, p } : null;
  }
  function readShare(x) {
    if (!x || x.v !== 1 || !ID.test(x.o) || !DAY.test(x.d) || !Array.isArray(x.s) || !Array.isArray(x.f) || x.s.length > 2000 || x.f.length > 2000) throw Error('This link is not from this app.');
    const n = str(x.n, 30) || 'Someone';
    const segs = x.s.map(r => {
      const p = decodeLine(String(r[3])), total = length(p) || 1, t0 = r[1] * 1000, t1 = r[2] * 1000;
      let d = 0;
      return cleanSeg({ id: r[0], o: x.o, n, d: x.d, p: p.map((q, i) => { if (i) d += dist(p[i - 1], q); return [q[0], q[1], t0 + (t1 - t0) * d / total]; }) });
    }).filter(Boolean);
    const flats = x.f.map(r => cleanFlat({ id: r[0], lat: r[1], lng: r[2], t: r[3] * 1000, d: x.d, phone: r[4], rent: r[5], dep: r[6], size: r[7], note: r[8], status: STATUS[r[9]], u: r[10] * 1000, o: r[11], n: r[12] })).filter(Boolean);
    return { o: x.o, n, d: x.d, segs, flats };
  }

  function dayOf(t) { const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function money(n) {
    if (n === '' || n == null) return '';
    const f = (v, u) => '₹' + String(+v.toFixed(2)) + u;
    return n >= 1e7 ? f(n / 1e7, 'Cr') : n >= 1e5 ? f(n / 1e5, 'L') : n >= 1000 ? f(n / 1000, 'k') : '₹' + n;
  }

  root.Logic = { dist, bearing, angleGap, toEdge, judge, headingAt, Covered, Repeat, length, simplify, encodeLine, decodeLine, pack, unpack, makeShare, readShare, cleanFlat, cleanSeg, dayOf, money, STATUS, SIZES };
  if (typeof module !== 'undefined') module.exports = root.Logic;
})(typeof self !== 'undefined' ? self : globalThis);
