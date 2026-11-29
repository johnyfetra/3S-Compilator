// 3S Compilator : version bureau (Electron 22, dernière version compatible Windows 7/8 et 32 bits).
// Éditeur autonome : pas de compte ni d'espace enseignant, les programmes sont des fichiers du PC
// (Ouvrir, Importer, Enregistrer, Exporter). Le site est servi par un petit serveur sur 127.0.0.1
// et les moteurs (Monaco, Pyodide, php-wasm) sont embarqués : aucune connexion, même au premier lancement.
const { app, BrowserWindow, Menu, dialog, ipcMain, session, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { createAppServer } = require('../server/app');

// Port fixe : les brouillons (localStorage) et le cache du navigateur sont liés à l'adresse.
const PORT = 47800;
const ORIGIN = `http://127.0.0.1:${PORT}`;

// Adresses CDN utilisées par le site (js/editor.js, js/workers/*.js) -> dossier embarqué.
// Mêmes versions que les devDependencies (vérifié par tests/offline.test.js).
const CDN = 'https://cdn.jsdelivr.net/';
const OFFLINE = [
  ['npm/monaco-editor@0.52.2/min/', 'monaco-editor/min/'],
  ['pyodide/v0.29.5/full/', 'pyodide/'],
  ['npm/php-wasm@0.2.0/', 'php-wasm/'],
];
// Installé : copiés par electron-builder (extraResources) ; en développement : node_modules.
const OFFLINE_DIR = app.isPackaged ? path.join(process.resourcesPath, 'offline') : path.join(__dirname, '..', 'node_modules');

// Vieux PC Windows : pas d'accélération graphique (pilotes anciens, moins de mémoire). Une seule instance.
if (process.platform === 'win32') app.disableHardwareAcceleration();
if (!app.requestSingleInstanceLock()) app.quit();

let mainWindow = null;

// Pas d'API en version bureau : aucune donnée n'est envoyée ni gardée côté serveur.
const noApi = (req, res) => {
  res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ error: 'Non disponible dans la version bureau.' }));
};

function startServer() {
  return new Promise((resolve, reject) => {
    const server = createAppServer(noApi, { offlineDir: OFFLINE_DIR });
    server.once('error', reject);
    server.listen(PORT, '127.0.0.1', resolve);
  });
}

// ---------------------------------------------------------------- Fichiers du PC
const MAX_FILE = 1024 * 1024;
const FILTERS = [
  { name: 'Programmes', extensions: ['js', 'py', 'php', 'c', 'cpp', 'algo', 'txt'] },
  { name: 'Tous les fichiers', extensions: ['*'] },
];
// Seuls les fichiers choisis dans une boîte de dialogue peuvent être réécrits sans redemander.
const chosen = new Set();
let lastDir = null;

const fromApp = (event) => event.senderFrame && event.senderFrame.url.startsWith(ORIGIN + '/');

ipcMain.handle('file:open', async (event) => {
  if (!fromApp(event)) return null;
  const r = await dialog.showOpenDialog(mainWindow, { properties: ['openFile'], filters: FILTERS, defaultPath: lastDir || app.getPath('documents') });
  if (r.canceled || !r.filePaths.length) return null;
  const file = r.filePaths[0];
  const { size } = await fs.stat(file);
  if (size > MAX_FILE) throw new Error('Fichier trop volumineux (1 Mo au maximum).');
  chosen.add(file);
  lastDir = path.dirname(file);
  return { path: file, name: path.basename(file), content: await fs.readFile(file, 'utf8') };
});

ipcMain.handle('file:save', async (event, file) => {
  if (!fromApp(event) || !file || typeof file.content !== 'string') return null;
  let target = typeof file.path === 'string' && chosen.has(file.path) ? file.path : null;
  if (!target) {
    const name = path.basename(String(file.name || 'programme.txt'));
    const r = await dialog.showSaveDialog(mainWindow, { defaultPath: path.join(lastDir || app.getPath('documents'), name), filters: FILTERS });
    if (r.canceled || !r.filePath) return null;
    target = r.filePath;
    chosen.add(target);
    lastDir = path.dirname(target);
  }
  await fs.writeFile(target, file.content, 'utf8');
  return { path: target, name: path.basename(target) };
});

// Écran de chargement : affiché tout de suite, fermé quand l'application est prête.
function createSplash() {
  const splash = new BrowserWindow({
    width: 420,
    height: 300,
    frame: false,
    resizable: false,
    center: true,
    backgroundColor: '#ffffff',
    webPreferences: { contextIsolation: true, sandbox: true, spellcheck: false },
  });
  splash.loadFile(path.join(__dirname, 'splash.html'));
  return splash;
}

function createWindow(splash) {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: '3S Compilator',
    icon: path.join(__dirname, '..', 'assets', 'logo-512.png'),
    backgroundColor: '#f2f3f8',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  let shown = false;
  const show = () => {
    if (shown || win.isDestroyed()) return;
    shown = true;
    win.show();
    if (!splash.isDestroyed()) splash.destroy();
  };
  win.once('ready-to-show', show);
  setTimeout(show, 20000); // PC très lent : on n'attend pas indéfiniment

  // Pages de l'application dans l'application ; tout autre lien dans le navigateur.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(ORIGIN + '/')) return { action: 'allow' };
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(ORIGIN + '/')) {
      e.preventDefault();
      if (/^https?:\/\//.test(url)) shell.openExternal(url);
    }
  });

  win.loadURL(`${ORIGIN}/`);
  return win;
}

function buildMenu() {
  const send = (action) => () => mainWindow?.webContents.send('menu', action);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'Fichier',
      submenu: [
        { label: 'Nouveau', accelerator: 'CmdOrCtrl+N', click: send('new') },
        { label: 'Ouvrir…', accelerator: 'CmdOrCtrl+O', click: send('open') },
        { label: 'Importer…', click: send('import') },
        { type: 'separator' },
        { label: 'Enregistrer', accelerator: 'CmdOrCtrl+S', click: send('save') },
        { label: 'Exporter (enregistrer sous)…', accelerator: 'CmdOrCtrl+Shift+S', click: send('export') },
        { type: 'separator' },
        { role: 'quit', label: 'Quitter' },
      ],
    },
    {
      label: 'Édition',
      submenu: [
        { role: 'undo', label: 'Annuler' },
        { role: 'redo', label: 'Rétablir' },
        { type: 'separator' },
        { role: 'cut', label: 'Couper' },
        { role: 'copy', label: 'Copier' },
        { role: 'paste', label: 'Coller' },
        { role: 'selectAll', label: 'Tout sélectionner' },
      ],
    },
    {
      label: 'Affichage',
      submenu: [
        { role: 'reload', label: 'Recharger' },
        { role: 'toggleDevTools', label: 'Outils de développement' },
        { type: 'separator' },
        { role: 'resetZoom', label: 'Zoom normal' },
        { role: 'zoomIn', label: 'Zoom avant' },
        { role: 'zoomOut', label: 'Zoom arrière' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Plein écran' },
      ],
    },
  ]));
}

app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

// Requêtes vers le CDN redirigées vers les moteurs embarqués (le reste passe normalement).
function useOfflineEngines() {
  session.defaultSession.webRequest.onBeforeRequest({ urls: [`${CDN}*`] }, (details, callback) => {
    const rel = details.url.slice(CDN.length);
    const hit = OFFLINE.find(([prefix]) => rel.startsWith(prefix));
    callback(hit ? { redirectURL: `${ORIGIN}/offline/${hit[1]}${rel.slice(hit[0].length)}` } : {});
  });
}

app.whenReady().then(async () => {
  const splash = createSplash();
  useOfflineEngines();
  try {
    await startServer();
  } catch (e) {
    splash.destroy();
    dialog.showErrorBox('3S Compilator', e.code === 'EADDRINUSE'
      ? `Le port ${PORT} est déjà utilisé par un autre programme. Fermez-le puis relancez 3S Compilator.`
      : `Démarrage impossible : ${e.message}`);
    app.quit();
    return;
  }
  buildMenu();
  mainWindow = createWindow(splash);
  mainWindow.on('closed', () => { mainWindow = null; });
});

app.on('window-all-closed', () => app.quit());
