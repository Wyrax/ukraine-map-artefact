// Share-link codes: view settings ↔ "#ub-<base62>" (only letters, digits and hyphens pass through the Artifact host).
import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeSnapshot, decodeSnapshot, isSnapshotCode, textDiff, textApply, pack, unpack } from '../src/lib/core/snapshot.js';
import { encodeLink, decodeLink, LINK_MAX } from '../src/lib/core/linkcode.js';

const settings = { m: 'progress', p: '2025-11', s: ['UA-30', 'UA-46'], c: 'viridis', v: { 'progress/0/values': true, 'progress/*/glyphScale': 1.25 }, k: ['timeline-chart-1'], t: true, q: { 'timeline-chart-1': { view: 'all' } }, n: 'auto', l: 'uk' };

test('settings survive the round trip through a link-safe code', async () => {
  const code = await encodeSnapshot(settings);
  assert.match(code, /^ub-[0-9A-Za-z]+$/);
  assert.ok(isSnapshotCode('#' + code));
  assert.deepEqual(await decodeSnapshot(code), settings);
  assert.deepEqual(await decodeSnapshot('#' + code), settings);
});

test('texts with Cyrillic, apostrophes and other scripts round-trip; Ukrainian letters take one byte', async () => {
  const s = { x: { t: { uk: 'Розписки з заставою — Київська обл. «тест» м’ята', en: 'Pledged notes – Kyiv' }, r: { uk: 'Реєстр ★ 日本' } } };
  assert.deepEqual(await decodeSnapshot(await encodeSnapshot(s)), s);
  const word = 'Їжакові ґудзик';
  assert.equal(pack(word).length, word.length);
  assert.equal(unpack(pack(word)), word);
});

test('the new code is shorter than the first version for the same settings', async () => {
  const v1 = 'ua-' + (() => {
    let n = 1n;
    for (const b of new TextEncoder().encode(JSON.stringify(settings))) n = (n << 8n) | BigInt(b);
    let s = '';
    while (n > 0n) {
      s = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'[Number(n % 62n)] + s;
      n /= 62n;
    }
    return s;
  })();
  assert.deepEqual(await decodeSnapshot(v1), settings, 'old ua- links still open');
  assert.ok((await encodeSnapshot(settings)).length < v1.length);
});

test('text diffs: small edits travel as the changed part only, and only against the same original', () => {
  const base = 'Вигадані користувачі чотирьох середовищ за регіонами, щомісяця з січня 2025.';
  const edited = 'Вигадані користувачі трьох середовищ за регіонами, щомісяця з січня 2025.';
  const d = textDiff(base, edited);
  assert.ok(Array.isArray(d) && JSON.stringify(d).length < edited.length);
  assert.equal(textApply(base, d), edited);
  assert.equal(textApply(base + ' Ще.', d), null, 'the original changed: the diff no longer applies');
  assert.equal(textDiff('Мапа', 'Зовсім інша назва'), 'Зовсім інша назва');
  assert.equal(textApply('Мапа', 'Зовсім інша назва'), 'Зовсім інша назва');
});

// ---- compact link code (uc-), what the copy button produces ----
const schema = {
  modes: ['choropleth', 'bubbles', 'bars', 'stacked', 'pies', 'progress', 'radial', 'radar', 'flows', 'hex', 'hex-pies'],
  periods: Array.from({ length: 22 }, (_, i) => `202${5 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`),
  palettes: ['green', 'blue', 'teal', 'purple', 'orange', 'ylgnbu', 'ylorrd', 'viridis', 'magma', 'grey'],
  regions: ['UA-07', 'UA-56', 'UA-18', 'UA-32', 'UA-74', 'UA-59', 'UA-46', 'UA-61', 'UA-68', 'UA-30', 'UA-71', 'UA-53', 'UA-63', 'UA-21', 'UA-26', 'UA-77', 'UA-05', 'UA-35', 'UA-12', 'UA-14', 'UA-09', 'UA-51', 'UA-48', 'UA-23', 'UA-65', 'UA-40', 'UA-43'],
  panels: ['ranking-0', 'timeline-chart-1', 'sankey-2', 'radar-3', 'heatmap-4'],
};
const busy = {
  m: 'bubbles',
  p: '2025-03',
  l: 'en',
  s: ['UA-46', 'UA-12', 'UA-30'],
  n: false,
  o: ['2014', 'now'],
  c: 'magma',
  v: { 'bubbles/0/values': true, 'bubbles/*/glyphScale': 1.25, 'choropleth/0/classes': 7, 'choropleth/0/breaks': 'equal', 'bars/0/heightScale': 3, 'stacked/0/mode': 'pct', 'flows/0/curve': 0.22 },
  h: ['sankey-2'],
  k: ['ranking-0', 'heatmap-4'],
  g: true,
  t: true,
  f: 'flows',
  z: 3,
  q: { 'timeline-chart-1': { view: 'all' } },
  th: 'dark',
};

test('link code: every setting survives the round trip and a busy set stays well under 128 characters', () => {
  const code = encodeLink(busy, schema);
  assert.match(code, /^uc-[0-9A-Za-z]+$/);
  assert.ok(isSnapshotCode('#' + code));
  assert.deepEqual(decodeLink(code, schema), busy);
  assert.deepEqual(decodeLink('#' + code, schema), busy);
  assert.ok(code.length <= 60, `${code.length} characters`);
  assert.ok(LINK_MAX === 128);
});

test('link code: edited texts (diffs and whole texts, Ukrainian and English) and the "data as of" date', () => {
  const snap = { ...busy, x: { t: { uk: 'Мапа користувачів', en: [5, 3, 'users', 20] }, e: { uk: 'Демо' }, u: '2026-11-30' } };
  const code = encodeLink(snap, schema);
  assert.deepEqual(decodeLink(code, schema), snap);
  assert.ok(code.length <= LINK_MAX, `${code.length} characters`);
});

test('link code: selection order is kept (it sets the series colours); select-all is short', () => {
  const s = ['UA-12', 'UA-46', 'UA-07'];
  assert.deepEqual(decodeLink(encodeLink({ s }, schema), schema).s, s);
  const all = encodeLink({ s: schema.regions }, schema);
  assert.deepEqual(decodeLink(all, schema).s, schema.regions);
  assert.ok(all.length < 15, all);
});

test('link code: unknown values are left out, damaged codes give null', () => {
  assert.deepEqual(decodeLink(encodeLink({ m: 'nope', c: 'nope', p: '1999-01', s: ['UA-99'] }, schema), schema), { s: [] });
  for (const bad of ['', 'uc-', 'uc-***', 'ub-abc', null]) assert.equal(decodeLink(bad, schema), null, String(bad));
});

test('anything else decodes to null', async () => {
  for (const bad of ['', '#', '#settings', 'ua-', 'ub-', 'ua-***', '#ua-0', 'ua-zzzz', 'ub-zzzz', null, undefined]) assert.equal(await decodeSnapshot(bad), null, String(bad));
});
