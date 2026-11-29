'use strict';
// Fichiers du site + API sur un même serveur HTTP. Utilisé par le serveur local (server/index.js)
// et par la version bureau (electron/main.js), qui y branchent chacune leur propre API.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

// Seuls ces fichiers et dossiers sont publics (jamais server/, data/, .env, node_modules/).
const PUBLIC = new Set(['index.html', 'admin.html', 'epreuve.html', 'sw.js', 'manifest.webmanifest']);
const PUBLIC_DIRS = new Set(['css', 'js', 'assets', 'vendor']);
// Page « isolée » : nécessaire à SharedArrayBuffer, utilisé pour la saisie dans la console.
const ISOLATION = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.wasm': 'application/wasm',
  '.zip': 'application/zip', '.ttf': 'font/ttf',
};

// Moteurs embarqués de la version bureau (Monaco, Pyodide, php-wasm), servis à la place du CDN.
// Fichiers lus en flux : le .wasm de PHP fait 12 Mo, inutile de le charger en mémoire.
const OFFLINE_PACKAGES = new Set(['monaco-editor', 'pyodide', 'php-wasm']);

function serveOffline(req, res, offlineDir) {
  const rel = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(/^\/offline\/+/, '');
  const file = path.normalize(path.join(offlineDir, rel));
  const notFound = () => {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Introuvable');
  };
  if (!file.startsWith(offlineDir + path.sep) || !OFFLINE_PACKAGES.has(rel.split('/')[0])) return notFound();
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) return notFound();
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'public, max-age=31536000, immutable', // versions figées
      'X-Content-Type-Options': 'nosniff',
      // Réponse à une requête du CDN redirigée : elle doit être lisible depuis la page isolée.
      'Access-Control-Allow-Origin': '*',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  });
}

function serveStatic(req, res) {
  let rel = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(/^\/+/, '');
  if (rel === '') rel = 'index.html';
  if (rel === 'admin' || rel === 'epreuve') rel = `${rel}.html`;
  const top = rel.split('/')[0];
  const file = path.normalize(path.join(ROOT, rel));
  if (!file.startsWith(ROOT + path.sep) || !(PUBLIC.has(rel) || PUBLIC_DIRS.has(top))) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Introuvable');
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Introuvable');
    }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      ...ISOLATION,
    });
    res.end(data);
  });
}

// Serveur complet : l'API (gestionnaire `api`) et les fichiers du site ;
// offlineDir : dossier des moteurs embarqués (version bureau), servis sous /offline/.
function createAppServer(api, { offlineDir } = {}) {
  return http.createServer((req, res) => {
    if (req.url.startsWith('/api/') || req.url === '/api') return api(req, res);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      return res.end();
    }
    if (offlineDir && req.url.startsWith('/offline/')) return serveOffline(req, res, offlineDir);
    return serveStatic(req, res);
  });
}

module.exports = { createAppServer };

