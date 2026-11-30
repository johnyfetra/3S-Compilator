'use strict';
// Version bureau hors ligne : les adresses CDN du site doivent correspondre aux moteurs embarqués
// (mêmes versions que les devDependencies, et fichiers bien copiés par electron-builder).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const pkg = JSON.parse(read('package.json'));
const main = read('electron/main.js');

test('chaque adresse CDN du site est redirigée vers un moteur embarqué de même version', () => {
  const used = {
    monaco: /MONACO_BASE = '([^']+)'/.exec(read('js/editor.js'))[1],
    pyodide: /PYODIDE_URL = '([^']+)'/.exec(read('js/workers/python.js'))[1],
    php: /PHP_URL = '([^']+)'/.exec(read('js/workers/php.js'))[1],
    pdfjs: /const PDFJS = '([^']+)'/.exec(read('js/admin.js'))[1],
  };
  const prefixes = [...main.matchAll(/\['([^']+)', '([^']+)'\]/g)].map((m) => 'https://cdn.jsdelivr.net/' + m[1]);
  // MONACO_BASE n'a pas de « / » final : les fichiers sont demandés sous `${MONACO_BASE}/vs/...`.
  for (const url of Object.values(used)) assert.ok(prefixes.some((p) => `${url.replace(/\/$/, '')}/`.startsWith(p)), url);

  const dev = pkg.devDependencies;
  assert.ok(used.monaco.includes(`monaco-editor@${dev['monaco-editor']}/`));
  assert.ok(used.pyodide.includes(`/v${dev.pyodide}/`));
  assert.ok(used.php.includes(`php-wasm@${dev['php-wasm']}/`));
  assert.ok(used.pdfjs.includes(`pdfjs-dist@${dev['pdfjs-dist']}/`));
});

test('le .wasm de PHP embarqué est celui de la version par défaut de php-wasm', () => {
  const dir = path.join(ROOT, 'node_modules', 'php-wasm');
  const version = /const defaultVersion = '([^']+)'/.exec(fs.readFileSync(path.join(dir, 'PhpWeb.mjs'), 'utf8'))[1];
  const wasm = /[0-9a-f]{40}\.wasm/.exec(fs.readFileSync(path.join(dir, `php${version}-web.mjs`), 'utf8'))[0];
  const php = pkg.build.extraResources.find((r) => r.from === 'node_modules/php-wasm');
  assert.ok(php.filter.includes(wasm), `ajouter ${wasm} au filtre php-wasm de package.json`);
});
