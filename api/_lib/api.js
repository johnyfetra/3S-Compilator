'use strict';
// API HTTP de 3S Compilator. Un seul gestionnaire (req, res) utilisé à la fois
// par le serveur local (server/index.js) et par la fonction Vercel (api/index.js).
// Placé dans api/_lib : Vercel n'en fait pas une fonction et ne le publie pas.
//
//   GET    /api/settings                    classes, bimestres et bimestre en cours (public)
//   GET    /api/students?className=         élèves d'une classe, pour que l'élève choisisse son nom (public)
//   POST   /api/submissions                 l'élève enregistre son exercice { studentId, title, lang, code }
//                                           -> { id, editToken } ; bimestre en cours fixé par le serveur
//   PUT    /api/submissions/:id             mise à jour (en-tête X-Edit-Token) ; le bimestre ne change pas
//   POST   /api/admin/login | /logout       connexion (super admin ou professeur)
//   GET    /api/admin/me                    { role, username, name, classes, desktop }
//   GET    /api/admin/submissions?className=&studentId=&bimestre=&lang=&q=    (prof : ses classes seulement)
//   GET    /api/admin/submissions/:id       devoir complet (code)
//   DELETE /api/admin/submissions/:id
//   PUT    /api/admin/settings              { classes, bimestres, currentBimestre } (super admin ; '' = automatique)
//   GET    /api/admin/stats                 statistiques des classes visibles (+ professeurs pour le super admin)
//   GET    /api/admin/students?className=   élèves (prof : ses classes seulement)
//   POST   /api/admin/students              { className, names: [...] } -> élèves ajoutés
//   PUT    /api/admin/students/:id          { name }
//   DELETE /api/admin/students/:id          (les exercices déjà rendus sont gardés)
//   GET    /api/admin/teachers              liste des professeurs                  (super admin)
//   POST   /api/admin/teachers              { username, name, password, classes }  (super admin)
//   PUT    /api/admin/teachers/:id          { name, classes, password? }           (super admin)
//   DELETE /api/admin/teachers/:id                                                 (super admin)
//
// Épreuves (devoir, DS, examen) : le PDF est découpé en exercices dans le navigateur (js/exam-parse.js).
//   GET    /api/assessments?className=&studentId=   épreuves ouvertes de la classe (+ déjà remise ?) (public)
//   GET    /api/assessments/:id                     consignes et énoncés (épreuve ouverte)          (public)
//   GET    /api/assessments/:id/result?studentId=   correction de sa copie, une fois publiée          (public)
//   POST   /api/assessments/:id/submit              { studentId, answers: [{ code, output }] } : copie définitive,
//                                                   corrigée aussitôt par l'IA (ANTHROPIC_API_KEY)
//   GET    /api/admin/assessments                   épreuves visibles, avec nombre de copies et moyenne
//   POST   /api/admin/assessments                   { title, kind, className, teacherId, lang, scale, instructions, exercises, open, published }
//   GET    /api/admin/assessments/:id               épreuve + copies (note finale de chacune)
//   PUT    /api/admin/assessments/:id               mêmes champs que la création (barème modifiable à tout moment)
//   DELETE /api/admin/assessments/:id               (supprime aussi les copies)
//   GET    /api/admin/attempts/:id                  copie complète : code, sortie, correction ligne par ligne
//   PUT    /api/admin/attempts/:id                  { scores: [note/10 | null], comment, notes: [[{ line, text }]] } :
//                                                   notes et remarques de l'enseignant sur les lignes du code
//   POST   /api/admin/attempts/:id/grade            relance la correction automatique
//   DELETE /api/admin/attempts/:id                  (l'élève pourra refaire l'épreuve)

const { createStore } = require('./store');
const auth = require('./auth');
const { createGrader, finalScore } = require('./grader');

const LANGS = new Set(['javascript', 'python', 'php', 'c', 'cpp', 'pseudocode']);
const MAX_BODY = 600 * 1024;
const KINDS = ['Devoir', 'DS', 'Examen'];
const SCALES = [10, 15, 20, 30, 40, 100];
const MAX_EXERCISES = 30;
const MAX_CODE = 200 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(res, status, data, headers = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(data));
}

async function readJson(req) {
  if (!/^application\/json\b/.test(req.headers['content-type'] || '')) {
    throw new HttpError(415, 'Format attendu : JSON.');
  }
  if (req.body !== undefined) { // déjà lu par la plateforme (Vercel)
    return typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'Programme trop volumineux.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch (e) {
    throw new HttpError(400, 'JSON invalide.');
  }
}

function text(value, field, max, required = true) {
  const v = typeof value === 'string' ? value.trim() : '';
  if (required && !v) throw new HttpError(400, `Champ obligatoire : ${field}.`);
  if (v.length > max) throw new HttpError(400, `${field} : ${max} caractères au maximum.`);
  return v;
}

// L'élève choisit son nom dans la liste de sa classe : nom et classe viennent de cette liste.
async function validSubmission(body, store) {
  const student = UUID.test(String(body.studentId)) ? await store.getStudent(body.studentId) : null;
  if (!student) throw new HttpError(400, 'Élève inconnu : choisissez votre nom dans la liste de votre classe.');
  const data = {
    studentId: student.id,
    student: student.name,
    className: student.className,
    title: text(body.title, 'nom du programme', 80),
    lang: text(body.lang, 'langage', 20),
    code: typeof body.code === 'string' ? body.code : '',
    stdin: typeof body.stdin === 'string' ? body.stdin.slice(0, 10_000) : '',
  };
  if (!LANGS.has(data.lang)) throw new HttpError(400, 'Langage inconnu.');
  if (!data.code.trim()) throw new HttpError(400, 'Le programme est vide.');
  if (data.code.length > MAX_CODE) throw new HttpError(413, 'Programme trop volumineux.');
  return data;
}

// ---------------------------------------------------------------- Bimestre en cours
// Sans réglage, le bimestre I commence à la rentrée (1er septembre) et chaque bimestre dure
// deux mois. Le super admin peut fixer le bimestre en cours : le décompte repart de ce jour-là,
// jusqu'à la rentrée suivante où l'on revient au calcul automatique.
function schoolYearStart(now) {
  return new Date(now.getFullYear() - (now.getMonth() < 8 ? 1 : 0), 8, 1);
}

function bimestreState(settings, now = new Date()) {
  const list = settings.bimestres;
  const start = schoolYearStart(now);
  const manual = Boolean(settings.current && list.includes(settings.current) && settings.currentSince && new Date(settings.currentSince) >= start);
  const since = manual ? new Date(settings.currentSince) : start;
  const from = manual ? list.indexOf(settings.current) : 0;
  const months = (now.getFullYear() - since.getFullYear()) * 12 + now.getMonth() - since.getMonth() - (now.getDate() < since.getDate() ? 1 : 0);
  return { currentBimestre: list[Math.min(list.length - 1, from + Math.floor(Math.max(0, months) / 2))], manual };
}

const publicSettings = (s) => ({ classes: s.classes, bimestres: s.bimestres, ...bimestreState(s) });

const USERNAME = /^[a-z0-9._-]{3,32}$/;

async function validTeacher(body, store, env, creating) {
  const settings = await store.getSettings();
  const data = { name: text(body.name, 'nom du professeur', 80) };
  if (!Array.isArray(body.classes)) throw new HttpError(400, 'Liste de classes attendue.');
  data.classes = [...new Set(body.classes)].filter((c) => settings.classes.includes(c));
  if (creating) {
    data.username = text(body.username, 'identifiant', 32).toLowerCase();
    if (!USERNAME.test(data.username)) throw new HttpError(400, 'Identifiant : 3 à 32 caractères (lettres, chiffres, . _ -).');
    if (data.username === auth.superUsername(env)) throw new HttpError(400, 'Cet identifiant est réservé.');
  }
  const password = typeof body.password === 'string' ? body.password : '';
  if (creating || password) {
    if (password.length < 8 || password.length > 200) throw new HttpError(400, 'Mot de passe : 8 caractères au minimum.');
    data.passwordHash = await auth.hashPassword(password);
  }
  return data;
}

// Un professeur ne voit que les devoirs et les élèves de ses classes.
const canSee = (user, item) => user.role === 'superadmin' || user.classes.includes(item.className);

// Statistiques limitées à ce que le compte peut voir ; le super admin voit aussi les professeurs.
function buildStats(user, settings, students, subs, teachers, now = Date.now()) {
  const classes = settings.classes.filter((className) => canSee(user, { className }));
  students = students.filter((x) => classes.includes(x.className));
  subs = subs.filter((x) => classes.includes(x.className));
  const { currentBimestre } = bimestreState(settings, new Date(now));
  const weekAgo = new Date(now - 7 * 24 * 3600 * 1000).toISOString();
  const count = (list, key) => list.reduce((m, x) => m.set(x[key], (m.get(x[key]) || 0) + 1), new Map());
  const rosterIds = new Set(students.map((x) => x.id));
  const active = new Set(subs.map((x) => x.studentId).filter((id) => rosterIds.has(id)));
  const teachersOf = (className) => (teachers || []).filter((t) => t.classes.includes(className)).map((t) => t.name);

  const byClass = classes.map((className) => {
    const own = subs.filter((x) => x.className === className);
    const roster = students.filter((x) => x.className === className);
    return {
      className,
      students: roster.length,
      active: roster.filter((x) => active.has(x.id)).length,
      submissions: own.length,
      lastAt: own.reduce((max, x) => (x.updatedAt > max ? x.updatedAt : max), '') || null,
      ...(teachers ? { teachers: teachersOf(className) } : {}),
    };
  });
  const perBimestre = count(subs, 'bimestre');
  const perLang = count(subs, 'lang');
  return {
    currentBimestre,
    totals: {
      classes: classes.length,
      students: students.length,
      activeStudents: active.size,
      submissions: subs.length,
      currentBimestre: perBimestre.get(currentBimestre) || 0,
      lastWeek: subs.filter((x) => x.updatedAt >= weekAgo).length,
    },
    byClass,
    byBimestre: settings.bimestres.map((bimestre) => ({ bimestre, submissions: perBimestre.get(bimestre) || 0 })),
    byLang: [...perLang].map(([lang, n]) => ({ lang, submissions: n })).sort((a, b) => b.submissions - a.submissions),
    inactive: students.filter((x) => !active.has(x.id)),
    ...(teachers ? {
      teachers: teachers.map((t) => ({ name: t.name, username: t.username, classes: t.classes, submissions: subs.filter((x) => t.classes.includes(x.className)).length })),
    } : {}),
  };
}

const personName = (value) => text(typeof value === 'string' ? value.replace(/\s+/g, ' ') : value, 'nom de l\'élève', 80);

function list(value) {
  if (!Array.isArray(value)) throw new HttpError(400, 'Liste attendue.');
  const items = [...new Set(value.map((v) => text(v, 'élément', 60, false)).filter(Boolean))];
  if (!items.length || items.length > 100) throw new HttpError(400, 'Entre 1 et 100 éléments.');
  return items;
}

function clientIp(req) {
  return String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || '?';
}

function isHttps(req) {
  return req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket && req.socket.encrypted);
}

// ---------------------------------------------------------------- Épreuves
// Un professeur voit les épreuves qui lui sont attribuées (ou sans professeur, dans ses classes).
const canSeeAssessment = (user, a) => user.role === 'superadmin'
  || (a.teacherId ? a.teacherId === user.id : user.classes.includes(a.className));

async function validAssessment(body, store, user) {
  const settings = await store.getSettings();
  const data = {
    title: text(body.title, 'titre', 120),
    kind: KINDS.includes(body.kind) ? body.kind : 'Devoir',
    className: text(body.className, 'classe', 60),
    lang: text(body.lang, 'langage', 20),
    scale: SCALES.includes(Number(body.scale)) ? Number(body.scale) : 20,
    instructions: text(body.instructions, 'consignes', 5000, false),
    open: body.open !== false,
    published: body.published === true, // correction visible par les élèves
  };
  if (!settings.classes.includes(data.className)) throw new HttpError(400, 'Classe inconnue.');
  if (!LANGS.has(data.lang)) throw new HttpError(400, 'Langage inconnu.');
  if (!Array.isArray(body.exercises) || !body.exercises.length || body.exercises.length > MAX_EXERCISES) {
    throw new HttpError(400, `Entre 1 et ${MAX_EXERCISES} exercices.`);
  }
  data.exercises = body.exercises.map((ex, i) => ({
    title: text(ex && ex.title, `titre de l'exercice ${i + 1}`, 120),
    statement: text(ex && ex.statement, `énoncé de l'exercice ${i + 1}`, 8000),
  }));
  if (user.role === 'superadmin') {
    const id = body.teacherId ? String(body.teacherId) : '';
    const t = UUID.test(id) ? await store.getTeacher(id) : null;
    if (id && !t) throw new HttpError(400, 'Professeur inconnu.');
    data.teacherId = t ? t.id : null;
  } else {
    if (!user.classes.includes(data.className)) throw new HttpError(403, 'Cette classe ne vous est pas attribuée.');
    data.teacherId = user.id;
  }
  return data;
}

const publicAssessment = ({ id, title, kind, className, lang, instructions, exercises }) => ({ id, title, kind, className, lang, instructions, exercises });
const attemptSummary = (t, a) => ({
  id: t.id, studentId: t.studentId, student: t.student, className: t.className, submittedAt: t.submittedAt,
  status: t.grade ? t.grade.status : 'pending', score: finalScore(t, a.scale), scale: a.scale, overridden: Boolean(t.override),
});

// La correction ne bloque jamais l'enregistrement de la copie : en cas d'échec, elle reste à relancer.
async function gradeAttempt(grader, assessment, attempt, store) {
  let grade;
  if (!grader) grade = { status: 'pending', error: 'Correction automatique non configurée (ANTHROPIC_API_KEY ou OLLAMA_MODEL manquant).' };
  else {
    try {
      grade = await grader(assessment, attempt.answers);
    } catch (e) {
      console.error('[grader]', e);
      grade = { status: 'error', error: e.message || 'Correction impossible.' };
    }
  }
  return store.updateAttempt(attempt.id, { grade });
}

function validAnswers(body, assessment) {
  if (!Array.isArray(body.answers)) throw new HttpError(400, 'Réponses attendues.');
  const answers = assessment.exercises.map((_, i) => {
    const a = body.answers[i] || {};
    return {
      code: typeof a.code === 'string' ? a.code : '',
      output: typeof a.output === 'string' ? a.output.slice(-10_000) : '',
    };
  });
  if (answers.reduce((n, a) => n + a.code.length, 0) > MAX_CODE) throw new HttpError(413, 'Copie trop volumineuse.');
  return answers;
}

// Remarques de l'enseignant sur les lignes du code : une liste par exercice, lignes existantes uniquement.
function validNotes(value, assessment, attempt) {
  if (value === undefined) return assessment.exercises.map(() => []);
  if (!Array.isArray(value)) throw new HttpError(400, 'Remarques attendues.');
  return assessment.exercises.map((_, i) => {
    const count = ((attempt.answers[i] && attempt.answers[i].code) || '').split('\n').length;
    const list = Array.isArray(value[i]) ? value[i] : [];
    if (list.length > 200) throw new HttpError(400, 'Trop de remarques.');
    return list.filter((n) => n && Number.isInteger(n.line) && n.line >= 1 && n.line <= count)
      .map((n) => ({ line: n.line, text: text(n.text, 'remarque', 500, false) }))
      .filter((n) => n.text);
  });
}

// Correction vue par l'élève : notes (celle de l'enseignant en priorité), commentaires et remarques par ligne.
function studentResult(a, t) {
  const ai = t.grade && t.grade.status === 'done' ? t.grade.exercises : [];
  const o = t.override || {};
  return {
    id: a.id, title: a.title, kind: a.kind, lang: a.lang, scale: a.scale,
    score: finalScore(t, a.scale), comment: (t.grade && t.grade.comment) || '', teacherComment: o.comment || '',
    exercises: a.exercises.map((ex, i) => {
      const r = ai[i] || null;
      const manual = o.scores && typeof o.scores[i] === 'number' ? o.scores[i] : null;
      return {
        title: ex.title, statement: ex.statement, code: (t.answers[i] && t.answers[i].code) || '',
        score: manual !== null ? manual : r ? r.score : null,
        works: r ? r.works : null, comment: r ? r.comment : '',
        lines: r ? r.lines : [], notes: (o.notes && o.notes[i]) || [],
      };
    }),
  };
}

function createHandler(env = process.env, store = createStore(env), grader = createGrader(env)) {
  return async function handler(req, res) {
    try {
      const url = new URL(req.url, 'http://localhost');
      // Sur Vercel, la réécriture transmet le chemin d'origine dans ?path=…
      const route = '/' + (url.searchParams.get('path') || url.pathname.replace(/^\/api\/?/, '')).replace(/^\/+|\/+$/g, '');
      const method = req.method;

      if (!store) throw new HttpError(503, 'Base de données non configurée (DATABASE_URL manquant).');

      if (route === '/settings' && method === 'GET') {
        return send(res, 200, publicSettings(await store.getSettings()));
      }

      if (route === '/students' && method === 'GET') {
        const className = url.searchParams.get('className') || '';
        if (!(await store.getSettings()).classes.includes(className)) throw new HttpError(400, 'Classe inconnue.');
        return send(res, 200, (await store.listStudents(className)).map(({ id, name }) => ({ id, name })));
      }

      if (route === '/submissions' && method === 'POST') {
        const data = await validSubmission(await readJson(req), store);
        data.bimestre = publicSettings(await store.getSettings()).currentBimestre;
        return send(res, 201, await store.createSubmission(data));
      }

      if (route === '/assessments' && method === 'GET') {
        const className = url.searchParams.get('className') || '';
        const studentId = url.searchParams.get('studentId') || '';
        const done = UUID.test(studentId) ? new Set((await store.listAttempts({ studentId })).map((t) => t.assessmentId)) : new Set();
        // Épreuves ouvertes, et épreuves fermées dont l'élève peut consulter la correction.
        const list = (await store.listAssessments()).filter((a) => a.className === className && (a.open || (a.published && done.has(a.id))));
        return send(res, 200, list.map((a) => ({
          id: a.id, title: a.title, kind: a.kind, lang: a.lang, exercises: a.exercises.length, open: a.open,
          submitted: done.has(a.id), corrected: Boolean(a.published && done.has(a.id)),
        })));
      }

      let m = /^\/assessments\/([^/]+)(\/submit|\/result)?$/.exec(route);
      if (m && m[2] === '/result' && method === 'GET') {
        const a = UUID.test(m[1]) ? await store.getAssessment(m[1]) : null;
        const studentId = url.searchParams.get('studentId') || '';
        const [t] = a && a.published && UUID.test(studentId) ? await store.listAttempts({ assessmentId: a.id, studentId }) : [];
        if (!t) throw new HttpError(404, 'Correction pas encore disponible.');
        return send(res, 200, studentResult(a, t));
      }
      if (m) {
        const a = UUID.test(m[1]) ? await store.getAssessment(m[1]) : null;
        if (!a || !a.open) throw new HttpError(404, 'Épreuve introuvable ou fermée.');
        if (!m[2] && method === 'GET') return send(res, 200, publicAssessment(a));
        if (m[2] && method === 'POST') {
          const body = await readJson(req);
          const student = UUID.test(String(body.studentId)) ? await store.getStudent(body.studentId) : null;
          if (!student || student.className !== a.className) throw new HttpError(400, 'Élève inconnu dans cette classe.');
          const created = await store.createAttempt({
            assessmentId: a.id, studentId: student.id, student: student.name, className: student.className,
            answers: validAnswers(body, a), grade: { status: 'pending' },
          });
          if (!created) throw new HttpError(409, 'Vous avez déjà remis votre copie pour cette épreuve.');
          await gradeAttempt(grader, a, created, store);
          return send(res, 201, { id: created.id, submittedAt: created.submittedAt });
        }
      }

      m = /^\/submissions\/([^/]+)$/.exec(route);
      if (m && method === 'PUT') {
        if (!UUID.test(m[1])) throw new HttpError(404, 'Devoir introuvable.');
        const data = await validSubmission(await readJson(req), store);
        const saved = await store.updateSubmission(m[1], String(req.headers['x-edit-token'] || ''), data);
        if (!saved) throw new HttpError(404, 'Devoir introuvable ou non modifiable depuis cet appareil.');
        return send(res, 200, saved);
      }

      // ---- Espace admin
      if (route.startsWith('/admin/')) {
        if (!auth.isConfigured(env)) {
          throw new HttpError(503, 'Espace admin non configuré : définir ADMIN_PASSWORD (8 caractères min.) et SESSION_SECRET (16 caractères min.).');
        }
        if (route === '/admin/login' && method === 'POST') {
          const body = await readJson(req);
          const r = await auth.login(clientIp(req), String(body.username || ''), String(body.password || ''), env, store, isHttps(req));
          if (!r.ok) throw new HttpError(r.status, r.error);
          return send(res, 200, { ok: true }, { 'Set-Cookie': r.cookie });
        }
        if (route === '/admin/logout' && method === 'POST') {
          return send(res, 200, { ok: true }, { 'Set-Cookie': auth.logoutCookie(isHttps(req)) });
        }

        const user = await auth.currentUser(req, env, store);
        if (!user) throw new HttpError(401, 'Connexion requise.');
        const superOnly = () => {
          if (user.role !== 'superadmin') throw new HttpError(403, 'Réservé au super admin.');
        };

        if (route === '/admin/me' && method === 'GET') {
          const { role, username, name, classes } = user;
          return send(res, 200, { role, username, name, classes, desktop: Boolean(user.desktop) });
        }

        if (route === '/admin/submissions' && method === 'GET') {
          const p = url.searchParams;
          const filter = { className: p.get('className') || '', studentId: p.get('studentId') || '', bimestre: p.get('bimestre') || '', lang: p.get('lang') || '', q: (p.get('q') || '').slice(0, 80) };
          const subs = await store.listSubmissions(filter);
          return send(res, 200, subs.filter((s) => canSee(user, s)));
        }

        m = /^\/admin\/submissions\/([^/]+)$/.exec(route);
        if (m) {
          if (!UUID.test(m[1])) throw new HttpError(404, 'Devoir introuvable.');
          const s = await store.getSubmission(m[1]);
          // Devoir d'une autre classe : réponse identique à « introuvable » (rien n'est révélé).
          if (!s || !canSee(user, s)) throw new HttpError(404, 'Devoir introuvable.');
          if (method === 'GET') return send(res, 200, s);
          if (method === 'DELETE') {
            await store.deleteSubmission(m[1]);
            return send(res, 200, { ok: true });
          }
        }

        if (route === '/admin/stats' && method === 'GET') {
          const [settings, students, subs] = await Promise.all([store.getSettings(), store.listStudents(''), store.submissionMeta()]);
          const teachers = user.role === 'superadmin' ? await store.listTeachers() : null;
          return send(res, 200, buildStats(user, settings, students, subs, teachers));
        }

        if (route === '/admin/students' && method === 'GET') {
          const students = await store.listStudents(url.searchParams.get('className') || '');
          return send(res, 200, students.filter((x) => canSee(user, x)));
        }
        if (route === '/admin/students' && method === 'POST') {
          const body = await readJson(req);
          const className = text(body.className, 'classe', 60);
          if (!(await store.getSettings()).classes.includes(className)) throw new HttpError(400, 'Classe inconnue.');
          if (!canSee(user, { className })) throw new HttpError(403, 'Cette classe ne vous est pas attribuée.');
          if (!Array.isArray(body.names) || body.names.length > 200) throw new HttpError(400, 'Entre 1 et 200 noms à la fois.');
          const seen = new Set();
          const names = body.names.map((n) => (typeof n === 'string' ? n.trim() : ''))
            .filter((n) => n && !seen.has(n.toLowerCase()) && seen.add(n.toLowerCase()))
            .map(personName);
          if (!names.length) throw new HttpError(400, 'Entre 1 et 200 noms à la fois.');
          return send(res, 201, await store.addStudents(className, names));
        }
        m = /^\/admin\/students\/([^/]+)$/.exec(route);
        if (m) {
          const st = UUID.test(m[1]) ? await store.getStudent(m[1]) : null;
          if (!st || !canSee(user, st)) throw new HttpError(404, 'Élève introuvable.');
          if (method === 'PUT') {
            const renamed = await store.renameStudent(st.id, personName((await readJson(req)).name));
            if (renamed === false) throw new HttpError(409, 'Ce nom existe déjà dans la classe.');
            if (!renamed) throw new HttpError(404, 'Élève introuvable.');
            return send(res, 200, renamed);
          }
          if (method === 'DELETE') {
            await store.deleteStudent(st.id);
            return send(res, 200, { ok: true });
          }
        }

        if (route === '/admin/teachers' && method === 'GET') {
          superOnly();
          return send(res, 200, await store.listTeachers());
        }
        if (route === '/admin/teachers' && method === 'POST') {
          superOnly();
          const created = await store.createTeacher(await validTeacher(await readJson(req), store, env, true));
          if (!created) throw new HttpError(409, 'Cet identifiant existe déjà.');
          return send(res, 201, created);
        }
        m = /^\/admin\/teachers\/([^/]+)$/.exec(route);
        if (m) {
          superOnly();
          if (!UUID.test(m[1])) throw new HttpError(404, 'Professeur introuvable.');
          if (method === 'PUT') {
            const updated = await store.updateTeacher(m[1], await validTeacher(await readJson(req), store, env, false));
            if (!updated) throw new HttpError(404, 'Professeur introuvable.');
            return send(res, 200, updated);
          }
          if (method === 'DELETE') {
            if (!(await store.deleteTeacher(m[1]))) throw new HttpError(404, 'Professeur introuvable.');
            return send(res, 200, { ok: true });
          }
        }

        if (route === '/admin/assessments' && method === 'GET') {
          const [list, attempts] = await Promise.all([store.listAssessments(), store.listAttempts({})]);
          return send(res, 200, list.filter((a) => canSeeAssessment(user, a)).map((a) => {
            const scores = attempts.filter((t) => t.assessmentId === a.id).map((t) => finalScore(t, a.scale));
            const graded = scores.filter((x) => x !== null);
            const { exercises, instructions, ...rest } = a;
            return { ...rest, exercises: exercises.length, attempts: scores.length, average: graded.length ? Math.round((graded.reduce((x, y) => x + y, 0) / graded.length) * 100) / 100 : null };
          }));
        }
        if (route === '/admin/assessments' && method === 'POST') {
          return send(res, 201, await store.createAssessment(await validAssessment(await readJson(req), store, user)));
        }
        m = /^\/admin\/assessments\/([^/]+)$/.exec(route);
        if (m) {
          const a = UUID.test(m[1]) ? await store.getAssessment(m[1]) : null;
          if (!a || !canSeeAssessment(user, a)) throw new HttpError(404, 'Épreuve introuvable.');
          if (method === 'GET') {
            const attempts = await store.listAttempts({ assessmentId: a.id });
            return send(res, 200, { ...a, attempts: attempts.map((t) => attemptSummary(t, a)) });
          }
          if (method === 'PUT') {
            const data = await validAssessment(await readJson(req), store, user);
            // Un professeur ne peut pas réattribuer l'épreuve à un autre.
            if (user.role !== 'superadmin') data.teacherId = a.teacherId || user.id;
            return send(res, 200, await store.updateAssessment(a.id, data));
          }
          if (method === 'DELETE') {
            await store.deleteAssessment(a.id);
            return send(res, 200, { ok: true });
          }
        }
        m = /^\/admin\/attempts\/([^/]+)(\/grade)?$/.exec(route);
        if (m) {
          const t = UUID.test(m[1]) ? await store.getAttempt(m[1]) : null;
          const a = t && await store.getAssessment(t.assessmentId);
          if (!a || !canSeeAssessment(user, a)) throw new HttpError(404, 'Copie introuvable.');
          const full = (x) => ({ ...x, ...attemptSummary(x, a), assessment: { id: a.id, title: a.title, kind: a.kind, lang: a.lang, scale: a.scale, exercises: a.exercises } });
          if (m[2] && method === 'POST') return send(res, 200, full(await gradeAttempt(grader, a, t, store)));
          if (!m[2] && method === 'GET') return send(res, 200, full(t));
          if (!m[2] && method === 'PUT') {
            const body = await readJson(req);
            if (!Array.isArray(body.scores)) throw new HttpError(400, 'Notes attendues.');
            const scores = a.exercises.map((_, i) => {
              const v = body.scores[i];
              if (v === null || v === undefined || v === '') return null;
              const n = Number(v);
              if (!(n >= 0 && n <= 10)) throw new HttpError(400, 'Chaque note est sur 10.');
              return n;
            });
            const comment = text(body.comment, 'commentaire', 2000, false);
            const notes = validNotes(body.notes, a, t);
            const override = scores.some((x) => x !== null) || comment || notes.some((n) => n.length) ? { scores, comment, notes } : null;
            return send(res, 200, full(await store.updateAttempt(t.id, { override })));
          }
          if (!m[2] && method === 'DELETE') {
            await store.deleteAttempt(t.id);
            return send(res, 200, { ok: true });
          }
        }

        if (route === '/admin/settings' && method === 'PUT') {
          superOnly();
          const body = await readJson(req);
          const previous = await store.getSettings();
          const next = { classes: list(body.classes), bimestres: list(body.bimestres) };
          const wanted = text(body.currentBimestre, 'bimestre en cours', 60, false);
          if (wanted && !next.bimestres.includes(wanted)) throw new HttpError(400, 'Bimestre en cours inconnu.');
          if (wanted) {
            // Bimestre choisi à la main : le décompte de deux mois repart d'aujourd'hui,
            // sauf s'il est déjà le bimestre en cours (rien ne change alors).
            const kept = bimestreState({ ...previous, bimestres: next.bimestres });
            Object.assign(next, wanted === kept.currentBimestre && kept.manual
              ? { current: previous.current, currentSince: previous.currentSince }
              : { current: wanted, currentSince: new Date().toISOString() });
          }
          return send(res, 200, publicSettings(await store.saveSettings(next)));
        }
      }

      throw new HttpError(404, 'Route inconnue.');
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: e.message });
      console.error('[api]', e);
      return send(res, 500, { error: 'Erreur interne du serveur.' });
    }
  };
}

module.exports = { createHandler, bimestreState };
