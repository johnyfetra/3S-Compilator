'use strict';
// Épreuves : découpage du sujet en exercices, passage par l'élève, correction et barème.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHandler } = require('../api/_lib/api.js');
const { createStore } = require('../api/_lib/store.js');
const { finalScore, normalize, createGrader } = require('../api/_lib/grader.js');
const { splitExercises, guessClass, guessLang, annotate, copyText } = require('../js/exam-parse.js');

// Lignes telles que l'espace enseignant les reconstitue depuis le PDF (un élément par ligne de texte).
const PAGE = [
  'SAMSRIAH SCHOOL · Cours TICE - Terminale Exercices - Chapitres 2 et 3',
  'TICE - TERMINALE . CHAPITRES 2 ET 3',
  'Exercices - Chapitres 2 et 3',
  'Fonctions, conditions et boucles',
  '1 Exercice 1',
  'Écris une fonction qui calcule et affiche la surface d\'un rectangle, à partir de sa longueur',
  'et sa largeur.',
  '2 Exercice 2',
  'Écris une fonction qui reçoit un prix et un pourcentage de réduction, et renvoie le nouveau',
  'prix.',
  '3 Exercice 3',
  'Écris une fonction fléchée qui convertit une température donnée en Celsius en degrés',
  'Fahrenheit, avec la formule F = (C * 9 / 5) + 32 .',
  '7 Exercice 7 (fonctions et conditions)',
  'Écris une fonction qui reçoit une quantité achetée et un prix unitaire, et qui renvoie le',
  'montant total à payer. Si la quantité dépasse 20, applique une remise de 10% sur ce',
  'montant.',
  '3S School - Samsriah School Page 1 / 1 TICE - Terminale',
];

test('le sujet PDF est découpé en exercices, classe et langage devinés', () => {
  const { exercises, preamble } = splitExercises([PAGE]);
  assert.deepEqual(exercises.map((e) => e.title), ['Exercice 1', 'Exercice 2', 'Exercice 3', 'Exercice 7 (fonctions et conditions)']);
  assert.equal(exercises[0].statement, 'Écris une fonction qui calcule et affiche la surface d\'un rectangle, à partir de sa longueur et sa largeur.');
  assert.match(exercises[3].statement, /^Écris une fonction .* sur ce montant\.$/);
  assert.equal(preamble.length, 4);
  const text = PAGE.join('\n');
  assert.equal(guessClass(text, ['6ème', 'Seconde', 'Première', 'Terminale']), 'Terminale');
  assert.equal(guessClass('Classe de 3ème', ['6ème', '3ème']), '3ème');
  assert.equal(guessLang(text), 'javascript');
  assert.equal(guessLang('Écris un programme Python'), 'python');
});

test('pages multiples : en-têtes répétés retirés, pastille numérotée seule ignorée', () => {
  const head = 'Cours TICE - Terminale';
  const { exercises } = splitExercises([[head, 'Exercice 1', 'Premier énoncé.', '2'], [head, 'Exercice 2', 'Deuxième', 'énoncé.']]);
  assert.deepEqual(exercises, [{ title: 'Exercice 1', statement: 'Premier énoncé.' }, { title: 'Exercice 2', statement: 'Deuxième énoncé.' }]);
  assert.equal(splitExercises([['Un seul énoncé', 'sans titre.']]).exercises[0].statement, 'Un seul énoncé sans titre.');
});

test('note finale : moyenne des exercices sur le barème, notes de l\'enseignant prioritaires', () => {
  const t = { answers: [{}, {}], grade: { status: 'done', exercises: [{ score: 10 }, { score: 5 }] }, override: null };
  assert.equal(finalScore(t, 20), 15);
  assert.equal(finalScore(t, 10), 7.5);
  assert.equal(finalScore({ ...t, override: { scores: [null, 9] } }, 20), 19);
  assert.equal(finalScore({ ...t, grade: { status: 'error' } }, 20), null);
  // Résultat de l'IA remis en forme : exercice vide à 0, notes bornées, lignes inexistantes retirées.
  const n = normalize({ exercises: [{ score: 14, works: 'oui', comment: '', lines: [{ line: 9, verdict: 'correct', comment: '' }] }] },
    { exercises: [{}, {}] }, [{ code: 'a\nb' }, { code: ' ' }]);
  assert.deepEqual([n[0].score, n[0].lines.length, n[1].score], [10, 0, 0]);
});

test('épreuve : création, passage par l\'élève, copie unique, correction et barème modifiable', async () => {
  const env = { DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), '3s-exam-')), ADMIN_USERNAME: 'prof', ADMIN_PASSWORD: 'motdepasse-test', SESSION_SECRET: 'secret-de-test-tres-long' };
  const graded = [];
  const grader = async (a, answers) => {
    graded.push(answers);
    return { status: 'done', comment: 'Bien', exercises: answers.map((x) => ({ score: x.code ? 8 : 0, works: 'oui', comment: '', lines: [{ line: 1, verdict: 'correct', comment: 'ok' }] })) };
  };
  const server = http.createServer(createHandler(env, createStore(env), grader));
  await new Promise((r) => server.listen(0, r));
  const base = `http://localhost:${server.address().port}/api`;
  const call = (p, { method = 'GET', body, cookie } = {}) => fetch(base + p, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => ({ status: r.status, data: await r.json(), cookie: r.headers.get('set-cookie') }));

  try {
    const su = (await call('/admin/login', { method: 'POST', body: { username: 'prof', password: 'motdepasse-test' } })).cookie.split(';')[0];
    const [rasoa] = (await call('/admin/students', { method: 'POST', body: { className: 'Terminale', names: ['Rasoa'] }, cookie: su })).data;
    const teacher = (await call('/admin/teachers', { method: 'POST', body: { username: 'tice', name: 'Prof TICE', password: 'motdepasse', classes: ['Terminale'] }, cookie: su })).data;
    const other = (await call('/admin/teachers', { method: 'POST', body: { username: 'maths', name: 'Prof Maths', password: 'motdepasse', classes: ['Terminale'] }, cookie: su })).data;

    const exercises = [{ title: 'Exercice 1', statement: 'Surface d\'un rectangle.' }, { title: 'Exercice 2', statement: 'Prix réduit.' }];
    const created = await call('/admin/assessments', { method: 'POST', cookie: su, body: { title: 'DS Chapitre 2', kind: 'DS', className: 'Terminale', teacherId: teacher.id, lang: 'javascript', scale: 20, instructions: 'Bonne chance', exercises } });
    assert.equal(created.status, 201);
    const id = created.data.id;

    // Côté élève : liste de la classe, énoncés, puis remise de la copie.
    const list = await call(`/assessments?className=Terminale&studentId=${rasoa.id}`);
    assert.deepEqual(list.data.map((a) => [a.title, a.exercises, a.submitted]), [['DS Chapitre 2', 2, false]]);
    assert.equal((await call('/assessments?className=Seconde')).data.length, 0);
    const sujet = await call(`/assessments/${id}`);
    assert.equal(sujet.data.exercises.length, 2);
    assert.equal(sujet.data.teacherId, undefined);

    const answers = [{ code: 'console.log(3 * 4);', output: '12\n' }, { code: '', output: '' }];
    assert.equal((await call(`/assessments/${id}/submit`, { method: 'POST', body: { studentId: rasoa.id, answers } })).status, 201);
    assert.equal(graded.length, 1);
    assert.equal((await call(`/assessments/${id}/submit`, { method: 'POST', body: { studentId: rasoa.id, answers } })).status, 409);
    assert.equal((await call(`/assessments?className=Terminale&studentId=${rasoa.id}`)).data[0].submitted, true);

    // Seul le professeur attribué voit l'épreuve.
    const login = async (username) => (await call('/admin/login', { method: 'POST', body: { username, password: 'motdepasse' } })).cookie.split(';')[0];
    const tice = await login('tice');
    const maths = await login('maths');
    assert.equal((await call('/admin/assessments', { cookie: tice })).data.length, 1);
    assert.equal((await call('/admin/assessments', { cookie: maths })).data.length, 0);
    assert.equal((await call(`/admin/assessments/${id}`, { cookie: maths })).status, 404);
    assert.ok(other.id);

    const detail = await call(`/admin/assessments/${id}`, { cookie: tice });
    const [copy] = detail.data.attempts;
    assert.deepEqual([copy.student, copy.status, copy.score], ['Rasoa', 'done', 8]); // (8 + 0) / 20 × 20

    // Barème changé sur 10 : la note suit ; puis l'enseignant corrige la note de l'exercice 2.
    await call(`/admin/assessments/${id}`, { method: 'PUT', cookie: tice, body: { ...detail.data, scale: 10 } });
    assert.equal((await call(`/admin/attempts/${copy.id}`, { cookie: tice })).data.score, 4);
    const fixed = await call(`/admin/attempts/${copy.id}`, { method: 'PUT', cookie: tice, body: { scores: [null, 6], comment: 'Revu' } });
    assert.deepEqual([fixed.data.score, fixed.data.overridden, fixed.data.answers[0].output], [7, true, '12\n']);

    // Copie supprimée : l'élève peut refaire l'épreuve ; épreuve fermée : plus visible.
    await call(`/admin/attempts/${copy.id}`, { method: 'DELETE', cookie: tice });
    assert.equal((await call(`/assessments?className=Terminale&studentId=${rasoa.id}`)).data[0].submitted, false);
    await call(`/admin/assessments/${id}`, { method: 'PUT', cookie: tice, body: { ...detail.data, open: false } });
    assert.equal((await call(`/assessments/${id}`)).status, 404);
  } finally {
    server.close();
  }
});

test('parcours complet : professeurs, super admin et élèves sur un devoir, un DS et un examen', async () => {
  const env = { DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), '3s-exam-')), ADMIN_USERNAME: 'chef', ADMIN_PASSWORD: 'motdepasse-chef', SESSION_SECRET: 'secret-de-test-tres-long' };
  let failNext = false;
  const grader = async (a, answers) => {
    if (failNext) { failNext = false; throw new Error('API indisponible'); }
    // Note fictive : 10 si le code affiche quelque chose, 5 s'il existe sans sortie, 0 si vide.
    return { status: 'done', comment: 'ok', exercises: answers.map((x) => ({ score: !x.code.trim() ? 0 : x.output ? 10 : 5, works: 'oui', comment: '', lines: [] })) };
  };
  const server = http.createServer(createHandler(env, createStore(env), grader));
  await new Promise((r) => server.listen(0, r));
  const base = `http://localhost:${server.address().port}/api`;
  const call = (p, { method = 'GET', body, cookie } = {}) => fetch(base + p, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => ({ status: r.status, data: await r.json(), cookie: r.headers.get('set-cookie') }));
  const login = async (username, password) => (await call('/admin/login', { method: 'POST', body: { username, password } })).cookie.split(';')[0];

  try {
    const chef = await login('chef', 'motdepasse-chef');
    await call('/admin/teachers', { method: 'POST', cookie: chef, body: { username: 'tice', name: 'Prof TICE', password: 'motdepasse', classes: ['Terminale'] } });
    await call('/admin/teachers', { method: 'POST', cookie: chef, body: { username: 'algo', name: 'Prof Algo', password: 'motdepasse', classes: ['Seconde'] } });
    const tice = await login('tice', 'motdepasse');
    const algo = await login('algo', 'motdepasse');
    const terminale = (await call('/admin/students', { method: 'POST', cookie: tice, body: { className: 'Terminale', names: ['Rakoto', 'Rasoa', 'Soa'] } })).data;
    const [seconde] = (await call('/admin/students', { method: 'POST', cookie: algo, body: { className: 'Seconde', names: ['Hery'] } })).data;
    const byName = Object.fromEntries(terminale.map((s) => [s.name, s]));

    // Le professeur crée ses épreuves ; il ne peut pas en créer pour une classe qui n'est pas la sienne.
    const ex = (n) => Array.from({ length: n }, (_, i) => ({ title: `Exercice ${i + 1}`, statement: `Énoncé ${i + 1}.` }));
    const make = (cookie, body) => call('/admin/assessments', { method: 'POST', cookie, body: { lang: 'javascript', instructions: '', ...body } });
    const devoir = (await make(tice, { title: 'Devoir 1', kind: 'Devoir', className: 'Terminale', scale: 10, exercises: ex(2) })).data;
    const ds = (await make(tice, { title: 'DS 1', kind: 'DS', className: 'Terminale', scale: 20, exercises: ex(4) })).data;
    const examen = (await make(tice, { title: 'Examen blanc', kind: 'Examen', className: 'Terminale', scale: 15, exercises: ex(3), open: false })).data;
    assert.equal((await make(tice, { title: 'X', kind: 'DS', className: 'Seconde', scale: 20, exercises: ex(1) })).status, 403);
    assert.equal((await make(tice, { title: 'X', kind: 'DS', className: 'Terminale', scale: 20, exercises: [] })).status, 400);
    assert.equal(devoir.teacherId, ds.teacherId);
    const algoDs = (await make(algo, { title: 'DS algo', kind: 'DS', className: 'Seconde', lang: 'pseudocode', scale: 20, exercises: ex(1) })).data;

    // Élèves : seules les épreuves ouvertes de leur classe ; un élève d'une autre classe ne peut pas remettre.
    const open = await call(`/assessments?className=Terminale&studentId=${byName.Rakoto.id}`);
    assert.deepEqual(open.data.map((a) => a.kind).sort(), ['DS', 'Devoir']);
    assert.equal((await call(`/assessments/${examen.id}`)).status, 404);
    assert.equal((await call(`/assessments/${ds.id}/submit`, { method: 'POST', body: { studentId: seconde.id, answers: [] } })).status, 400);

    // Rakoto : DS complet et exécuté ; Rasoa : DS incomplet ; Soa : copie vide ; correction en panne une fois.
    const submit = (a, st, answers) => call(`/assessments/${a.id}/submit`, { method: 'POST', body: { studentId: st.id, answers } });
    assert.equal((await submit(ds, byName.Rakoto, ex(4).map(() => ({ code: 'console.log(1)', output: '1\n' })))).status, 201);
    assert.equal((await submit(ds, byName.Rasoa, [{ code: 'console.log(1)', output: '1\n' }, { code: 'let x', output: '' }])).status, 201);
    failNext = true;
    assert.equal((await submit(ds, byName.Soa, [{ code: 'console.log(2)', output: '' }])).status, 201); // copie gardée malgré la panne
    assert.equal((await submit(ds, byName.Rakoto, [])).status, 409);
    assert.equal((await submit(devoir, byName.Rakoto, [{ code: 'console.log(3)', output: '3\n' }, { code: '', output: '' }])).status, 201);
    assert.equal((await submit(algoDs, seconde, [{ code: 'ECRIRE("ok")', output: 'ok\n' }])).status, 201);
    assert.deepEqual((await call(`/assessments?className=Terminale&studentId=${byName.Rakoto.id}`)).data.map((a) => a.submitted), [true, true]);

    // Le professeur voit ses résultats : notes sur le barème de chaque épreuve, moyenne, copie en erreur.
    const list = (await call('/admin/assessments', { cookie: tice })).data;
    assert.deepEqual(list.map((a) => a.title).sort(), ['DS 1', 'Devoir 1', 'Examen blanc']);
    const dsRow = list.find((a) => a.id === ds.id);
    assert.deepEqual([dsRow.attempts, dsRow.average], [3, 13.75]); // Rakoto 20, Rasoa (10 + 5) / 40 × 20 = 7,5 ; Soa pas encore notée
    const copies = Object.fromEntries((await call(`/admin/assessments/${ds.id}`, { cookie: tice })).data.attempts.map((t) => [t.student, t]));
    assert.deepEqual([copies.Rakoto.score, copies.Rasoa.score, copies.Soa.score, copies.Soa.status], [20, 7.5, null, 'error']);
    assert.equal(list.find((a) => a.id === devoir.id).average, 5); // (10 + 0) / 2 sur 10

    // Correction relancée, puis note de l'enseignant ; barème de l'examen inchangé (15).
    const regraded = (await call(`/admin/attempts/${copies.Soa.id}/grade`, { method: 'POST', cookie: tice, body: {} })).data;
    assert.deepEqual([regraded.status, regraded.score], ['done', 2.5]); // 5 / 40 × 20
    assert.equal((await call(`/admin/attempts/${copies.Soa.id}`, { method: 'PUT', cookie: tice, body: { scores: [11] } })).status, 400);
    assert.equal((await call(`/admin/attempts/${copies.Soa.id}`, { method: 'PUT', cookie: tice, body: { scores: [10, 10, 10, 10] } })).data.score, 20);

    // Cloisonnement : l'autre professeur ne voit ni les épreuves ni les copies ; le super admin voit tout.
    assert.deepEqual((await call('/admin/assessments', { cookie: algo })).data.map((a) => a.title), ['DS algo']);
    assert.equal((await call(`/admin/attempts/${copies.Rakoto.id}`, { cookie: algo })).status, 404);
    assert.equal((await call(`/admin/assessments/${ds.id}`, { method: 'DELETE', cookie: algo })).status, 404);
    assert.equal((await call('/admin/assessments', { cookie: chef })).data.length, 4);
    assert.equal((await call(`/admin/attempts/${copies.Rakoto.id}`, { cookie: chef })).data.answers.length, 4);
    assert.equal((await call('/admin/assessments')).status, 401);

    // Examen ouvert le jour J, puis suppression d'une épreuve avec ses copies.
    await call(`/admin/assessments/${examen.id}`, { method: 'PUT', cookie: tice, body: { ...examen, open: true } });
    assert.equal((await call(`/assessments?className=Terminale`)).data.length, 3);
    await call(`/admin/assessments/${devoir.id}`, { method: 'DELETE', cookie: tice });
    assert.equal((await call(`/admin/attempts/${(await call(`/admin/assessments/${ds.id}`, { cookie: tice })).data.attempts[0].id}`, { cookie: tice })).status, 200);
    assert.equal((await call('/admin/assessments', { cookie: tice })).data.length, 2);
  } finally {
    server.close();
  }
});

test('remarques insérées en commentaires et copie complète en un seul fichier', () => {
  assert.equal(annotate('if x:\n    y = 1', 'python', [{ line: 2, text: 'Bien' }]), 'if x:\n    y = 1\n    # Bien');
  assert.equal(annotate('a();\nb();', 'javascript', [{ line: 1, text: 'un\ndeux' }]), 'a();\n// un\n// deux\nb();');
  const text = copyText(
    { kind: 'DS', title: 'Boucles', lang: 'pseudocode', exercises: [{ title: 'Exercice 1', statement: 'Somme.' }, { title: 'Exercice 2', statement: 'Produit.' }] },
    { student: 'Rasoa', className: 'Terminale', submittedAt: '2026-11-29T10:00:00Z', answers: [{ code: 'ECRIRE(1)' }, { code: '' }] },
  );
  assert.match(text, /^\/\/ =+\n\/\/ DS : Boucles\n\/\/ Élève : Rasoa \(Terminale\)/);
  assert.match(text, /\/\/ ----- Exercice 1 -----\n\/\/ Somme\.\n\nECRIRE\(1\)\n/);
  assert.match(text, /\/\/ ----- Exercice 2 -----\n\/\/ Produit\.\n\n\/\/ \(pas de réponse\)\n$/);
});

test('IA locale (Ollama) : réponse au schéma demandé, message clair si absente', async () => {
  let asked = null;
  const ollama = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      asked = JSON.parse(body);
      res.end(JSON.stringify({ message: { content: JSON.stringify({ comment: 'ok', exercises: [{ score: 7, works: 'oui', comment: 'Bien', lines: [{ line: 1, verdict: 'correct', comment: '' }] }] }) } }));
    });
  });
  await new Promise((r) => ollama.listen(0, r));
  try {
    const grade = createGrader({ OLLAMA_MODEL: 'qwen2.5-coder:3b', OLLAMA_URL: `http://127.0.0.1:${ollama.address().port}` });
    const r = await grade({ lang: 'python', exercises: [{ title: 'Exercice 1', statement: 'Affiche 1.' }] }, [{ code: 'print(1)', output: '1\n' }]);
    assert.deepEqual([r.status, r.exercises[0].score, r.exercises[0].lines.length, r.model], ['done', 7, 1, 'qwen2.5-coder:3b (local)']);
    assert.equal(asked.model, 'qwen2.5-coder:3b');
    assert.equal(asked.format.type, 'object');
    assert.match(asked.messages[1].content, /1 \| print\(1\)/);
  } finally {
    ollama.close();
  }
  const absent = createGrader({ OLLAMA_MODEL: 'm', OLLAMA_URL: 'http://127.0.0.1:9' });
  await assert.rejects(absent({ lang: 'c', exercises: [{ title: 'E', statement: 'S' }] }, [{ code: 'int x;', output: '' }]), /IA locale introuvable/);
  assert.equal(createGrader({}), null);
});

test('correction publiée : l\'élève voit ses notes, les commentaires et les remarques de l\'enseignant', async () => {
  const env = { DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), '3s-exam-')), ADMIN_USERNAME: 'chef', ADMIN_PASSWORD: 'motdepasse-chef', SESSION_SECRET: 'secret-de-test-tres-long' };
  const grader = async (a, answers) => ({ status: 'done', comment: 'Bon travail', exercises: answers.map(() => ({ score: 6, works: 'partiellement', comment: 'Presque', lines: [{ line: 1, verdict: 'acceptable', comment: 'Nom à revoir' }] })) });
  const server = http.createServer(createHandler(env, createStore(env), grader));
  await new Promise((r) => server.listen(0, r));
  const base = `http://localhost:${server.address().port}/api`;
  const call = (p, { method = 'GET', body, cookie } = {}) => fetch(base + p, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => ({ status: r.status, data: await r.json(), cookie: r.headers.get('set-cookie') }));
  try {
    const chef = (await call('/admin/login', { method: 'POST', body: { username: 'chef', password: 'motdepasse-chef' } })).cookie.split(';')[0];
    const [st] = (await call('/admin/students', { method: 'POST', cookie: chef, body: { className: 'Seconde', names: ['Hery'] } })).data;
    const a = (await call('/admin/assessments', { method: 'POST', cookie: chef, body: { title: 'DS Python', kind: 'DS', className: 'Seconde', lang: 'python', scale: 20, exercises: [{ title: 'Exercice 1', statement: 'Affiche.' }, { title: 'Exercice 2', statement: 'Somme.' }] } })).data;
    assert.equal(a.published, false);
    await call(`/assessments/${a.id}/submit`, { method: 'POST', body: { studentId: st.id, answers: [{ code: 'x = 1\nprint(x)', output: '1\n' }, { code: 's = 0', output: '' }] } });
    const t = (await call(`/admin/assessments/${a.id}`, { cookie: chef })).data.attempts[0];

    // Remarques sur les lignes : une ligne inexistante est ignorée ; une note de l'enseignant remplace celle de l'IA.
    const saved = await call(`/admin/attempts/${t.id}`, { method: 'PUT', cookie: chef, body: { scores: [null, 8], comment: 'Continue', notes: [[{ line: 2, text: 'Très bien' }, { line: 9, text: 'x' }], []] } });
    assert.deepEqual(saved.data.override.notes, [[{ line: 2, text: 'Très bien' }], []]);
    assert.equal(saved.data.score, 14); // (6 + 8) / 20 × 20

    // Avant publication : rien pour l'élève. Après : correction visible, même épreuve fermée.
    assert.equal((await call(`/assessments/${a.id}/result?studentId=${st.id}`)).status, 404);
    await call(`/admin/assessments/${a.id}`, { method: 'PUT', cookie: chef, body: { ...a, open: false, published: true } });
    const list = (await call(`/assessments?className=Seconde&studentId=${st.id}`)).data;
    assert.deepEqual(list.map((x) => [x.open, x.submitted, x.corrected]), [[false, true, true]]);
    assert.equal((await call('/assessments?className=Seconde')).data.length, 0); // fermée, et pas d'élève choisi
    const r = (await call(`/assessments/${a.id}/result?studentId=${st.id}`)).data;
    assert.deepEqual([r.score, r.scale, r.teacherComment, r.comment], [14, 20, 'Continue', 'Bon travail']);
    assert.deepEqual(r.exercises.map((x) => x.score), [6, 8]);
    assert.deepEqual(r.exercises[0].notes, [{ line: 2, text: 'Très bien' }]);
    assert.equal(r.exercises[0].lines[0].verdict, 'acceptable');
    assert.equal(r.exercises[0].code, 'x = 1\nprint(x)');
    assert.equal(r.exercises[0].answers, undefined);
  } finally {
    server.close();
  }
});

test('version bureau : espace enseignant sans compte', async () => {
  const env = { DESKTOP: '1', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), '3s-exam-')) };
  const server = http.createServer(createHandler(env, createStore(env), null));
  await new Promise((r) => server.listen(0, r));
  try {
    const base = `http://localhost:${server.address().port}/api`;
    const me = await fetch(`${base}/admin/me`).then((r) => r.json());
    assert.deepEqual([me.role, me.desktop], ['superadmin', true]);
    const created = await fetch(`${base}/admin/students`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ className: 'Terminale', names: ['Soa'] }) });
    assert.equal(created.status, 201);
  } finally {
    server.close();
  }
});
