// Épreuve côté élève : choix de la classe et du nom, consignes, exercices un par un
// (sujet en haut, programme et résultat en bas), puis remise définitive de la copie.
// Les réponses sont gardées sur l'appareil pendant l'épreuve : rien n'est perdu en cas de coupure.
import { byId } from './languages.js';
import { createEditor } from './editor.js';
import { Output } from './output.js';
import { Runner, TIME_LIMIT_SECONDS } from './runner.js';
import { prefs, api } from './store.js';
import { initTheme, editorTheme } from './theme.js';

const $ = (id) => document.getElementById(id);
// Version bureau (electron/preload.js) : brouillons écrits sur le disque à chaque ligne.
const desktop = window.desktop || null;
const output = new Output($('console'));
let editor = null;
let exam = null; // { assessment, student, answers: [{ code, output }], index }

let toastTimer = null;
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 2500);
}

function show(view) {
  for (const v of ['pickView', 'introView', 'examView', 'doneView', 'resultView']) $(v).hidden = v !== view;
  $('backLink').hidden = view === 'examView';
}

// items : paires [valeur, libellé]
function fillSelect(select, items, selected) {
  select.textContent = '';
  const empty = new Option('Choisir…', '');
  empty.disabled = true;
  select.add(empty);
  for (const [value, label] of items) select.add(new Option(label, value));
  // Sans choix mémorisé, « Choisir… » reste affiché (le navigateur prendrait sinon la première classe).
  select.value = items.some(([value]) => value === selected) ? selected : '';
}

function pickError(message) {
  $('pickError').textContent = message || '';
  $('pickError').hidden = !message;
}

// ---------------------------------------------------------------- 1. Classe, nom, épreuve
const remembered = () => prefs.load().student || {};

async function loadClasses() {
  try {
    const settings = await api.settings();
    fillSelect($('pClass'), settings.classes.map((c) => [c, c]), remembered().className);
    if ($('pClass').value) await loadStudents();
  } catch (e) {
    pickError(`Serveur injoignable : ${e.message}`);
  }
}

async function loadStudents() {
  const className = $('pClass').value;
  $('pStudent').disabled = true;
  $('examList').textContent = '';
  $('listTitle').hidden = true;
  pickError('');
  try {
    const students = await api.students(className);
    if ($('pClass').value !== className) return;
    fillSelect($('pStudent'), students.map((s) => [s.id, s.name]), remembered().id);
    $('pStudent').disabled = !students.length;
    if (!students.length) pickError('Aucun élève dans cette classe : demandez à votre enseignant de vous ajouter.');
    if ($('pStudent').value) await loadExams();
  } catch (e) {
    pickError(e.message);
  }
}

function currentStudent() {
  const opt = $('pStudent').selectedOptions[0];
  return { id: $('pStudent').value, name: opt ? opt.textContent : '', className: $('pClass').value };
}

async function loadExams() {
  const student = currentStudent();
  prefs.save({ ...prefs.load(), student });
  const list = $('examList');
  list.textContent = '';
  let exams;
  try {
    exams = await api.assessments(student.className, student.id);
  } catch (e) {
    pickError(e.message);
    return;
  }
  $('listTitle').hidden = false;
  if (!exams.length) {
    const li = document.createElement('li');
    li.className = 'files-empty';
    li.textContent = 'Aucune épreuve ouverte pour votre classe en ce moment.';
    list.appendChild(li);
  }
  for (const a of exams) {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'exam-item';
    b.disabled = a.submitted && !a.corrected;
    const img = document.createElement('img');
    img.src = `assets/icons/${a.lang}.svg`;
    img.alt = '';
    img.width = 26;
    img.height = 26;
    const meta = document.createElement('span');
    meta.className = 'meta';
    const name = document.createElement('strong');
    name.textContent = a.title;
    const sub = document.createElement('small');
    sub.textContent = `${a.kind} · ${a.exercises} exercice${a.exercises > 1 ? 's' : ''} · ${byId[a.lang] ? byId[a.lang].name : a.lang}`;
    meta.append(name, sub);
    b.append(img, meta);
    if (a.submitted) {
      const badge = document.createElement('span');
      badge.className = a.corrected ? 'badge-corrected' : 'badge-sent';
      badge.textContent = a.corrected ? 'Voir ma correction' : 'Copie remise';
      b.appendChild(badge);
    }
    b.addEventListener('click', () => (a.corrected ? openResult(a.id, student) : openIntro(a.id, student)));
    li.appendChild(b);
    list.appendChild(li);
  }
}

// ---------------------------------------------------------------- 2. Consignes
const draftKey = (a, s) => `3s:exam:${a.id}:${s.id}`;

// Brouillon : dans le navigateur, et en plus dans un fichier sur le disque en version bureau
// (survit à une coupure de courant). Le plus récent des deux est repris.
async function loadDraft(a, s) {
  let local = null;
  try { local = JSON.parse(localStorage.getItem(draftKey(a, s))); } catch (e) { /* stockage indisponible */ }
  const disk = desktop ? await desktop.loadDraft(draftKey(a, s)).catch(() => null) : null;
  if (!local || (disk && (disk.savedAt || 0) > (local.savedAt || 0))) return disk || local;
  return local;
}

function saveDraft() {
  if (!exam) return;
  clearTimeout(saveTimer);
  const key = draftKey(exam.assessment, exam.student);
  const draft = { answers: exam.answers, index: exam.index, savedAt: Date.now() };
  let ok = true;
  try { localStorage.setItem(key, JSON.stringify(draft)); } catch (e) { ok = false; }
  if (desktop) {
    desktop.saveDraft(key, draft).then(() => { $('saved').textContent = 'Enregistré sur ce PC'; })
      .catch(() => { $('saved').textContent = 'Enregistrement sur le disque impossible'; });
  }
  $('saved').textContent = ok ? 'Enregistré sur cet appareil' : 'Stockage indisponible : ne fermez pas la page';
}

function clearDraft(a, s) {
  try { localStorage.removeItem(draftKey(a, s)); } catch (e) { /* stockage indisponible */ }
  if (desktop) desktop.clearDraft(draftKey(a, s)).catch(() => {});
}

function renderMeta(a, student) {
  const meta = $('introMeta');
  meta.textContent = '';
  const chip = (text, icon) => {
    const li = document.createElement('li');
    if (icon) {
      const img = document.createElement('img');
      img.src = icon;
      img.alt = '';
      img.width = 16;
      img.height = 16;
      li.appendChild(img);
    }
    li.append(text);
    meta.appendChild(li);
  };
  chip(a.className);
  chip(`${a.exercises.length} exercice${a.exercises.length > 1 ? 's' : ''}`);
  chip(byId[a.lang] ? byId[a.lang].name : a.lang, `assets/icons/${a.lang}.svg`);
  chip(student.name);
}

// Une consigne par ligne, numérotée ; les noms de boutons « … » sont mis en valeur.
function renderInstructions(text) {
  const list = $('introText');
  list.textContent = '';
  for (const line of text.split('\n').map((l) => l.replace(/^\s*([-•*–]|\d+[.)])\s*/, '').trim()).filter(Boolean)) {
    const li = document.createElement('li');
    const body = li.appendChild(document.createElement('span')); // un seul bloc à droite du numéro
    for (const part of line.split(/(« [^»]+ »)/)) {
      if (!part) continue;
      if (/^« .+ »$/.test(part)) {
        const key = document.createElement('span');
        key.className = 'ui-key';
        key.textContent = part.slice(2, -2);
        body.appendChild(key);
      } else body.append(part);
    }
    list.appendChild(li);
  }
  list.hidden = !list.children.length;
}

async function openIntro(id, student) {
  let a;
  try {
    a = await api.assessment(id);
  } catch (e) {
    pickError(e.message);
    return;
  }
  const draft = await loadDraft(a, student);
  exam = {
    assessment: a,
    student,
    answers: a.exercises.map((_, i) => (draft && draft.answers[i]) || { code: '', output: '' }),
    index: draft ? Math.min(draft.index || 0, a.exercises.length - 1) : 0,
  };
  $('introKind').textContent = a.kind;
  $('introTitle').textContent = a.title;
  renderMeta(a, student);
  renderInstructions(a.instructions || '');
  $('startBtn').textContent = draft ? 'Reprendre l\'épreuve' : 'Commencer l\'épreuve';
  show('introView');
}

// ---------------------------------------------------------------- 3. Épreuve
const lang = () => byId[exam.assessment.lang];
const hasCode = (i) => Boolean(exam.answers[i].code.trim());

function setStatus(kind, text) {
  $('status').dataset.kind = kind;
  $('status').textContent = text;
}

const runner = new Runner({
  onStatus: (text) => {
    if (text) { setStatus('loading', 'Chargement…'); output.write(text + '\n', 'info'); }
    else setStatus('running', 'Exécution…');
  },
  onOutput: (text, stream) => output.write(text, stream === 'err' ? 'err' : ''),
  onInput: () => {
    setStatus('loading', 'En attente de saisie');
    return output.prompt().then((line) => { setStatus('running', 'Exécution…'); return line; });
  },
});

function renderNav() {
  const nav = $('exNav');
  nav.textContent = '';
  exam.assessment.exercises.forEach((ex, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ex-pill';
    b.textContent = String(i + 1);
    b.title = ex.title + (hasCode(i) ? ' (commencé)' : '');
    b.setAttribute('aria-label', b.title);
    b.setAttribute('aria-current', String(i === exam.index));
    b.classList.toggle('done', hasCode(i));
    b.addEventListener('click', () => goTo(i));
    nav.appendChild(b);
  });
  $('prevBtn').disabled = exam.index === 0;
  $('nextBtn').disabled = exam.index === exam.assessment.exercises.length - 1;
}

function syncAnswer() {
  if (editor && exam) exam.answers[exam.index].code = editor.getValue();
}

function goTo(i) {
  if (runner.busy) runner.stop();
  syncAnswer();
  exam.index = i;
  const ex = exam.assessment.exercises[i];
  $('exTitle').textContent = `${ex.title}  ·  ${i + 1} / ${exam.assessment.exercises.length}`;
  $('exText').textContent = ex.statement;
  $('fileName').textContent = `exercice-${i + 1}.${lang().file.split('.').pop()}`;
  editor.setValue(exam.answers[i].code, lang().monaco);
  output.clear();
  if (exam.answers[i].output) output.write(exam.answers[i].output);
  else output.write('Écrivez votre programme à gauche puis cliquez sur « Exécuter » (Ctrl+Entrée) pour voir le résultat ici.\n', 'info');
  editor.mark(null);
  setStatus('idle', 'Prêt');
  renderNav();
  saveDraft();
  editor.focus();
}

async function startExam() {
  show('examView');
  $('examBrand').textContent = `${exam.assessment.kind} · ${exam.assessment.title}`;
  $('studentBadge').textContent = `${exam.student.name} · ${exam.student.className}`;
  $('studentBadge').hidden = false;
  $('fileIcon').src = `assets/icons/${exam.assessment.lang}.svg`;
  runner.preload(lang());
  if (!editor) {
    editor = await createEditor($('editor'), {
      value: '',
      language: lang().monaco,
      theme: editorTheme(),
      onChange: () => {
        const was = hasCode(exam.index);
        const lines = exam.answers[exam.index].code.split('\n').length;
        syncAnswer();
        if (was !== hasCode(exam.index)) renderNav();
        // Enregistrement à chaque nouvelle ligne (Entrée), sinon peu après la dernière frappe.
        if (exam.answers[exam.index].code.split('\n').length !== lines) { saveDraft(); return; }
        $('saved').textContent = 'Enregistrement…';
        clearTimeout(saveTimer);
        saveTimer = setTimeout(saveDraft, 300);
      },
      onRun: execute,
      onSave: saveDraft,
    });
  }
  goTo(exam.index);
}
let saveTimer = null;

async function execute() {
  if (runner.busy || !editor) return;
  syncAnswer();
  const i = exam.index;
  const code = exam.answers[i].code;
  output.clear();
  editor.mark(null);
  $('runBtn').hidden = true;
  $('stopBtn').hidden = false;
  setStatus('running', 'Exécution…');
  const r = await runner.run(lang(), { code, trace: false });
  output.cancelPrompt();
  $('runBtn').hidden = false;
  $('stopBtn').hidden = true;
  if (r.stopped || r.timedOut) {
    output.write(r.stopped ? '\nExécution arrêtée.\n' : `\nArrêt : le programme a dépassé ${TIME_LIMIT_SECONDS} secondes (boucle infinie ?).\n`, 'err');
    setStatus('error', r.stopped ? 'Arrêté' : 'Temps dépassé');
  } else {
    if (r.error) {
      output.error(r.error, $('fileName').textContent, code);
      editor.mark(r.error.line, 'error');
    }
    output.footer(!r.error, r.seconds);
    setStatus(r.error ? 'error' : 'ok', r.error ? 'Erreur' : 'Terminé');
  }
  // La dernière sortie accompagne la copie : elle aide la correction à juger si le programme fonctionne.
  output.flush();
  if (exam.index === i) exam.answers[i].output = $('console').textContent.slice(-10_000);
  saveDraft();
}

// ---------------------------------------------------------------- 4. Remise de la copie
// Remise toujours possible, même incomplète : l'élève est averti des exercices non traités
// (0 point) et de ceux qui ne fonctionnaient pas à leur dernière exécution.
const failed = (output) => /=== Code terminé avec des erreurs|Exécution arrêtée\.|Arrêt : le programme a dépassé/.test(output);
const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;

function openConfirm() {
  syncAnswer();
  const n = exam.assessment.exercises.length;
  const numbers = (test) => exam.answers.map((a, i) => (test(a) ? i + 1 : null)).filter(Boolean);
  const missing = numbers((a) => !a.code.trim());
  const broken = numbers((a) => a.code.trim() && failed(a.output));
  const untested = numbers((a) => a.code.trim() && !a.output);

  $('confirmText').textContent = `Vous avez traité ${n - missing.length} exercice${n - missing.length > 1 ? 's' : ''} sur ${n}.`;

  $('confirmMissing').hidden = !missing.length;
  $('confirmMissingTitle').textContent = missing.length === n
    ? 'Aucun exercice traité'
    : `${plural(missing.length, 'exercice')} non traité${missing.length > 1 ? 's' : ''}`;
  const list = $('confirmMissingList');
  list.textContent = '';
  for (const k of missing) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ex-pill';
    b.textContent = String(k);
    b.setAttribute('aria-label', `Aller à l'exercice ${k}`);
    b.addEventListener('click', () => { $('confirmDialog').close(); goTo(k - 1); });
    list.appendChild(b);
  }

  const checks = [];
  if (broken.length) checks.push(`dernière exécution en erreur : exercice${broken.length > 1 ? 's' : ''} ${broken.join(', ')}`);
  if (untested.length) checks.push(`jamais exécuté${untested.length > 1 ? 's' : ''} : exercice${untested.length > 1 ? 's' : ''} ${untested.join(', ')}`);
  $('confirmCheck').hidden = !checks.length;
  const check = checks.join(' ; ');
  $('confirmCheckText').textContent = `${check.charAt(0).toUpperCase()}${check.slice(1)}. Vous pouvez quand même remettre votre copie : le raisonnement est aussi noté.`;

  $('submitError').hidden = true;
  $('confirmBtn').disabled = false;
  $('confirmBtn').className = `btn ${missing.length ? 'btn-danger' : 'btn-primary'}`;
  $('confirmBtn').textContent = missing.length ? 'Remettre quand même' : 'Oui, remettre définitivement';
  $('confirmDialog').showModal();
  $('confirmForm').querySelector('[value="cancel"]').focus(); // pas de remise par un Entrée réflexe
}

async function submit() {
  if (runner.busy) runner.stop();
  syncAnswer();
  saveDraft();
  $('confirmBtn').disabled = true;
  $('confirmBtn').textContent = 'Envoi et correction…';
  try {
    await api.submitAttempt(exam.assessment.id, { studentId: exam.student.id, answers: exam.answers });
  } catch (e) {
    $('confirmBtn').disabled = false;
    $('confirmBtn').textContent = 'Réessayer';
    $('submitError').textContent = e.status === 409 ? e.message : `Envoi impossible : ${e.message}. Vos réponses sont gardées sur cet appareil.`;
    $('submitError').hidden = false;
    if (e.status === 409) $('confirmBtn').hidden = true;
    return;
  }
  clearDraft(exam.assessment, exam.student);
  $('confirmDialog').close();
  $('doneText').textContent = `${exam.assessment.title} : votre copie a bien été remise. Elle est corrigée automatiquement et votre enseignant consultera la correction.`;
  $('studentBadge').hidden = true;
  $('examBrand').textContent = 'Épreuves';
  exam = null;
  show('doneView');
}

// ---------------------------------------------------------------- 5. Correction (publiée par l'enseignant)
// Le code de l'élève est affiché avec les avis de la correction et les remarques de l'enseignant
// insérés en commentaires sous les lignes concernées.
const MARK = { correct: '✔ Correct', acceptable: '~ Acceptable', incorrect: '✘ À revoir' };
const WORKS = { oui: 'Fonctionne', partiellement: 'Fonctionne en partie', non: 'Ne fonctionne pas' };
const fmt = (x) => String(x).replace('.', ',');
let result = null; // { data, index }
let resultEditor = null;

async function openResult(id, student) {
  try {
    result = { data: await api.result(id, student.id), index: 0 };
  } catch (e) {
    pickError(e.message);
    return;
  }
  const r = result.data;
  $('rKind').textContent = r.kind;
  $('rTitle').textContent = r.title;
  $('rScore').textContent = r.score === null ? 'Note en attente' : `${fmt(r.score)} / ${r.scale}`;
  $('rComment').textContent = r.comment;
  $('rComment').hidden = !r.comment;
  $('rTeacher').hidden = !r.teacherComment;
  $('rTeacherText').textContent = r.teacherComment;
  show('resultView');
  if (!resultEditor) {
    resultEditor = await createEditor($('rEditor'), { value: '', language: byId[r.lang].monaco, theme: editorTheme(), onChange() {}, onRun() {}, onSave() {} });
    resultEditor.setReadOnly(true);
  }
  showResultExercise(0);
}

function showResultExercise(i) {
  const r = result.data;
  const ex = r.exercises[i];
  result.index = i;
  const nav = $('rNav');
  nav.textContent = '';
  r.exercises.forEach((x, k) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ex-pill';
    b.textContent = String(k + 1);
    b.setAttribute('aria-current', String(k === i));
    b.setAttribute('aria-label', x.title);
    b.addEventListener('click', () => showResultExercise(k));
    nav.appendChild(b);
  });
  $('rExTitle').textContent = ex.title;
  $('rExScore').textContent = ex.score === null ? '- / 10' : `${fmt(ex.score)} / 10`;
  $('rExWorks').textContent = ex.works ? WORKS[ex.works] : '';
  $('rExWorks').dataset.kind = ex.works || '';
  $('rExText').textContent = ex.statement;
  $('rExComment').textContent = ex.comment;
  $('rExComment').hidden = !ex.comment;
  const notes = [
    ...ex.lines.map((l) => ({ line: l.line, text: `${MARK[l.verdict]}${l.comment ? ' : ' + l.comment : ''}` })),
    ...ex.notes.map((n) => ({ line: n.line, text: `✎ Professeur : ${n.text}` })),
  ];
  const code = ex.code.trim() ? ex.code : '(pas de réponse)';
  resultEditor.setValue(window.ExamParse.annotate(code, r.lang, notes), byId[r.lang].monaco);
}


// ---------------------------------------------------------------- Taille des zones
// Hauteur du sujet et largeur des colonnes réglables à la poignée (ou aux flèches du clavier),
// gardées pour les épreuves suivantes. Double-clic : taille par défaut.
const layout = { split: 50, subject: null, ...(prefs.load().examLayout || {}) };

function applyLayout() {
  $('workspace').style.setProperty('--split', `${layout.split}%`);
  const sub = $('subjectPane');
  sub.style.height = layout.subject ? `${layout.subject}px` : '';
  sub.style.maxHeight = layout.subject ? 'none' : '';
}

function setSplit(pct) {
  layout.split = Math.round(Math.min(80, Math.max(20, pct)));
  applyLayout();
}

function setSubject(px) {
  // Le code garde toujours au moins 220 px.
  const max = $('examView').getBoundingClientRect().height - 220;
  layout.subject = Math.round(Math.min(Math.max(80, max), Math.max(80, px)));
  applyLayout();
}

const saveLayout = () => prefs.save({ ...prefs.load(), examLayout: { split: layout.split, subject: layout.subject } });

function resizable(handle, { cls, target, onMove, onKey, onReset }) {
  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    target.classList.add(cls);
    const move = (ev) => onMove(ev);
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', () => {
      target.classList.remove(cls);
      handle.removeEventListener('pointermove', move);
      saveLayout();
    }, { once: true });
  });
  handle.addEventListener('keydown', (e) => {
    if (onKey(e.key)) { e.preventDefault(); saveLayout(); }
  });
  handle.addEventListener('dblclick', () => { onReset(); applyLayout(); saveLayout(); });
}

resizable($('splitter'), {
  cls: 'resizing',
  target: $('workspace'),
  onMove: (ev) => {
    const box = $('workspace').getBoundingClientRect();
    setSplit(((ev.clientX - box.left) / box.width) * 100);
  },
  onKey: (key) => {
    if (key !== 'ArrowLeft' && key !== 'ArrowRight') return false;
    setSplit(layout.split + (key === 'ArrowLeft' ? -5 : 5));
    return true;
  },
  onReset: () => { layout.split = 50; },
});

resizable($('rowSplitter'), {
  cls: 'resizing-row',
  target: document.body,
  onMove: (ev) => setSubject(ev.clientY - $('subjectPane').getBoundingClientRect().top),
  onKey: (key) => {
    if (key !== 'ArrowUp' && key !== 'ArrowDown') return false;
    setSubject($('subjectPane').getBoundingClientRect().height + (key === 'ArrowUp' ? -30 : 30));
    return true;
  },
  onReset: () => { layout.subject = null; },
});
applyLayout();

// ---------------------------------------------------------------- Événements
initTheme($('themeBtn'), () => [editor, resultEditor].forEach((e) => e && e.setTheme(editorTheme())));
$('pClass').addEventListener('change', loadStudents);
$('pStudent').addEventListener('change', loadExams);
$('introBack').addEventListener('click', () => { exam = null; show('pickView'); });
$('startBtn').addEventListener('click', startExam);
$('prevBtn').addEventListener('click', () => goTo(exam.index - 1));
$('nextBtn').addEventListener('click', () => goTo(exam.index + 1));
$('runBtn').addEventListener('click', execute);
$('stopBtn').addEventListener('click', () => runner.stop());
$('clearBtn').addEventListener('click', () => { output.clear(); editor.mark(null); setStatus('idle', 'Prêt'); });
$('console').addEventListener('click', () => { if (!getSelection().toString()) output.focusPrompt(); });
$('submitBtn').addEventListener('click', openConfirm);
$('confirmForm').addEventListener('submit', (e) => {
  if (!e.submitter || e.submitter.value !== 'ok') return;
  e.preventDefault(); // la fenêtre reste ouverte pendant l'envoi
  submit();
});
$('confirmDialog').addEventListener('close', () => { $('confirmBtn').hidden = false; });
$('rBack').addEventListener('click', () => { show('pickView'); loadExams(); });
$('doneBack').addEventListener('click', () => { show('pickView'); loadExams(); });
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && exam && !$('examView').hidden) { e.preventDefault(); execute(); }
});
window.addEventListener('beforeunload', () => { syncAnswer(); saveDraft(); });

// Boutons { } : l'accolade est difficile à trouver sur certains claviers (Mac AZERTY : ⌥ + parenthèse).
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-insert]');
  if (b && editor) editor.insert(b.dataset.insert);
});

loadClasses();
