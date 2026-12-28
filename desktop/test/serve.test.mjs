import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { resolveFile, loadHeaders, respond, contentType } = require('../serve.cjs');

function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), 'atm-app-'));
  writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>x</title>');
  mkdirSync(path.join(dir, 'engine'));
  writeFileSync(path.join(dir, 'engine', 'sf.wasm'), Buffer.from([0, 97, 115, 109]));
  writeFileSync(path.join(dir, 'headers.json'), JSON.stringify({
    'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; upgrade-insecure-requests",
    'Strict-Transport-Security': 'max-age=1',
    'X-Robots-Tag': 'noindex',
    'Cross-Origin-Opener-Policy': 'same-origin',
  }));
  return dir;
}

test('serves files inside the app folder', () => {
  const dir = fixture();
  assert.equal(resolveFile(dir, 'app://askthemove/'), path.join(dir, 'index.html'));
  assert.equal(resolveFile(dir, 'app://askthemove/engine/sf.wasm'), path.join(dir, 'engine', 'sf.wasm'));
  assert.equal(contentType('x/sf.wasm'), 'application/wasm');
});

test('falls back to index.html for unknown pages but 404s unknown files', () => {
  const dir = fixture();
  assert.equal(resolveFile(dir, 'app://askthemove/play'), path.join(dir, 'index.html'));
  assert.equal(resolveFile(dir, 'app://askthemove/missing.js'), null);
});

test('never leaves the app folder', () => {
  const dir = fixture();
  for (const url of ['app://askthemove/../../etc/passwd', 'app://askthemove/%2e%2e/%2e%2e/etc/passwd', 'app://askthemove/..%2f..%2fetc%2fpasswd', 'app://askthemove/a%00b']) {
    const file = resolveFile(dir, url);
    assert.ok(file === null || file.startsWith(dir), `${url} -> ${file}`);
  }
});

test('keeps the hosted security headers, minus web-only ones', () => {
  const headers = loadHeaders(fixture());
  assert.equal(headers['Strict-Transport-Security'], undefined);
  assert.equal(headers['X-Robots-Tag'], undefined);
  assert.equal(headers['Cross-Origin-Opener-Policy'], 'same-origin');
  assert.doesNotMatch(headers['Content-Security-Policy'], /upgrade-insecure-requests/);
});

test('respond returns the file with its type', async () => {
  const dir = fixture();
  const res = respond(dir, loadHeaders(dir), new Request('app://askthemove/engine/sf.wasm'));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/wasm');
  assert.equal((await res.arrayBuffer()).byteLength, 4);
  assert.equal(respond(dir, {}, new Request('app://askthemove/nope.css')).status, 404);
});
