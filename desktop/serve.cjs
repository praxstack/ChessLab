// Serves the built browser app (web/dist-app, copied to ./app) from the app:// scheme.
// Kept free of Electron imports so the tests can run it under plain Node.
'use strict';
const path = require('node:path');
const fs = require('node:fs');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.txt': 'text/plain; charset=utf-8',
  '.nnue': 'application/octet-stream',
  '.bin': 'application/octet-stream',
};

/** The security headers the hosted app sends, read from the headers.json the app build writes. */
function loadHeaders(appDir) {
  try {
    const map = JSON.parse(fs.readFileSync(path.join(appDir, 'headers.json'), 'utf8'));
    const out = {};
    for (const [name, value] of Object.entries(map)) {
      // These only make sense on the open web, and HSTS / frame rules do nothing on app://.
      if (/^(strict-transport-security|x-robots-tag)$/i.test(name)) continue;
      out[name] = String(value).replace(/;\s*upgrade-insecure-requests/, '');
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Maps an app:// URL to a file in appDir. Returns null for anything outside appDir.
 * An unknown path without an extension falls back to index.html, like the hosted app.
 */
function resolveFile(appDir, rawUrl) {
  let pathname;
  try { pathname = decodeURIComponent(new URL(rawUrl).pathname); } catch { return null; }
  if (pathname.includes('\0')) return null;
  const root = path.resolve(appDir);
  let file = path.resolve(root, '.' + path.posix.normalize('/' + pathname));
  if (file !== root && !file.startsWith(root + path.sep)) return null;
  let stat = null;
  try { stat = fs.statSync(file); } catch { stat = null; }
  if (stat && stat.isDirectory()) { file = path.join(file, 'index.html'); stat = fs.existsSync(file) ? fs.statSync(file) : null; }
  if (!stat && !path.extname(file)) { file = path.join(root, 'index.html'); stat = fs.statSync(file); }
  return stat ? file : null;
}

function contentType(file) {
  return TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

/** Builds a fetch Response for one app:// request. */
function respond(appDir, headers, request) {
  const file = resolveFile(appDir, request.url);
  if (!file) return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain' } });
  const body = fs.readFileSync(file);
  return new Response(body, { status: 200, headers: { ...headers, 'Content-Type': contentType(file), 'Cache-Control': 'no-cache' } });
}

module.exports = { loadHeaders, resolveFile, contentType, respond };
