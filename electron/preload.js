// Version bureau : accès aux fichiers du PC pour la page, uniquement par les boîtes de dialogue
// du système (le processus principal ne lit ou n'écrit que des fichiers choisis par l'utilisateur),
// et brouillons des épreuves dans le dossier de l'application.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  // -> { path, name, content } ou null si annulé
  open: () => ipcRenderer.invoke('file:open'),
  // path : fichier déjà ouvert ou enregistré (sinon « Enregistrer sous ») -> { path, name } ou null
  save: (file) => ipcRenderer.invoke('file:save', file),
  // Brouillons d'épreuve écrits sur le disque (clé « 3s:exam:<épreuve>:<élève> »)
  saveDraft: (key, draft) => ipcRenderer.invoke('draft:save', key, draft),
  loadDraft: (key) => ipcRenderer.invoke('draft:load', key),
  clearDraft: (key) => ipcRenderer.invoke('draft:clear', key),
  // Commandes du menu Fichier : 'new' | 'open' | 'import' | 'save' | 'export'
  onMenu: (callback) => ipcRenderer.on('menu', (_event, action) => callback(action)),
});
