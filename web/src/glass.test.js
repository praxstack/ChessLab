import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// The glass layer restyles the default board. Coordinates must keep 4.5:1 on every square state
// (OA-003), in light and dark, using the tokens glass.css declares.
const css = readFileSync(new URL('./glass.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const block = selector => {
  const start = css.indexOf(selector + ' {');
  assert.ok(start >= 0, `${selector} block exists`);
  const body = css.slice(start, css.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, k, v]) => [k, v.trim()]));
};
const light = block('html:root');
const dark = {...light, ...block('html:root[data-theme="dark"]')};

const channels = hex => { let h = hex.slice(1); if (h.length < 6) h = [...h].map(c => c + c).join(''); return {rgb: [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)), a: h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1}; };
const over = (top, bottom) => { const t = channels(top), b = channels(bottom); return '#' + t.rgb.map((c, i) => Math.round(t.a * c + (1 - t.a) * b.rgb[i]).toString(16).padStart(2, '0')).join(''); };
const lum = hex => channels(hex).rgb.map(c => c / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i], 0);
const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

test('glass board coordinates keep 4.5:1 on plain, last-move and selected squares', () => {
  for (const [mode, t] of Object.entries({light, dark})) {
    const cases = [
      ['light plain', t['--sq-light'], t['--sq-ink']],
      ['light last move', over(t['--last-move'], t['--sq-light']), t['--sq-ink']],
      ['light selected', over(t['--select'], t['--sq-light']), t['--sq-ink']],
      ['dark plain', t['--sq-dark'], t['--sq-dark-ink']],
      ['dark last move', over(t['--last-move'], t['--sq-dark']), t['--sq-hi-ink']],
      ['dark selected', over(t['--select'], t['--sq-dark']), t['--sq-hi-ink']],
      ['dark last move and selected', over(t['--select'], over(t['--last-move'], t['--sq-dark'])), t['--sq-hi-ink']],
    ];
    for (const [name, bg, ink] of cases) {
      const r = ratio(ink, bg);
      assert.ok(r >= 4.5, `${mode} ${name}: ${ink} on ${bg} is ${r.toFixed(2)}:1`);
    }
  }
});
