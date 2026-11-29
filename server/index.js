'use strict';
// Serveur local (développement ou serveur de l'école) : fichiers du site + API.
// Lancement : npm start  (port 8080 par défaut, variable PORT pour changer)

const fs = require('node:fs');
const path = require('node:path');
const { createAppServer } = require('./app');

const ROOT = path.join(__dirname, '..');

// Charge .env (format CLE=valeur) sans dépendance.
function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}
loadEnv(path.join(ROOT, '.env'));

const { createHandler } = require('../api/_lib/api');
const api = createHandler(process.env);

const server = createAppServer(api);

const port = Number(process.env.PORT) || 8080;
server.listen(port, () => {
  console.log(`3S Compilator : http://localhost:${port}`);
  console.log(`Espace admin   : http://localhost:${port}/admin`);
  if (!process.env.ADMIN_PASSWORD) console.log('Attention : ADMIN_PASSWORD non défini (voir .env.example), l\'espace admin est désactivé.');
});
