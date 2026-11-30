// Share-link code, version 3: `#uc-<base62>`.
//
// The Artifact host passes a "#name" from the artifact's link into the page only when it is at most 128 characters
// of letters, digits and hyphens (measured on claude.ai: 128 arrives, 130 is dropped). Compressed JSON (`ub-`) ran
// past that with a handful of settings, so the snapshot now travels as a bit stream: every setting is an index into
// the page's own lists (views, months, palettes, regions, panels), a few bits each, base62-encoded. A typical rich
// set of settings takes 20–40 characters, leaving the rest for edited texts.
//
// The snapshot object is the same one the page keeps in localStorage (`toSnap` in app.js): only values that differ
// from the defaults. `schema` gives the lists: { modes, periods, palettes, regions, panels } (arrays of ids).
import { pack, unpack, toBase62, fromBase62 } from './snapshot.js';

export const LINK_MAX = 128; // longest "#name" the Artifact host passes into the page
export const LINK_PREFIX = 'uc-';

// fields in their fixed order; a presence bit each, then the values of the present ones
const FIELDS = ['m', 'p', 'l', 's', 'n', 'o', 'c', 'v', 'h', 'k', 'g', 't', 'f', 'z', 'q', 'x', 'th'];
// view-option keys and string values (layers' options()); anything else travels spelled out
const OPT_KEYS = ['values', 'classes', 'breaks', 'heightScale', 'mode', 'donut', 'size', 'normalize', 'curve', 'maxWidth', 'glyphScale'];
const OPT_STRINGS = ['quantile', 'equal', 'abs', 'pct', 'fixed', 'value', 'max', 'share'];
const TEXT_KEYS = ['e', 't', 's', 'r'];
const LANGS = ['uk', 'en'];
const DAY0 = Date.UTC(2000, 0, 1);

const bitsFor = (n) => (n <= 1 ? 0 : Math.ceil(Math.log2(n)));

class Writer {
  constructor() {
    this.bits = [];
  }
  u(v, n) {
    for (let i = n - 1; i >= 0; i--) this.bits.push(Math.floor(v / 2 ** i) % 2);
  }
  b(v) {
    this.bits.push(v ? 1 : 0);
  }
  /** unsigned integer of any size: 4-bit groups, each after a "more follows" bit */
  vu(v) {
    v = Math.max(0, Math.floor(v));
    do {
      const g = v % 16;
      v = Math.floor(v / 16);
      this.b(v > 0);
      this.u(g, 4);
    } while (v > 0);
  }
  str(s) {
    const bytes = pack(String(s));
    this.vu(bytes.length);
    for (const x of bytes) this.u(x, 8);
  }
  bytes() {
    const out = new Uint8Array(Math.ceil(this.bits.length / 8));
    this.bits.forEach((bit, i) => {
      if (bit) out[i >> 3] |= 128 >> (i & 7);
    });
    return out;
  }
}

class Reader {
  constructor(bytes) {
    this.by = bytes;
    this.i = 0;
  }
  bit() {
    const i = this.i++;
    if (i >> 3 >= this.by.length) throw new Error('end of code');
    return (this.by[i >> 3] >> (7 - (i & 7))) & 1;
  }
  u(n) {
    let v = 0;
    for (let k = 0; k < n; k++) v = v * 2 + this.bit();
    return v;
  }
  b() {
    return this.bit() === 1;
  }
  vu() {
    let v = 0;
    let m = 1;
    let more;
    do {
      more = this.b();
      v += this.u(4) * m;
      m *= 16;
      if (m > 2 ** 44) throw new Error('number too long');
    } while (more);
    return v;
  }
  str() {
    const n = this.vu();
    if (n > 4000) throw new Error('string too long');
    const a = new Uint8Array(n);
    for (let k = 0; k < n; k++) a[k] = this.u(8);
    return unpack(a);
  }
}

// ---- view-option values: [tag 2 bits] 0 boolean · 1 number ×100 · 2 known string · 3 anything else as JSON ----
function writeOptValue(w, v) {
  if (typeof v === 'boolean') {
    w.u(0, 2);
    w.b(v);
  } else if (typeof v === 'number' && v >= 0 && Number.isInteger(Math.round(v * 100)) && Math.abs(v * 100 - Math.round(v * 100)) < 1e-9) {
    w.u(1, 2);
    w.vu(Math.round(v * 100));
  } else if (typeof v === 'string' && OPT_STRINGS.includes(v)) {
    w.u(2, 2);
    w.u(OPT_STRINGS.indexOf(v), 4);
  } else {
    w.u(3, 2);
    w.str(JSON.stringify(v));
  }
}
function readOptValue(r) {
  const tag = r.u(2);
  if (tag === 0) return r.b();
  if (tag === 1) return r.vu() / 100;
  if (tag === 2) return OPT_STRINGS[r.u(4)];
  return JSON.parse(r.str());
}

/** Snapshot → `uc-…` (no leading #). Values the lists do not know are left out. */
export function encodeLink(snap, schema) {
  const { modes = [], periods = [], palettes = [], regions = [], panels = [] } = schema;
  const w = new Writer();
  const parts = {};
  const mi = (id) => modes.indexOf(id);
  // each field writes into its own writer, so absent / unknown values cost one bit
  const field = (k, fn) => {
    const fw = new Writer();
    if (fn(fw) !== false) parts[k] = fw;
  };
  if (snap.m != null) field('m', (f) => (mi(snap.m) < 0 ? false : f.u(mi(snap.m), bitsFor(modes.length))));
  if (snap.p != null) field('p', (f) => (periods.indexOf(String(snap.p)) < 0 ? false : f.u(periods.indexOf(String(snap.p)), bitsFor(periods.length))));
  if (snap.l === 'uk' || snap.l === 'en') field('l', (f) => f.b(snap.l === 'en'));
  if (Array.isArray(snap.s)) {
    field('s', (f) => {
      const idx = snap.s.map((id) => regions.indexOf(id)).filter((i) => i >= 0);
      const sorted = idx.every((v, i) => !i || v > idx[i - 1]);
      const rb = bitsFor(regions.length);
      // a mask when the order is the catalog's and that is shorter, else the list in selection order (series colours)
      if (sorted && idx.length * rb + 5 > regions.length) {
        f.b(true);
        for (let i = 0; i < regions.length; i++) f.b(idx.includes(i));
      } else {
        f.b(false);
        f.vu(idx.length);
        for (const i of idx) f.u(i, rb);
      }
    });
  }
  if (snap.n != null) field('n', (f) => f.u(snap.n === true ? 1 : snap.n === false ? 2 : 0, 2));
  if (Array.isArray(snap.o)) field('o', (f) => (f.b(snap.o.includes('2014')), f.b(snap.o.includes('now'))));
  if (snap.c != null) field('c', (f) => (palettes.indexOf(snap.c) < 0 ? false : f.u(palettes.indexOf(snap.c), bitsFor(palettes.length))));
  if (snap.v && typeof snap.v === 'object') {
    field('v', (f) => {
      const entries = Object.entries(snap.v)
        .map(([key, val]) => [key.split('/'), val])
        .filter(([[m, li, k]]) => mi(m) >= 0 && li != null && k);
      f.vu(entries.length);
      for (const [[m, li, k], val] of entries) {
        f.u(mi(m), bitsFor(modes.length));
        f.vu(li === '*' ? 0 : +li + 1);
        const ki = OPT_KEYS.indexOf(k);
        f.u(ki < 0 ? 15 : ki, 4);
        if (ki < 0) f.str(k);
        writeOptValue(f, val);
      }
    });
  }
  const panelMask = (f, keys) => {
    for (const p of panels) f.b(keys.includes(p));
  };
  if (Array.isArray(snap.h)) field('h', (f) => panelMask(f, snap.h));
  if (Array.isArray(snap.k)) field('k', (f) => panelMask(f, snap.k));
  if (typeof snap.g === 'boolean') field('g', (f) => f.b(snap.g));
  if (typeof snap.t === 'boolean') field('t', (f) => f.b(snap.t));
  if (snap.f === 'flows' || snap.f === 'regions') field('f', (f) => f.b(snap.f === 'flows'));
  if (snap.z >= 1 && snap.z <= 4) field('z', (f) => f.u(snap.z - 1, 2));
  if (snap.q && typeof snap.q === 'object') {
    field('q', (f) => {
      const entries = Object.entries(snap.q).filter(([k]) => panels.includes(k));
      f.vu(entries.length);
      for (const [k, o] of entries) {
        f.u(panels.indexOf(k), bitsFor(panels.length));
        const json = JSON.stringify(o);
        const tag = json === '{"view":"all"}' ? 1 : json === '{"view":"selected"}' ? 2 : 0;
        f.u(tag, 2);
        if (!tag) f.str(json);
      }
    });
  }
  if (snap.x && typeof snap.x === 'object') {
    field('x', (f) => {
      for (const k of TEXT_KEYS) {
        for (const l of LANGS) {
          const d = snap.x[k]?.[l];
          f.b(d != null);
          if (d == null) continue;
          if (Array.isArray(d)) {
            f.b(true);
            f.vu(d[0]);
            f.vu(d[1]);
            f.vu(d[3]);
            f.str(d[2]);
          } else {
            f.b(false);
            f.str(d);
          }
        }
      }
      const day = /^\d{4}-\d{2}-\d{2}$/.test(snap.x.u || '') ? Math.round((Date.parse(snap.x.u + 'T00:00:00Z') - DAY0) / 864e5) : -1;
      f.b(day >= 0);
      if (day >= 0) f.vu(day);
    });
  }
  if (snap.th === 'light' || snap.th === 'dark') field('th', (f) => f.b(snap.th === 'dark'));

  for (const k of FIELDS) w.b(!!parts[k]);
  for (const k of FIELDS) if (parts[k]) w.bits.push(...parts[k].bits);
  return LINK_PREFIX + toBase62(w.bytes());
}

/** `uc-…` (with or without #) → snapshot, or null when it is not one or is damaged. */
export function decodeLink(code, schema) {
  const m = /^#?uc-([0-9A-Za-z]+)$/.exec(String(code || '').trim());
  if (!m) return null;
  const { modes = [], periods = [], palettes = [], regions = [], panels = [] } = schema;
  try {
    const bytes = fromBase62(m[1]);
    if (!bytes) return null;
    const r = new Reader(bytes);
    const has = {};
    for (const k of FIELDS) has[k] = r.b();
    const snap = {};
    const at = (list, i) => (i < list.length ? list[i] : undefined);
    if (has.m) snap.m = at(modes, r.u(bitsFor(modes.length)));
    if (has.p) snap.p = at(periods, r.u(bitsFor(periods.length)));
    if (has.l) snap.l = r.b() ? 'en' : 'uk';
    if (has.s) {
      if (r.b()) {
        snap.s = [];
        for (let i = 0; i < regions.length; i++) if (r.b()) snap.s.push(regions[i]);
      } else {
        const n = r.vu();
        if (n > regions.length) throw new Error('bad selection');
        snap.s = Array.from({ length: n }, () => at(regions, r.u(bitsFor(regions.length)))).filter(Boolean);
      }
    }
    if (has.n) snap.n = [ 'auto', true, false ][r.u(2)] ?? 'auto';
    if (has.o) {
      const o = [];
      if (r.b()) o.push('2014');
      if (r.b()) o.push('now');
      snap.o = o;
    }
    if (has.c) snap.c = at(palettes, r.u(bitsFor(palettes.length)));
    if (has.v) {
      const n = r.vu();
      if (n > 500) throw new Error('too many options');
      snap.v = {};
      for (let i = 0; i < n; i++) {
        const mode = at(modes, r.u(bitsFor(modes.length)));
        const li = r.vu();
        const ki = r.u(4);
        const key = ki === 15 ? r.str() : OPT_KEYS[ki];
        const val = readOptValue(r);
        if (mode && key) snap.v[`${mode}/${li === 0 ? '*' : li - 1}/${key}`] = val;
      }
    }
    const readMask = () => panels.filter(() => r.b());
    if (has.h) snap.h = readMask();
    if (has.k) snap.k = readMask();
    if (has.g) snap.g = r.b();
    if (has.t) snap.t = r.b();
    if (has.f) snap.f = r.b() ? 'flows' : 'regions';
    if (has.z) snap.z = r.u(2) + 1;
    if (has.q) {
      const n = r.vu();
      if (n > panels.length) throw new Error('bad panel options');
      snap.q = {};
      for (let i = 0; i < n; i++) {
        const key = at(panels, r.u(bitsFor(panels.length)));
        const tag = r.u(2);
        const val = tag === 1 ? { view: 'all' } : tag === 2 ? { view: 'selected' } : JSON.parse(r.str());
        if (key) snap.q[key] = val;
      }
    }
    if (has.x) {
      const x = {};
      for (const k of TEXT_KEYS) {
        for (const l of LANGS) {
          if (!r.b()) continue;
          let d;
          if (r.b()) {
            const p = r.vu();
            const q = r.vu();
            const len = r.vu();
            d = [p, q, r.str(), len];
          } else d = r.str();
          (x[k] ||= {})[l] = d;
        }
      }
      if (r.b()) x.u = new Date(DAY0 + r.vu() * 864e5).toISOString().slice(0, 10);
      snap.x = x;
    }
    if (has.th) snap.th = r.b() ? 'dark' : 'light';
    return snap;
  } catch {
    return null;
  }
}
