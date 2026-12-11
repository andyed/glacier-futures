// Readable text holds 8:1 or better on both backgrounds (web/viewer.css tokens).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const css = fs.readFileSync(new URL('../web/viewer.css', import.meta.url), 'utf8');
const token = (name) => css.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, 'i'))[1];
const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('the two-futures loop: text, muted, low and high hold 8:1 on its bg', () => {
  const loop = fs.readFileSync(new URL('../web/two-futures.css', import.meta.url), 'utf8');
  const tok = (name) => loop.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, 'i'))[1];
  for (const fg of ['text', 'muted', 'low', 'high']) {
    const r = ratio(tok(fg), tok('bg'));
    assert.ok(r >= 8, `${fg} on bg: ${r.toFixed(2)}:1`);
  }
});

test('text, muted, link and accent hold 8:1 on bg and panel', () => {
  for (const fg of ['text', 'muted', 'link', 'accent']) for (const bg of ['bg', 'panel']) {
    const r = ratio(token(fg), token(bg));
    assert.ok(r >= 8, `${fg} on ${bg}: ${r.toFixed(2)}:1`);
  }
});
