// Copies the built browser app (web/dist-app) into desktop/app for packaging.
// Run `npm run build:app` at the repo root first.
import { cpSync, existsSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const from = fileURLToPath(new URL('../../web/dist-app/', import.meta.url));
const to = fileURLToPath(new URL('../app/', import.meta.url));
if (!existsSync(new URL('index.html', `file://${from}`))) {
  console.error('web/dist-app is missing. Run `npm run build:app` at the repo root first.');
  process.exit(1);
}
rmSync(to, { recursive: true, force: true });
cpSync(from, to, { recursive: true, filter: (src) => !/[\\/]_headers$/.test(src) });
console.log('Copied web/dist-app into desktop/app');
