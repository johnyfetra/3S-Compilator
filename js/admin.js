// Espace enseignant : connexion, liste des exercices filtrée, lecture du code, élèves, réglages,
// épreuves (sujet PDF découpé en exercices) et copies corrigées automatiquement.
import { byId, LANGUAGES } from './languages.js';
import { createEditor } from './editor.js';
import { api } from './store.js';
import { initTheme, editorTheme } from './theme.js';

const $ = (id) => document.getElementById(id);
let editor = null;
let current = null; // devoir affiché
let settings = { classes: [], bimestres: [] };
let roster = []; // élèves des classes visibles : [{ id, name, className }]
let me = null; // { role, username, name, classes }
let searchTimer = null;

let toastTimer = null;
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 2500);
}

const fmtDate = (iso) => new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });

let tab = 'subs'; // 'subs' : exercices rendus ; 'exams' : épreuves

function show(view) {
  const isSuper = view === 'dash' && me && me.role === 'superadmin';
  $('loginView').hidden = view !== 'login';
  $('dashView').hidden = view !== 'dash' || tab !== 'subs';
  $('examsView').hidden = view !== 'dash' || tab !== 'exams';
  const desktop = Boolean(me && me.desktop); // version bureau : pas de compte ni d'exercices rendus
  $('examsBtn').hidden = view !== 'dash' || desktop;
  $('examsBtn').querySelector('.label').textContent = tab === 'exams' ? 'Exercices rendus' : 'Épreuves';
  $('logoutBtn').hidden = view !== 'dash' || desktop;
  $('userBadge').hidden = view !== 'dash';
  $('studentsBtn').hidden = view !== 'dash';
  $('statsBtn').hidden = view !== 'dash';
  $('settingsBtn').hidden = !isSuper;
  $('teachersBtn').hidden = !isSuper || desktop;
}

function fillOptions(select, items, label) {
  const value = select.value;
  select.textContent = '';
  select.add(new Option(label, ''));
  for (const i of items) select.add(new Option(i, i));
  select.value = items.includes(value) ? value : '';
}

// ---------------------------------------------------------------- Connexion
// Bouton œil : afficher ou masquer le mot de passe tapé.
function showPassword(b, show) {
  const label = show ? 'Masquer le mot de passe' : 'Afficher le mot de passe';
  b.parentElement.querySelector('input').type = show ? 'text' : 'password';
  b.title = label;
  b.setAttribute('aria-label', label);
  b.querySelector('use').setAttribute('href', show ? '#i-eye-off' : '#i-eye');
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-toggle-password]');
  if (!b) return;
  const input = b.parentElement.querySelector('input');
  showPassword(b, input.type === 'password');
  input.focus();
});

async function start() {
  initTheme($('themeBtn'), () => editor && editor.setTheme(editorTheme()));
  try {
    await openDashboard();
  } catch (e) {
    show('login');
    if (e.status === 503) showLoginError(e.message);
    $('loginUser').focus();
  }
}

function showLoginError(message) {
  $('loginError').textContent = message;
  $('loginError').hidden = false;
}

$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('loginError').hidden = true;
  try {
    await api.login($('loginUser').value.trim(), $('loginPass').value);
    $('loginPass').value = '';
    resetPasswordToggles();
    await openDashboard();
  } catch (err) {
    showLoginError(err.message);
  }
});

$('logoutBtn').addEventListener('click', async () => {
  await api.logout().catch(() => {});
  current = null;
  me = null;
  $('detailBody').hidden = true;
  $('detailEmpty').hidden = false;
  currentExam = null;
  teachers = null;
  $('examBody').hidden = true;
  $('examEmpty').hidden = false;
  show('login');
});

// ---------------------------------------------------------------- Tableau de bord
// Classes visibles : toutes pour le super admin, seulement les siennes pour un professeur.
const myClasses = () => (me.role === 'superadmin' ? settings.classes : settings.classes.filter((c) => me.classes.includes(c)));

async function openDashboard() {
  me = await api.me();
  settings = await api.settings();
  if (me.desktop) tab = 'exams';
  show('dash');
  if (me.desktop) refreshExams();
  $('userBadge').textContent = me.desktop ? 'Version bureau' : me.role === 'superadmin' ? 'Super admin' : `${me.name} · ${me.classes.length} classe${me.classes.length > 1 ? 's' : ''}`;
  $('userBadge').title = me.role === 'superadmin' ? '' : me.classes.join(', ');
  fillOptions($('fClass'), myClasses(), me.role === 'superadmin' ? 'Toutes les classes' : 'Toutes mes classes');
  fillOptions($('fBimestre'), settings.bimestres, 'Tous les bimestres');
  await loadRoster();
  const langSelect = $('fLang');
  if (langSelect.options.length === 1) for (const l of LANGUAGES) langSelect.add(new Option(l.name, l.id));
  await refresh();
}

// Liste des élèves du filtre : ceux de la classe choisie, sinon de toutes les classes visibles.
async function loadRoster() {
  try {
    roster = await api.roster('');
  } catch (e) {
    toast(e.message);
  }
  fillStudentFilter();
}

function fillStudentFilter() {
  const select = $('fStudent');
  const value = select.value;
  const className = $('fClass').value;
  select.textContent = '';
  select.add(new Option('Tous les élèves', ''));
  for (const st of roster) {
    if (!className || st.className === className) select.add(new Option(className ? st.name : `${st.name} · ${st.className}`, st.id));
  }
  select.value = [...select.options].some((o) => o.value === value) ? value : '';
}

function filters() {
  return { className: $('fClass').value, studentId: $('fStudent').value, bimestre: $('fBimestre').value, lang: $('fLang').value, q: $('fSearch').value.trim() };
}

async function refresh() {
  let subs;
  try {
    subs = await api.list(filters());
  } catch (e) {
    if (e.status === 401) { show('login'); return; }
    toast(e.message);
    return;
  }

  const students = new Map(); // élève -> { count, studentId }
  for (const s of subs) {
    const key = `${s.student} · ${s.className}`;
    const entry = students.get(key) || { count: 0, studentId: s.studentId };
    entry.count += 1;
    students.set(key, entry);
  }
  $('statDevoirs').textContent = subs.length;
  $('statEleves').textContent = new Set(subs.map((s) => s.student.toLowerCase())).size;
  $('statClasses').textContent = new Set(subs.map((s) => s.className)).size;

  const chips = $('studentChips');
  chips.textContent = '';
  for (const [name, { count, studentId }] of [...students].sort((a, b) => a[0].localeCompare(b[0], 'fr'))) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.textContent = `${name} (${count})`;
    // Tous les exercices de l'élève ; recherche par nom pour les anciens envois hors liste.
    chip.addEventListener('click', () => {
      if (studentId && roster.some((st) => st.id === studentId)) showStudent(studentId);
      else { $('fSearch').value = name.split(' · ')[0]; refresh(); }
    });
    chips.appendChild(chip);
  }

  // Devoirs rangés automatiquement : classe (ordre des réglages), puis bimestre, puis élève.
  const rank = (list, v) => { const i = list.indexOf(v); return i === -1 ? list.length : i; };
  subs.sort((a, b) => rank(settings.classes, a.className) - rank(settings.classes, b.className)
    || a.className.localeCompare(b.className, 'fr')
    || rank(settings.bimestres, a.bimestre) - rank(settings.bimestres, b.bimestre)
    || a.student.localeCompare(b.student, 'fr')
    || b.updatedAt.localeCompare(a.updatedAt));

  const body = $('subsBody');
  body.textContent = '';
  $('emptyMsg').hidden = subs.length > 0;
  const counts = new Map();
  for (const s of subs) counts.set(`${s.className} · ${s.bimestre}`, (counts.get(`${s.className} · ${s.bimestre}`) || 0) + 1);
  let group = null;
  for (const s of subs) {
    const key = `${s.className} · ${s.bimestre}`;
    if (key !== group) {
      group = key;
      const count = counts.get(key);
      const head = document.createElement('tr');
      head.className = 'group';
      const th = document.createElement('th');
      th.colSpan = 3;
      th.textContent = `${key}  (${count} devoir${count > 1 ? 's' : ''})`;
      head.appendChild(th);
      body.appendChild(head);
    }

    const tr = document.createElement('tr');
    tr.tabIndex = 0;
    tr.dataset.id = s.id;
    if (current && current.id === s.id) tr.classList.add('selected');
    const student = document.createElement('td');
    student.textContent = s.student;
    const prog = document.createElement('td');
    prog.className = 'prog';
    const img = document.createElement('img');
    img.src = `assets/icons/${s.lang}.svg`;
    img.alt = byId[s.lang] ? byId[s.lang].name : s.lang;
    img.width = 16;
    img.height = 16;
    const title = document.createElement('span');
    title.textContent = s.title;
    prog.append(img, title);
    const date = document.createElement('td');
    date.textContent = fmtDate(s.updatedAt);
    tr.append(student, prog, date);
    tr.addEventListener('click', () => select(s.id));
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') select(s.id); });
    body.appendChild(tr);
  }
}

async function select(id) {
  let s;
  try {
    s = await api.get(id);
  } catch (e) {
    toast(e.message);
    return;
  }
  current = s;
  for (const tr of $('subsBody').children) tr.classList.toggle('selected', tr.dataset.id === id);
  $('detailEmpty').hidden = true;
  $('detailBody').hidden = false;
  $('dLangIcon').src = `assets/icons/${s.lang}.svg`;
  $('dStudent').textContent = `${s.student} · ${s.title}`;
  $('dMeta').textContent = `${s.className} · ${s.bimestre} · ${byId[s.lang] ? byId[s.lang].name : s.lang} · rendu le ${fmtDate(s.updatedAt)}`;
  $('dOpen').href = `./?devoir=${encodeURIComponent(s.id)}`;
  delete $('dDelete').dataset.confirm;
  $('dDelete').classList.remove('btn-danger');

  const monacoLang = byId[s.lang] ? byId[s.lang].monaco : 'plaintext';
  if (!editor) {
    editor = await createEditor($('dEditor'), {
      value: s.code, language: monacoLang, theme: editorTheme(),
      onChange() {}, onRun() {}, onSave() {},
    });
    editor.setReadOnly(true);
  } else {
    editor.setValue(s.code, monacoLang);
  }
}

$('dDownload').addEventListener('click', () => {
  if (!current) return;
  const url = URL.createObjectURL(new Blob([current.code], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${current.student} - ${current.title}`.replace(/[\\/:*?"<>|]/g, '-');
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

$('dDelete').addEventListener('click', async () => {
  const btn = $('dDelete');
  if (!current) return;
  // Deux clics pour supprimer : évite les suppressions accidentelles.
  if (!btn.dataset.confirm) {
    btn.dataset.confirm = '1';
    btn.classList.add('btn-danger');
    btn.title = 'Cliquer encore pour supprimer définitivement';
    return;
  }
  try {
    await api.remove(current.id);
    toast('Devoir supprimé');
    current = null;
    $('detailBody').hidden = true;
    $('detailEmpty').hidden = false;
    refresh();
  } catch (e) {
    toast(e.message);
  }
});

// Tous les exercices d'un élève, quel que soit le bimestre ou le langage.
function showStudent(id) {
  const st = roster.find((x) => x.id === id);
  $('fClass').value = st.className;
  fillStudentFilter();
  $('fStudent').value = id;
  $('fBimestre').value = '';
  $('fLang').value = '';
  $('fSearch').value = '';
  refresh();
}

$('fClass').addEventListener('change', () => { fillStudentFilter(); refresh(); });
for (const id of ['fStudent', 'fBimestre', 'fLang']) $(id).addEventListener('change', refresh);
$('fSearch').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(refresh, 250);
});

// ---------------------------------------------------------------- Réglages
$('settingsBtn').addEventListener('click', () => {
  $('sClasses').value = settings.classes.join('\n');
  $('sBimestres').value = settings.bimestres.join('\n');
  const current = $('sCurrent');
  current.textContent = '';
  current.add(new Option(`Automatique${settings.manual ? '' : ` (${settings.currentBimestre})`}`, ''));
  for (const b of settings.bimestres) current.add(new Option(b, b));
  current.value = settings.manual ? settings.currentBimestre : '';
  $('settingsError').hidden = true;
  $('settingsDialog').showModal();
});

$('settingsForm').addEventListener('submit', async (e) => {
  if (!e.submitter || e.submitter.value !== 'ok') return;
  e.preventDefault();
  const lines = (id) => $(id).value.split('\n').map((l) => l.trim()).filter(Boolean);
  try {
    settings = await api.saveSettings({ classes: lines('sClasses'), bimestres: lines('sBimestres'), currentBimestre: $('sCurrent').value });
    $('settingsDialog').close();
    fillOptions($('fClass'), myClasses(), 'Toutes les classes');
    fillOptions($('fBimestre'), settings.bimestres, 'Tous les bimestres');
    toast(`Listes enregistrées · ${settings.currentBimestre} en cours`);
  } catch (err) {
    $('settingsError').textContent = err.message;
    $('settingsError').hidden = false;
  }
});

// ---------------------------------------------------------------- Statistiques
function el(tag, text, className) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (className) e.className = className;
  return e;
}

function section(title, ...children) {
  const s = el('section');
  s.append(el('h3', title), ...children);
  return s;
}

function table(headers, rows, onRow) {
  const t = el('table', undefined, 'subs');
  const head = el('tr');
  for (const h of headers) head.appendChild(el('th', h));
  t.appendChild(el('thead')).appendChild(head);
  const body = t.appendChild(el('tbody'));
  rows.forEach((cells, i) => {
    const tr = el('tr');
    for (const c of cells) tr.appendChild(el('td', String(c)));
    if (onRow) {
      tr.tabIndex = 0;
      tr.addEventListener('click', () => onRow(i));
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') onRow(i); });
    }
    body.appendChild(tr);
  });
  return t;
}

function bars(items) {
  const max = Math.max(1, ...items.map((x) => x.n));
  const box = el('div');
  for (const { label, n } of items) {
    const row = el('div', undefined, 'bar-row');
    const track = el('div');
    track.appendChild(el('div', undefined, 'bar')).style.width = `${(n / max) * 100}%`;
    row.append(el('span', label), track, el('span', String(n), 'n'));
    box.appendChild(row);
  }
  return box;
}

const pct = (a, b) => (b ? `${Math.round((a / b) * 100)} %` : '-');

function renderStats(st) {
  const body = $('statsBody');
  body.textContent = '';
  const t = st.totals;
  const tiles = el('div', undefined, 'stats');
  for (const [n, label] of [
    [t.students, 'élèves inscrits'],
    [`${t.activeStudents} (${pct(t.activeStudents, t.students)})`, 'élèves ayant rendu'],
    [t.submissions, 'exercices rendus'],
    [t.currentBimestre, `exercices · ${st.currentBimestre}`],
    [t.lastWeek, 'exercices ces 7 jours'],
    [t.classes, me.role === 'superadmin' ? 'classes' : 'mes classes'],
  ]) {
    const tile = el('div', undefined, 'stat');
    tile.append(el('strong', String(n)), el('span', label));
    tiles.appendChild(tile);
  }
  body.appendChild(tiles);

  const isSuper = me.role === 'superadmin';
  const classHeaders = ['Classe', 'Élèves', 'Ont rendu', 'Exercices', 'Dernier envoi', ...(isSuper ? ['Professeurs'] : [])];
  const classRows = st.byClass.map((c) => [
    c.className, c.students, `${c.active} (${pct(c.active, c.students)})`, c.submissions,
    c.lastAt ? fmtDate(c.lastAt) : '-', ...(isSuper ? [c.teachers.join(', ') || 'Aucun'] : []),
  ]);
  // Clic sur une classe : la liste des exercices est filtrée sur cette classe.
  body.appendChild(section('Par classe', table(classHeaders, classRows, (i) => {
    $('statsDialog').close();
    $('fClass').value = st.byClass[i].className;
    fillStudentFilter();
    refresh();
  })));

  body.appendChild(section('Par bimestre', bars(st.byBimestre.map((b) => ({ label: b.bimestre, n: b.submissions })))));
  if (st.byLang.length) {
    body.appendChild(section('Par langage', bars(st.byLang.map((l) => ({ label: byId[l.lang] ? byId[l.lang].name : l.lang, n: l.submissions })))));
  }
  if (isSuper) {
    body.appendChild(section('Professeurs', st.teachers.length
      ? table(['Professeur', 'Classes', 'Exercices'], st.teachers.map((p) => [`${p.name} (${p.username})`, p.classes.join(', ') || 'Aucune', p.submissions]))
      : el('p', 'Aucun professeur : ajoutez-en avec le bouton « Professeurs ».', 'muted')));
  }
  const inactive = el('ul', undefined, 'files-list');
  for (const x of st.inactive) {
    const li = el('li');
    li.append(el('span', x.name, 'name'), el('span', x.className, 'date'));
    inactive.appendChild(li);
  }
  if (!st.inactive.length) inactive.appendChild(el('li', 'Tous les élèves inscrits ont rendu au moins un exercice.', 'files-empty'));
  body.appendChild(section(`Élèves sans exercice rendu (${st.inactive.length})`, inactive));
}

$('statsBtn').addEventListener('click', async () => {
  try {
    renderStats(await api.stats());
    $('statsDialog').showModal();
  } catch (e) {
    toast(e.message);
  }
});

// ---------------------------------------------------------------- Élèves (liste par classe)
function rosterButton(icon, label, onClick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn btn-icon';
  b.title = label;
  b.setAttribute('aria-label', label);
  b.innerHTML = `<svg class="icon"><use href="#i-${icon}"/></svg>`;
  b.addEventListener('click', onClick);
  return b;
}

function renderRoster() {
  const list = $('rosterList');
  list.textContent = '';
  const students = roster.filter((st) => st.className === $('rClass').value);
  if (!students.length) {
    const li = document.createElement('li');
    li.className = 'files-empty';
    li.textContent = 'Aucun élève dans cette classe pour le moment.';
    list.appendChild(li);
  }
  for (const st of students) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'name';
    name.style.flex = '1';
    name.textContent = st.name;

    const actions = document.createElement('span');
    actions.className = 'actions';
    const view = rosterButton('code', `Voir les exercices de ${st.name}`, () => {
      $('studentsDialog').close();
      showStudent(st.id);
    });
    const edit = rosterButton('edit', `Renommer ${st.name}`, () => {
      const input = document.createElement('input');
      input.value = st.name;
      input.maxLength = 80;
      input.className = 'rename-input';
      input.setAttribute('aria-label', 'Nouveau nom');
      name.replaceWith(input);
      input.focus();
      input.select();
      input.addEventListener('keydown', async (e) => {
        if (e.key === 'Escape') { e.preventDefault(); renderRoster(); }
        if (e.key !== 'Enter') return;
        e.preventDefault();
        try {
          await api.renameStudent(st.id, input.value);
          await loadRoster();
          renderRoster();
          refresh();
        } catch (err) {
          toast(err.message);
        }
      });
    });
    const del = rosterButton('trash', `Retirer ${st.name}`, async () => {
      // Deux clics pour retirer : évite les suppressions accidentelles. Les exercices rendus restent.
      if (!del.dataset.confirm) {
        del.dataset.confirm = '1';
        del.classList.add('btn-danger');
        del.title = 'Cliquer encore pour retirer cet élève (ses exercices sont gardés)';
        return;
      }
      try {
        await api.deleteStudent(st.id);
        await loadRoster();
        renderRoster();
      } catch (e) {
        toast(e.message);
      }
    });
    actions.append(view, edit, del);
    li.append(name, actions);
    list.appendChild(li);
  }
}

$('studentsBtn').addEventListener('click', () => {
  const classes = myClasses();
  fillOptions($('rClass'), classes, 'Choisir une classe');
  $('rClass').value = $('fClass').value || classes[0] || '';
  $('rosterError').hidden = true;
  renderRoster();
  $('studentsDialog').showModal();
});
$('rClass').addEventListener('change', renderRoster);

$('rosterForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('rosterError').hidden = true;
  const names = $('rNames').value.split('\n').map((l) => l.trim()).filter(Boolean);
  try {
    if (!$('rClass').value) throw new Error('Choisissez d\'abord une classe.');
    const added = await api.addStudents($('rClass').value, names);
    $('rNames').value = '';
    await loadRoster();
    renderRoster();
    const skipped = names.length - added.length;
    toast(`${added.length} élève${added.length > 1 ? 's' : ''} ajouté${added.length > 1 ? 's' : ''}${skipped ? ` (${skipped} déjà dans la liste)` : ''}`);
  } catch (err) {
    $('rosterError').textContent = err.message;
    $('rosterError').hidden = false;
  }
});

// ---------------------------------------------------------------- Professeurs (super admin)
let editing = null; // professeur en cours de modification

function resetPasswordToggles() {
  for (const b of document.querySelectorAll('[data-toggle-password]')) showPassword(b, false);
}

function resetTeacherForm() {
  editing = null;
  resetPasswordToggles();
  $('teacherForm').reset();
  $('teacherFormTitle').textContent = 'Ajouter un professeur';
  $('teacherSubmit').textContent = 'Ajouter';
  $('teacherCancel').hidden = true;
  $('tUser').disabled = false;
  $('tPass').required = true;
  $('tPassLabel').textContent = 'Mot de passe (8 caractères minimum)';
  $('teacherError').hidden = true;
  renderClassPicks([]);
}

function renderClassPicks(selected) {
  const box = $('tClasses');
  box.textContent = '';
  for (const c of settings.classes) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = c;
    input.checked = selected.includes(c);
    label.append(input, c);
    box.appendChild(label);
  }
}

async function renderTeachers() {
  const list = $('teachersList');
  list.textContent = '';
  let teachers;
  try {
    teachers = await api.teachers();
  } catch (e) {
    toast(e.message);
    return;
  }
  if (!teachers.length) {
    const li = document.createElement('li');
    li.className = 'files-empty';
    li.textContent = 'Aucun professeur pour le moment.';
    list.appendChild(li);
  }
  for (const t of teachers) {
    const li = document.createElement('li');
    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.style.flex = '1';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = `${t.name} (${t.username})`;
    const classes = document.createElement('span');
    classes.className = 'date';
    classes.textContent = t.classes.length ? t.classes.join(', ') : 'Aucune classe';
    meta.append(name, classes);

    const actions = document.createElement('span');
    actions.className = 'actions';
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'btn btn-icon';
    edit.title = 'Modifier';
    edit.setAttribute('aria-label', `Modifier ${t.name}`);
    edit.innerHTML = '<svg class="icon"><use href="#i-edit"/></svg>';
    edit.addEventListener('click', () => {
      editing = t;
      $('teacherFormTitle').textContent = `Modifier ${t.name}`;
      $('teacherSubmit').textContent = 'Enregistrer';
      $('teacherCancel').hidden = false;
      $('tName').value = t.name;
      $('tUser').value = t.username;
      $('tUser').disabled = true;
      $('tPass').value = '';
      $('tPass').required = false;
      $('tPassLabel').textContent = 'Nouveau mot de passe (laisser vide pour le garder)';
      renderClassPicks(t.classes);
      $('tName').focus();
    });
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn btn-icon';
    del.title = 'Supprimer';
    del.setAttribute('aria-label', `Supprimer ${t.name}`);
    del.innerHTML = '<svg class="icon"><use href="#i-trash"/></svg>';
    del.addEventListener('click', async () => {
      // Deux clics pour supprimer : évite les suppressions accidentelles.
      if (!del.dataset.confirm) {
        del.dataset.confirm = '1';
        del.classList.add('btn-danger');
        del.title = 'Cliquer encore pour supprimer ce professeur';
        return;
      }
      try {
        await api.deleteTeacher(t.id);
        if (editing && editing.id === t.id) resetTeacherForm();
        renderTeachers();
      } catch (e) {
        toast(e.message);
      }
    });
    actions.append(edit, del);
    li.append(meta, actions);
    list.appendChild(li);
  }
}

$('teachersBtn').addEventListener('click', () => {
  resetTeacherForm();
  renderTeachers();
  $('teachersDialog').showModal();
});
$('teacherCancel').addEventListener('click', resetTeacherForm);

$('teacherForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = {
    name: $('tName').value.trim(),
    classes: [...$('tClasses').querySelectorAll('input:checked')].map((i) => i.value),
    password: $('tPass').value,
  };
  try {
    if (editing) await api.updateTeacher(editing.id, body);
    else await api.createTeacher({ ...body, username: $('tUser').value.trim() });
    toast(editing ? 'Professeur modifié' : 'Professeur ajouté');
    resetTeacherForm();
    renderTeachers();
  } catch (err) {
    $('teacherError').textContent = err.message;
    $('teacherError').hidden = false;
  }
});

// ---------------------------------------------------------------- Épreuves
const SCALES = [10, 15, 20, 30, 40, 100];
// Une consigne par ligne (affichées en liste numérotée). La remise définitive et la correction
// automatique sont rappelées d'office à l'élève sur la page des consignes.
const DEFAULT_INSTRUCTIONS = `Lisez attentivement chaque exercice avant de commencer.
Écrivez votre programme dans la zone de code, puis cliquez sur « Exécuter » pour vérifier le résultat.
Passez d'un exercice à l'autre avec « Précédent » et « Suivant », ou avec les numéros en haut : votre travail est gardé.
Quand tout est terminé, cliquez sur « Remettre ma copie ».`;
const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/';

let exams = [];
let currentExam = null; // épreuve affichée, avec ses copies
let currentAttempt = null;
let editingExam = null; // épreuve en cours de modification (null : création)
let teachers = null; // super admin : liste des professeurs, pour l'attribution

const fmtScore = (x, scale) => (x === null || x === undefined ? '-' : `${String(x).replace('.', ',')} / ${scale}`);
const STATUS = { done: 'Corrigée', pending: 'À corriger', error: 'Erreur' };

$('examsBtn').addEventListener('click', () => {
  tab = tab === 'exams' ? 'subs' : 'exams';
  show('dash');
  if (tab === 'exams') refreshExams();
});

async function refreshExams() {
  try {
    if (me.role === 'superadmin' && !teachers) teachers = await api.teachers();
    exams = await api.adminAssessments();
  } catch (e) {
    if (e.status === 401) { show('login'); return; }
    toast(e.message);
    return;
  }
  const body = $('examsBody');
  body.textContent = '';
  $('examsEmpty').hidden = exams.length > 0;
  for (const a of exams) {
    const tr = document.createElement('tr');
    tr.tabIndex = 0;
    tr.dataset.id = a.id;
    if (currentExam && currentExam.id === a.id) tr.classList.add('selected');
    const title = document.createElement('td');
    title.className = 'prog';
    const img = document.createElement('img');
    img.src = `assets/icons/${a.lang}.svg`;
    img.alt = '';
    img.width = 16;
    img.height = 16;
    const span = document.createElement('span');
    span.textContent = `${a.kind} · ${a.title}`;
    title.append(img, span);
    if (!a.open) title.appendChild(el('span', 'Fermée', 'status-pill')).dataset.kind = 'closed';
    tr.append(title, el('td', a.className), el('td', String(a.attempts)), el('td', fmtScore(a.average, a.scale)));
    tr.addEventListener('click', () => selectExam(a.id));
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') selectExam(a.id); });
    body.appendChild(tr);
  }
}

async function selectExam(id) {
  try {
    currentExam = await api.getAssessment(id);
  } catch (e) {
    toast(e.message);
    return;
  }
  const a = currentExam;
  for (const tr of $('examsBody').children) tr.classList.toggle('selected', tr.dataset.id === id);
  $('examEmpty').hidden = true;
  $('examBody').hidden = false;
  $('eLangIcon').src = `assets/icons/${a.lang}.svg`;
  $('eTitle').textContent = `${a.kind} · ${a.title}`;
  const teacher = teachers && a.teacherId ? teachers.find((t) => t.id === a.teacherId) : null;
  $('eMeta').textContent = [a.className, `${a.exercises.length} exercice${a.exercises.length > 1 ? 's' : ''}`, byId[a.lang] ? byId[a.lang].name : a.lang,
    teacher ? teacher.name : (a.teacherId && me.role !== 'superadmin' ? me.name : ''), `créée le ${fmtDate(a.createdAt)}`].filter(Boolean).join(' · ');
  const scale = $('eScale');
  scale.textContent = '';
  for (const n of SCALES) scale.add(new Option(`Note sur ${n}`, n, false, n === a.scale));
  $('eToggle').textContent = a.open ? 'Fermer aux élèves' : 'Ouvrir aux élèves';
  $('ePublish').textContent = a.published ? 'Masquer les corrections' : 'Publier les corrections';
  $('ePublish').classList.toggle('btn-secondary', !a.published);
  delete $('eDelete').dataset.confirm;
  $('eDelete').classList.remove('btn-danger');

  const graded = a.attempts.filter((t) => t.score !== null);
  $('eCount').textContent = a.attempts.length;
  $('eAverage').textContent = graded.length ? fmtScore(Math.round((graded.reduce((x, t) => x + t.score, 0) / graded.length) * 100) / 100, a.scale) : '-';
  const done = new Set(a.attempts.map((t) => t.studentId));
  const missing = roster.filter((st) => st.className === a.className && !done.has(st.id));
  $('eMissing').textContent = missing.length;
  $('eMissingNames').textContent = missing.length ? `Pas encore remis : ${missing.map((st) => st.name).join(', ')}.` : '';

  const body = $('attemptsBody');
  body.textContent = '';
  $('attemptsEmpty').hidden = a.attempts.length > 0;
  for (const t of a.attempts) {
    const tr = document.createElement('tr');
    tr.tabIndex = 0;
    const status = el('td');
    // Copie notée entièrement à la main (correction automatique absente ou en échec) : c'est corrigé.
    const kind = t.status !== 'done' && t.score !== null ? 'done' : t.status;
    status.appendChild(el('span', kind === t.status ? STATUS[t.status] || t.status : 'Notée par l\'enseignant', 'status-pill')).dataset.kind = kind;
    const score = el('td', fmtScore(t.score, a.scale) + (t.overridden ? ' ✎' : ''), 'score');
    tr.append(el('td', t.student), el('td', fmtDate(t.submittedAt)), status, score);
    tr.addEventListener('click', () => openAttempt(t.id));
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') openAttempt(t.id); });
    body.appendChild(tr);
  }
}

// Mise à jour rapide (barème, ouverture) : on renvoie l'épreuve complète avec le champ changé.
async function patchExam(change) {
  const a = currentExam;
  try {
    await api.updateAssessment(a.id, { ...a, ...change });
    await selectExam(a.id);
    refreshExams();
  } catch (e) {
    toast(e.message);
  }
}

$('eScale').addEventListener('change', () => patchExam({ scale: Number($('eScale').value) }));
$('eToggle').addEventListener('click', () => patchExam({ open: !currentExam.open }));
$('ePublish').addEventListener('click', () => patchExam({ published: !currentExam.published }));
$('eEdit').addEventListener('click', () => openExamForm(currentExam));
$('eDelete').addEventListener('click', async () => {
  const btn = $('eDelete');
  // Deux clics : l'épreuve et toutes ses copies sont supprimées.
  if (!btn.dataset.confirm) {
    btn.dataset.confirm = '1';
    btn.classList.add('btn-danger');
    btn.title = 'Cliquer encore pour supprimer l\'épreuve et toutes ses copies';
    return;
  }
  try {
    await api.deleteAssessment(currentExam.id);
    currentExam = null;
    $('examBody').hidden = true;
    $('examEmpty').hidden = false;
    toast('Épreuve supprimée');
    refreshExams();
  } catch (e) {
    toast(e.message);
  }
});

// ---- Lecture du PDF dans le navigateur (pdf.js) : lignes de texte par page.
async function pdfPages(file) {
  const pdfjs = await import(`${PDFJS}pdf.min.mjs`);
  // Worker venu du CDN : démarré via un petit module blob (même principe que Monaco).
  if (!pdfjs.GlobalWorkerOptions.workerPort) {
    const src = URL.createObjectURL(new Blob([`import '${PDFJS}pdf.worker.min.mjs';`], { type: 'text/javascript' }));
    pdfjs.GlobalWorkerOptions.workerPort = new Worker(src, { type: 'module' });
  }
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const { items } = await (await doc.getPage(p)).getTextContent();
    // Morceaux de texte regroupés par ligne (même hauteur), puis lus de gauche à droite.
    // Les PDF exportés par Chrome découpent souvent le texte lettre par lettre : on recolle les
    // morceaux et on n'ajoute une espace que s'il y a un vrai blanc entre eux.
    const lines = [];
    for (const it of items) {
      const size = Math.abs(it.transform[3]) || 10;
      // Glyphe sans correspondance Unicode : texte vide ou caractère privé (U+E000…U+F8FF).
      // shortcut: un tel glyphe seul et étroit est lu comme un trait d'union (cas des PDF de Chrome) ; à revoir si d'autres PDF perdent des signes.
      const known = it.str.replace(/[\uE000-\uF8FF]/g, '');
      const str = known || (it.width > 0 && it.width < size * 0.6 ? '-' : '');
      if (!str) continue;
      const y = it.transform[5];
      const x = it.transform[4];
      let line = lines.find((l) => Math.abs(l.y - y) <= Math.max(2, size * 0.5));
      if (!line) lines.push(line = { y, parts: [] });
      line.parts.push({ x, end: x + it.width, size, str });
    }
    lines.sort((a, b) => b.y - a.y);
    pages.push(lines.map((l) => {
      let text = '';
      let end = null;
      for (const q of l.parts.sort((a, b) => a.x - b.x)) {
        if (end !== null && q.x - end > q.size * 0.25 && !/\s$/.test(text) && !/^\s/.test(q.str)) text += ' ';
        text += q.str;
        end = q.end;
      }
      return text;
    }));
  }
  const meta = await doc.getMetadata().catch(() => null);
  return { pages, title: meta && meta.info && meta.info.Title ? String(meta.info.Title).trim() : '' };
}

$('pdfInput').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  toast('Lecture du PDF…');
  let pdf;
  try {
    pdf = await pdfPages(file);
  } catch (err) {
    toast(`PDF illisible : ${err.message}`);
    return;
  }
  const text = pdf.pages.flat().join('\n');
  if (!text.trim()) { toast('Ce PDF ne contient pas de texte (document scanné ?) : saisissez les exercices à la main.'); }
  const { exercises, preamble } = window.ExamParse.splitExercises(pdf.pages);
  const classes = myClasses();
  const className = window.ExamParse.guessClass(text, classes) || ($('fClass').value || classes[0] || '');
  openExamForm(null, {
    title: pdf.title || preamble.find((l) => l.length > 8) || file.name.replace(/\.pdf$/i, ''),
    className,
    lang: window.ExamParse.guessLang(text),
    exercises: text.trim() ? exercises : [{ title: 'Exercice 1', statement: '' }],
  }, `${exercises.length} exercice${exercises.length > 1 ? 's' : ''} trouvé${exercises.length > 1 ? 's' : ''} dans « ${file.name} ». Vérifiez le découpage, la classe et le professeur, puis enregistrez.`);
});
$('newExamBtn').addEventListener('click', () => openExamForm(null, { exercises: [{ title: 'Exercice 1', statement: '' }] }, ''));

function exerciseRow(ex, i) {
  const box = el('div', undefined, 'exercise-edit');
  const head = el('div', undefined, 'exercise-edit-head');
  const title = document.createElement('input');
  title.value = ex.title || `Exercice ${i + 1}`;
  title.maxLength = 120;
  title.required = true;
  title.setAttribute('aria-label', 'Titre de l\'exercice');
  title.className = 'x-title';
  const del = rosterButton('trash', 'Retirer cet exercice', () => {
    if ($('xExercises').children.length > 1) box.remove();
  });
  head.append(title, del);
  const statement = document.createElement('textarea');
  statement.rows = 3;
  statement.maxLength = 8000;
  statement.required = true;
  statement.value = ex.statement || '';
  statement.className = 'x-statement';
  statement.setAttribute('aria-label', 'Énoncé');
  box.append(head, statement);
  return box;
}

// Professeurs proposés : ceux de la classe choisie (le seul est choisi d'office).
function fillTeachers(selected) {
  const select = $('xTeacher');
  select.textContent = '';
  if (me.role !== 'superadmin') return;
  const cls = $('xClass').value;
  const list = teachers.filter((t) => t.classes.includes(cls));
  select.add(new Option(list.length ? 'Aucun (super admin)' : 'Aucun professeur pour cette classe', ''));
  for (const t of list) select.add(new Option(t.name, t.id, false, t.id === selected));
  if (!selected && list.length === 1) select.value = list[0].id;
}

async function openExamForm(existing, draft = {}, note = '') {
  if (me.role === 'superadmin' && !teachers) {
    try { teachers = await api.teachers(); } catch (e) { teachers = []; }
  }
  editingExam = existing;
  const a = existing || { kind: 'Devoir', scale: 20, open: true, instructions: DEFAULT_INSTRUCTIONS, lang: 'javascript', ...draft };
  $('examFormTitle').textContent = existing ? 'Modifier l\'épreuve' : 'Nouvelle épreuve';
  $('examFormNote').textContent = note || (existing && existing.attempts.length ? 'Des copies ont déjà été remises : changer les exercices ne modifie pas les réponses déjà reçues.' : '');
  $('xTitle').value = a.title || '';
  $('xKind').value = a.kind;
  fillOptions($('xClass'), myClasses(), 'Choisir une classe');
  $('xClass').value = a.className || '';
  const langs = $('xLang');
  langs.textContent = '';
  for (const l of LANGUAGES) langs.add(new Option(l.name, l.id, false, l.id === a.lang));
  const scale = $('xScale');
  scale.textContent = '';
  for (const n of SCALES) scale.add(new Option(String(n), n, false, n === a.scale));
  $('xTeacherField').hidden = me.role !== 'superadmin' || me.desktop;
  if (me.role === 'superadmin') fillTeachers(a.teacherId);
  $('xOpen').checked = a.open !== false;
  $('xPublished').checked = a.published === true;
  $('xInstructions').value = a.instructions || '';
  const box = $('xExercises');
  box.textContent = '';
  a.exercises.forEach((ex, i) => box.appendChild(exerciseRow(ex, i)));
  $('examError').hidden = true;
  $('examDialog').showModal();
  $('xTitle').focus();
}

$('xClass').addEventListener('change', () => fillTeachers(''));
$('xAddExercise').addEventListener('click', () => {
  const box = $('xExercises');
  const row = exerciseRow({}, box.children.length);
  box.appendChild(row);
  row.querySelector('textarea').focus();
});
$('examCancel').addEventListener('click', () => $('examDialog').close());

$('examForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = {
    title: $('xTitle').value.trim(),
    kind: $('xKind').value,
    className: $('xClass').value,
    teacherId: $('xTeacher').value || null,
    lang: $('xLang').value,
    scale: Number($('xScale').value),
    open: $('xOpen').checked,
    published: $('xPublished').checked,
    instructions: $('xInstructions').value.trim(),
    exercises: [...$('xExercises').children].map((row) => ({
      title: row.querySelector('.x-title').value.trim(),
      statement: row.querySelector('.x-statement').value.trim(),
    })),
  };
  try {
    const saved = editingExam ? await api.updateAssessment(editingExam.id, body) : await api.createAssessment(body);
    $('examDialog').close();
    toast(editingExam ? 'Épreuve modifiée' : `Épreuve créée pour la classe ${saved.className}`);
    await refreshExams();
    selectExam(saved.id);
  } catch (err) {
    $('examError').textContent = err.message;
    $('examError').hidden = false;
  }
});

// ---- Copie d'un élève : code ligne par ligne avec l'avis de la correction, notes modifiables.
const VERDICT = { correct: 'Correct', acceptable: 'Acceptable', incorrect: 'Incorrect' };
const WORKS = { oui: 'Fonctionne', partiellement: 'Fonctionne en partie', non: 'Ne fonctionne pas' };

let lineNotes = []; // remarques de l'enseignant, par exercice : [[{ line, text }]]

// Code de l'élève ligne par ligne : avis de la correction automatique et remarques de l'enseignant.
// Un clic sur une ligne ouvre (ou modifie) la remarque de cette ligne.
function codeTable(i, code, r) {
  const verdicts = new Map((r ? r.lines : []).map((l) => [l.line, l]));
  const table = el('table', undefined, 'code-review');
  const tbody = table.appendChild(el('tbody'));
  const rerender = () => table.replaceWith(codeTable(i, code, r));
  code.split('\n').forEach((src, k) => {
    const line = k + 1;
    const n = verdicts.get(line);
    const tr = el('tr', undefined, 'code-line');
    tr.title = 'Cliquer pour ajouter une remarque sur cette ligne';
    if (n) tr.dataset.verdict = n.verdict;
    const note = el('td', undefined, 'note');
    if (n) {
      note.appendChild(el('span', VERDICT[n.verdict], `verdict verdict-${n.verdict}`));
      if (n.comment) note.append(' · ' + n.comment);
    }
    tr.append(el('td', String(line), 'n'), el('td', src, 'src'), note);
    tr.addEventListener('click', () => editNote(tbody, tr, i, line, rerender));
    tbody.appendChild(tr);
    const mine = lineNotes[i].find((x) => x.line === line);
    if (mine) {
      const row = el('tr', undefined, 'teacher-note');
      const cell = el('td');
      cell.colSpan = 2;
      cell.appendChild(el('span', `Remarque : ${mine.text}`));
      const del = rosterButton('trash', 'Supprimer la remarque', (e) => {
        e.stopPropagation();
        lineNotes[i] = lineNotes[i].filter((x) => x.line !== line);
        rerender();
      });
      row.append(el('td', '✎', 'n'), cell, el('td'));
      row.lastChild.appendChild(del);
      row.addEventListener('click', () => editNote(tbody, row, i, line, rerender));
      tbody.appendChild(row);
    }
  });
  return table;
}

function editNote(tbody, after, i, line, rerender) {
  if (tbody.querySelector('.teacher-note.editing')) return;
  const current = lineNotes[i].find((x) => x.line === line);
  const row = el('tr', undefined, 'teacher-note editing');
  const cell = el('td');
  cell.colSpan = 3;
  const input = document.createElement('textarea');
  input.rows = 2;
  input.maxLength = 500;
  input.value = current ? current.text : '';
  input.placeholder = `Remarque sur la ligne ${line} (Entrée pour valider, Échap pour annuler)`;
  input.setAttribute('aria-label', `Remarque sur la ligne ${line}`);
  cell.appendChild(input);
  row.append(el('td', '✎', 'n'), cell);
  // Sous la ligne de code ; la remarque existante est masquée pendant qu'on la modifie.
  const codeRow = after.classList.contains('code-line') ? after : after.previousElementSibling;
  const shown = codeRow.nextElementSibling;
  if (shown && shown.classList.contains('teacher-note')) shown.hidden = true;
  codeRow.after(row);
  input.focus();
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    if (save) {
      const text = input.value.trim();
      lineNotes[i] = lineNotes[i].filter((x) => x.line !== line);
      if (text) lineNotes[i].push({ line, text });
      lineNotes[i].sort((x, y) => x.line - y.line);
    }
    rerender();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); finish(true); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
}

function renderAttempt(t) {
  currentAttempt = t;
  const a = t.assessment;
  lineNotes = a.exercises.map((_, i) => ((t.override && t.override.notes && t.override.notes[i]) || []).map((n) => ({ ...n })));
  const g = t.grade || {};
  $('aStudent').textContent = `${t.student} · ${t.className}`;
  $('aMeta').textContent = `${a.kind} · ${a.title} · remise le ${fmtDate(t.submittedAt)}${g.gradedAt ? ` · corrigée le ${fmtDate(g.gradedAt)}` : ''}`;
  $('aTotal').textContent = fmtScore(t.score, a.scale);
  $('aStatus').hidden = g.status === 'done';
  $('aStatus').textContent = g.status === 'error' ? `Correction automatique impossible : ${g.error}` : (g.error || 'Correction automatique pas encore faite : relancez-la ou notez à la main.');
  $('aComment').textContent = g.comment || '';
  $('aComment').hidden = !g.comment;
  $('aTeacherComment').value = (t.override && t.override.comment) || '';
  delete $('aDelete').dataset.confirm;
  $('aDelete').classList.remove('btn-danger');
  $('aDelete').querySelector('span').textContent = 'Supprimer la copie';

  const box = $('aExercises');
  box.textContent = '';
  a.exercises.forEach((ex, i) => {
    const answer = t.answers[i] || { code: '', output: '' };
    const r = g.status === 'done' && g.exercises ? g.exercises[i] : null;
    const manual = t.override && t.override.scores ? t.override.scores[i] : null;
    const card = el('section', undefined, 'attempt-ex');
    const head = el('div', undefined, 'attempt-ex-head');
    head.appendChild(el('strong', ex.title));
    if (r) head.appendChild(el('span', WORKS[r.works] || r.works, `verdict verdict-${r.works === 'oui' ? 'correct' : r.works === 'non' ? 'incorrect' : 'acceptable'}`));
    const input = document.createElement('input');
    input.type = 'number';
    input.min = '0';
    input.max = '10';
    input.step = '0.5';
    input.className = 'a-score';
    input.value = typeof manual === 'number' ? String(manual) : '';
    input.placeholder = r ? String(r.score) : '-';
    input.title = 'Note de l\'exercice sur 10 (vide : note de la correction automatique)';
    input.setAttribute('aria-label', `Note de ${ex.title} sur 10`);
    const label = el('span', '/ 10', 'muted');
    head.append(input, label);
    card.appendChild(head);
    card.appendChild(el('p', ex.statement, 'statement'));
    if (r && r.comment) card.appendChild(el('p', r.comment));

    if (!answer.code.trim()) card.appendChild(el('p', 'Aucune réponse.', 'muted'));
    else {
      card.appendChild(codeTable(i, answer.code, r));
    }
    const out = document.createElement('details');
    out.appendChild(el('summary', answer.output ? 'Dernière sortie du programme' : 'Programme jamais exécuté par l\'élève'));
    if (answer.output) out.appendChild(el('pre', answer.output));
    card.appendChild(out);
    box.appendChild(card);
  });
}

async function openAttempt(id) {
  try {
    renderAttempt(await api.getAttempt(id));
    $('attemptDialog').showModal();
  } catch (e) {
    toast(e.message);
  }
}

$('aSave').addEventListener('click', async () => {
  const scores = [...$('aExercises').querySelectorAll('.a-score')].map((i) => (i.value === '' ? null : Number(i.value)));
  try {
    renderAttempt(await api.updateAttempt(currentAttempt.id, { scores, comment: $('aTeacherComment').value.trim(), notes: lineNotes }));
    toast('Notes enregistrées');
    selectExam(currentExam.id);
    refreshExams();
  } catch (e) {
    toast(e.message);
  }
});

$('aRegrade').addEventListener('click', async () => {
  const btn = $('aRegrade');
  btn.disabled = true;
  btn.querySelector('span').textContent = 'Correction en cours…';
  try {
    renderAttempt(await api.regrade(currentAttempt.id));
    selectExam(currentExam.id);
    refreshExams();
  } catch (e) {
    toast(e.message);
  } finally {
    btn.disabled = false;
    btn.querySelector('span').textContent = 'Relancer la correction';
  }
});

$('aDelete').addEventListener('click', async () => {
  const btn = $('aDelete');
  // Deux clics : la copie est supprimée et l'élève peut repasser l'épreuve.
  if (!btn.dataset.confirm) {
    btn.dataset.confirm = '1';
    btn.classList.add('btn-danger');
    btn.querySelector('span').textContent = 'Confirmer la suppression';
    return;
  }
  try {
    await api.deleteAttempt(currentAttempt.id);
    $('attemptDialog').close();
    toast('Copie supprimée : l\'élève peut repasser l\'épreuve');
    selectExam(currentExam.id);
    refreshExams();
  } catch (e) {
    toast(e.message);
  }
});

start();
